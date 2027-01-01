// SPDX-License-Identifier: MPL-2.0
//! Simulation pass, accessor/node construction, and document assembly for bounded single-GLB export.

use std::sync::Arc;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::material_key::MaterialKey;

use super::bounded_plan::{GroupingPlan, Pass1Data, RepBucket};
use super::bounded_write::{BoundedGlbPlan, StreamedMeshMeta, StreamedWrite};
use super::chunker::indices_fit_u16;
use super::element_nodes::SceneNodes;
use super::material::{make_material, node_extras, push_occurrence_node, Dequant, FlatKey};
use super::matrix::OccurrenceMatrixBasis;
use super::nodes::scene_root;
use super::options::{GltfOptions, GltfStats};
use super::retention::ShapeArena;
use super::schema::{assemble_gltf_document, gltf_json_capacity, non_finite_part, Accessor, Attributes, Buffer, BufferView, Material, Mesh, Node, Primitive};
use super::streaming::glb_container_size;
use super::texture::GltfTextures;

struct Emitted {
    mesh_idx: u32,
    translation: Option<[f64; 3]>,
    scale: Option<[f64; 3]>,
    /// An instanced occurrence's placement, and its template's dequant when quantized.
    occurrence: Option<([f32; 16], Option<Dequant>)>,
}

#[derive(Default)]
struct EmitTables {
    accessors: Vec<Accessor>,
    meshes: Vec<Mesh>,
    materials: Vec<Material>,
    material_map: FxHashMap<MaterialKey, u32>,
    stats: GltfStats,
    /// bucket -> (mesh_idx, dequant center, dequant half) of the TEMPLATE: every
    /// occurrence dequantizes the template's bytes, not its own bbox.
    rep_cache: FxHashMap<RepBucket, (u32, [f64; 3], [f64; 3])>,
    /// key -> (mesh_idx, dequant center, dequant half). center/half are always
    /// the mesh's local-bbox frame; the f32 path ignores them (node scale stays
    /// None), the quantized path folds them into the node (mirrors build_gltf's
    /// flat_cache).
    shared_cache: FxHashMap<FlatKey, (u32, [f64; 3], [f64; 3])>,
    pos_len: u64,
    norm_len: u64,
    idx_len: u64,
}

pub(super) fn assemble_bounded_plan(
    opts: &GltfOptions,
    mut pass1: Pass1Data,
    grouping: GroupingPlan,
) -> BoundedGlbPlan {
    // ── Build the glTF JSON (mirrors build_gltf's flat branch exactly) ──────

    // Rep-identity instancing, which this path used to give up on because it
    // "needs every occurrence co-resident". The vertex data does; the decision
    // does not. `collate_refs` reads nothing off a mesh's geometry but its
    // length, so what a group needs is an identity and a placement, and those
    // fit in the plan this path already keeps.
    //
    // Quantized too: the occurrence gets the nested dequant node
    // `push_occurrence_node` builds for both assemblers.
    let mut tables = EmitTables::default();
    // Every group this path instances is instanced unverified; see the field's
    // docs and the KNOWN GAP note in `bounded_plan`. Counted per REP IDENTITY, not
    // per bucket: a bucket is (identity, material) because a glTF material rides
    // the primitive, so one shape in two colours is two buckets — but it is one
    // identity, and the identity is the thing the unverified substitution is
    // made on the strength of. Counting buckets reported the same unchecked
    // hash more than once and inflated the figure against its own doc comment.
    tables.stats.unverified_instance_groups = grouping.rep_groups.keys()
        .map(|&(rid, _)| rid).collect::<FxHashSet<u128>>().len();

    // One simulation pass (`plan_mesh_writes`) computes the run lengths and
    // emits each accessor against a stable bufferView index (0/1/2) at its
    // running per-run byte offset.
    // Emission order = stream order, geometry emitted on a shared key's FIRST
    // occurrence only — identical to the in-memory flat pass.
    let per_meta = plan_mesh_writes(&mut pass1, &grouping, opts, &mut tables);
    let (nodes, scene_nodes) = emit_scene_nodes(&mut pass1, &per_meta, opts);
    tables.stats.materials = tables.materials.len();

    let bin_total = tables.pos_len + tables.norm_len + tables.idx_len;
    let (buffers, buffer_views) = build_buffer_views(
        tables.pos_len, tables.norm_len, tables.idx_len, tables.stats.meshes, opts.quantize,
    );

    let gltf = assemble_gltf_document(
        opts.include_metadata, (opts.lit, opts.emissive), opts.quantize, &tables.stats,
        scene_nodes, nodes, tables.meshes, tables.materials, tables.accessors,
        buffer_views, buffers, GltfTextures::default(),
    );
    // A singleton baked past the f32 range, or an occurrence matrix that
    // overflows it, would serialize as `null`; the caller refuses it.
    let non_finite = non_finite_part(&gltf);
    let mut json = Vec::with_capacity(gltf_json_capacity(&gltf));
    let Ok(()) = serde_json::to_writer(&mut json, &gltf) else {
        unreachable!("glTF JSON serializes")
    };

    // Projected container size in u64 (see `glb_container_size`): this crate also
    // compiles to wasm32 (32-bit `usize`), so an oversize model must NOT truncate
    // here — the size has to stay a reliable > 4 GiB fail-fast signal.
    let total = glb_container_size(json.len() as u64, bin_total);

    let (retained, arena) = match pass1.retention.finish(&pass1.metas) {
        Some((shapes, arena)) => (Some(shapes), arena),
        None => (None, ShapeArena::default()),
    };
    BoundedGlbPlan {
        metas: pass1.metas, json, pos_len: tables.pos_len, norm_len: tables.norm_len,
        bin_total, total, stats: tables.stats, non_finite, retained, arena,
    }
}

fn local_dequant_frame(local_min: [f32; 3], local_max: [f32; 3]) -> ([f64; 3], [f64; 3]) {
    let (mut c, mut h) = ([0.0f64; 3], [1.0f64; 3]);
    for k in 0..3 {
        let (lo, hi) = (local_min[k] as f64, local_max[k] as f64);
        c[k] = (lo + hi) * 0.5;
        let hh = (hi - lo) * 0.5;
        if hh > 0.0 {
            h[k] = hh;
        }
    }
    (c, h)
}

fn push_mesh_accessors(
    meta: &StreamedMeshMeta,
    quant: Option<([f64; 3], [f64; 3])>,
    vertex_offset: [f64; 3],
    tables: &mut EmitTables,
) -> (u32, u32, u32) {
    let (component_type, normalized, idx_component_type, pos_min, pos_max) = match quant {
        Some((q_center, q_half)) => {
            // Quantize is monotone per axis, so the accessor min/max are the
            // quantized local bbox corners in closed form.
            let q1 = |v: f32, k: usize| -> f32 {
                let n = ((v as f64 - q_center[k]) / q_half[k]).clamp(-1.0, 1.0);
                ((n * 32767.0).round() as i16) as f32
            };
            let qv = |v: [f32; 3]| [q1(v[0], 0), q1(v[1], 1), q1(v[2], 2)];
            let small = indices_fit_u16(meta.nverts);
            (5122, Some(true), if small { 5123 } else { 5125 }, qv(meta.local_min), qv(meta.local_max))
        }
        None => {
            let bake = |local: [f32; 3]| -> [f32; 3] {
                [
                    (local[0] as f64 + vertex_offset[0]) as f32,
                    (local[1] as f64 + vertex_offset[1]) as f32,
                    (local[2] as f64 + vertex_offset[2]) as f32,
                ]
            };
            (5126, None, 5125, bake(meta.local_min), bake(meta.local_max))
        }
    };
    let pos_acc = tables.accessors.len() as u32;
    tables.accessors.push(Accessor {
        buffer_view: 0, byte_offset: tables.pos_len as u32, component_type, count: meta.nverts,
        ty: "VEC3", normalized, min: Some(pos_min), max: Some(pos_max),
    });
    let norm_acc = tables.accessors.len() as u32;
    tables.accessors.push(Accessor {
        buffer_view: 1, byte_offset: tables.norm_len as u32, component_type, count: meta.nverts,
        ty: "VEC3", normalized, min: None, max: None,
    });
    let idx_acc = tables.accessors.len() as u32;
    tables.accessors.push(Accessor {
        buffer_view: 2, byte_offset: tables.idx_len as u32, component_type: idx_component_type,
        count: meta.nidx, ty: "SCALAR", normalized: None, min: None, max: None,
    });
    (pos_acc, norm_acc, idx_acc)
}

fn node_placement(
    has_matrix: bool, quantize: bool, shared: bool,
    placement: [f64; 3], center: [f64; 3], half: [f64; 3],
) -> (Option<[f64; 3]>, Option<[f64; 3]>) {
    if has_matrix {
        (None, None)
    } else if quantize {
        // Placement is pure translation, so it commutes with the dequant
        // translate: node = T(placement + center) · S(half).
        (Some([placement[0] + center[0], placement[1] + center[1], placement[2] + center[2]]), Some(half))
    } else if shared {
        (placement.iter().any(|c| c.abs() > ifc_lite_geometry::math::tol::IDENTITY_EPS).then_some(placement), None)
    } else {
        (None, None)
    }
}

fn plan_mesh_writes(
    pass1: &mut Pass1Data,
    grouping: &GroupingPlan,
    opts: &GltfOptions,
    tables: &mut EmitTables,
) -> Vec<Emitted> {
    let Pass1Data { metas, material_finishes, reps, rep_of, scene_center, space, rtc_zup, site_zup, .. } = pass1;
    let quantize = opts.quantize;
    let basis = OccurrenceMatrixBasis::new(*space, *rtc_zup, site_zup.as_deref(), *scene_center);
    let mut per_meta: Vec<Emitted> = Vec::with_capacity(metas.len());
    for (mi, meta) in metas.iter_mut().enumerate() {
        // The bucket is the shape's identity, and it is also what the mesh
        // cache is keyed on, so carry both (plus the rep slot) rather than
        // looking `rep_of` up twice.
        let rep = grouping
            .bucket_of(mi, meta, reps, rep_of, material_finishes)
            .and_then(|(b, slot)| grouping.rep_groups.get(&b).map(|g| (b, g, slot)));
        let placement = [
            meta.origin[0] - scene_center[0],
            meta.origin[1] - scene_center[1],
            meta.origin[2] - scene_center[2],
        ];
        let flat_key = (meta.key, material_finishes.bits_at(mi));
        let shared = grouping.key_counts.get(&flat_key).copied().unwrap_or(1) >= 2;
        // Per-mesh dequant frame (quantized layout): centre + half-extent of the
        // LOCAL bbox, degenerate axes guarded to 1, exactly as push_mesh_quantized.
        let (q_center, q_half) = local_dequant_frame(meta.local_min, meta.local_max);
        // A shape's geometry goes out once, on its bucket's template. Every
        // other occurrence of it emits a node and no bytes.
        let emit = match rep {
            Some((_, group, _)) => mi == group.first,
            None => !(shared && tables.shared_cache.contains_key(&flat_key)),
        };
        // f32 path only: singletons bake world-minus-centre into the vertices.
        // A shared shape stays in its own frame, because what places it is the
        // node, and for an instanced occurrence that node is a full matrix.
        let vertex_offset = if shared || quantize || rep.is_some() { [0.0, 0.0, 0.0] } else { placement };
        let (mesh_idx, center, half) = if emit {
            let (pos_acc, norm_acc, idx_acc) =
                push_mesh_accessors(meta, quantize.then_some((q_center, q_half)), vertex_offset, tables);
            let key = MaterialKey::from_bits(meta.color, material_finishes.bits_at(mi));
            let material = *tables.material_map.entry(key).or_insert_with(|| {
                let idx = tables.materials.len() as u32;
                tables.materials.push(make_material(meta.color, key, opts.lit, opts.emissive));
                idx
            });
            let mesh_idx = tables.meshes.len() as u32;
            tables.meshes.push(Mesh {
                primitives: vec![Primitive {
                    attributes: Attributes { position: pos_acc, normal: norm_acc, texcoord_0: None },
                    indices: idx_acc,
                    material: Some(material),
                }],
            });
            tables.stats.meshes += 1;
            tables.stats.vertices += meta.nverts as usize;
            tables.stats.triangles += meta.nidx as usize / 3;
            let small = indices_fit_u16(meta.nverts);
            meta.write = Some(StreamedWrite {
                pos_off: tables.pos_len, norm_off: tables.norm_len, idx_off: tables.idx_len,
                vertex_offset, quant: quantize.then_some((q_center, q_half, small)),
            });
            if quantize {
                tables.pos_len += meta.nverts as u64 * 8;
                tables.norm_len += meta.nverts as u64 * 8;
                tables.idx_len += meta.nidx as u64 * if small { 2 } else { 4 };
                // The in-memory chunker pads the index run to 4-byte alignment
                // after every mesh; mirror it so offsets and lengths agree.
                tables.idx_len = tables.idx_len.div_ceil(4) * 4;
            } else {
                tables.pos_len += meta.nverts as u64 * 12;
                tables.norm_len += meta.nverts as u64 * 12;
                tables.idx_len += meta.nidx as u64 * 4;
            }
            if let Some((bucket, _, _)) = rep {
                tables.rep_cache.insert(bucket, (mesh_idx, q_center, q_half));
            } else if shared {
                tables.shared_cache.insert(flat_key, (mesh_idx, q_center, q_half));
            }
            (mesh_idx, q_center, q_half)
        } else if let Some((bucket, _, _)) = rep {
            tables.rep_cache[&bucket]
        } else {
            tables.shared_cache[&flat_key]
        };
        // An occurrence differs from its template by a rotation as often as by
        // a translation, so it needs the whole placement and not an offset.
        // `rep` carries the validated `slot` returned by `bucket_of`.
        let matrix = rep.map(|(_, group, slot)| {
            let (_, m_k) = reps[slot];
            basis.matrix_composed(m_k, &group.m_ref_inv, group.template_origin)
        });
        let occurrence = matrix.map(|m| (m, quantize.then_some((center, half))));
        let (translation, scale) = node_placement(
            matrix.is_some(), quantize, shared, placement, center, half,
        );
        per_meta.push(Emitted { mesh_idx, translation, scale, occurrence });
    }
    per_meta
}

fn emit_scene_nodes(
    pass1: &mut Pass1Data,
    per_meta: &[Emitted],
    opts: &GltfOptions,
) -> (Vec<Node>, Vec<u32>) {
    let mut nodes: Vec<Node> = Vec::with_capacity(pass1.metas.len() + 1);
    let mut scene_parts = SceneNodes::with_capacity(opts.name_by_global_id, pass1.metas.len());
    let model_id: Option<Arc<str>> = opts.model_id.as_deref().map(Arc::from);
    for (meta, emitted) in pass1.metas.iter_mut().zip(per_meta) {
        let (extras_gid, scene_gid) = match (opts.include_metadata, opts.name_by_global_id) {
            (true, true) => {
                let gid = meta.global_id.take();
                (gid.clone(), gid)
            }
            (true, false) => (meta.global_id.take(), None),
            (false, true) => (None, meta.global_id.take()),
            (false, false) => (None, None),
        };
        let extras = node_extras(
            opts.include_metadata, meta.express_id, &meta.ifc_type,
            extras_gid, model_id.as_ref(),
        );
        let node_idx = if let Some((matrix, dequant)) = emitted.occurrence {
            push_occurrence_node(&mut nodes, emitted.mesh_idx, matrix, dequant, extras)
        } else {
            nodes.push(Node {
                name: None, rotation: None, mesh: Some(emitted.mesh_idx), children: None,
                translation: emitted.translation, scale: emitted.scale, matrix: None, extras,
            });
            nodes.len() as u32 - 1
        };
        scene_parts.push(node_idx, meta.express_id, scene_gid.as_deref());
    }
    let (root_translation, site_rotation) = scene_root(
        pass1.scene_center, pass1.space, pass1.rtc_zup, pass1.site_zup.as_deref(),
    );
    let scene_nodes = scene_parts.finish(&mut nodes, root_translation, site_rotation);
    (nodes, scene_nodes)
}

fn build_buffer_views(
    pos_len: u64, norm_len: u64, idx_len: u64, mesh_count: usize, quantize: bool,
) -> (Vec<Buffer>, Vec<BufferView>) {
    let bin_total = pos_len + norm_len + idx_len;
    // NOTE: the 4 GiB buffer/container limits are NOT asserted here — the caller
    // decides (typed `ExportError::TooLarge` in `try_export_glb_streaming_bounded*`,
    // a `fits_single_glb` verdict in `project_glb_size*`). The `bin_total as
    // u32` casts below therefore truncate on an oversize model, but that JSON is
    // only ever emitted when the size fits (an oversize plan is discarded), so
    // every path that actually produces bytes stays correct.
    if bin_total == 0 && mesh_count == 0 {
        (vec![Buffer { byte_length: 0, uri: None }], Vec::new())
    } else {
        (
            vec![Buffer { byte_length: bin_total as u32, uri: None }],
            vec![
                BufferView {
                    buffer: 0, byte_offset: 0, byte_length: pos_len as u32,
                    byte_stride: Some(if quantize { 8 } else { 12 }), target: Some(34962),
                },
                BufferView {
                    buffer: 0, byte_offset: pos_len as u32, byte_length: norm_len as u32,
                    byte_stride: Some(if quantize { 8 } else { 12 }), target: Some(34962),
                },
                BufferView {
                    buffer: 0, byte_offset: (pos_len + norm_len) as u32, byte_length: idx_len as u32,
                    byte_stride: None, target: Some(34963),
                },
            ],
        )
    }
}
