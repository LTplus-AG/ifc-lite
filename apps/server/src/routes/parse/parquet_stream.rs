// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! SSE Parquet-batch streaming parse endpoint.

mod live;

use super::cache_keys::data_model_cache_key;
use super::cache_read::Replay;
use super::{
    admit_upload, begin_symbolic_fill, request_cache_key_off_runtime, ParseMemoryProfile, ParseQuery,
};
use crate::admission::AdmissionGuard;
use crate::error::ApiError;
use crate::services::{process_streaming, DataModelEntities, DataModelOptions};
use crate::types::StreamEvent;
use crate::AppState;
use axum::{
    extract::{Multipart, Query, State},
    response::sse::{Event, KeepAlive, Sse},
    response::IntoResponse,
};
use futures::StreamExt;
use live::LiveStreamState;
use std::convert::Infallible;
use std::sync::Arc;

/// POST /api/v1/parse/parquet-stream - Streaming parse with Parquet batches.
///
/// Returns SSE events with Parquet-encoded geometry batches for progressive rendering.
/// Each batch can be decoded and rendered immediately without waiting for the full response.
///
/// Events:
/// - `start`: Initial event with `total_estimate` and `cache_key`
/// - `progress`: Progress updates with `processed` and `total` counts
/// - `batch`: Geometry batch with base64-encoded Parquet `data`, `mesh_count`, `batch_number`
/// - `complete`: Final event with `stats` and `metadata`
/// - `error`: Error event with `message`
///
/// After `complete`, client should fetch data model via `/api/v1/data-model/{cache_key}`.
///
/// ## Two ways to ask
///
/// With a multipart `file` body: the normal path. The cache key is the SHA-256
/// of the RECEIVED bytes, so the upload always completes first, and a `sha256`
/// query parameter sent alongside a body is IGNORED - the bytes on the wire
/// decide which entry is read and written, never the client's claim about them.
///
/// With `?sha256={hex}` and no body: a probe (issue #3901). It replays the
/// cached stream if, and only if, every entry the replay needs already exists
/// under that key, and otherwise answers `404` meaning "upload it". See
/// [`cached_replay::replay_by_client_hash`]. This is what lets a 40 MB cache
/// hit cost no upload.
pub async fn parse_parquet_stream(
    State(state): State<AppState>,
    Query(query): Query<ParseQuery>,
    multipart: Option<Multipart>,
) -> Result<axum::response::Response, ApiError> {
    let tessellation_quality = query.resolved_tessellation_quality()?;
    let stream_shapes = query.resolved_stream_shapes()?;

    // Hash-only probe: no body was sent, so there is nothing to extract and
    // nothing to parse. It is checked before the gate below only because that
    // gate reserves an upload that does not exist. The probe takes admission
    // itself, on the hit path where it has real work to bound -- see
    // `replay_by_client_hash`.
    let Some(mut multipart) = multipart else {
        let Some(sha256) = query.sha256.as_deref() else {
            // No body and no hash: there is nothing to identify a file with.
            // `MissingFile` (400) is what a body with no `file` field already
            // answers, and it says the same thing here.
            return Err(ApiError::MissingFile);
        };
        return super::cached_replay::replay_by_client_hash(
            &state,
            &query,
            tessellation_quality,
            stream_shapes,
            sha256,
        )
        .await;
    };

    // Extract file
    // Admission (bounded concurrency + byte budget) before the upload is
    // buffered; see `admit_upload`. Held for the
    // request's whole lifetime so a disconnected-but-still-running job keeps
    // its memory slot.
    let (admission_guard, data) =
        admit_upload(&state, &mut multipart, ParseMemoryProfile::ParquetStream).await?;

    // Generate cache key before processing (include opening filter + quality).
    // From the RECEIVED BYTES, always: a `sha256` parameter that arrived
    // alongside a body has no say here, so a client whose claimed hash does not
    // describe what it uploaded still reads and writes the entry its bytes name.
    let (cache_key, admission_guard) =
        request_cache_key_off_runtime(&data, &query, tessellation_quality, admission_guard).await?;
    // Without `stream_shapes=cross-batch` this route SHARES nothing -- each
    // batch must decode on its own -- so the layout only decides whether the
    // mesh table carries identity `rot0..rot8`, and which cache namespace the
    // result lands in. A default request therefore still produces
    // byte-identical v5 output. With it (#5407), `LiveStreamState` carries
    // the shapes already emitted from one batch to the next.
    let layout = query.parquet_layout;

    // OPTIMIZATION: Check cache first and fast-path return if available
    // This avoids re-processing files that are already cached (see
    // `cached_replay.rs`; an unusable entry falls through as a miss). A hit
    // frees the CPU slot once the replay is built and keeps only the replay's
    // own bytes charged while the client drains it (#7676, SERVER-7).
    let replay = super::cached_replay::try_cached_replay(
        &state,
        &cache_key,
        layout,
        stream_shapes,
        query.data_model_entities,
        admission_guard,
    )
    .await?;
    let admission_guard = match replay {
        Replay::Hit(response) => return Ok(response),
        Replay::Miss(admission_guard) => admission_guard,
    };

    tracing::info!(
        cache_key = %cache_key,
        size = data.len(),
        "Streaming cache MISS - processing file"
    );

    let initial_batch_size = state.config.initial_batch_size;
    let max_batch_size = state.config.max_batch_size;
    let symbolic_fill = begin_symbolic_fill(&state, &cache_key);
    let mut live_state = LiveStreamState::new(
        cache_key.clone(),
        layout,
        stream_shapes,
        state.cache.clone(),
        symbolic_fill,
    );
    // ONE admission for the whole request (#7676, SERVER-8): the stream and
    // the data-model fill below share it, and it is released when the last of
    // them ends.
    let admission = Arc::new(admission_guard);
    // Create streaming response that yields Parquet batches
    let stream = process_streaming(
        data.clone(),
        initial_batch_size,
        max_batch_size,
        query.opening_filter,
        tessellation_quality,
        Some(Arc::clone(&admission)),
        query.layer_slicing,
    )
    .map(move |event: StreamEvent| live_state.handle_event(event));

    spawn_data_model_fill(
        &state,
        data,
        &cache_key,
        query.data_model_entities,
        &admission,
    );

    let boxed_stream: std::pin::Pin<
        Box<dyn futures::Stream<Item = Result<Event, Infallible>> + Send>,
    > = Box::pin(stream);
    Ok(Sse::new(boxed_stream)
        .keep_alive(KeepAlive::default())
        .into_response())
}

fn spawn_data_model_fill(
    state: &AppState,
    content: bytes::Bytes,
    cache_key: &str,
    data_model_entities: DataModelEntities,
    admission: &Arc<AdmissionGuard>,
) {
    // Keyed by the data-model ENTRY this fill writes, as `get_data_model`
    // asks (#6034): a fill of one variant says nothing about the other.
    let dm_key = data_model_cache_key(cache_key, data_model_entities);
    let in_flight = state.data_model_in_flight.begin(dm_key.clone());
    // Spawn background task to extract and cache data model. Marked
    // in-flight for the task's whole lifetime (#5129): `get_data_model`
    // answers 202 only for a key in this set, so the marker must cover every
    // way the task can end -- completion and a `set_bytes` failure alike --
    // or a client polling during exactly that window sees a 404 for a fill
    // that is, in fact, still running. `InFlightGuard::drop` handles both.
    //
    // The data-model extraction re-parses the whole upload, so it runs under
    // admission, and it is this request's work, so it runs under THIS
    // request's admission (#7676, SERVER-8). Holding the shared guard also
    // keeps the request charged until the fill ends.
    tokio::spawn(super::stream_data_model::fill_data_model_cache(
        content,
        DataModelOptions::for_entities(data_model_entities),
        state.cache.clone(),
        dm_key,
        in_flight,
        Arc::clone(admission),
    ));
}

#[cfg(test)]
#[path = "parquet_stream_tests.rs"]
mod parquet_stream_tests;
