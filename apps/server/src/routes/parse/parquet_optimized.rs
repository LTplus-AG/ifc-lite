// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `POST /api/v1/parse/parquet/optimized`: the ara3d BOS-optimized Parquet
//! parse endpoint, split out of `parquet.rs` when it gained a cache of its own
//! (issue #3889) so neither module crosses the 400-line ratchet. The cache
//! replay itself (metadata header, read-through-cache, response builder) now
//! lives in `parquet_optimized_replay.rs` (issue #5128) for the same reason.

use super::parquet::DataModelStats;
use super::cancellation::{refuse_cancelled, CancelBlockingParseOnDrop};
use super::parquet_optimized_replay::{
    cache_data_model, cache_optimized_response, optimized_parquet_response,
    replay_optimized_by_client_hash, try_cached_optimized_parquet, OptimizedParquetMetadataHeader,
};
use super::{
    admit_upload, begin_symbolic_fill, cache_symbolic_data_off_runtime, request_cache_key_off_runtime, ParseQuery,
};
use crate::admission::AdmissionGuard;
use crate::error::ApiError;
use crate::services::{
    baked_basis_zup, extract_data_model_with, serialize_data_model_to_parquet,
    serialize_to_parquet_optimized_with_stats, DataModelExtraction, DataModelOptions, OptimizedStats,
    VERTEX_MULTIPLIER,
};
use crate::types::{with_finishes, CollectedFinishes};
use crate::AppState;
use axum::{
    extract::{Multipart, Query, State},
    response::Response,
};
use ifc_lite_processing::{
    extract_symbolic_data_with_provenance_in_frame, process, Batching, ProcessingRequest,
    ProcessingResult, SymbolicDataWithProvenance, TessellationQuality,
};
use std::sync::Arc;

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

    let mut cancel_on_drop = CancelBlockingParseOnDrop::new();
    let parsed = run_optimized_parse_blocking(
        &cache_key,
        data,
        &query,
        tessellation_quality,
        cancel_on_drop.token(),
        admission_guard,
    )
    .await?;
    cancel_on_drop.disarm();

    // Cache the data model FIRST (#5129), so it can never sit missing behind
    // a geometry/metadata pair the replay gate would treat as current -- the
    // same ordering `parse_parquet` uses and the same #3869 reasoning: written
    // synchronously, before the response, not in a background task, because a
    // background write races the client's very next request.
    cache_data_model(&state, &cache_key, data_model_entities, &parsed.dm_parquet).await;

    // Cache the symbolic stream so the client can fetch it via
    // `GET /api/v1/parse/symbolic/{cache_key}`.
    let symbolic_fill = begin_symbolic_fill(&state, &cache_key);
    cache_symbolic_data_off_runtime(
        state.cache.clone(),
        symbolic_fill,
        cache_key.clone(),
        parsed.symbolic_data,
    )
    .await;

    // Create metadata header
    let metadata_header = OptimizedParquetMetadataHeader {
        cache_key: cache_key.clone(),
        metadata: parsed.result.metadata,
        stats: parsed.result.stats,
        mesh_coordinate_space: Some(parsed.result.mesh_coordinate_space),
        site_transform: parsed.result.site_transform,
        building_transform: parsed.result.building_transform,
        optimization_stats: parsed.opt_stats,
        vertex_multiplier: VERTEX_MULTIPLIER,
        data_model_stats: Some(parsed.dm_stats),
    };

    let metadata_json = serde_json::to_string(&metadata_header)?;

    // Store body and metadata BEFORE responding, not in a background task like
    // the flat route (issue #3889): a background write races the client's very
    // next request, which is the request the cache exists to serve, and this
    // payload is the small one so the write is cheap. Metadata is written
    // LAST -- after the body AND the data model land -- so it can never sit
    // under a key with either one missing behind it: the replay gate reads
    // the metadata presence as "this cache_key is fully replayable" (#3869,
    // #5129). A write failure is logged and the response still goes out: the
    // parse succeeded, only the replay is lost.
    if let Err(e) =
        cache_optimized_response(&state, &cache_key, &parsed.parquet_data, &metadata_json).await
    {
        tracing::error!(error = %e, cache_key = %cache_key, "Failed to cache optimized Parquet response");
    } else {
        tracing::info!(
            cache_key = %cache_key,
            payload_size = parsed.parquet_data.len(),
            "Cached optimized Parquet response"
        );
    }

    optimized_parquet_response(
        metadata_json,
        parsed.parquet_data,
        parsed.admission.into_resident(),
    )
}

struct OptimizedParseOutput {
    result: ProcessingResult,
    dm_stats: DataModelStats,
    symbolic_data: SymbolicDataWithProvenance,
    parquet_data: bytes::Bytes,
    dm_parquet: Vec<u8>,
    opt_stats: OptimizedStats,
    admission: AdmissionGuard,
}

async fn run_optimized_parse_blocking(
    cache_key: &str,
    content: bytes::Bytes,
    query: &ParseQuery,
    tessellation_quality: TessellationQuality,
    cancel: Arc<std::sync::atomic::AtomicBool>,
    admission_guard: AdmissionGuard,
) -> Result<OptimizedParseOutput, ApiError> {
    let opening_filter = query.opening_filter;
    let data_model_entities = query.data_model_entities;
    let layer_slicing = query.layer_slicing;
    let cache_key_for_log = cache_key.to_string();

    // The geometry parse, the data model extraction (#5129: this route now
    // produces one the way the flat route does), the 2D symbol stream
    // (IfcAnnotation + IfcGrid, endpoint parity, issue #900) and both
    // serializations all run in this one blocking task, so none of it
    // occupies an async worker. Guard rides the blocking task (see
    // parse_full).
    tokio::task::spawn_blocking(move || -> Result<OptimizedParseOutput, ApiError> {
        let parse_batch_size = rayon::current_num_threads().max(1);
        // First: geometry and the data model in parallel, mirroring
        // `parse_parquet` -- independent extractions over the same bytes,
        // each on its own rayon thread.
        // #5984: the pass joins each mesh's finish itself (`with_finishes`).
        let mut finishes = CollectedFinishes::default();
        let (mut result, DataModelExtraction { model: data_model, total_entities, .. }) =
            rayon::join(
                || {
                    process(
                        &content,
                        &with_finishes(
                            ProcessingRequest::full_pass()
                                .opening_filter(opening_filter)
                                .quality(tessellation_quality)
                                .layer_slicing(layer_slicing)
                                .batching(Batching::new(parse_batch_size, parse_batch_size))
                                .cancel(Arc::clone(&cancel)),
                        ),
                        &mut finishes,
                    )
                },
                || {
                    extract_data_model_with(
                        &content,
                        DataModelOptions::for_entities(data_model_entities),
                    )
                },
            );
        refuse_cancelled(&cancel)?;
        let meshes = finishes.attach(std::mem::take(&mut result.meshes));
        // The stats describe the MODEL (#6034), so the header both
        // variants share carries `total_entities`, not the served
        // variant's row count (#9582).
        let dm_stats = DataModelStats {
            entity_count: total_entities,
            property_set_count: data_model.property_sets.len(),
            relationship_count: data_model.relationships.len(),
            spatial_node_count: data_model.spatial_hierarchy.nodes.len(),
        };
        // Don't include normals by default - client can compute them.
        // The frame `result`'s vertices were baked in (#4118): the
        // collator's emitted `rel` is consumed directly by this route, so
        // without it a site-rotated model's repeated shapes fail the
        // residual check and fall back to content-hash dedup.
        let basis = baked_basis_zup(
            Some(result.mesh_coordinate_space),
            result.site_transform.as_deref(),
            result.metadata.coordinate_info.origin_shift,
        );
        // The symbol stream used to run in a `rayon::join` BESIDE the
        // parse. It cannot: it needs the frame the parse selected, or a
        // site-local model's symbols keep the site translation and
        // rotation its meshes dropped (#4706). Joined with both
        // serializations instead, so it still overlaps other work. The
        // upload therefore stays resident until the join ends rather than
        // being freed before the serialization; admission reserves the
        // upload size for the request's whole lifetime either way.
        let (symbolic_data, (serialized, dm_parquet)) = rayon::join(
            || {
                ifc_lite_geometry::resource::with_cancellation(Arc::clone(&cancel), || {
                    extract_symbolic_data_with_provenance_in_frame(&content, result.frame)
                })
            },
            || {
                rayon::join(
                    || serialize_to_parquet_optimized_with_stats(&meshes, false, Some(&basis)),
                    || serialize_data_model_to_parquet(&data_model),
                )
            },
        );
        refuse_cancelled(&cancel)?;
        drop(content);
        let (parquet_data, opt_stats) = serialized?;
        let dm_parquet = dm_parquet?;
        // Nothing after this reads the meshes; free them here rather than
        // hold the model across the cache writes below.
        drop(meshes);
        tracing::info!(
            cache_key = %cache_key_for_log,
            input_meshes = opt_stats.input_meshes,
            unique_meshes = opt_stats.unique_meshes,
            unique_materials = opt_stats.unique_materials,
            mesh_reuse_ratio = opt_stats.mesh_reuse_ratio,
            payload_size = parquet_data.len(),
            "Optimized Parquet serialization complete"
        );
        Ok(OptimizedParseOutput {
            result,
            dm_stats,
            symbolic_data: symbolic_data?,
            parquet_data,
            dm_parquet,
            opt_stats,
            admission: admission_guard,
        })
    })
    .await?
}
