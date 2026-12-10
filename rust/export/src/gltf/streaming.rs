// SPDX-License-Identifier: MPL-2.0
//! Multi-buffer streaming glTF export (`export_gltf_streaming*`).

use std::sync::Arc;

use rustc_hash::FxHashMap;

use crate::error::ExportError;
use crate::material_key::MaterialKey;
use ifc_lite_core::EntityIndex;
use ifc_lite_processing::{process, OnBatch, ProcessingResult};

use super::bounded::streamed_request;
use super::build::{view_ok, MeshView};
use super::chunker::Chunker;
use super::element_nodes::SceneNodes;
use super::emit_mesh::{push_mesh, push_mesh_quantized};
use super::finish::{with_finishes, OnFinishedBatch};
use super::material::node_extras;
use super::nodes::{bounds_midpoint, scene_root, site_restore};
use super::options::{GltfOptions, GltfStats, VisibilityFilter};
use super::refuse_empty;
use super::schema::{assemble_gltf_document, Accessor, Material, Mesh, Node};
use super::texture::GltfTextures;

/// One finished external buffer of a multi-buffer glTF export.
pub struct GltfBuffer {
    /// The buffer's `uri` in the `.gltf` — write it as a sibling file / S3 object.
    pub name: String,
    /// The `.bin` payload. Dropped after the sink returns, so peak memory stays bounded.
    pub bytes: Vec<u8>,
}

/// Export a model as a **multi-buffer glTF**: the `.gltf` JSON (returned) plus one
/// or more external `.bin` buffers, each kept under `chunk_cap` bytes.
pub fn export_gltf_streaming(
    content: &[u8],
    opts: &GltfOptions,
    chunk_cap: usize,
    sink: impl FnMut(GltfBuffer),
) -> Result<Vec<u8>, ExportError> {
    export_gltf_streaming_impl(content, opts, None, chunk_cap, sink)
}

/// Like [`export_gltf_streaming`] but reuses a pre-built entity index across both passes (#1516).
pub fn export_gltf_streaming_with_index(
    content: &[u8],
    opts: &GltfOptions,
    index: Arc<EntityIndex>,
    chunk_cap: usize,
    sink: impl FnMut(GltfBuffer),
) -> Result<Vec<u8>, ExportError> {
    export_gltf_streaming_impl(content, opts, Some(index), chunk_cap, sink)
}

/// Pass 1: measure the Y-up world AABB for `scene_center` and capture the frame metadata.
fn measure_streaming_scene_center(
    content: &[u8],
    opts: &GltfOptions,
    index: &Option<Arc<EntityIndex>>,
    filter: &VisibilityFilter,
    yscratch: &mut crate::frame::YUpScratch,
) -> (ProcessingResult, [f64; 3]) {
    let mut wmin = [f64::INFINITY; 3];
    let mut wmax = [f64::NEG_INFINITY; 3];
    let meta_result = process(
        content,
        &streamed_request(opts, index),
        &mut OnBatch::new(|batch, _, _| {
            for m in batch {
                if !filter.visible(m) {
                    continue;
                }
                crate::frame::to_yup_into(yscratch, &m.positions, &m.normals, &m.indices, m.origin);
                let y = &*yscratch;
                for p in y.positions.chunks_exact(3) {
                    for k in 0..3 {
                        let w = p[k] as f64 + y.origin[k];
                        wmin[k] = wmin[k].min(w);
                        wmax[k] = wmax[k].max(w);
                    }
                }
            }
        }),
    );
    let scene_center = if wmin[0].is_finite() { bounds_midpoint(wmin, wmax) } else { [0.0; 3] };
    (meta_result, scene_center)
}

struct StreamedSceneState {
    accessors: Vec<Accessor>,
    meshes: Vec<Mesh>,
    nodes: Vec<Node>,
    materials: Vec<Material>,
    scene_parts: SceneNodes,
    stats: GltfStats,
}

/// Pass 2: stream meshes straight into the chunked binary writer and record glTF nodes.
fn stream_mesh_batches(
    content: &[u8],
    opts: &GltfOptions,
    index: &Option<Arc<EntityIndex>>,
    filter: &VisibilityFilter,
    yscratch: &mut crate::frame::YUpScratch,
    scene_center: [f64; 3],
    ch: &mut Chunker<'_>,
) -> StreamedSceneState {
    let mut accessors: Vec<Accessor> = Vec::new();
    let mut meshes: Vec<Mesh> = Vec::new();
    let mut nodes: Vec<Node> = Vec::new();
    let mut materials: Vec<Material> = Vec::new();
    let mut material_map: FxHashMap<MaterialKey, u32> = FxHashMap::default();
    let mut scene_parts = SceneNodes::new(opts.name_by_global_id);
    let mut stats = GltfStats::default();

    process(
        content,
        &with_finishes(streamed_request(opts, index)),
        &mut OnFinishedBatch::new(|batch, finishes| {
            for (i, m) in batch.iter().enumerate() {
                if !filter.visible(m) {
                    continue;
                }
                crate::frame::to_yup_into(yscratch, &m.positions, &m.normals, &m.indices, m.origin);
                let y = &*yscratch;
                let view = MeshView {
                    express_id: m.express_id,
                    ifc_type: &m.ifc_type,
                    global_id: m.global_id.as_deref(),
                    positions: &y.positions,
                    normals: &y.normals,
                    indices: &y.indices,
                    color: m.color,
                    finish: finishes[i],
                    origin: y.origin,
                    instance: None,
                    appearance: None,
                };
                if !view_ok(&view) {
                    continue;
                }
                let placement = [
                    y.origin[0] - scene_center[0],
                    y.origin[1] - scene_center[1],
                    y.origin[2] - scene_center[2],
                ];
                let (mesh_idx, translation, scale) = if opts.quantize {
                    let (mi, center, half) = push_mesh_quantized(
                        ch,
                        &mut accessors,
                        &mut meshes,
                        &mut materials,
                        &mut material_map,
                        &view,
                        opts.lit,
                        opts.emissive,
                        &mut stats,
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
                        ch,
                        &mut accessors,
                        &mut meshes,
                        &mut materials,
                        &mut material_map,
                        &view,
                        placement,
                        opts.lit,
                        opts.emissive,
                        &mut stats,
                    );
                    (mi, None, None)
                };
                let node_idx = nodes.len() as u32;
                nodes.push(Node {
                    name: None,
                    rotation: None,
                    mesh: Some(mesh_idx),
                    children: None,
                    translation,
                    scale,
                    matrix: None,
                    extras: node_extras(
                        opts.include_metadata,
                        m.express_id,
                        &m.ifc_type,
                        m.global_id.as_deref(),
                        opts.model_id.as_deref(),
                    ),
                });
                scene_parts.push(node_idx, m.express_id, m.global_id.as_deref());
            }
        }),
    );
    stats.materials = materials.len();
    StreamedSceneState { accessors, meshes, nodes, materials, scene_parts, stats }
}

fn export_gltf_streaming_impl(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
    chunk_cap: usize,
    mut sink: impl FnMut(GltfBuffer),
) -> Result<Vec<u8>, ExportError> {
    opts.refuse_textures("multi-buffer glTF")?;
    let filter = VisibilityFilter::new(opts);
    let mut yscratch = crate::frame::YUpScratch::new();
    let (meta_result, scene_center) =
        measure_streaming_scene_center(content, opts, &index, &filter, &mut yscratch);

    let mut adapt = |name: String, bytes: Vec<u8>| sink(GltfBuffer { name, bytes });
    let mut ch = Chunker::new(if opts.quantize { 8 } else { 12 }, chunk_cap, Some(&mut adapt));
    let mut state =
        stream_mesh_batches(content, opts, &index, &filter, &mut yscratch, scene_center, &mut ch);

    // Decided before the final flush, so a refused export hands `sink` nothing.
    refuse_empty(&state.stats)?;

    let (space, rtc_zup, site_zup) = site_restore(&meta_result);
    let (root_translation, site_rotation) =
        scene_root(scene_center, space, rtc_zup, site_zup.as_deref());
    let scene_nodes = state.scene_parts.finish(&mut state.nodes, root_translation, site_rotation);
    ch.flush();

    let (buffer_views, buffers) = ch.take_buffers();
    let gltf = assemble_gltf_document(
        opts.include_metadata,
        (opts.lit, opts.emissive),
        opts.quantize,
        &state.stats,
        scene_nodes,
        state.nodes,
        state.meshes,
        state.materials,
        state.accessors,
        buffer_views,
        buffers,
        GltfTextures::default(),
    );
    Ok(serde_json::to_vec(&gltf).expect("glTF JSON serializes"))
}
