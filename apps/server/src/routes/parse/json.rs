// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! JSON / SSE-JSON parse endpoints.

use super::cache_keys::json_response_cache_key;
use super::cache_read::resident_body;
use super::{
    admit_upload, begin_symbolic_fill, cache_symbolic_json, charged_job, parse_in_worker,
    request_cache_key_off_runtime, ParseQuery,
};
use crate::admission::ResidentBytes;
use crate::error::ApiError;
use crate::parse_worker::JobKind;
use crate::routes::cache::DECODE_COPIES;
use crate::services::axis::mesh_to_yup_in_place;
use crate::services::process_streaming;
use crate::types::{MetadataResponse, StreamEvent, SymbolicParseResponse};
use crate::AppState;
use axum::{
    extract::{Multipart, Query, RawQuery, State},
    http::header,
    response::sse::{Event, KeepAlive, Sse},
    response::{IntoResponse, Response},
    Json,
};
use bytes::Bytes;
use futures::stream::StreamExt;
use ifc_lite_core::EntityScanner;
use ifc_lite_processing::discovery::{Discovery, TypeGeometryPlan};
use ifc_lite_processing::element::TypeGeometryMode;
use ifc_lite_processing::scan::ScanClass;
use std::convert::Infallible;
use std::sync::Arc;

/// POST /api/v1/parse - Full synchronous parse.
pub async fn parse_full(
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
    let (cache_key, mut admission_guard) =
        request_cache_key_off_runtime(&data, &query, tessellation_quality, admission_guard).await?;
    // The stored ParseResponse is versioned separately from the client-facing
    // cache_key so the Y-up switch (#1841) retires the old Z-up entries without
    // invalidating the parquet caches. See `json_response_cache_key`.
    let response_cache_key = json_response_cache_key(&cache_key);

    // Check cache first. The entry is the whole model as JSON, so a hit is
    // decoded and re-encoded on the blocking pool (#4696). The admission guard
    // rides that task, as it does the miss path's below. A stored response
    // that does not decode is a miss (#7676, SERVER-12): it used to answer
    // 500 on every request for the file, when the parse below rewrites it.
    //
    // The hit is charged the stored response's size, as `GET /cache/{key}` is
    // (SERVER-24): not the upload's, which says nothing about the decode of a
    // response several times its size. A miss goes back to the upload's
    // charge for the parse.
    let mut upload_charge = None;
    let cached = match state.cache.lookup(&response_cache_key).await? {
        Some(entry) => {
            let stored = entry.size().saturating_mul(DECODE_COPIES);
            upload_charge = Some(admission_guard.grow_to(stored).await?);
            state.cache.read_entry(&response_cache_key, &entry).await.map(|bytes| (bytes, entry))
        }
        None => None,
    };
    if let Some((cached, cached_entry)) = cached {
        tracing::info!(cache_key = %cache_key, "Cache HIT");
        let (decoded, admission) = tokio::task::spawn_blocking(move || {
            let decoded = serde_json::from_slice::<SymbolicParseResponse>(&cached).map(|mut cached| {
                cached.mark_from_cache();
                encode_response(&cached)
            });
            (decoded, admission_guard)
        })
        .await?;
        admission_guard = admission;
        match decoded {
            Ok(body) => return Ok(json_body(body?, admission_guard.into_resident())),
            Err(e) => {
                let why = format!("not a ParseResponse: {e}");
                state.cache.evict_entry(&response_cache_key, &cached_entry, why).await;
            }
        }
    }

    if let Some(upload_charge) = upload_charge {
        admission_guard.shrink_to(upload_charge);
    }
    tracing::info!(cache_key = %cache_key, size = data.len(), "Cache MISS - processing");

    // The geometry, the 2D symbolic data (issue #843) and the whole-model
    // encode, all in the worker.
    let ([body, symbolic], admission) =
        parse_in_worker(&state, JobKind::Json, raw_query, &cache_key, data, admission_guard).await?;

    // Cache result (background). Also mirror the symbolic stream into the
    // dedicated `{cache_key}-symbolic-v11` entry so it's reachable through
    // `GET /api/v1/parse/symbolic/{cache_key}` regardless of which endpoint
    // first processed the file (issue #900).
    // The write shares the body's bytes, so it holds their reservation too.
    let resident = admission.into_resident();
    let cache = state.cache.clone();
    let cached_body = body.clone();
    let symbolic_fill = begin_symbolic_fill(&state, &cache_key);
    let held = resident.clone();
    tokio::spawn(async move {
        cache_symbolic_json(&cache, symbolic_fill, &cache_key, &symbolic).await;
        if let Err(e) = cache.set_bytes(&response_cache_key, &cached_body).await {
            tracing::error!(error = %e, "Failed to cache result");
        }
        drop((cached_body, held));
    });

    Ok(json_body(body, resident))
}

/// Encode a `POST /api/v1/parse` body. It is the whole model, so call this
/// only on the blocking pool (#4696). The bytes are the ones `Json` would
/// write and `DiskCache::set` would store.
fn encode_response(response: &SymbolicParseResponse) -> Result<Bytes, ApiError> {
    let body = serde_json::to_vec(response)?;
    tracing::info!(cache_key = %response.cache_key, size = body.len(), "JSON parse response encoded");
    Ok(body.into())
}

/// An already-encoded JSON body, with the content type `Json` sets, keeping
/// the request's bytes charged until it is sent (#7676, SERVER-7).
fn json_body(body: Bytes, resident: ResidentBytes) -> Response {
    // The length is known, and `resident_body` is a stream with no size hint:
    // without it the response goes out chunked (as `Json` never did).
    let length = body.len();
    (
        [(header::CONTENT_TYPE, "application/json"), (header::CONTENT_LENGTH, &length.to_string())],
        resident_body(body, resident),
    )
        .into_response()
}

/// POST /api/v1/parse/stream - Streaming SSE parse.
pub async fn parse_stream(
    State(state): State<AppState>,
    Query(query): Query<ParseQuery>,
    RawQuery(raw_query): RawQuery,
    connection: crate::write_timeout::Connection,
    mut multipart: Multipart,
) -> Result<Response, ApiError> {
    query.resolved_tessellation_quality()?;

    // Admission (bounded concurrency + byte budget) before the upload is
    // buffered; see `admit_upload`. Held until both the worker and the
    // response stream are done.
    let (mut admission_guard, data) = admit_upload(&state, &mut multipart).await?;
    let (job, limit) = charged_job(
        &state,
        &mut admission_guard,
        JobKind::Stream,
        raw_query,
        "",
        data.len() as u64,
    )
    .await?;

    let stream = process_streaming(
        &state.config.parse_worker,
        job,
        data,
        limit,
        state.config.stream_silence(),
        Some(Arc::new(admission_guard)),
        None,
    )
    .on_connection(connection)
    .map(|mut event: StreamEvent| {
            // Same Y-up wire frame as every other transport (issue #1841) —
            // `process_streaming` yields raw IFC Z-up meshes, and the parquet
            // stream route applies the swap inside its serializer, so the JSON
            // stream has to apply it here rather than in the shared producer.
            if let StreamEvent::Batch { meshes, .. } = &mut event {
                for mesh in meshes.iter_mut() {
                    mesh_to_yup_in_place(mesh);
                }
            }
            let json = serde_json::to_string(&event).unwrap_or_else(|e| {
                serde_json::to_string(&StreamEvent::Error {
                    message: e.to_string(),
                    code: None,
                })
                .unwrap()
            });
            Ok::<_, Infallible>(Event::default().data(json))
        });

    Ok(Sse::new(stream)
        .keep_alive(KeepAlive::default())
        .into_response())
}

/// POST /api/v1/parse/metadata - Quick metadata only (no geometry).
pub async fn parse_metadata(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> Result<Json<MetadataResponse>, ApiError> {
    // Admission (bounded concurrency + byte budget) before the upload is
    // buffered; see `admit_upload`.
    let (admission_guard, data) = admit_upload(&state, &mut multipart).await?;

    // The scan decodes type records, so it runs in a worker like every parse.
    let ([body], _admission) =
        parse_in_worker(&state, JobKind::Metadata, None, "", data, admission_guard).await?;
    Ok(Json(serde_json::from_slice(&body)?))
}

/// The metadata response for `content`: a scan, no geometry. Runs in a worker
/// (`jobs.rs`).
pub(super) fn scan_metadata(content: &[u8]) -> MetadataResponse {
    let mut scanner = EntityScanner::new(content);
    let (entity_count, geometry_count) = scheduled_geometry_jobs(content, &mut scanner);

    // The walk above ends on `None`, which does not only mean "the file
    // ended": the scanner skips a record whose instance name does not fit
    // `u32` (#3395) and stops the whole scan at a record with no
    // terminator (#3695). Either way `entity_count` is computed over less
    // than the file declares, and a 200 carrying it reads exactly like a
    // complete answer. Report to the server's sink like every other
    // whole-file walk, AND carry both onto the response — a client cannot
    // read the server log (#3791).
    let oversized_id_count = scanner.skipped_oversized_ids();
    let malformed_record_found = scanner.malformed_record_start().is_some();
    ifc_lite_core::report_scan_diagnostics(oversized_id_count, malformed_record_found);

    MetadataResponse {
        entity_count,
        geometry_count,
        schema_version: ifc_lite_processing::detect_schema_version(content).to_string(),
        file_size: content.len(),
        oversized_id_count,
        malformed_record_found,
    }
}

/// Walk `scanner` once and return `(entity_count, geometry_count)`, where
/// `geometry_count` is the number of geometry jobs the native pass schedules
/// for a default request: the same [`Discovery`] predicate and the same
/// [`TypeGeometryPlan`] (`SuppressInstanced`) the processor's scan uses, so it
/// equals `ProcessingResult.metadata.geometry_entity_count` (#8341 C4-13c).
///
/// That counts `IfcBuildingStorey`, `IfcFacility` and `IfcFacilityPart` (and
/// subtypes) only when they carry a Representation (#1910), and one job per type-only `IfcRepresentationMap` (#957), never a map
/// an occurrence or `IfcMappedItem` already draws. `IfcOpeningElement` stays a
/// job: the default opening filter skips nothing, and this route takes no
/// `opening_filter`.
fn scheduled_geometry_jobs(content: &[u8], scanner: &mut EntityScanner<'_>) -> (usize, usize) {
    let mut discovery = Discovery::new(false);
    let (mut entity_count, mut product_jobs) = (0usize, 0usize);
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        entity_count += 1;
        let class = ScanClass::classify(type_name);
        if discovery.observe(content, class, id, type_name, start, end).is_some() {
            product_jobs += 1;
        }
    }
    let mut types = TypeGeometryPlan::from_scan(discovery.types, Default::default(), TypeGeometryMode::SuppressInstanced);
    // The native scan drops type records the full decoder rejects (F2), so must
    // this count, and it reads them with strict reals (#7678) like the scan.
    types.retain_decodable_body_products(&mut ifc_lite_core::EntityDecoder::new(content).with_strict_reals());
    let type_jobs: usize = types.products.iter().map(|(_, _, _, _, maps)| maps.len()).sum();
    (entity_count, product_jobs + type_jobs)
}
