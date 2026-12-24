// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cached-replay fast path for the SSE Parquet streaming endpoint: when a
//! request's geometry + metadata are already cached, replay them without
//! re-parsing, in the same Start / (Batch + Progress)* / Complete shape a
//! live parse streams (issue #3895). The geometry is split back into its
//! original stream batches via `parquet_replay_batches::split_into_batches`
//! (recovered from the cached blob's Parquet row-group boundaries); a blob
//! with no recoverable boundary falls back to one oversized batch, same as
//! before.
//!
//! `progress` numbers come from the `stream_progress` sidecar the live parse
//! wrote, so a hit reports the same JOB counts a miss does (issue #3897).
//! Entries cached before that sidecar existed have no job counts to replay;
//! those fall back to counting emitted MESHES, which is the wrong unit but
//! still monotonic and still ends at its own stated total.
//!
//! A hit does not repeat the parse's warning about refused records: the data
//! model is extracted only on a parse, and the stored one has no list of them
//! (#14738, `docs/guide/server.md`).

use super::cache_keys::{
    cache_key_from_parts, has_current_data_model, has_cached_symbolic, has_parquet_metadata, is_file_digest,
    load_cached_symbolic, not_a_file_digest, parquet_geometry_key, parquet_metadata_key, stored_size,
    symbolic_cache_key,
};
use super::cache_read::Replay;
use super::ParseQuery;
use crate::admission::AdmissionGuard;
use futures::StreamExt;
use ifc_lite_processing::{SymbolicDataWithProvenance, TessellationQuality};
use crate::services::{DataModelEntities, ParquetLayout, StreamShapes};
use super::parquet::ParquetMetadataHeader;
use super::stream_event::ParquetStreamEvent;
use super::stream_progress::{load_stream_progress, stream_progress_cache_key, StreamProgress};
use crate::error::ApiError;
use crate::services::parquet_replay_batches::{split_into_batches, split_into_stream_batches};
use crate::AppState;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::IntoResponse;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::convert::Infallible;

/// Serve `POST /api/v1/parse/parquet-stream` from a client-supplied file hash,
/// with no request body at all (issue #3901).
///
/// The upload used to be unavoidable on a hit: the cache key is the SHA-256 of
/// the RECEIVED bytes, so `extract_file` had to finish before the cache could
/// be consulted, and on a 40 MB model over a real connection that upload was
/// the whole cost of the hit. A client that hashes locally can name the entry
/// instead.
///
/// The hash SELECTS; it never asserts. Everything the replay needs has to be on
/// disk under that key already, which is exactly what [`try_cached_replay`]
/// checks (geometry body, metadata header, a data model at the current payload
/// version, plus whatever it later adds). Delegating to it rather than
/// re-listing those entries here is what makes "a hash-only hit replays the
/// same events as an upload hit" true by construction instead of by two lists
/// agreeing. A miss answers `404`, the status
/// `GET /api/v1/cache/check/{hash}` already uses for "upload it", and the
/// client uploads.
///
/// A MISS costs no admission slot. The probe answers it from index lookups
/// that read no content (#7676, SERVER-6; the data-model "marker" used to be
/// the whole data-model Parquet) before touching the gate, because the common
/// miss is a file the server has never seen and charging a parse slot for a
/// disk lookup would mean every cold-cache client wins admission twice, probe
/// then upload, and could be shed on the probe rather than queueing for the
/// upload that would have succeeded.
///
/// A HIT takes a slot for the replay BUILD, sized to the stored geometry
/// ([`REPLAY_COPIES`] times it, not `MAX_FILE_SIZE_MB`, SERVER-24):
/// `try_cached_replay` reads the whole geometry blob into memory,
/// base64-encodes every batch, and materializes the full event vector before a
/// byte is sent. Once that is built the CPU slot is freed and the events' own
/// size stays charged until the client has drained them (SERVER-7): a slow
/// reader keeps every one of them resident, and dropping the charge as the
/// response was returned made the cheapest request a client can send the
/// cheapest way to exhaust the server.
pub(super) async fn replay_by_client_hash(
    state: &AppState,
    query: &ParseQuery,
    quality: TessellationQuality,
    stream_shapes: StreamShapes,
    sha256: &str,
) -> Result<axum::response::Response, ApiError> {
    if !is_file_digest(sha256) {
        return Err(not_a_file_digest(sha256));
    }
    let cache_key = cache_key_from_parts(sha256, query.opening_filter, quality, query.layer_slicing);

    let geometry = if has_parquet_metadata(&state.cache, &cache_key).await?
        && has_current_data_model(&state.cache, &cache_key, query.data_model_entities).await?
        && has_cached_symbolic(&state.cache, &cache_key).await?
    {
        state.cache.lookup(&parquet_geometry_key(&cache_key, query.parquet_layout)).await?
    } else {
        None
    };

    if let Some(geometry) = geometry {
        let admission = state.admission.acquire(geometry.size().saturating_mul(REPLAY_COPIES)).await?;
        let replay = try_cached_replay(
            state,
            &cache_key,
            query.parquet_layout,
            stream_shapes,
            query.data_model_entities,
            admission,
        )
        .await?;
        if let Replay::Hit(response) = replay {
            tracing::info!(
                cache_key = %cache_key,
                "Streaming cache HIT by client-supplied hash - no upload"
            );
            return Ok(response);
        }
    }
    tracing::debug!(
        cache_key = %cache_key,
        "Hash-only stream request has nothing cached; asking the client to upload"
    );
    Err(ApiError::NotFound(format!(
        "Nothing cached for sha256 {sha256} under this opening_filter / tessellation_quality / parquet_layout. Resend the request with the multipart file body."
    )))
}

/// What a replay build holds at its peak, per byte of stored geometry: the
/// blob, the batches split out of it, and their base64 encoding (4/3).
const REPLAY_COPIES: u64 = 3;

/// Return the geometry slice from a cached combined-Parquet blob, framed as
/// `[geometry_len: u32-LE][geometry_data][data_model_len: u32]...`. Returns
/// `None` (rather than panicking) when the blob is too short to hold the length
/// header or declares a geometry length that runs past the buffer — the caller
/// treats that as a cache miss and re-parses.
pub(super) fn cached_geometry_slice(cached: &[u8]) -> Option<&[u8]> {
    let header = cached.get(0..4)?;
    let geometry_len = u32::from_le_bytes(header.try_into().ok()?) as usize;
    let end = 4usize.checked_add(geometry_len)?;
    cached.get(4..end)
}

/// Try to serve a `parse_parquet_stream` request from the cache, charged to
/// `admission`. [`Replay::Hit`] is a usable hit whose stream carries the
/// admission until the client has drained it; [`Replay::Miss`] hands the
/// admission back for the live parse, which overwrites whatever was missing
/// or unusable. Every unusable entry is a miss by the one cache-entry policy
/// (`services::cache_entry`, #7676, SERVER-12): a damaged blob or a header
/// that does not decode used to answer 500 for the file on every request.
///
/// The charge is the STORED entries' size on both routes that get here: the
/// hash-only route admitted for the geometry alone, an upload route for its
/// upload. Both are grown to at least what the replay reads and holds (the
/// geometry [`REPLAY_COPIES`] times, plus the header, symbolic and progress
/// entries it decodes), never shrunk, and only once the data-model and
/// symbolic gate has passed; a miss is put back by a plain shrink, which
/// cannot fail, so it can never 503 an upload that was already admitted.
pub(super) async fn try_cached_replay(
    state: &AppState,
    cache_key: &str,
    layout: ParquetLayout,
    stream_shapes: StreamShapes,
    data_model_entities: DataModelEntities,
    mut admission: AdmissionGuard,
) -> Result<Replay, ApiError> {
    // Replaying skips the parse, and the parse is what writes the data model.
    // A geometry entry that outlived a data-model version bump must therefore
    // re-parse rather than replay (issue #3869). The same holds for a data
    // model of the OTHER entities variant (#6034): geometry warmed by a
    // default request has no rooted table behind it.
    if !has_current_data_model(&state.cache, cache_key, data_model_entities).await?
        || !has_cached_symbolic(&state.cache, cache_key).await? {
        tracing::info!(
            cache_key = %cache_key,
            "No current data model or symbolic sidecar to replay with; re-parsing"
        );
        return Ok(Replay::Miss(admission));
    }

    // Sized only once the gate above has said this can be a hit: a miss costs
    // an already-admitted upload nothing.
    let geometry = stored_size(&state.cache, &parquet_geometry_key(cache_key, layout)).await?;
    let held = if geometry == 0 {
        None
    } else {
        let sidecars = stored_size(&state.cache, &parquet_metadata_key(cache_key)).await?
            + stored_size(&state.cache, &symbolic_cache_key(cache_key)).await?
            + stored_size(&state.cache, &stream_progress_cache_key(cache_key)).await?;
        Some(admission.grow_to(geometry.saturating_mul(REPLAY_COPIES).saturating_add(sidecars)).await?)
    };
    match replay_entries(state, cache_key, layout, stream_shapes, admission).await? {
        Replay::Miss(mut admission) => {
            if let Some(held) = held {
                admission.shrink_to(held);
            }
            Ok(Replay::Miss(admission))
        }
        hit => Ok(hit),
    }
}

type ReplayedBatch = (String, usize, Option<(u32, u32)>);

async fn replay_entries(
    state: &AppState,
    cache_key: &str,
    layout: ParquetLayout,
    stream_shapes: StreamShapes,
    admission: AdmissionGuard,
) -> Result<Replay, ApiError> {
    let parquet_cache_key = parquet_geometry_key(cache_key, layout);
    let metadata_cache_key = parquet_metadata_key(cache_key);

    let Some(mut metadata_header) =
        state.cache.read_usable_json::<ParquetMetadataHeader>(&metadata_cache_key).await?
    else {
        return Ok(Replay::Miss(admission));
    };
    let Some((cached_parquet, parquet_entry)) = state.cache.read_usable_entry(&parquet_cache_key).await? else {
        return Ok(Replay::Miss(admission));
    };

    tracing::info!(
        cache_key = %cache_key,
        parquet_size = cached_parquet.len(),
        "Streaming cache HIT - returning cached data as fast stream"
    );

    // Stored as the live parse wrote it, `from_cache: false` included (#5542).
    metadata_header.stats.from_cache = true;

    // Load the cached symbolic stream so the Complete event reaches parity
    // even on the cache fast-path (issue #900).
    let Some(symbolic_data) = load_cached_symbolic(&state.cache, cache_key).await? else {
        return Ok(Replay::Miss(admission));
    };

    // The job-unit progress the live parse reported for this file.
    let recorded_progress = load_stream_progress(&state.cache, cache_key).await?;

    // Runs off the async worker (the same helper as the live path in
    // `parse_parquet_stream`) so a large replay doesn't stall other polls.
    let total_meshes = metadata_header.stats.total_meshes;
    let batches = super::stream_batch::off_the_async_worker(|| {
        decode_replay_batches(&cached_parquet, total_meshes, stream_shapes)
    });

    let Some(batches) = batches else {
        // Short/corrupt cached blob: don't panic, don't serve garbage.
        // Fall through to the normal parse path (treat as a cache miss);
        // the re-parse overwrites the bad cache entry.
        let why = format!("{} bytes hold no geometry frame", cached_parquet.len());
        state.cache.evict_entry(&parquet_cache_key, &parquet_entry, why).await;
        return Ok(Replay::Miss(admission));
    };
    drop(cached_parquet);

    // From here on only the encoded batches are resident, for as long as the
    // client takes to read them: free the CPU slot, keep their size charged.
    let mut admission = admission;
    admission.shrink_to(batches.iter().map(|(data, ..)| data.len() as u64).sum());
    let resident = admission.into_resident();

    let events = build_replay_events(
        cache_key,
        metadata_header,
        symbolic_data,
        recorded_progress,
        batches,
    );

    let fast_stream: std::pin::Pin<
        Box<dyn futures::Stream<Item = Result<Event, Infallible>> + Send>,
    > = Box::pin(futures::stream::iter(events).map(move |event| {
        let _charged = &resident;
        event
    }));

    Ok(Replay::Hit(
        Sse::new(fast_stream)
            .keep_alive(KeepAlive::default())
            .into_response(),
    ))
}

/// Extract the geometry blob (framed `[geometry_len: u32-LE][geometry_data] ...`,
/// sliced WITHOUT `.unwrap()` panicking on a short/corrupt cached blob) and
/// split it back into its original base64-encoded stream batches.
fn decode_replay_batches(
    cached_parquet: &[u8],
    total_meshes: usize,
    stream_shapes: StreamShapes,
) -> Option<Vec<ReplayedBatch>> {
    let geometry = cached_geometry_slice(cached_parquet)?;
    // A cross-batch client gets each batch as written, whole-stream offsets
    // and all (#5407); a batch-local one gets each re-based to zero, which a
    // blob a cross-batch stream wrote cannot be, so it falls back to one batch.
    let cross_batch = stream_shapes == StreamShapes::CrossBatch;
    let split = if cross_batch { split_into_stream_batches } else { split_into_batches };
    let Some(batches) = split(geometry) else {
        // Not a multi-row-group blob: one batch's worth of geometry, a
        // pre-streaming cache entry, or a layout we can't align. Log it —
        // otherwise a replay that has silently stopped being progressive
        // is indistinguishable from one that never needed to be.
        tracing::debug!(
            geometry_bytes = geometry.len(),
            "Cached geometry has no recoverable batch boundaries; replaying as one batch"
        );
        // Whole-stream offsets starting at zero ARE this one batch's
        // offsets, so a cross-batch client is told bases of zero.
        let bases = cross_batch.then_some((0, 0));
        return Some(vec![(STANDARD.encode(geometry), total_meshes, bases)]);
    };
    Some(
        batches
            .into_iter()
            .map(|b| (STANDARD.encode(&b.data), b.mesh_count, b.bases))
            .collect(),
    )
}

/// Format the Start / (Batch, Progress)* / Complete SSE events matching the
/// live stream path (#3895).
fn build_replay_events(
    cache_key: &str,
    metadata_header: ParquetMetadataHeader,
    symbolic_data: SymbolicDataWithProvenance,
    recorded_progress: Option<StreamProgress>,
    batches: Vec<ReplayedBatch>,
) -> Vec<Result<Event, Infallible>> {
    let total_meshes = metadata_header.stats.total_meshes;
    // The checkpoints only line up if there is one per batch. A sidecar from
    // a run whose batch count differs from what we recovered (a fallback to
    // one whole-geometry batch, say) describes a different segmentation, so
    // it is dropped rather than misapplied.
    let checkpoints = recorded_progress
        .filter(|p| p.after_batch.len() == batches.len())
        .map(|p| (p.total_jobs, p.after_batch));
    let (total, per_batch_processed) = match checkpoints {
        Some((total_jobs, after_batch)) => (total_jobs, Some(after_batch)),
        // No sidecar: pre-#3897 cache entry. Mesh units, as before.
        None => (total_meshes, None),
    };

    let sse = |event: &ParquetStreamEvent| -> Result<Event, Infallible> {
        Ok(Event::default().data(serde_json::to_string(event).unwrap()))
    };
    let mut events: Vec<Result<Event, Infallible>> = Vec::with_capacity(batches.len() * 2 + 3);
    events.push(sse(&ParquetStreamEvent::Start {
        total_estimate: total,
        cache_key: cache_key.to_string(),
    }));
    events.push(sse(&ParquetStreamEvent::Progress { processed: 0, total }));

    let mut processed = 0usize;
    for (batch_number, (data, mesh_count, bases)) in batches.into_iter().enumerate() {
        // A pipeline batch cut into several frames reported its progress once,
        // after its last frame: its frames share a checkpoint.
        let reported;
        (processed, reported) = match &per_batch_processed {
            Some(c) => (c[batch_number], c.get(batch_number + 1) != Some(&c[batch_number])),
            None => (processed + mesh_count, true),
        };
        events.push(sse(&ParquetStreamEvent::Batch {
            data,
            mesh_count,
            batch_number: batch_number + 1,
            vertex_base: bases.map(|(v, _)| v),
            index_base: bases.map(|(_, i)| i),
        }));
        if reported {
            events.push(sse(&ParquetStreamEvent::Progress { processed, total }));
        }
    }

    events.push(sse(&ParquetStreamEvent::Complete {
        stats: metadata_header.stats,
        metadata: metadata_header.metadata,
        symbolic_data,
    }));
    events
}
