// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Binary Parquet parse endpoints.

use super::cache_keys::{
    data_model_cache_key, has_current_data_model, has_cached_symbolic, parquet_geometry_key,
    parquet_metadata_key, stored_size,
};
use super::cache_read::{resident_body, Replay};
use super::cancellation::{refuse_cancelled, CancelBlockingParseOnDrop};
use super::replay_header::mark_header_from_cache;
use super::{
    admit_upload, begin_symbolic_fill, cache_symbolic_data_off_runtime, request_cache_key_off_runtime, ParseQuery,
};
use crate::admission::AdmissionGuard;
use crate::error::ApiError;
use crate::services::baked_basis_zup;
use crate::services::cache::DiskCache;
use crate::services::parquet::serialize_combined_for_layout;
use crate::services::{
    extract_data_model_with, serialize_data_model_to_parquet, DataModelExtraction, DataModelOptions,
    ParquetLayout,
};
use crate::types::{with_finishes, CollectedFinishes, ModelMetadata, ProcessingStats};
use crate::AppState;
use axum::{
    extract::{Multipart, Query, State},
    http::{header, StatusCode},
    response::Response,
};
use ifc_lite_processing::{
    extract_symbolic_data_with_provenance_in_frame, process, Batching, MeshCoordinateSpace,
    ProcessingRequest, ProcessingResult, SymbolicDataWithProvenance, TessellationQuality,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// Response header containing metadata for Parquet response.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParquetMetadataHeader {
    pub cache_key: String,
    pub metadata: ModelMetadata,
    pub stats: ProcessingStats,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mesh_coordinate_space: Option<MeshCoordinateSpace>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site_transform: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub building_transform: Option<Vec<f64>>,
    /// Data model statistics (if included).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_model_stats: Option<DataModelStats>,
}

/// Data model extraction statistics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DataModelStats {
    pub entity_count: usize,
    pub property_set_count: usize,
    pub relationship_count: usize,
    pub spatial_node_count: usize,
}

/// POST /api/v1/parse/parquet - Full parse with Parquet-encoded geometry.
///
/// Returns binary Parquet data with ~15x smaller payload than JSON.
/// Response format:
/// - Content-Type: application/x-parquet-geometry
/// - X-IFC-Metadata: JSON-encoded ParquetMetadataHeader
/// - Body: Binary Parquet data (mesh_parquet + vertex_parquet + index_parquet)
pub async fn parse_parquet(
    State(state): State<AppState>,
    Query(query): Query<ParseQuery>,
    mut multipart: Multipart,
) -> Result<Response, ApiError> {
    // Extract file from multipart
    // Admission (bounded concurrency + byte budget) before the upload is
    // buffered; see `admit_upload`. Held for the
    // request's whole lifetime so a disconnected-but-still-running job keeps
    // its memory slot.
    let (admission_guard, data) = admit_upload(&state, &mut multipart).await?;

    // Generate cache key (include opening filter so different modes get different cache entries)
    let tessellation_quality = query.resolved_tessellation_quality()?;
    let (cache_key, admission_guard) =
        request_cache_key_off_runtime(&data, &query, tessellation_quality, admission_guard).await?;

    // Check cache first (before any processing)
    let admission_guard =
        match try_cached_parquet_response(&state, &cache_key, &query, admission_guard).await? {
            Replay::Hit(response) => return Ok(response),
            Replay::Miss(admission_guard) => admission_guard,
        };

    tracing::info!(
        cache_key = %cache_key,
        size = data.len(),
        "Parquet cache MISS - processing file"
    );

    let serialize_start = tokio::time::Instant::now();
    let mut cancel_on_drop = CancelBlockingParseOnDrop::new();
    let parsed = run_parquet_parse_blocking(
        data,
        &query,
        tessellation_quality,
        cancel_on_drop.token(),
        admission_guard,
    )
    .await?;
    cancel_on_drop.disarm();
    let serialize_time = serialize_start.elapsed();
    tracing::info!(
        meshes = parsed.mesh_count,
        geometry_parquet_size = parsed.combined_parquet.len(),
        data_model_parquet_size = parsed.data_model_parquet.len(),
        total_serialize_time_ms = serialize_time.as_millis(),
        "Geometry and data model serialization complete (parallel)"
    );

    // Cache data model IMMEDIATELY (not in background) so it's ready when client polls
    let data_model_cache_key = data_model_cache_key(&cache_key, query.data_model_entities);
    if let Err(e) = state
        .cache
        .set_bytes(&data_model_cache_key, &parsed.data_model_parquet)
        .await
    {
        tracing::error!(error = %e, "Failed to cache data model");
    } else {
        tracing::info!(
            cache_key = %data_model_cache_key,
            size = parsed.data_model_parquet.len(),
            "Data model cached (ready for client)"
        );
    }

    // Cache the symbolic stream immediately so it's ready when the client
    // fetches `GET /api/v1/parse/symbolic/{cache_key}` (issue #900).
    let symbolic_fill = begin_symbolic_fill(&state, &cache_key);
    cache_symbolic_data_off_runtime(
        state.cache.clone(),
        symbolic_fill,
        cache_key.clone(),
        parsed.symbolic_data,
    )
    .await;

    let metadata_header = ParquetMetadataHeader {
        cache_key: cache_key.clone(),
        metadata: parsed.geometry_result.metadata,
        stats: parsed.geometry_result.stats,
        mesh_coordinate_space: Some(parsed.geometry_result.mesh_coordinate_space),
        site_transform: parsed.geometry_result.site_transform,
        building_transform: parsed.geometry_result.building_transform,
        data_model_stats: Some(parsed.data_model_stats),
    };
    let metadata_json = serde_json::to_string(&metadata_header)?;

    spawn_parquet_cache_fill(
        state.cache.clone(),
        cache_key,
        query.parquet_layout,
        parsed.combined_parquet.clone(),
        metadata_json.clone(),
    );

    // Build response with binary body and metadata header
    let response = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/x-parquet-geometry")
        .header("X-IFC-Metadata", metadata_json)
        .header(header::CONTENT_LENGTH, parsed.combined_parquet.len())
        .body(resident_body(parsed.combined_parquet, parsed.admission.into_resident()))
        .map_err(|e| ApiError::Internal(e.to_string()))?;

    Ok(response)
}

async fn try_cached_parquet_response(
    state: &AppState,
    cache_key: &str,
    query: &ParseQuery,
    mut admission_guard: AdmissionGuard,
) -> Result<Replay, ApiError> {
    let parquet_cache_key = parquet_geometry_key(cache_key, query.parquet_layout);
    let metadata_cache_key = parquet_metadata_key(cache_key);

    // The cached-geometry short-circuit skips the parse, and the parse is what
    // writes the data model. A geometry entry that outlived a data-model
    // version bump must fall through so both get rewritten (issue #3869).
    // The same rule applies to symbolic schema freshness (#4459). An entry
    // that is unusable (a damaged blob, a header that is not UTF-8) is a miss
    // too, so the parse rewrites it (#7676, SERVER-12): it used to answer 500
    // for this file on every request.
    //
    // A hit is charged the two entries' stored size, as `GET /cache/geometry`
    // is, not the upload's (SERVER-24); a miss goes back to the upload's
    // charge for the parse.
    let mut upload_charge = None;
    let hit = if has_current_data_model(&state.cache, cache_key, query.data_model_entities).await?
        && has_cached_symbolic(&state.cache, cache_key).await?
    {
        let parquet = stored_size(&state.cache, &parquet_cache_key).await?;
        let metadata = stored_size(&state.cache, &metadata_cache_key).await?;
        if parquet == 0 || metadata == 0 {
            None
        } else {
            upload_charge = Some(admission_guard.grow_to(parquet + metadata).await?);
            match state.cache.read_usable_utf8(&metadata_cache_key).await? {
                Some(metadata) => state
                    .cache
                    .read_usable(&parquet_cache_key)
                    .await?
                    .map(|parquet| (parquet, metadata)),
                None => None,
            }
        }
    } else {
        None
    };
    if let Some((cached_parquet, cached_metadata_json)) = hit {
        tracing::info!(
            cache_key = %cache_key,
            parquet_size = cached_parquet.len(),
            "Parquet cache HIT - returning cached response"
        );

        // Build response from cached data. The stored header is the one the
        // live parse wrote, `from_cache: false` included (#5542). The body
        // keeps the request's bytes charged until it is sent (#7676).
        let response = Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/x-parquet-geometry")
            .header("X-IFC-Metadata", mark_header_from_cache(cached_metadata_json))
            .header(header::CONTENT_LENGTH, cached_parquet.len())
            .body(resident_body(cached_parquet, admission_guard.into_resident()))
            .map_err(|e| ApiError::Internal(e.to_string()))?;

        return Ok(Replay::Hit(response));
    }
    if let Some(upload_charge) = upload_charge {
        admission_guard.shrink_to(upload_charge);
    }
    Ok(Replay::Miss(admission_guard))
}

struct ParquetParseOutput {
    geometry_result: ProcessingResult,
    mesh_count: usize,
    combined_parquet: bytes::Bytes,
    data_model_stats: DataModelStats,
    data_model_parquet: Vec<u8>,
    symbolic_data: SymbolicDataWithProvenance,
    admission: AdmissionGuard,
}

async fn run_parquet_parse_blocking(
    content: bytes::Bytes,
    query: &ParseQuery,
    tessellation_quality: TessellationQuality,
    cancel: Arc<std::sync::atomic::AtomicBool>,
    admission_guard: AdmissionGuard,
) -> Result<ParquetParseOutput, ApiError> {
    // Process geometry and data model extraction + serialization ALL in parallel.
    // rayon::join works correctly here because rayon has its own thread pool
    // that's independent of tokio's blocking thread pool.
    let opening_filter = query.opening_filter;
    let data_model_entities = query.data_model_entities;
    let layer_slicing = query.layer_slicing;
    let layout = query.parquet_layout;
    // Guard rides the blocking task (see parse_full): a cancelled handler
    // future must not release the admission slot while the work runs on.
    tokio::task::spawn_blocking(move || -> Result<ParquetParseOutput, ApiError> {
        let parse_batch_size = rayon::current_num_threads().max(1);
        // First: extract geometry and the data model in parallel.
        // #5984: the pass joins each mesh's finish itself (`with_finishes`).
        let mut finishes = CollectedFinishes::default();
        let (mut geometry_result, DataModelExtraction { model: data_model, total_entities, .. }) =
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
        let meshes = finishes.attach(std::mem::take(&mut geometry_result.meshes));

        // Capture stats before moving data_model. They describe the MODEL
        // (#6034), so the header both variants share carries `total_entities`,
        // not the served variant's row count (#9582).
        let data_model_stats = DataModelStats {
            entity_count: total_entities,
            property_set_count: data_model.property_sets.len(),
            relationship_count: data_model.relationships.len(),
            spatial_node_count: data_model.spatial_hierarchy.nodes.len(),
        };

        // Second: the 2D symbol stream (IfcAnnotation + IfcGrid, endpoint
        // parity, issue #900) alongside serializing BOTH geometry and data
        // model, so the data model is ready by the time the client needs it.
        //
        // Symbolic extraction used to run in the join ABOVE, beside the
        // parse. It cannot: it needs the frame the parse selected, or a
        // site-local model's symbols keep the site translation and rotation
        // its meshes dropped (#4706). Moved down beside the serialization
        // instead of made sequential, so it still overlaps other work.
        let (symbolic_data, (geo_parquet, dm_parquet)) = rayon::join(
            || {
                ifc_lite_geometry::resource::with_cancellation(Arc::clone(&cancel), || {
                    extract_symbolic_data_with_provenance_in_frame(&content, geometry_result.frame)
                })
            },
            || {
                rayon::join(
                    || {
                        // The frame `geometry_result`'s vertices were baked in
                        // (#4118). Without it a site-rotated model's repeated
                        // shapes fail the residual check and silently keep
                        // their per-occurrence geometry.
                        let basis = baked_basis_zup(
                            Some(geometry_result.mesh_coordinate_space),
                            geometry_result.site_transform.as_deref(),
                            geometry_result.metadata.coordinate_info.origin_shift,
                        );
                        serialize_combined_for_layout(&meshes, layout, Some(&basis))
                    },
                    || serialize_data_model_to_parquet(&data_model),
                )
            },
        );

        refuse_cancelled(&cancel)?;
        let symbolic_data = symbolic_data?;
        let combined_parquet = geo_parquet?;
        let data_model_parquet = dm_parquet?;
        Ok(ParquetParseOutput {
            geometry_result,
            mesh_count: meshes.len(),
            combined_parquet,
            data_model_stats,
            data_model_parquet,
            symbolic_data,
            admission: admission_guard,
        })
    })
    .await?
}

/// Cache the serialized geometry and metadata in the background so the
/// response is not blocked on large writes. Deliberately NOT the optimized
/// route's synchronous write (#3889). `Bytes` makes the cache task's copy
/// an O(1) refcount bump instead of duplicating the whole payload.
fn spawn_parquet_cache_fill(
    cache: Arc<DiskCache>,
    cache_key: String,
    layout: ParquetLayout,
    combined_parquet: bytes::Bytes,
    metadata_json: String,
) {
    let parquet_cache_key = parquet_geometry_key(&cache_key, layout);
    let metadata_cache_key = parquet_metadata_key(&cache_key);
    tokio::spawn(async move {
        if let Err(e) = cache
            .set_bytes(&parquet_cache_key, &combined_parquet)
            .await
        {
            tracing::error!(error = %e, "Failed to cache Parquet bytes");
        }
        if let Err(e) = cache
            .set_bytes(&metadata_cache_key, metadata_json.as_bytes())
            .await
        {
            tracing::error!(error = %e, "Failed to cache metadata");
        }
        tracing::info!(
            cache_key = %cache_key,
            parquet_size = combined_parquet.len(),
            "Cached Parquet response"
        );
    });
}
