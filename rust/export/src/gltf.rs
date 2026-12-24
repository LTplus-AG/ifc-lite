// SPDX-License-Identifier: MPL-2.0
//! glTF 2.0 / **GLB** exporter — triangulated render geometry as a binary glTF container.
//!
//! Source = `ifc_lite_processing::process_geometry` (the unified Rust mesh pipeline).
//! Mirrors the structure of the prior `packages/export/src/gltf-exporter.ts`:
//! KHR_materials_unlit, RGBA-deduped materials, one mesh+node per element, three
//! bufferViews (positions / normals / indices) packed into a single binary buffer.
//!
//! Improvement over the TS exporter: the per-mesh `origin` (RTC offset) is emitted as a
//! glTF **node translation** and positions stay LOCAL, so building/georef-scale placements
//! keep f32 vertex precision (node translation carries the large offset). When `origin` is
//! zero (local-frame feature off) the output is byte-equivalent to the old TS path.

use std::sync::Arc;

// Only the test module uses std's SipHash-keyed `HashMap` (its own scratch maps); the
// exporter's own dedup/material maps are all `FxHashMap`.
#[cfg(test)]
use std::collections::HashMap;

// The GLB binary layout is little-endian, and several hot paths reinterpret f32/u32
// slices as raw bytes via `bytemuck::cast_slice` (vertex/normal/index encoding and the
// content-dedup hash) — only byte-equivalent to `to_le_bytes` on a LE target. Every
// target this crate ships for (wasm32, x86_64, aarch64) is LE; make a big-endian build
// fail HERE rather than silently emit corrupt GLBs.
const _: () = assert!(
    cfg!(target_endian = "little"),
    "ifc-lite-export assumes a little-endian target (GLB is LE; cast_slice byte reinterpretation)",
);

use crate::error::ExportError;
use ifc_lite_core::EntityIndex;
#[cfg(test)]
use ifc_lite_geometry::InstanceMeta;
use ifc_lite_processing::{
    build_entity_index_parallel, process, MeshCoordinateSpace, ProcessingRequest, ProcessingResult,
};
#[cfg(test)]
use ifc_lite_processing::MeshData;
#[cfg(all(test, feature = "gltf-textures"))]
use ifc_lite_processing::TessellationQuality;
#[cfg(test)]
use serde_json::Value;

// Child modules, so they reach this module's private assembler internals via `super`.
// The one writer (see `scene`); the routes move to it one by one.
#[cfg_attr(not(test), expect(dead_code))]
mod container;
#[cfg_attr(not(test), expect(dead_code))]
mod pack;
#[cfg_attr(not(test), expect(dead_code))]
mod place;
#[cfg_attr(not(test), expect(dead_code))]
mod scene;
mod bounded_emit;
mod bounded_plan;
mod bounded_write;
mod build;
mod build_emit;
mod chunker;
use build::{build_gltf, build_gltf_with};
pub use build::MeshView;
mod element_nodes;
mod emit_mesh;
use chunker::Chunker;
use emit_mesh::pack_glb;
mod from_meshes;
mod index16;
mod json_text;
mod matrix;
mod finish;
use finish::CollectFinishes;
use ifc_lite_processing::style::SpecularMaterial;

mod material;
mod nodes;
mod options;
pub(super) use nodes::frame_parts;
use nodes::site_restore;
mod schema;
mod streaming;
mod texture;
pub use bounded_plan::{project_glb_size, project_glb_size_with_index, GlbSizeProjection};
use bounded_plan::plan_bounded_glb;
use bounded_write::write_bounded_glb;
#[cfg(test)]
use bounded_write::{Retention, StreamedMeshMeta};
use material::make_material;
#[cfg(test)]
use material::geom_color_key;
#[cfg(test)]
use options::mesh_visible;
pub use options::{GltfOptions, GltfStats};
use options::VisibilityFilter;
use schema::{Material, Node};
pub use streaming::{export_gltf_streaming, export_gltf_streaming_with_index, GltfBuffer};
use streaming::glb_stream_threshold_bytes;
#[cfg(test)]
use streaming::glb_container_size;
use texture::TextureTable;
#[cfg(feature = "gltf-textures")]
use texture::ViewTexture;

// The infallible assembler is crate-private (#7675); only its tests name it.
#[cfg(test)]
use from_meshes::export_glb_from_meshes;
pub use from_meshes::{try_export_glb_from_meshes, try_export_glb_from_meshes_with_finishes};

/// Export the render geometry in `content` as a binary **GLB**.
///
/// Fail-closed: an empty visible mesh set is [`ExportError::NoRenderGeometry`],
/// never a zero-mesh GLB. That GLB is not valid glTF (its `accessors`,
/// `bufferViews`, `meshes` and `nodes` are empty arrays where the schema says
/// `minItems: 1`, and `buffers[0].byteLength` is 0 where it says `minimum: 1`),
/// so success implies the artifact contains at least one mesh and every caller
/// (CLI, MCP, SDK, viewer, direct Rust) inherits the guard. Every from-bytes GLB
/// entry point refuses it the same way (#4685).
pub fn try_export_glb(content: &[u8], opts: &GltfOptions) -> Result<Vec<u8>, ExportError> {
    try_export_glb_with_stats(content, opts).map(|(glb, _)| glb)
}

/// Like [`try_export_glb`] but also returns coverage stats. Meshes the model from bytes.
///
/// Inputs at or above the streaming threshold (default 64 MB, native override
/// `IFC_LITE_GLB_STREAM_THRESHOLD_MB`, `0` disables) route to the bounded
/// two-pass assembler ([`try_export_glb_streaming_bounded`]) so a large model
/// never materializes all of its `MeshData` at once (the wasm-OOM fix). Small
/// models keep the in-memory instanced assembler.
///
/// Beyond the [`ExportError::NoRenderGeometry`] guard, a large input that would
/// exceed the glTF 4 GiB single-GLB limit returns [`ExportError::TooLarge`]
/// instead of panicking: the bounded path fails fast after pass 1, so a caller
/// can fall back to [`export_gltf_streaming`] without catching a panic (#1516).
///
/// A SUB-THRESHOLD input (default < 64 MB) keeps the in-memory instanced
/// assembler. It returns the same [`ExportError::TooLarge`] for a BIN or a
/// container past 4 GiB, but only after meshing the whole model; the bounded
/// path decides it from pass 1.
///
/// Every path refuses a document that would carry a non-finite number (an
/// accessor bound or node transform past the f32 range, from placements about
/// 1e39 m apart): JSON writes it as `null`, so it is
/// [`ExportError::Serialization`], not a GLB the glTF schema rejects.
pub fn try_export_glb_with_stats(
    content: &[u8],
    opts: &GltfOptions,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    if content.len() >= glb_stream_threshold_bytes() {
        return try_export_glb_streaming_bounded(content, opts);
    }
    export_glb_in_memory(content, opts, None)
}

/// Like [`try_export_glb_with_stats`] but reuses a pre-built entity index — for a
/// caller that also runs the attribute pass ([`crate::stream_export_model_with_index`])
/// over the same bytes, `build_entity_index` once and share it across both. `index`
/// MUST be built from the same `content`; output is byte-identical to
/// `try_export_glb_with_stats` below the streaming threshold. NOTE: this path always
/// uses the in-memory assembler (the bounded two-pass path rebuilds its own index per
/// pass and cannot reuse this one); a native caller that needs bounded memory on a
/// large model should call [`try_export_glb_streaming_bounded_with_index`] directly.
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
    let req = ProcessingRequest::full_pass()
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

/// Build the Y-up `MeshView`s + RTC offset from a `ProcessingResult` and run `f` over
/// them. Shared by the GLB (`try_export_glb_from_result`) and multi-buffer
/// (`export_gltf_streaming_from_result`) paths; the views borrow scratch that lives only
/// for `f`'s duration.
fn with_result_views<R>(
    mut result: ProcessingResult,
    finishes: &[Option<SpecularMaterial>],
    opts: &GltfOptions,
    f: impl FnOnce(&[MeshView], MeshCoordinateSpace, [f64; 3], Option<&[f64]>) -> R,
) -> R {
    // `process_geometry` emits the producer-native IFC **Z-up** frame (the Z-up→Y-up
    // swap normally happens at the wasm FFI, which this path never crosses). glTF
    // mandates +Y-up, so convert each visible mesh to Y-up — positions/normals
    // rotated, winding preserved, origin rotated — matching the viewer/legacy output.
    //
    // The visible indices are collected first so the immutable visibility borrow ends
    // before the in-place mutation; then each visible mesh is converted to Y-up IN PLACE
    // (no allocation of a full second copy of the model's geometry — the old `Vec<YUpMesh>`
    // held +1× the whole model resident for the entire assembly). `result` is owned and
    // dropped after `f`, so the mutation is invisible to any other consumer.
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
                // Z-up instancing side-channel; rep-identity grouping is frame- and
                // bake-invariant (the assembler conjugates the transform into Y-up). Left
                // untouched by the in-place swap above, exactly as before.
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
    // RTC / site-local offset the baker subtracted (Z-up); the instancing path needs
    // it to place occurrences in the same POST-RTC frame the baked geometry lives in.
    let (space, rtc_zup, site_zup) = site_restore(&result);
    f(&views, space, rtc_zup, site_zup.as_deref())
}

/// Every glTF assembler (both GLB paths and the multi-buffer glTF) refuses
/// on the crate's one empty-export rule: a build with no mesh is not a valid
/// glTF (see [`try_export_glb`]), so it is an error rather than an artifact.
pub(super) fn refuse_empty(stats: &GltfStats) -> Result<(), ExportError> {
    crate::error::require_render_geometry(stats.meshes)
}

/// The error every from-bytes assembler returns for a document whose `part`
/// (see [`schema::non_finite_part`]) is not finite (#14048, after #14098).
fn non_finite_error(part: &'static str) -> ExportError {
    ExportError::Serialization {
        stage: "glTF JSON",
        detail: format!(
            "{part} exceed the 32-bit float range (geometry placed too far apart); \
             JSON would write them as null"
        ),
    }
}

/// [`non_finite_error`] if `gltf` carries a non-finite number.
fn refuse_non_finite(gltf: &schema::Gltf<'_>) -> Result<(), ExportError> {
    schema::non_finite_part(gltf).map_or(Ok(()), |part| Err(non_finite_error(part)))
}

/// The in-memory assembler behind both `try_export_glb_with_stats*` entry points.
/// The empty-set refusal is decided on the build's own stats, before packing.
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
        let textured = views.iter().filter_map(|v| v.appearance.map(|a| (v.express_id, v.positions.len(), a)));
        let textures = TextureTable::prepare(textured)?;
        let mut ch = Chunker::new(if opts.quantize { 8 } else { 12 }, usize::MAX, None);
        let (gltf, stats) = build_gltf_with(
            views, opts.include_metadata, opts.model_id.as_deref(), (opts.lit, opts.emissive),
            (space, rtc_zup, site_zup), opts.quantize, &mut ch, textures, opts.name_by_global_id,
        );
        refuse_empty(&stats)?;
        ch.refuse_oversize()?;
        refuse_non_finite(&gltf)?;
        let json = json_text::document(&gltf);
        Ok((pack_glb(&json, &ch.runs())?, stats))
    })
}

/// Bounded-memory single-**GLB** export: two passes over the deterministic mesh
/// stream (`retain_emitted_meshes: false`, peak input = one batch).
///
/// Pass 1 ([`plan_bounded_glb`]) records per-mesh METADATA only (counts, local
/// bbox, colour, ids, content-hash) plus the world AABB; the complete glTF JSON
/// is then built and the final GLB `Vec` is preallocated at its exact container
/// size. Pass 2 ([`write_bounded_glb`]) re-streams the same meshes and bakes
/// their bytes straight into the output at precomputed offsets. Peak memory = the
/// final artifact + one batch + metadata — never the whole model's `MeshData`,
/// never a growing three-run scratch, and never a second full copy from a final
/// concatenation. With [`GltfOptions::single_pass_budget_bytes`] set, pass 1
/// also keeps each distinct shape it meshes, up to that budget; if every shape
/// fits, pass 2 writes from them instead of meshing again, and peak memory adds
/// the kept shapes.
///
/// Fail-closed on both ends, decided after pass 1 so neither costs the second
/// meshing pass or the output allocation: an empty visible set returns
/// [`ExportError::NoRenderGeometry`] (see [`try_export_glb`] for why a zero-mesh
/// GLB is not a valid artifact, #4685), and a projected GLB over the glTF 4 GiB
/// limit returns [`ExportError::TooLarge`] carrying the projected byte size
/// (#1516). [`project_glb_size`] decides the size question up front.
///
/// Tradeoffs vs the in-memory assembler (`build_gltf`):
/// - rep-identity instancing is done here too, under the same policy
///   `collate_refs` applies. The vertex data needs every occurrence
///   co-resident; the grouping decision does not, so it is made from the plan.
///   Quantized, the dequant rides a child node under the placement node, as in
///   `build_gltf`.
/// - content-hash dedup is kept (the hash is computed batch-locally on pass 1).
/// - the model is meshed twice (the price of bounded memory), or once when its
///   distinct shapes fit [`GltfOptions::single_pass_budget_bytes`].
/// - **the #3666 reconstruction check does not run here.** The in-memory
///   assembler reconstructs each exact-tier occurrence from its template and
///   relative transform and compares it against that occurrence's own baked
///   vertices, so a `rep_identity` COLLISION between unrelated geometry falls
///   back to flat. This path holds a plan, not geometry, so it has no
///   occurrence vertices to compare; its guard remains vertex/index counts,
///   which a same-shaped colliding pair passes. The returned
///   [`GltfStats::unverified_instance_groups`] counts the groups shipped on
///   that weaker guard (always 0 from the in-memory path).
///
/// Supports both the f32 and the `KHR_mesh_quantization` layouts; the quantized
/// accessor min/max come from the local bbox in closed form (the quantize map is
/// monotone per axis). Caveat: a NaN vertex coordinate quantizes to 0 in the
/// byte stream on both paths, but only the in-memory fold lets that 0 into the
/// accessor min/max hint; clean meshes are byte-identical.
pub fn try_export_glb_streaming_bounded(
    content: &[u8],
    opts: &GltfOptions,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    try_export_glb_streaming_bounded_impl(content, opts, None)
}

/// Like [`try_export_glb_streaming_bounded`] but reuses a pre-built entity index
/// instead of scanning `content` again on EACH of the two passes — for a caller
/// that already built it (e.g. to share with [`crate::stream_export_model_with_index`]),
/// removing the redundant SIMD scans on the large models this path targets
/// (#1516). `index` MUST come from [`build_entity_index`](crate::build_entity_index)
/// over the same `content`; output is byte-identical.
pub fn try_export_glb_streaming_bounded_with_index(
    content: &[u8],
    opts: &GltfOptions,
    index: Arc<EntityIndex>,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    try_export_glb_streaming_bounded_impl(content, opts, Some(index))
}

fn try_export_glb_streaming_bounded_impl(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    opts.refuse_textures("bounded GLB")?;
    // Build the index ONCE in parallel and share it across plan + write. This is
    // the fail-closed large-model path, exactly where the parallel scan pays off;
    // with `index=None` it otherwise paid two internal serial scans.
    let index = index.or_else(|| Some(Arc::new(build_entity_index_parallel(content))));
    let plan = plan_bounded_glb(content, opts, index.clone(), opts.single_pass_budget_bytes);
    refuse_empty(&plan.stats)?;
    if let Some(part) = plan.non_finite {
        return Err(non_finite_error(part));
    }
    if plan.bin_total > u32::MAX as u64 || plan.total > u32::MAX as u64 {
        return Err(ExportError::TooLarge { bytes: plan.total });
    }
    Ok(write_bounded_glb(content, opts, index, plan))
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
mod site_placement_tests;
