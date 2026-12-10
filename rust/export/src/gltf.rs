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

use rustc_hash::{FxHashMap, FxHashSet};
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

// Split-out submodules (kept child modules so they can reach this module's private
// assembler internals via `super`; the code moved verbatim, so output is unchanged).
mod bounded_collect;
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
mod matrix;
mod finish;
use finish::CollectFinishes;
use crate::material_key::MaterialKey;
use ifc_lite_processing::style::SpecularMaterial;

mod material;
mod nodes;
mod options;
pub(super) use nodes::frame_parts;
use nodes::{scene_root, site_restore};
mod schema;
mod streaming;
mod texture;
use bounded_collect::{build_rep_and_flat_groups, collect_bounded_metadata, CollectedMetadata, RepBucket};
use bounded_write::write_bounded_glb;
pub use streaming::{export_gltf_streaming, export_gltf_streaming_with_index, GltfBuffer};
#[cfg(test)]
use material::geom_color_key;
use material::{make_material, node_extras, push_occurrence_node, Dequant, FlatKey};
#[cfg(test)]
use options::mesh_visible;
pub use options::{GltfOptions, GltfStats};
use options::VisibilityFilter;
use schema::{assemble_gltf_document, Accessor, Attributes, Buffer, BufferView, Material, Mesh, Node, Primitive};
use element_nodes::SceneNodes;
use texture::{GltfTextures, TextureTable};
#[cfg(feature = "gltf-textures")]
use texture::ViewTexture;

// The infallible assembler is crate-private (#7675); only its tests name it.
#[cfg(test)]
use from_meshes::export_glb_from_meshes;
pub use from_meshes::{try_export_glb_from_meshes, try_export_glb_from_meshes_with_finishes};
use matrix::occurrence_node_matrix_composed;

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
/// assembler, which retains the historical 4 GiB `pack_glb` assert. That bound is
/// only reachable if such a small file meshed to over 4 GiB of GLB (a ~64x
/// expansion, not observed in practice); a caller that must be panic-proof even
/// then can force the checked bounded path with
/// `IFC_LITE_GLB_STREAM_THRESHOLD_MB=1`.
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
fn refuse_empty(stats: &GltfStats) -> Result<(), ExportError> {
    crate::error::require_render_geometry(stats.meshes)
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
        let json = serde_json::to_vec(&gltf).expect("glTF JSON serializes");
        Ok((pack_glb(&json, &ch.runs()), stats))
    })
}

// ── Bounded-memory single-GLB export ─────────────────────────────────────────

/// Per-mesh record from the metadata streaming pass: everything the glTF JSON
/// needs, WITHOUT the vertex bytes (those are re-streamed and written directly
/// into the output on the second pass).
struct StreamedMeshMeta {
    express_id: u32,
    /// Interned per export (Arc<str>): IFC type names come from a tiny fixed set, so the
    /// bounded plan holds one shared allocation per distinct type instead of one String
    /// clone per mesh — the path that exists to bound memory keeps its metadata small.
    ifc_type: Arc<str>,
    global_id: Option<String>,
    color: [f32; 4],
    /// Y-up per-element origin (world = origin + position).
    origin: [f64; 3],
    nverts: u32,
    nidx: u32,
    /// Local (pre-bake) f32 position bbox. Because `x as f32` is monotonic, the
    /// baked accessor min/max equal `(local as f64 + vertex_offset) as f32`
    /// exactly — no second pass needed to fill the JSON.
    local_min: [f32; 3],
    local_max: [f32; 3],
    /// Content-dedup key (local geometry + colour), same as the in-memory flat path.
    key: u128,
    /// `Some(write)` when this occurrence emits geometry bytes on pass 2;
    /// `None` when it shares a previously emitted mesh (content-hash dedup).
    write: Option<StreamedWrite>,
}

/// Byte destinations (offsets WITHIN each run) + bake parameters for one emitted mesh.
struct StreamedWrite {
    pos_off: u64,
    norm_off: u64,
    idx_off: u64,
    /// f32 path: added to each position (f64) before the f32 downcast:
    /// `origin - scene_center` for singletons, zero for shared meshes.
    vertex_offset: [f64; 3],
    /// Quantized path: `(center, half, small_indices)` for the SHORT encoding
    /// (the node carries the dequant); `vertex_offset` is unused when set.
    quant: Option<([f64; 3], [f64; 3], bool)>,
}

/// Input-size threshold (bytes) above which `try_export_glb_with_stats` uses the
/// bounded streaming assembler instead of the in-memory instanced one.
/// `IFC_LITE_GLB_STREAM_THRESHOLD_MB` overrides on native (`0` disables
/// streaming entirely); wasm has no environment, so the default always applies
/// there — which is the point: the wasm path must never build the whole model
/// in memory for large inputs.
fn glb_stream_threshold_bytes() -> usize {
    // 64 MB: 2x under the smallest input reported to trap the wasm heap (131 MB).
    // The streaming path used to lose rep-identity dedup, which was a second
    // reason to keep mid-size models in memory; it no longer does.
    const DEFAULT_MB: usize = 64;
    let mb = std::env::var("IFC_LITE_GLB_STREAM_THRESHOLD_MB")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(DEFAULT_MB);
    if mb == 0 {
        return usize::MAX;
    }
    mb.saturating_mul(1024 * 1024)
}

/// GLB container size in bytes: the 12-byte file header + the JSON chunk (8-byte
/// chunk header + 4-aligned payload) + the BIN chunk (8-byte chunk header +
/// 4-aligned payload). Computed in u64 so an oversize model never truncates on
/// wasm32 (32-bit `usize`) — the projected size has to stay a reliable > 4 GiB
/// signal (#1516). Matches the layout `write_bounded_glb`/`pack_glb` emit.
fn glb_container_size(json_len: u64, bin_total: u64) -> u64 {
    let json_pad = (4 - (json_len % 4)) % 4;
    let bin_pad = (4 - (bin_total % 4)) % 4;
    12 + 8 + (json_len + json_pad) + 8 + (bin_total + bin_pad)
}

/// Projected size of the single-GLB export for a model, computed from pass 1
/// only (no output allocation) — issue #1516. A caller uses it to pick single
/// GLB vs multi-buffer glTF ([`export_gltf_streaming`]) WITHOUT the historical
/// "attempt the GLB, catch the 4 GiB panic, re-run as multi-buffer" dance.
#[derive(Debug, Clone, Copy)]
pub struct GlbSizeProjection {
    /// Projected total GLB container size in bytes (padded JSON + padded BIN +
    /// chunk headers). Exact when it fits; a lower bound once oversize (the
    /// truncated buffer numbers in the discarded JSON make it marginally short).
    pub total_bytes: u64,
    /// Projected BIN payload (positions + normals + indices), the value checked
    /// against the glTF 4 GiB per-buffer limit. Always exact (u64, no truncation).
    pub bin_bytes: u64,
    /// `false` when the projected GLB would exceed the glTF 32-bit (4 GiB) limit
    /// — route to [`export_gltf_streaming`] (multi-buffer) instead.
    pub fits_single_glb: bool,
    /// Coverage of the projected export (post content-dedup mesh/vertex/tri counts).
    pub stats: GltfStats,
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
    if plan.bin_total > u32::MAX as u64 || plan.total > u32::MAX as u64 {
        return Err(ExportError::TooLarge { bytes: plan.total });
    }
    Ok(write_bounded_glb(content, opts, index, plan))
}

/// Project the single-GLB size for `content` from pass 1 only — the world AABB +
/// per-mesh byte sizes the bounded assembler already computes — WITHOUT meshing
/// twice or allocating the output (#1516). Lets a caller pick single GLB vs
/// multi-buffer glTF up front. Meshes the model once (the price of an exact size).
pub fn project_glb_size(content: &[u8], opts: &GltfOptions) -> GlbSizeProjection {
    project_glb_size_impl(content, opts, None)
}

/// Shared-index [`project_glb_size`] (see [`try_export_glb_streaming_bounded_with_index`]).
pub fn project_glb_size_with_index(
    content: &[u8],
    opts: &GltfOptions,
    index: Arc<EntityIndex>,
) -> GlbSizeProjection {
    project_glb_size_impl(content, opts, Some(index))
}

fn project_glb_size_impl(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
) -> GlbSizeProjection {
    let index = index.or_else(|| Some(Arc::new(build_entity_index_parallel(content))));
    let plan = plan_bounded_glb(content, opts, index, 0);
    GlbSizeProjection {
        total_bytes: plan.total,
        bin_bytes: plan.bin_total,
        fits_single_glb: plan.bin_total <= u32::MAX as u64 && plan.total <= u32::MAX as u64,
        stats: plan.stats,
    }
}

/// Everything pass 2 ([`write_bounded_glb`]) needs from pass 1: the finished glTF
/// JSON, the per-mesh write plan (`metas`, each carrying its byte offsets), the
/// three run lengths, and the projected sizes — WITHOUT the vertex bytes (those
/// re-stream on pass 2). Holding this between passes is what lets the caller
/// fail fast on an empty or oversize model before any output is allocated.
struct BoundedGlbPlan {
    metas: Vec<StreamedMeshMeta>,
    json: Vec<u8>,
    /// Positions / normals run lengths; the index run is `bin_total - pos - norm`
    /// (its base offset is `pos_len + norm_len`, so `idx_len` need not be carried).
    pos_len: u64,
    norm_len: u64,
    /// BIN payload size (pos + norm + idx), exact (u64).
    bin_total: u64,
    /// Projected GLB container size (headers + padded JSON + padded BIN). u64 so
    /// an oversize model does not truncate on wasm32 (32-bit `usize`).
    total: u64,
    stats: GltfStats,
    /// Pass 1's shapes by content key, when they fit the single-pass budget.
    /// `None` means pass 2 meshes the model again.
    retained: Option<FxHashMap<u128, RetainedMesh>>,
}

/// One distinct shape as pass 1 computed it, Y-up and before baking.
struct RetainedMesh {
    positions: Vec<f32>,
    normals: Vec<f32>,
    indices: Vec<u32>,
}

/// Pass 1's shapes by content key, kept while they fit a budget. The key
/// hashes the exact Y-up geometry and colour, and pass 2 already treats it as
/// a mesh's identity, so meshes sharing a key share one kept shape.
struct Retention {
    kept: Option<FxHashMap<u128, RetainedMesh>>,
    bytes: u64,
    budget: u64,
}

impl Retention {
    fn new(budget: u64) -> Self {
        Self { kept: (budget > 0).then(FxHashMap::default), bytes: 0, budget }
    }

    /// Keep the shape of a planned mesh unless its key is already kept. Each
    /// shape is charged its vertex data plus three map entries for the table;
    /// the first shape that would pass the budget drops everything instead of
    /// being copied. A resize of the table, and the move in `finish`, briefly
    /// hold more than that.
    fn keep(&mut self, key: u128, y: &crate::frame::YUpScratch) {
        let Some(kept) = &mut self.kept else { return };
        if kept.contains_key(&key) {
            return;
        }
        let (positions, normals, indices) = (&y.positions, &y.normals, &y.indices);
        let cost = 4 * (positions.len() + normals.len() + indices.len()) as u64
            + 3 * std::mem::size_of::<(u128, RetainedMesh)>() as u64;
        if self.bytes + cost > self.budget {
            self.kept = None;
            return;
        }
        self.bytes += cost;
        kept.insert(
            key,
            RetainedMesh {
                positions: positions.to_vec(),
                normals: normals.to_vec(),
                indices: indices.to_vec(),
            },
        );
    }

    /// The shapes writing meshes use, moved out so the rest are freed before
    /// pass 2 allocates the output. `None` when nothing was kept or a writing
    /// mesh has no shape, so pass 2 meshes again.
    fn finish(self, metas: &[StreamedMeshMeta]) -> Option<FxHashMap<u128, RetainedMesh>> {
        let mut kept = self.kept?;
        let mut written = FxHashMap::default();
        for meta in metas.iter().filter(|m| m.write.is_some()) {
            if let std::collections::hash_map::Entry::Vacant(slot) = written.entry(meta.key) {
                slot.insert(kept.remove(&meta.key)?);
            }
        }
        Some(written)
    }
}

/// The request each streamed pass of the bounded assemblers makes: batches are
/// consumed as they arrive and never retained, over the caller's shared entity
/// index when there is one (#1516).
fn streamed_request(opts: &GltfOptions, index: &Option<Arc<EntityIndex>>) -> ProcessingRequest {
    let request = ProcessingRequest::default()
        .quality(opts.tessellation_quality)
        .layer_slicing(opts.layer_slicing)
        .retain_meshes(false);
    match index {
        Some(index) => request.index(index.clone()),
        None => request,
    }
}

/// Pass 1 of the bounded assembler: mesh the model once to gather per-mesh
/// metadata + the world AABB, build the complete glTF JSON, and compute the exact
/// output sizes — returning a [`BoundedGlbPlan`] the caller either writes
/// ([`write_bounded_glb`]) or inspects for size ([`project_glb_size`]). Does NOT
/// assert the 4 GiB limits; the caller decides (panic vs typed error).
fn plan_bounded_glb(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
    retain_budget: u64,
) -> BoundedGlbPlan {
    let CollectedMetadata {
        meta_result, mut metas, material_finishes, reps, rep_of, retention, scene_center,
    } = collect_bounded_metadata(content, opts, &index, retain_budget);
    let (space, rtc_zup, site_zup) = site_restore(&meta_result);
    let (refused, rep_groups, key_counts) =
        build_rep_and_flat_groups(&metas, &material_finishes, &reps, &rep_of);
    let bucket_of = |mi: usize, m: &StreamedMeshMeta| -> Option<RepBucket> {
        let rid = reps[*rep_of.get(&(mi as u32))? as usize].0;
        if refused.contains(&rid) {
            return None;
        }
        Some((rid, MaterialKey::from_bits(m.color, material_finishes.bits_at(mi))))
    };
    // bucket -> (mesh_idx, dequant center, dequant half) of the TEMPLATE: every
    // occurrence dequantizes the template's bytes, not its own bbox.
    let mut rep_cache: FxHashMap<RepBucket, (u32, [f64; 3], [f64; 3])> = FxHashMap::default();
    let mut accessors: Vec<Accessor> = Vec::new();
    let mut meshes: Vec<Mesh> = Vec::new();
    let mut nodes: Vec<Node> = Vec::new();
    let mut materials: Vec<Material> = Vec::new();
    let mut material_map: FxHashMap<MaterialKey, u32> = FxHashMap::default();
    let mut scene_parts = SceneNodes::new(opts.name_by_global_id);
    let mut stats = GltfStats { meshes: 0, vertices: 0, triangles: 0, materials: 0, unverified_instance_groups: 0 };
    // key -> (mesh_idx, dequant center, dequant half). center/half are dummy
    // zeros/ones on the f32 path (node scale stays None), the per-mesh dequant
    // the node folds in on the quantized path (mirrors build_gltf's flat_cache).
    // Every group this path instances is instanced unverified; see the field's
    // docs and the KNOWN GAP note above `refused`. Counted per REP IDENTITY, not
    // per bucket: a bucket is (identity, material) because a glTF material rides
    // the primitive, so one shape in two colours is two buckets — but it is one
    // identity, and the identity is the thing the unverified substitution is
    // made on the strength of. Counting buckets reported the same unchecked
    // hash more than once and inflated the figure against its own doc comment.
    stats.unverified_instance_groups =
        rep_groups.keys().map(|&(rid, _)| rid).collect::<FxHashSet<u128>>().len();
    let mut shared_cache: FxHashMap<FlatKey, (u32, [f64; 3], [f64; 3])> = FxHashMap::default();
    let (mut pos_len, mut norm_len, mut idx_len) = (0u64, 0u64, 0u64);
    let quantize = opts.quantize;

    // First simulation pass computes run lengths so accessor emission below can
    // reference stable bufferView indices (0/1/2) with per-run byte offsets.
    // Emission order = stream order, geometry emitted on a shared key's FIRST
    // occurrence only — identical to the in-memory flat pass.
    struct Emitted {
        mesh_idx: u32,
        translation: Option<[f64; 3]>,
        scale: Option<[f64; 3]>,
        /// An instanced occurrence's placement, and its template's dequant when quantized.
        occurrence: Option<([f32; 16], Option<Dequant>)>,
    }
    let mut per_meta: Vec<Emitted> = Vec::with_capacity(metas.len());
    for (mi, meta) in metas.iter_mut().enumerate() {
        // The bucket is the shape's identity, and it is also what the mesh
        // cache is keyed on, so carry both rather than looking it up twice.
        let rep = bucket_of(mi, meta).and_then(|b| rep_groups.get(&b).map(|g| (b, g)));
        let placement = [
            meta.origin[0] - scene_center[0],
            meta.origin[1] - scene_center[1],
            meta.origin[2] - scene_center[2],
        ];
        let flat_key = (meta.key, material_finishes.bits_at(mi));
        let shared = key_counts.get(&flat_key).copied().unwrap_or(1) >= 2;
        // Per-mesh dequant frame (quantized layout): centre + half-extent of the
        // LOCAL bbox, degenerate axes guarded to 1, exactly as push_mesh_quantized.
        let (q_center, q_half) = {
            let mut c = [0.0f64; 3];
            let mut h = [1.0f64; 3];
            for k in 0..3 {
                let lo = meta.local_min[k] as f64;
                let hi = meta.local_max[k] as f64;
                c[k] = (lo + hi) * 0.5;
                let hh = (hi - lo) * 0.5;
                if hh > 0.0 {
                    h[k] = hh;
                }
            }
            (c, h)
        };
        // A shape's geometry goes out once, on its bucket's template. Every
        // other occurrence of it emits a node and no bytes.
        let emit = match rep {
            Some((_, group)) => mi == group.first,
            None => !(shared && shared_cache.contains_key(&flat_key)),
        };
        // f32 path only: singletons bake world-minus-centre into the vertices.
        // A shared shape stays in its own frame, because what places it is the
        // node, and for an instanced occurrence that node is a full matrix.
        let vertex_offset = if shared || quantize || rep.is_some() {
            [0.0, 0.0, 0.0]
        } else {
            placement
        };
        let (mesh_idx, center, half) = if emit {
            let (pos_acc, norm_acc, idx_acc) = if quantize {
                // Quantize is monotone per axis, so the accessor min/max are the
                // quantized local bbox corners in closed form.
                let q1 = |v: f32, k: usize| -> f32 {
                    let n = ((v as f64 - q_center[k]) / q_half[k]).clamp(-1.0, 1.0);
                    ((n * 32767.0).round() as i16) as f32
                };
                let qv = |v: [f32; 3]| [q1(v[0], 0), q1(v[1], 1), q1(v[2], 2)];
                let pos_acc = accessors.len() as u32;
                accessors.push(Accessor {
                    buffer_view: 0,
                    byte_offset: pos_len as u32,
                    component_type: 5122, // SHORT
                    count: meta.nverts,
                    ty: "VEC3",
                    normalized: Some(true),
                    min: Some(qv(meta.local_min)),
                    max: Some(qv(meta.local_max)),
                });
                let norm_acc = accessors.len() as u32;
                accessors.push(Accessor {
                    buffer_view: 1,
                    byte_offset: norm_len as u32,
                    component_type: 5122,
                    count: meta.nverts,
                    ty: "VEC3",
                    normalized: Some(true),
                    min: None,
                    max: None,
                });
                let small = meta.nverts <= u16::MAX as u32 + 1;
                let idx_acc = accessors.len() as u32;
                accessors.push(Accessor {
                    buffer_view: 2,
                    byte_offset: idx_len as u32,
                    component_type: if small { 5123 } else { 5125 },
                    count: meta.nidx,
                    ty: "SCALAR",
                    normalized: None,
                    min: None,
                    max: None,
                });
                (pos_acc, norm_acc, idx_acc)
            } else {
                let bake = |local: [f32; 3]| -> [f32; 3] {
                    [
                        (local[0] as f64 + vertex_offset[0]) as f32,
                        (local[1] as f64 + vertex_offset[1]) as f32,
                        (local[2] as f64 + vertex_offset[2]) as f32,
                    ]
                };
                let pos_acc = accessors.len() as u32;
                accessors.push(Accessor {
                    buffer_view: 0,
                    byte_offset: pos_len as u32,
                    component_type: 5126,
                    count: meta.nverts,
                    ty: "VEC3",
                    normalized: None,
                    min: Some(bake(meta.local_min)),
                    max: Some(bake(meta.local_max)),
                });
                let norm_acc = accessors.len() as u32;
                accessors.push(Accessor {
                    buffer_view: 1,
                    byte_offset: norm_len as u32,
                    component_type: 5126,
                    count: meta.nverts,
                    ty: "VEC3",
                    normalized: None,
                    min: None,
                    max: None,
                });
                let idx_acc = accessors.len() as u32;
                accessors.push(Accessor {
                    buffer_view: 2,
                    byte_offset: idx_len as u32,
                    component_type: 5125,
                    count: meta.nidx,
                    ty: "SCALAR",
                    normalized: None,
                    min: None,
                    max: None,
                });
                (pos_acc, norm_acc, idx_acc)
            };
            let key = MaterialKey::from_bits(meta.color, material_finishes.bits_at(mi));
            let material = *material_map.entry(key).or_insert_with(|| {
                let idx = materials.len() as u32;
                materials.push(make_material(meta.color, key, opts.lit, opts.emissive));
                idx
            });
            let mesh_idx = meshes.len() as u32;
            meshes.push(Mesh {
                primitives: vec![Primitive {
                    attributes: Attributes { position: pos_acc, normal: norm_acc, texcoord_0: None },
                    indices: idx_acc,
                    material: Some(material),
                }],
            });
            stats.meshes += 1;
            stats.vertices += meta.nverts as usize;
            stats.triangles += meta.nidx as usize / 3;
            let small = meta.nverts <= u16::MAX as u32 + 1;
            meta.write = Some(StreamedWrite {
                pos_off: pos_len,
                norm_off: norm_len,
                idx_off: idx_len,
                vertex_offset,
                quant: quantize.then_some((q_center, q_half, small)),
            });
            if quantize {
                pos_len += meta.nverts as u64 * 8;
                norm_len += meta.nverts as u64 * 8;
                idx_len += meta.nidx as u64 * if small { 2 } else { 4 };
                // The in-memory chunker pads the index run to 4-byte alignment
                // after every mesh; mirror it so offsets and lengths agree.
                idx_len = idx_len.div_ceil(4) * 4;
            } else {
                pos_len += meta.nverts as u64 * 12;
                norm_len += meta.nverts as u64 * 12;
                idx_len += meta.nidx as u64 * 4;
            }
            if let Some((bucket, _)) = rep {
                rep_cache.insert(bucket, (mesh_idx, q_center, q_half));
            } else if shared {
                shared_cache.insert(flat_key, (mesh_idx, q_center, q_half));
            }
            (mesh_idx, q_center, q_half)
        } else if let Some((bucket, _)) = rep {
            rep_cache[&bucket]
        } else {
            shared_cache[&flat_key]
        };
        // An occurrence differs from its template by a rotation as often as by
        // a translation, so it needs the whole placement and not an offset.
        // `rep` is `Some` only where `bucket_of` was, which is only where
        // `meta.rep` was, so the placement is there by construction.
        let matrix = rep.map(|(_, group)| {
            // Indexed, not `?`. `emit` and `vertex_offset` above have already
            // committed to this mesh being in a group; falling back to `None`
            // here would place the template's geometry at this occurrence's
            // origin with no rotation, which is silent corruption. A miss is a
            // broken invariant and should say so.
            let slot = rep_of[&(mi as u32)] as usize;
            let (_, m_k) = reps[slot];
            occurrence_node_matrix_composed(
                m_k,
                &group.m_ref_inv,
                space,
                rtc_zup,
                site_zup.as_deref(),
                group.template_origin,
                scene_center,
            )
        });
        let occurrence = matrix.map(|m| (m, quantize.then_some((center, half))));
        let (translation, scale) = if matrix.is_some() {
            (None, None)
        } else if quantize {
            // Placement is pure translation, so it commutes with the dequant
            // translate: node = T(placement + center) · S(half).
            (
                Some([
                    placement[0] + center[0],
                    placement[1] + center[1],
                    placement[2] + center[2],
                ]),
                Some(half),
            )
        } else if shared {
            (
                placement.iter().any(|c| c.abs() > ifc_lite_geometry::math::tol::IDENTITY_EPS).then_some(placement),
                None,
            )
        } else {
            (None, None)
        };
        per_meta.push(Emitted { mesh_idx, translation, scale, occurrence });
    }
    for (meta, emitted) in metas.iter().zip(&per_meta) {
        let extras = node_extras(
            opts.include_metadata,
            meta.express_id,
            meta.ifc_type.as_ref(),
            meta.global_id.as_deref(),
            opts.model_id.as_deref(),
        );
        let node_idx = if let Some((matrix, dequant)) = emitted.occurrence {
            push_occurrence_node(&mut nodes, emitted.mesh_idx, matrix, dequant, extras)
        } else {
            nodes.push(Node {
                name: None,
                rotation: None,
                mesh: Some(emitted.mesh_idx),
                children: None,
                translation: emitted.translation,
                scale: emitted.scale,
                matrix: None,
                extras,
            });
            nodes.len() as u32 - 1
        };
        scene_parts.push(node_idx, meta.express_id, meta.global_id.as_deref());
    }
    stats.materials = materials.len();

    let bin_total = pos_len + norm_len + idx_len;
    // NOTE: the 4 GiB buffer/container limits are NOT asserted here — the caller
    // decides (typed `ExportError::TooLarge` in `try_export_glb_streaming_bounded*`,
    // a `fits_single_glb` verdict in `project_glb_size*`). The `bin_total as
    // u32` casts below therefore truncate on an oversize model, but that JSON is
    // only ever emitted when the size fits (an oversize plan is discarded), so
    // every path that actually produces bytes stays correct.
    let (buffers, buffer_views) = if bin_total == 0 && stats.meshes == 0 {
        (vec![Buffer { byte_length: 0, uri: None }], Vec::new())
    } else {
        (
            vec![Buffer { byte_length: bin_total as u32, uri: None }],
            vec![
                BufferView {
                    buffer: 0,
                    byte_offset: 0,
                    byte_length: pos_len as u32,
                    byte_stride: Some(if quantize { 8 } else { 12 }),
                    target: Some(34962),
                },
                BufferView {
                    buffer: 0,
                    byte_offset: pos_len as u32,
                    byte_length: norm_len as u32,
                    byte_stride: Some(if quantize { 8 } else { 12 }),
                    target: Some(34962),
                },
                BufferView {
                    buffer: 0,
                    byte_offset: (pos_len + norm_len) as u32,
                    byte_length: idx_len as u32,
                    byte_stride: None,
                    target: Some(34963),
                },
            ],
        )
    };

    let (root_translation, site_rotation) =
        scene_root(scene_center, space, rtc_zup, site_zup.as_deref());
    let scene_nodes = scene_parts.finish(&mut nodes, root_translation, site_rotation);

    let gltf = assemble_gltf_document(
        opts.include_metadata, (opts.lit, opts.emissive), opts.quantize, &stats,
        scene_nodes, nodes, meshes, materials, accessors,
        buffer_views, buffers, GltfTextures::default(),
    );
    let json = serde_json::to_vec(&gltf).expect("glTF JSON serializes");

    // Projected container size in u64 (see `glb_container_size`): this crate also
    // compiles to wasm32 (32-bit `usize`), so an oversize model must NOT truncate
    // here — the size has to stay a reliable > 4 GiB fail-fast signal.
    let total = glb_container_size(json.len() as u64, bin_total);

    let retained = retention.finish(&metas);
    BoundedGlbPlan { metas, json, pos_len, norm_len, bin_total, total, stats, retained }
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
