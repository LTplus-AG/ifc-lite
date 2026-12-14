// SPDX-License-Identifier: MPL-2.0
//! Synchronous work owned by the full JSON parse handler.

use super::cancellation::refuse_cancelled;
use crate::admission::AdmissionGuard;
use crate::error::ApiError;
use crate::services::axis::mesh_to_yup_in_place;
use crate::services::OpeningFilterMode;
use crate::types::{with_finishes, CollectedFinishes, ParseResponse, SymbolicParseResponse};
use bytes::Bytes;
use ifc_lite_processing::{
    process, Batching, ProcessingRequest, SymbolicDataWithProvenance, TessellationQuality,
};
use std::sync::Arc;

pub(super) struct FullParseJob {
    pub(super) content: Bytes,
    pub(super) response_key: String,
    pub(super) opening_filter: OpeningFilterMode,
    pub(super) tessellation_quality: TessellationQuality,
    pub(super) layer_slicing: bool,
    pub(super) parse_batch_size: usize,
    pub(super) cancel: Arc<AtomicBool>,
    pub(super) admission: AdmissionGuard,
}

pub(super) struct FullParseOutput {
    pub(super) body: Bytes,
    pub(super) symbolic_data: SymbolicDataWithProvenance,
    pub(super) admission: AdmissionGuard,
}

pub(super) fn run_full_parse(job: FullParseJob) -> Result<FullParseOutput, ApiError> {
    let FullParseJob {
        content,
        response_key,
        opening_filter,
        tessellation_quality,
        layer_slicing,
        parse_batch_size,
        cancel,
        admission,
    } = job;
    // #5984: each mesh's IFC-authored finish, joined by the pass itself.
    let mut finishes = CollectedFinishes::default();
    let request = ProcessingRequest::full_pass()
        .opening_filter(opening_filter)
        .quality(tessellation_quality)
        .layer_slicing(layer_slicing)
        .batching(Batching::new(parse_batch_size, parse_batch_size))
        .cancel(Arc::clone(&cancel));
    let result = process(&content, &with_finishes(request), &mut finishes);
    refuse_cancelled(&cancel)?;

    // Symbols share the mesh frame, and the same token bounds their native walk.
    let symbolic = ifc_lite_geometry::resource::with_cancellation(Arc::clone(&cancel), || {
        ifc_lite_processing::extract_symbolic_data_with_provenance_in_frame(
            &content,
            result.frame,
        )
    })?;
    refuse_cancelled(&cancel)?;
    let mut meshes = finishes.attach(result.meshes);
    drop(content);

    // Emit the SAME Y-up wire frame as the parquet transports (issue #1841).
    for mesh in &mut meshes {
        mesh_to_yup_in_place(mesh);
    }

    // The native mapping the FFI shares (#8341 C4-13b), with this route's
    // additions explicit: Y-up meshes keep their finishes and symbolic provenance.
    let rest = ifc_lite_processing::ProcessingResult { meshes: Vec::new(), ..result };
    let response = SymbolicParseResponse::new(
        ParseResponse::from_result(response_key, rest),
        symbolic,
    )
    .with_meshes(meshes);
    let body = encode_response(&response)?;
    Ok(FullParseOutput {
        body,
        symbolic_data: response.symbolic_data,
        admission,
    })
}

/// Encode a full JSON response only on the blocking pool (#4696).
pub(super) fn encode_response(response: &SymbolicParseResponse) -> Result<Bytes, ApiError> {
    let body = serde_json::to_vec(response)?;
    tracing::info!(cache_key = %response.cache_key, size = body.len(), "JSON parse response encoded");
    Ok(body.into())
}
