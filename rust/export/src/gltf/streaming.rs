// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Multi-buffer streaming glTF exporter and shared streaming/GLB container sizing helpers.

use std::sync::Arc;

use rustc_hash::FxHashMap;

use crate::error::ExportError;
use crate::material_key::MaterialKey;
use ifc_lite_core::EntityIndex;
use ifc_lite_geometry::math::frame::zup_to_yup;
use ifc_lite_processing::style::SpecularMaterial;
use ifc_lite_processing::{process, MeshData, OnBatch, ProcessingRequest, ProcessingResult};

use super::build::{geometry_ok, MeshView};
use super::chunker::Chunker;
use super::element_nodes::SceneNodes;
use super::emit_mesh::{push_mesh, push_mesh_quantized};
use super::finish::{with_finishes, OnFinishedBatch};
use super::material::{node_extras, TypeInterner};
use super::nodes::{bounds_midpoint, scene_root, site_restore};
use super::options::{GltfOptions, GltfStats, VisibilityFilter};
use super::schema::{assemble_gltf_document, serialize_gltf_json, Accessor, Material, Mesh, Node};
use super::texture::GltfTextures;

/// One finished external buffer of a multi-buffer glTF export.
pub struct GltfBuffer {
    /// The buffer's `uri` in the `.gltf` — write it as a sibling file / S3 object.
    pub name: String,
    /// The `.bin` payload. Dropped after the sink returns, so peak memory stays bounded.
    pub bytes: Vec<u8>,
}

/// Export a model as a **multi-buffer glTF**: the `.gltf` JSON (returned) plus one
/// or more external `.bin` buffers, each kept under `chunk_cap` bytes (well below the
/// 4 GiB glTF limit), so a model of ANY size loads as one logical model. Each finished
/// buffer is handed to `sink` and dropped, so peak memory is ~one chunk, not the whole
/// model — this is the path for models too large for a single GLB (`try_export_glb*` stays
/// the smaller-model path). Compose with `GltfOptions.quantize` to shrink first.
///
/// Fail-closed like every GLB entry point: an empty visible mesh set is
/// [`ExportError::NoRenderGeometry`], never a `.gltf` with empty `meshes`,
/// `nodes` and `buffers` (glTF schema `minItems: 1`). Nothing reaches `sink`
/// in that case, because an empty chunk is never flushed (#7695,
/// EXPORT-GEOM-9).
///
/// A document carrying a non-finite number (placements about 1e39 m apart
/// bake past the f32 range) is [`ExportError::Serialization`], and a single
/// buffer past 4 GiB (one mesh larger than that) is [`ExportError::TooLarge`];
/// buffers already handed to `sink` are then incomplete (#14048).
pub fn export_gltf_streaming(
    content: &[u8],
    opts: &GltfOptions,
    chunk_cap: usize,
    sink: impl FnMut(GltfBuffer),
) -> Result<Vec<u8>, ExportError> {
    export_gltf_streaming_impl(content, opts, None, chunk_cap, sink)
}

/// Like [`export_gltf_streaming`] but reuses a pre-built entity index instead of
/// scanning `content` again on EACH of its two passes. A caller that already
/// built the index — e.g. to share with the attribute pass
/// ([`crate::stream_export_model_with_index`]) — passes it here to remove the
/// redundant SIMD scans on the large models this path targets (#1516). `index`
/// MUST come from [`build_entity_index`](crate::build_entity_index) over the same
/// `content`; output is byte-identical to [`export_gltf_streaming`].
pub fn export_gltf_streaming_with_index(
    content: &[u8],
    opts: &GltfOptions,
    index: Arc<EntityIndex>,
    chunk_cap: usize,
    sink: impl FnMut(GltfBuffer),
) -> Result<Vec<u8>, ExportError> {
    export_gltf_streaming_impl(content, opts, Some(index), chunk_cap, sink)
}

/// Pass 1 of the multi-buffer streaming export: compute the Y-up world AABB for
/// `scene_center` and capture `site_transform` / RTC metadata.
fn compute_streamed_scene_center(
    content: &[u8],
    stream_request: &impl Fn() -> ProcessingRequest,
    filter: &VisibilityFilter,
) -> (ProcessingResult, [f64; 3]) {
    let mut wmin = [f64::INFINITY; 3];
    let mut wmax = [f64::NEG_INFINITY; 3];
    // Pass 1's result carries `site_transform` and the RTC offset. Dropping it
    // is why this path kept emitting the site-local frame after the plain path
    // stopped, so the same file moved when it grew past the streaming
    // threshold.
    let meta_result = process(
        content,
        &stream_request(),
        &mut OnBatch::new(|batch, _, _| {
            for m in batch {
                if !filter.visible(m) {
                    continue;
                }
                let origin = zup_to_yup(m.origin);
                for p in m.positions.chunks_exact(3) {
                    let yp = zup_to_yup([p[0], p[1], p[2]]);
                    for k in 0..3 {
                        let w = yp[k] as f64 + origin[k];
                        wmin[k] = wmin[k].min(w);
                        wmax[k] = wmax[k].max(w);
                    }
                }
            }
        }),
    );
    let scene_center = if wmin[0].is_finite() {
        bounds_midpoint(wmin, wmax)
    } else {
        [0.0; 3]
    };
    (meta_result, scene_center)
}

/// Pass-2 accumulation state for streaming glTF chunk assembly.
struct StreamedAccumulator<'a> {
    accessors: Vec<Accessor>,
    meshes: Vec<Mesh>,
    nodes: Vec<Node>,
    materials: Vec<Material>,
    material_map: FxHashMap<MaterialKey, u32>,
    type_intern: TypeInterner,
    model_id: Option<Arc<str>>,
    scene_parts: SceneNodes,
    stats: GltfStats,
    ch: Chunker<'a>,
}

impl<'a> StreamedAccumulator<'a> {
    fn new(opts: &GltfOptions, ch: Chunker<'a>) -> Self {
        Self {
            accessors: Vec::new(),
            meshes: Vec::new(),
            nodes: Vec::new(),
            materials: Vec::new(),
            material_map: FxHashMap::default(),
            type_intern: TypeInterner::default(),
            model_id: opts.model_id.as_deref().map(Arc::from),
            scene_parts: SceneNodes::new(opts.name_by_global_id),
            stats: GltfStats {
                meshes: 0,
                vertices: 0,
                triangles: 0,
                materials: 0,
                unverified_instance_groups: 0,
            },
            ch,
        }
    }

    fn emit_mesh(
        &mut self,
        opts: &GltfOptions,
        m: &MeshData,
        finish: Option<SpecularMaterial>,
        y: &crate::frame::YUpScratch,
        scene_center: [f64; 3],
    ) {
        let view = MeshView {
            express_id: m.express_id,
            ifc_type: &m.ifc_type,
            global_id: m.global_id.as_deref(),
            positions: &y.positions,
            normals: &y.normals,
            indices: &m.indices,
            color: m.color,
            finish,
            origin: y.origin,
            instance: None,
            appearance: None,
        };
        let placement = [
            y.origin[0] - scene_center[0],
            y.origin[1] - scene_center[1],
            y.origin[2] - scene_center[2],
        ];
        let (mesh_idx, translation, scale) = if opts.quantize {
            let (mi, center, half) = push_mesh_quantized(
                &mut self.ch,
                &mut self.accessors,
                &mut self.meshes,
                &mut self.materials,
                &mut self.material_map,
                &view,
                opts.lit,
                opts.emissive,
                &mut self.stats,
            );
            (
                mi,
                Some([
                    placement[0] + center[0],
                    placement[1] + center[1],
                    placement[2] + center[2],
                ]),
                Some(half),
            )
        } else {
            let mi = push_mesh(
                &mut self.ch,
                &mut self.accessors,
                &mut self.meshes,
                &mut self.materials,
                &mut self.material_map,
                &view,
                placement,
                opts.lit,
                opts.emissive,
                &mut self.stats,
            );
            (mi, None, None)
        };
        let extras = if opts.include_metadata {
            let ifc_type = self.type_intern.intern(&m.ifc_type);
            node_extras(true, m.express_id, &ifc_type, m.global_id.clone(), self.model_id.as_ref())
        } else {
            None
        };
        let node_idx = self.nodes.len() as u32;
        self.nodes.push(Node {
            name: None,
            rotation: None,
            mesh: Some(mesh_idx),
            children: None,
            translation,
            scale,
            matrix: None,
            extras,
        });
        self.scene_parts.push(node_idx, m.express_id, m.global_id.as_deref());
    }
}

fn export_gltf_streaming_impl(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
    chunk_cap: usize,
    mut sink: impl FnMut(GltfBuffer),
) -> Result<Vec<u8>, ExportError> {
    opts.refuse_textures("multi-buffer glTF")?;
    // Bounded memory: drive the streaming geometry API with `retain_emitted_meshes: false`
    // so meshes are never accumulated — peak input is one batch, not the whole model.
    // Two passes over the same (deterministic) mesh stream:
    //   pass 1 — the Y-up world AABB for `scene_center` (a precision-centering device, so
    //            any value is correct; the exact one keeps baked f32 magnitudes small);
    //   pass 2 — bake + encode each mesh as a flat node into the chunker, dropping it.
    // Instancing/content-dedup is skipped: this path pushes every mesh with no
    // cache. World geometry is identical either way (instancing is only a dedup
    // of repeated placements), so what it costs is size, not correctness.
    // `plan_bounded_glb` -- the single-GLB bounded path -- does both; the
    // decision needs a plan rather than co-resident vertices, and that path
    // keeps one. This one does not.
    // A shared `index` (when present) is injected into BOTH passes' request so
    // neither re-scans `content` for its entity index (#1516).
    let stream_request = || streamed_request(opts, &index);
    let filter = VisibilityFilter::new(opts);
    let (meta_result, scene_center) =
        compute_streamed_scene_center(content, &stream_request, &filter);

    let mut yscratch = crate::frame::YUpScratch::new();
    let mut adapt = |name: String, bytes: Vec<u8>| sink(GltfBuffer { name, bytes });
    let ch = Chunker::new(if opts.quantize { 8 } else { 12 }, chunk_cap, Some(&mut adapt));
    let mut acc = StreamedAccumulator::new(opts, ch);

    process(
        content,
        &with_finishes(stream_request()),
        &mut OnFinishedBatch::new(|batch, finishes| {
            for (i, m) in batch.iter().enumerate() {
                if !filter.visible(m) || !geometry_ok(&m.positions, &m.normals, &m.indices) {
                    continue;
                }
                crate::frame::to_yup_verts_into(&mut yscratch, &m.positions, &m.normals, m.origin);
                let y = &yscratch;
                acc.emit_mesh(opts, m, finishes[i], y, scene_center);
            }
        }),
    );
    acc.stats.materials = acc.materials.len();
    // Decided before the final flush, so a refused export hands `sink` nothing.
    super::refuse_empty(&acc.stats)?;

    // Single root node carries the model-wide centre and parents every element node.
    let (root_translation, site_rotation) = {
        let (space, rtc_zup, site_zup) = site_restore(&meta_result);
        scene_root(scene_center, space, rtc_zup, site_zup.as_deref())
    };
    let scene_nodes = acc.scene_parts.finish(&mut acc.nodes, root_translation, site_rotation);
    acc.ch.flush();

    let (buffer_views, buffers) = acc.ch.take_buffers();
    let gltf = assemble_gltf_document(
        opts.include_metadata,
        (opts.lit, opts.emissive),
        opts.quantize,
        &acc.stats,
        scene_nodes,
        acc.nodes,
        acc.meshes,
        acc.materials,
        acc.accessors,
        buffer_views,
        buffers,
        GltfTextures::default(),
    );
    // Buffers already handed to `sink` stay there; the error says not to use them.
    acc.ch.refuse_oversize()?;
    super::refuse_non_finite(&gltf)?;
    serialize_gltf_json(&gltf)
}

/// The request each streamed pass of the bounded assemblers makes: batches are
/// consumed as they arrive and never retained, over the caller's shared entity
/// index when there is one (#1516).
pub(super) fn streamed_request(
    opts: &GltfOptions,
    index: &Option<Arc<EntityIndex>>,
) -> ProcessingRequest {
    let mut request = ProcessingRequest::default()
        .quality(opts.tessellation_quality)
        .layer_slicing(opts.layer_slicing)
        .retain_meshes(false);
    // glTF/GLB exports never read space/zone property sets or presentation
    // layers; skipping them avoids scanning/decoding those records every pass.
    // Keep the default 50-product batching so cut-cache representative
    // eligibility across chunk boundaries stays byte-identical to `origin/main`.
    let features = request.features.properties(false).presentation_layers(false);
    request = request.features(features);
    match index {
        Some(index) => request.index(index.clone()),
        None => request,
    }
}

/// Input-size threshold (bytes) above which `try_export_glb_with_stats` uses the
/// bounded streaming assembler instead of the in-memory instanced one.
/// `IFC_LITE_GLB_STREAM_THRESHOLD_MB` overrides on native (`0` disables
/// streaming entirely); wasm has no environment, so the default always applies
/// there — which is the point: the wasm path must never build the whole model
/// in memory for large inputs.
pub(super) fn glb_stream_threshold_bytes() -> usize {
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
pub(super) fn glb_container_size(json_len: u64, bin_total: u64) -> u64 {
    let json_pad = (4 - (json_len % 4)) % 4;
    let bin_pad = (4 - (bin_total % 4)) % 4;
    12 + 8 + (json_len + json_pad) + 8 + (bin_total + bin_pad)
}
