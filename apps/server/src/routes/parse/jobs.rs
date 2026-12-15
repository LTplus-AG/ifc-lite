// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What a parse worker runs: every parse of an upload, as a job that writes
//! its results as frames (see `crate::parse_worker`). The route that started
//! the worker reads them back in the same order:
//!
//! - `Json`: the response body, then the symbolic sidecar (JSON).
//! - `Parquet`, `Optimized`: the `X-IFC-Metadata` header, the geometry body,
//!   the data model, then the symbolic sidecar (JSON).
//! - `Metadata`: the response body (JSON).
//! - `Stream`, `StreamWithDataModel`: see `services::streaming`.

use super::cancellation::refuse_cancelled;
use super::ParseQuery;
use crate::error::ApiError;
use crate::parse_worker::{Emit, Job, JobKind, Tag};
use crate::services::axis::mesh_to_yup_in_place;
use crate::types::{
    with_finishes, CollectedFinishes, MetadataResponse, ParseResponse, SymbolicParseResponse,
};
use axum::extract::Query;
use ifc_lite_processing::{process, ProcessingRequest, ProcessingResult, SymbolicDataWithProvenance};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

/// Run `job` on `content`, writing its frames to `emit`.
pub(crate) fn run_job(
    job: &Job,
    content: Vec<u8>,
    emit: &dyn Emit,
    cancel: &Arc<AtomicBool>,
) -> Result<(), ApiError> {
    let query = parse_query(&job.query)?;
    match job.kind {
        JobKind::Json => json(content, &query, job.cache_key.clone(), emit, cancel),
        JobKind::Parquet => {
            super::parquet_jobs::parquet(content, &query, &job.cache_key, emit, cancel)
        }
        JobKind::Optimized => {
            super::parquet_jobs::optimized(content, &query, &job.cache_key, emit, cancel)
        }
        JobKind::Metadata => metadata(content, emit),
        JobKind::Stream | JobKind::StreamWithDataModel => {
            crate::services::streaming::stream_job(job, &query, content, emit, cancel)
        }
    }
}

/// The route's query, parsed from its raw string as the route parsed it.
fn parse_query(raw: &str) -> Result<ParseQuery, ApiError> {
    let uri: axum::http::Uri = format!("/?{raw}")
        .parse()
        .map_err(|e| ApiError::BadRequest(format!("Invalid query string: {e}")))?;
    Query::<ParseQuery>::try_from_uri(&uri)
        .map(|Query(query)| query)
        .map_err(|e| ApiError::BadRequest(e.body_text()))
}

pub(super) fn blob(emit: &dyn Emit, payload: &[u8]) -> Result<(), ApiError> {
    emit.frame(Tag::Blob, payload)
        .map_err(|e| ApiError::Internal(format!("parse worker output: {e}")))
}

/// `POST /api/v1/parse`. Bundles the 3D geometry with the 2D symbolic data
/// (issue #843), in the frame the meshes were baked in (#4706), swapped to the
/// Y-up wire frame every transport shares (issue #1841).
fn json(
    content: Vec<u8>,
    query: &ParseQuery,
    cache_key: String,
    emit: &dyn Emit,
    cancel: &Arc<AtomicBool>,
) -> Result<(), ApiError> {
    // #5984: each mesh's IFC-authored finish, joined by the pass itself.
    let mut finishes = CollectedFinishes::default();
    let request = query.processing_request(ProcessingRequest::full_pass(), cancel)?;
    let result = process(&content, &with_finishes(request), &mut finishes);
    refuse_cancelled(cancel)?;
    let symbolic = symbolic_in_frame(&content, result.frame, cancel)?;
    refuse_cancelled(cancel)?;
    let mut meshes = finishes.attach(result.meshes);
    drop(content);
    for mesh in &mut meshes {
        mesh_to_yup_in_place(mesh);
    }
    // The native mapping the FFI shares (#8341 C4-13b), with this route's
    // additions explicit: the Y-up meshes carrying their finish replace the
    // result's, and the symbolic stream keeps its provenance.
    let rest = ProcessingResult {
        meshes: Vec::new(),
        ..result
    };
    let response =
        SymbolicParseResponse::new(ParseResponse::from_result(cache_key, rest), symbolic)
            .with_meshes(meshes);
    let body = serde_json::to_vec(&response)?;
    tracing::info!(cache_key = %response.cache_key, size = body.len(), "JSON parse response encoded");
    blob(emit, &body)?;
    drop(body);
    blob(emit, &symbolic_json(&response.symbolic_data, &response.cache_key)?)
}

/// The 2D symbol stream in the frame the parse selected (#4706), stopped by
/// `cancel` like the parse (#13611): what stops a job run inline, and a
/// stream's worker still finishing its data model after its client left.
pub(crate) fn symbolic_in_frame(
    content: &[u8],
    frame: ifc_lite_processing::MeshFrame,
    cancel: &Arc<AtomicBool>,
) -> Result<SymbolicDataWithProvenance, ifc_lite_geometry::resource::ProgramStop> {
    ifc_lite_geometry::resource::with_cancellation(Some(Arc::clone(cancel)), || {
        ifc_lite_processing::extract_symbolic_data_with_provenance_in_frame(content, frame)
    })
}

/// The symbolic sidecar for `cache_key`, encoded here in the worker so the
/// route only writes bytes (#4696).
pub(super) fn symbolic_json(
    symbolic: &impl serde::Serialize,
    cache_key: &str,
) -> Result<Vec<u8>, ApiError> {
    let json = serde_json::to_vec(symbolic)?;
    let key = super::cache_keys::symbolic_cache_key(cache_key);
    tracing::debug!(cache_key = %key, size = json.len(), "Symbolic data encoded");
    Ok(json)
}

/// `POST /api/v1/parse/metadata`.
fn metadata(content: Vec<u8>, emit: &dyn Emit) -> Result<(), ApiError> {
    let response: MetadataResponse = super::json::scan_metadata(&content);
    blob(emit, &serde_json::to_vec(&response)?)
}
