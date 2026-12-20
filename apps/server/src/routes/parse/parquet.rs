// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Binary Parquet parse endpoints.

use super::cache_keys::{
    data_model_cache_key, has_current_data_model, has_cached_symbolic, parquet_geometry_key,
    parquet_metadata_key, stored_size,
};
use super::cache_read::{resident_body, Replay};
use super::replay_header::mark_header_from_cache;
use super::{
    admit_upload, begin_symbolic_fill, cache_symbolic_json, parse_in_worker,
    request_cache_key_off_runtime, ParseQuery,
};
use crate::admission::AdmissionGuard;
use crate::error::ApiError;
use crate::parse_worker::JobKind;
use crate::services::cache::DiskCache;
use crate::services::ParquetLayout;
use crate::types::{ModelMetadata, ProcessingStats};
use crate::AppState;
use axum::{
    extract::{Multipart, Query, RawQuery, State},
    http::{header, StatusCode},
    response::Response,
};
use ifc_lite_processing::MeshCoordinateSpace;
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
    RawQuery(raw_query): RawQuery,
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

    let (outputs, admission) =
        parse_in_worker(&state, JobKind::Parquet, raw_query, &cache_key, data, admission_guard).await?;
    let parsed = ParquetOutputs::from_outputs(outputs)?;

    // Cache data model IMMEDIATELY (not in background) so it's ready when client polls
    let data_model_cache_key = data_model_cache_key(&cache_key, query.data_model_entities);
    if let Err(e) = state
        .cache
        .set_bytes(&data_model_cache_key, &parsed.data_model)
        .await
    {
        tracing::error!(error = %e, "Failed to cache data model");
    } else {
        tracing::info!(
            cache_key = %data_model_cache_key,
            size = parsed.data_model.len(),
            "Data model cached (ready for client)"
        );
    }

    // Cache the symbolic stream immediately so it's ready when the client
    // fetches `GET /api/v1/parse/symbolic/{cache_key}` (issue #900).
    let symbolic_fill = begin_symbolic_fill(&state, &cache_key);
    cache_symbolic_json(&state.cache, symbolic_fill, &cache_key, &parsed.symbolic).await;

    let metadata_json = parsed.metadata_json;
    // The write shares the body's bytes, so it holds their reservation too.
    let resident = admission.into_resident();
    spawn_parquet_cache_fill(
        state.cache.clone(),
        cache_key,
        query.parquet_layout,
        parsed.body.clone(),
        metadata_json.clone(),
        resident.clone(),
    );

    // Build response with binary body and metadata header
    let response = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/x-parquet-geometry")
        .header("X-IFC-Metadata", metadata_json)
        .header(header::CONTENT_LENGTH, parsed.body.len())
        .body(resident_body(parsed.body, resident))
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

/// What a `Parquet` or `Optimized` worker job answers (see `jobs.rs`).
pub(super) struct ParquetOutputs {
    /// The `X-IFC-Metadata` header.
    pub metadata_json: String,
    pub body: bytes::Bytes,
    pub data_model: bytes::Bytes,
    /// The symbolic sidecar, as JSON.
    pub symbolic: bytes::Bytes,
}

impl ParquetOutputs {
    pub(super) fn from_outputs(outputs: [bytes::Bytes; 4]) -> Result<Self, ApiError> {
        let [metadata_json, body, data_model, symbolic] = outputs;
        Ok(Self {
            metadata_json: String::from_utf8(metadata_json.to_vec()).map_err(|e| {
                ApiError::Internal(format!("parse worker sent a non-UTF-8 header: {e}"))
            })?,
            body,
            data_model,
            symbolic,
        })
    }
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
    resident: crate::admission::ResidentBytes,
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
        drop((combined_parquet, resident));
    });
}
