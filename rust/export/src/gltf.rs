// SPDX-License-Identifier: MPL-2.0
//! glTF 2.0 / **GLB** exporter — triangulated render geometry as a binary glTF container.
//!
//! Cohesive domain submodules under `src/gltf/`:
//! - `options` — public [`GltfOptions`], [`GltfStats`], and visibility filtering
//! - `schema` — glTF 2.0 JSON structures and shared document assembly
//! - `material` — PBR/unlit/emissive material rules, content-dedup hash, node extras, textures
//! - `chunker` / `emit_mesh` — binary chunking, f32 & quantized mesh encoding, GLB packing
//! - `nodes` / `element_nodes` / `matrix` — scene-root restoration, GlobalId grouping, placement math
//! - `build` / `build_emit` — in-memory rep-identity instancing & flat dedup builder
//! - `streaming` — multi-buffer external `.bin` streaming glTF exporter
//! - `bounded` / `bounded_collect` / `bounded_plan` / `bounded_write` — bounded-memory single-GLB exporter
//! - `from_meshes` — fail-closed from-meshes GLB exporter
//! - `finish` / `texture` — authored specular finishes and opt-in texture table

use std::sync::Arc;

#[cfg(test)]
use std::collections::HashMap;

const _: () = assert!(
    cfg!(target_endian = "little"),
    "ifc-lite-export assumes a little-endian target (GLB is LE; cast_slice byte reinterpretation)",
);

use crate::error::ExportError;
use ifc_lite_core::EntityIndex;
#[cfg(test)]
use ifc_lite_geometry::InstanceMeta;
use ifc_lite_processing::style::SpecularMaterial;
#[cfg(test)]
use ifc_lite_processing::MeshData;
#[cfg(all(test, feature = "gltf-textures"))]
use ifc_lite_processing::{ProcessingRequest, TessellationQuality};
use ifc_lite_processing::{process, MeshCoordinateSpace, ProcessingResult};
#[cfg(test)]
use serde_json::Value;

mod bounded;
mod bounded_collect;
mod bounded_plan;
mod bounded_write;
mod build;
mod build_emit;
mod chunker;
mod element_nodes;
mod emit_mesh;
mod finish;
mod from_meshes;
mod material;
mod matrix;
mod nodes;
mod options;
mod schema;
mod streaming;
mod texture;

pub use bounded::{
    project_glb_size, project_glb_size_with_index, try_export_glb_streaming_bounded,
    try_export_glb_streaming_bounded_with_index, GlbSizeProjection,
};
pub use build::MeshView;
pub use from_meshes::{try_export_glb_from_meshes, try_export_glb_from_meshes_with_finishes};
pub use options::{GltfOptions, GltfStats};
pub use streaming::{export_gltf_streaming, export_gltf_streaming_with_index, GltfBuffer};

use bounded::glb_stream_threshold_bytes;
#[cfg(test)]
use bounded::{glb_container_size, Retention, StreamedMeshMeta};
#[cfg(test)]
use bounded_plan::plan_bounded_glb;
use build::{build_gltf, build_gltf_with};
use chunker::Chunker;
use emit_mesh::pack_glb;
use finish::CollectFinishes;
#[cfg(test)]
use from_meshes::export_glb_from_meshes;
#[cfg(test)]
use material::geom_color_key;
use material::make_material;
pub(super) use nodes::frame_parts;
use nodes::site_restore;
#[cfg(test)]
use options::mesh_visible;
use options::VisibilityFilter;
use schema::{Material, Node};
use texture::TextureTable;
#[cfg(feature = "gltf-textures")]
use texture::ViewTexture;

/// Export the render geometry in `content` as a binary **GLB**.
///
/// Fail-closed: an empty visible mesh set returns [`ExportError::NoRenderGeometry`].
pub fn try_export_glb(content: &[u8], opts: &GltfOptions) -> Result<Vec<u8>, ExportError> {
    try_export_glb_with_stats(content, opts).map(|(glb, _)| glb)
}

/// Like [`try_export_glb`] but also returns coverage stats. Meshes the model from bytes.
pub fn try_export_glb_with_stats(
    content: &[u8],
    opts: &GltfOptions,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    if content.len() >= glb_stream_threshold_bytes() {
        return try_export_glb_streaming_bounded(content, opts);
    }
    export_glb_in_memory(content, opts, None)
}

/// Like [`try_export_glb_with_stats`] but reuses a pre-built entity index.
pub fn try_export_glb_with_stats_with_index(
    content: &[u8],
    opts: &GltfOptions,
    index: Arc<EntityIndex>,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    export_glb_in_memory(content, opts, Some(index))
}

fn export_glb_in_memory(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    let req = ifc_lite_processing::ProcessingRequest::full_pass()
        .quality(opts.tessellation_quality)
        .layer_slicing(opts.layer_slicing);
    let req = match index {
        Some(index) => req.index(index),
        None => req,
    };
    let mut finishes = CollectFinishes::default();
    let features = req.features.finishes(true);
    let result = process(content, &req.features(features), &mut finishes);
    try_export_glb_from_result(result, opts, &finishes.0)
}

/// Build the Y-up `MeshView`s + RTC offset from a `ProcessingResult` and run `f` over them.
fn with_result_views<R>(
    mut result: ProcessingResult,
    finishes: &[Option<SpecularMaterial>],
    opts: &GltfOptions,
    f: impl FnOnce(&[MeshView], MeshCoordinateSpace, [f64; 3], Option<&[f64]>) -> R,
) -> R {
    let filter = VisibilityFilter::new(opts);
    let vis_idx: Vec<usize> = result
        .meshes
        .iter()
        .enumerate()
        .filter(|(_, m)| filter.visible(m))
        .map(|(i, _)| i)
        .collect();
    for &i in &vis_idx {
        let m = &mut result.meshes[i];
        crate::frame::to_yup_in_place(&mut m.positions, &mut m.normals, &mut m.indices, &mut m.origin);
    }
    let views: Vec<MeshView> = vis_idx
        .iter()
        .map(|&i| {
            let m = &result.meshes[i];
            MeshView {
                express_id: m.express_id,
                ifc_type: &m.ifc_type,
                global_id: m.global_id.as_deref(),
                positions: &m.positions,
                normals: &m.normals,
                indices: &m.indices,
                color: m.color,
                finish: finishes.get(i).copied().flatten(),
                origin: m.origin,
                instance: m.instance.as_ref(),
                #[cfg(feature = "gltf-textures")]
                appearance: m.texture.as_ref().filter(|_| opts.textures).map(|texture| ViewTexture {
                    uvs: m.uvs.as_deref().unwrap_or_default(),
                    texture,
                }),
                #[cfg(not(feature = "gltf-textures"))]
                appearance: None,
            }
        })
        .collect();
    let (space, rtc_zup, site_zup) = site_restore(&result);
    f(&views, space, rtc_zup, site_zup.as_deref())
}

/// Every glTF assembler refuses on the crate's single empty-export rule (#4685).
pub(super) fn refuse_empty(stats: &GltfStats) -> Result<(), ExportError> {
    crate::error::require_render_geometry(stats.meshes)
}

fn try_export_glb_from_result(
    result: ProcessingResult,
    opts: &GltfOptions,
    finishes: &[Option<SpecularMaterial>],
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    #[cfg(not(feature = "gltf-textures"))]
    opts.refuse_textures("glTF texture support is disabled in this build")?;
    if opts.quantize {
        opts.refuse_textures("quantize")?;
    }
    with_result_views(result, finishes, opts, |views, space, rtc_zup, site_zup| {
        let textured =
            views.iter().filter_map(|v| v.appearance.map(|a| (v.express_id, v.positions.len(), a)));
        let textures = TextureTable::prepare(textured)?;
        let mut ch = Chunker::new(if opts.quantize { 8 } else { 12 }, usize::MAX, None);
        let (gltf, stats) = build_gltf_with(
            views,
            opts.include_metadata,
            opts.model_id.as_deref(),
            (opts.lit, opts.emissive),
            (space, rtc_zup, site_zup),
            opts.quantize,
            &mut ch,
            textures,
            opts.name_by_global_id,
        );
        refuse_empty(&stats)?;
        let json = serde_json::to_vec(&gltf).expect("glTF JSON serializes");
        Ok((pack_glb(&json, &ch.runs()), stats))
    })
}

#[cfg(test)]
#[path = "gltf_tests.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "gltf_conformance_tests.rs"]
mod conformance_tests;

#[cfg(test)]
#[path = "gltf_texture_tests.rs"]
mod texture_tests;

#[cfg(test)]
#[path = "gltf/site_placement_tests.rs"]
mod site_placement_tests;
