// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `POST /api/v1/parse/parquet/optimized`: the ara3d BOS-optimized Parquet
//! parse endpoint, split out of `parquet.rs` when it gained a cache of its own
//! (issue #3889) so neither module crosses the 400-line ratchet. The cache
//! replay itself (metadata header, read-through-cache, response builder) now
//! lives in `parquet_optimized_replay.rs` (issue #5128) for the same reason.

use super::parquet::ParquetOutputs;
use super::parquet_optimized_replay::{
    cache_data_model, cache_optimized_response, optimized_parquet_response,
    replay_optimized_by_client_hash, try_cached_optimized_parquet,
};
use super::{
    admit_upload, begin_symbolic_fill, cache_symbolic_json, parse_in_worker,
    request_cache_key_off_runtime, ParseQuery,
};
use crate::error::ApiError;
use crate::parse_worker::JobKind;
use crate::AppState;
use axum::{
    extract::{Multipart, Query, RawQuery, State},
    response::Response,
};

/// POST /api/v1/parse/parquet/optimized - Full parse with ara3d BOS-optimized Parquet format.
///
/// Returns highly optimized binary Parquet data with:
/// - Integer quantized vertices (0.1mm precision)
/// - Mesh deduplication (instancing)
/// - Byte colors instead of floats
/// - Optional normals
///
/// Query params:
/// - `normals=true` - Include normals (default: false, compute on client)
///
/// Typical compression: 3-5x smaller than basic Parquet, 50-75x smaller than JSON.
///
/// ## Two ways to ask
///
/// With a multipart `file` body: the normal path. The cache key is the
/// SHA-256 of the RECEIVED bytes, so a `sha256` query parameter sent alongside
/// a body is IGNORED, same as the flat route.
///
/// With `?sha256={hex}` and no body: a probe (issue #5128), the same contract
/// the flat route's `?sha256=` probe has (issue #3901). It replays the cached
/// response if, and only if, every entry the replay needs already exists
/// under that key, and otherwise answers `404` meaning "upload it". See
/// [`replay_optimized_by_client_hash`].
pub async fn parse_parquet_optimized(
    State(state): State<AppState>,
    Query(query): Query<ParseQuery>,
    RawQuery(raw_query): RawQuery,
    multipart: Option<Multipart>,
) -> Result<Response, ApiError> {
    let tessellation_quality = query.resolved_tessellation_quality()?;

    // Hash-only probe: no body was sent, so there is nothing to extract and
    // nothing to parse. Checked before the admission gate below only because
    // that gate reserves an upload that does not exist -- the probe takes
    // admission itself, on the hit path where it has real work to bound.
    let Some(mut multipart) = multipart else {
        let Some(sha256) = query.sha256.as_deref() else {
            // No body and no hash: there is nothing to identify a file with.
            return Err(ApiError::MissingFile);
        };
        return replay_optimized_by_client_hash(&state, &query, tessellation_quality, sha256).await;
    };

    // Extract file from multipart
    // Admission (bounded concurrency + byte budget) before the upload is
    // buffered; see `admit_upload`. Held for the
    // request's whole lifetime so a disconnected-but-still-running job keeps
    // its memory slot.
    let (admission_guard, data) = admit_upload(&state, &mut multipart).await?;

    // Generate cache key (include opening filter so different modes get different cache entries)
    let (cache_key, mut admission_guard) =
        request_cache_key_off_runtime(&data, &query, tessellation_quality, admission_guard).await?;

    // Cache first, before any processing (issue #3889). The optimized route is
    // the SMALL payload and the one a viewer opens repeatedly, so re-parsing it
    // on every request was the worst of both shapes.
    let data_model_entities = query.data_model_entities;
    if let Some((metadata_json, body)) =
        try_cached_optimized_parquet(&state, &cache_key, data_model_entities, Some(&mut admission_guard)).await?
    {
        return optimized_parquet_response(metadata_json, body, admission_guard.into_resident());
    }

    tracing::info!(
        cache_key = %cache_key,
        size = data.len(),
        "Optimized Parquet cache MISS - processing file (ara3d BOS format)"
    );

    let (outputs, admission) =
        parse_in_worker(&state, JobKind::Optimized, raw_query, &cache_key, data, admission_guard).await?;
    let parsed = ParquetOutputs::from_outputs(outputs)?;

    // Cache the data model FIRST (#5129), so it can never sit missing behind
    // a geometry/metadata pair the replay gate would treat as current -- the
    // same ordering `parse_parquet` uses and the same #3869 reasoning: written
    // synchronously, before the response, not in a background task, because a
    // background write races the client's very next request.
    cache_data_model(&state, &cache_key, data_model_entities, &parsed.data_model).await;

    // Cache the symbolic stream so the client can fetch it via
    // `GET /api/v1/parse/symbolic/{cache_key}`.
    let symbolic_fill = begin_symbolic_fill(&state, &cache_key);
    cache_symbolic_json(&state.cache, symbolic_fill, &cache_key, &parsed.symbolic).await;

    // Store body and metadata BEFORE responding, not in a background task like
    // the flat route (issue #3889): a background write races the client's very
    // next request, which is the request the cache exists to serve, and this
    // payload is the small one so the write is cheap. Metadata is written
    // LAST -- after the body AND the data model land -- so it can never sit
    // under a key with either one missing behind it: the replay gate reads
    // the metadata presence as "this cache_key is fully replayable" (#3869,
    // #5129). A write failure is logged and the response still goes out: the
    // parse succeeded, only the replay is lost.
    let metadata_json = parsed.metadata_json;
    if let Err(e) = cache_optimized_response(&state, &cache_key, &parsed.body, &metadata_json).await
    {
        tracing::error!(error = %e, cache_key = %cache_key, "Failed to cache optimized Parquet response");
    } else {
        tracing::info!(
            cache_key = %cache_key,
            payload_size = parsed.body.len(),
            "Cached optimized Parquet response"
        );
    }

    optimized_parquet_response(metadata_json, parsed.body, admission.into_resident())
}
