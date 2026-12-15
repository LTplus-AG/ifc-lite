// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The two full Parquet parses, as worker jobs (see `jobs.rs` for the frame
//! order): geometry and data model extracted in parallel, then the symbol
//! stream beside both serializations.

use super::jobs::{blob, symbolic_json};
use super::parquet::{DataModelStats, ParquetMetadataHeader};
use super::parquet_optimized_replay::OptimizedParquetMetadataHeader;
use super::ParseQuery;
use crate::error::ApiError;
use crate::parse_worker::Emit;
use crate::services::parquet::serialize_combined_for_layout;
use crate::services::{
    baked_basis_zup, extract_data_model_with, serialize_data_model_to_parquet,
    serialize_to_parquet_optimized_with_stats, DataModelExtraction, DataModelOptions,
    VERTEX_MULTIPLIER,
};
use crate::types::{with_finishes, CollectedFinishes, MeshData};
use ifc_lite_processing::data_model::DataModel;
use super::cancellation::refuse_cancelled;
use super::jobs::symbolic_in_frame;
use ifc_lite_processing::{process, ProcessingRequest, ProcessingResult};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

/// Geometry and data model, extracted in parallel. rayon's pool is the
/// worker's own, independent of the thread this runs on.
fn extract(
    content: &[u8],
    query: &ParseQuery,
    cancel: &Arc<AtomicBool>,
) -> Result<(ProcessingResult, Vec<MeshData>, DataModel, DataModelStats), ApiError> {
    // #5984: the pass joins each mesh's finish itself (`with_finishes`).
    let mut finishes = CollectedFinishes::default();
    let request = query.processing_request(ProcessingRequest::full_pass(), cancel)?;
    let (
        mut result,
        DataModelExtraction {
            model,
            total_entities,
            ..
        },
    ) = rayon::join(
        || process(content, &with_finishes(request), &mut finishes),
        || {
            extract_data_model_with(
                content,
                DataModelOptions::for_entities(query.data_model_entities),
            )
        },
    );
    refuse_cancelled(cancel)?;
    let meshes = finishes.attach(std::mem::take(&mut result.meshes));
    // The stats describe the MODEL (#6034), so the header both variants share
    // carries `total_entities`, not the served variant's row count (#9582).
    let stats = DataModelStats {
        entity_count: total_entities,
        property_set_count: model.property_sets.len(),
        relationship_count: model.relationships.len(),
        spatial_node_count: model.spatial_hierarchy.nodes.len(),
    };
    Ok((result, meshes, model, stats))
}

/// The frame `result`'s vertices were baked in (#4118). Without it a
/// site-rotated model's repeated shapes fail the residual check and silently
/// keep their per-occurrence geometry.
fn basis(result: &ProcessingResult) -> ifc_lite_geometry::Matrix4<f64> {
    baked_basis_zup(
        Some(result.mesh_coordinate_space),
        result.site_transform.as_deref(),
        result.metadata.coordinate_info.origin_shift,
    )
}

/// `POST /api/v1/parse/parquet`.
pub(super) fn parquet(
    content: Vec<u8>,
    query: &ParseQuery,
    cache_key: &str,
    emit: &dyn Emit,
    cancel: &Arc<AtomicBool>,
) -> Result<(), ApiError> {
    let (result, meshes, model, dm_stats) = extract(&content, query, cancel)?;
    // The symbol stream needs the frame the parse selected (#4706), so it runs
    // beside the serializations rather than beside the parse.
    let basis = basis(&result);
    let (symbolic, (geometry, data_model)) = rayon::join(
        || symbolic_in_frame(&content, result.frame, cancel),
        || {
            rayon::join(
                || serialize_combined_for_layout(&meshes, query.parquet_layout, Some(&basis)),
                || serialize_data_model_to_parquet(&model),
            )
        },
    );
    refuse_cancelled(cancel)?;
    let (symbolic, geometry, data_model) = (symbolic?, geometry?, data_model?);
    tracing::info!(
        meshes = meshes.len(),
        geometry_parquet_size = geometry.len(),
        data_model_parquet_size = data_model.len(),
        "Geometry and data model serialization complete"
    );
    drop((content, meshes, model));
    let header = ParquetMetadataHeader {
        cache_key: cache_key.to_string(),
        metadata: result.metadata,
        stats: result.stats,
        mesh_coordinate_space: Some(result.mesh_coordinate_space),
        site_transform: result.site_transform,
        building_transform: result.building_transform,
        data_model_stats: Some(dm_stats),
    };
    emit_all(
        emit,
        &serde_json::to_vec(&header)?,
        &geometry,
        &data_model,
        &symbolic_json(&symbolic, cache_key)?,
    )
}

/// `POST /api/v1/parse/parquet/optimized`.
pub(super) fn optimized(
    content: Vec<u8>,
    query: &ParseQuery,
    cache_key: &str,
    emit: &dyn Emit,
    cancel: &Arc<AtomicBool>,
) -> Result<(), ApiError> {
    let (result, meshes, model, dm_stats) = extract(&content, query, cancel)?;
    let basis = basis(&result);
    let (symbolic, (serialized, data_model)) = rayon::join(
        || symbolic_in_frame(&content, result.frame, cancel),
        || {
            rayon::join(
                || serialize_to_parquet_optimized_with_stats(&meshes, false, Some(&basis)),
                || serialize_data_model_to_parquet(&model),
            )
        },
    );
    refuse_cancelled(cancel)?;
    let ((body, opt_stats), data_model, symbolic) = (serialized?, data_model?, symbolic?);
    tracing::info!(
        cache_key = %cache_key,
        input_meshes = opt_stats.input_meshes,
        unique_meshes = opt_stats.unique_meshes,
        unique_materials = opt_stats.unique_materials,
        mesh_reuse_ratio = opt_stats.mesh_reuse_ratio,
        payload_size = body.len(),
        "Optimized Parquet serialization complete"
    );
    drop((content, meshes, model));
    let header = OptimizedParquetMetadataHeader {
        cache_key: cache_key.to_string(),
        metadata: result.metadata,
        stats: result.stats,
        mesh_coordinate_space: Some(result.mesh_coordinate_space),
        site_transform: result.site_transform,
        building_transform: result.building_transform,
        optimization_stats: opt_stats,
        vertex_multiplier: VERTEX_MULTIPLIER,
        data_model_stats: Some(dm_stats),
    };
    emit_all(
        emit,
        &serde_json::to_vec(&header)?,
        &body,
        &data_model,
        &symbolic_json(&symbolic, cache_key)?,
    )
}

fn emit_all(
    emit: &dyn Emit,
    header: &[u8],
    body: &[u8],
    data_model: &[u8],
    symbolic: &[u8],
) -> Result<(), ApiError> {
    [header, body, data_model, symbolic]
        .into_iter()
        .try_for_each(|payload| blob(emit, payload))
}
