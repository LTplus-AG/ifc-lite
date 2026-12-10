// SPDX-License-Identifier: MPL-2.0
//! Pass 1B of the bounded single-GLB exporter: accessor/buffer layout simulation,
//! node placement planning, and glTF JSON serialization.

use std::sync::Arc;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::material_key::MaterialKey;
use ifc_lite_core::EntityIndex;
use ifc_lite_processing::MeshCoordinateSpace;

use super::bounded::{glb_container_size, BoundedGlbPlan, StreamedMeshMeta, StreamedWrite};
use super::bounded_collect::{
    build_rep_and_flat_groups, collect_bounded_metadata, RepBucket, RepGroup,
};
use super::element_nodes::SceneNodes;
use super::emit_mesh::{meta_quant_frame, push_planned_accessors};
use super::finish::SparseFinishes;
use super::material::{make_material, node_extras, push_occurrence_node, Dequant, FlatKey};
use super::matrix::occurrence_node_matrix_composed;
use super::nodes::{scene_root, site_restore};
use super::options::{GltfOptions, GltfStats};
use super::schema::{
    assemble_gltf_document, Accessor, Attributes, Buffer, BufferView, Material, Mesh, Node,
    Primitive,
};
use super::texture::GltfTextures;

struct EmittedPlan {
    mesh_idx: u32,
    translation: Option<[f64; 3]>,
    scale: Option<[f64; 3]>,
    occurrence: Option<([f32; 16], Option<Dequant>)>,
}

struct PlannedBuffers {
    accessors: Vec<Accessor>,
    meshes: Vec<Mesh>,
    materials: Vec<Material>,
    per_meta: Vec<EmittedPlan>,
    stats: GltfStats,
    pos_len: u64,
    norm_len: u64,
    idx_len: u64,
}

#[allow(clippy::too_many_arguments)]
fn emit_planned_mesh(
    meta: &mut StreamedMeshMeta,
    finish_bits: [u32; 2],
    vertex_offset: [f64; 3],
    (q_center, q_half): ([f64; 3], [f64; 3]),
    opts: &GltfOptions,
    accessors: &mut Vec<Accessor>,
    meshes: &mut Vec<Mesh>,
    materials: &mut Vec<Material>,
    material_map: &mut FxHashMap<MaterialKey, u32>,
    stats: &mut GltfStats,
    (pos_len, norm_len, idx_len): (&mut u64, &mut u64, &mut u64),
) -> u32 {
    let (pos_acc, norm_acc, idx_acc) = push_planned_accessors(
        accessors,
        meta,
        opts.quantize,
        q_center,
        q_half,
        vertex_offset,
        (*pos_len, *norm_len, *idx_len),
    );
    let key = MaterialKey::from_bits(meta.color, finish_bits);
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
        pos_off: *pos_len,
        norm_off: *norm_len,
        idx_off: *idx_len,
        vertex_offset,
        quant: opts.quantize.then_some((q_center, q_half, small)),
    });
    if opts.quantize {
        *pos_len += meta.nverts as u64 * 8;
        *norm_len += meta.nverts as u64 * 8;
        *idx_len += meta.nidx as u64 * if small { 2 } else { 4 };
        *idx_len = idx_len.div_ceil(4) * 4;
    } else {
        *pos_len += meta.nverts as u64 * 12;
        *norm_len += meta.nverts as u64 * 12;
        *idx_len += meta.nidx as u64 * 4;
    }
    mesh_idx
}

#[allow(clippy::too_many_arguments)]
fn plan_mesh_layouts(
    metas: &mut [StreamedMeshMeta],
    material_finishes: &SparseFinishes,
    reps: &[(u128, [f64; 16])],
    rep_of: &FxHashMap<u32, u32>,
    refused: &FxHashSet<u128>,
    rep_groups: &FxHashMap<RepBucket, RepGroup>,
    key_counts: &FxHashMap<FlatKey, u32>,
    scene_center: [f64; 3],
    (space, rtc_zup, site_zup): (MeshCoordinateSpace, [f64; 3], Option<&[f64]>),
    opts: &GltfOptions,
) -> PlannedBuffers {
    let mut rep_cache: FxHashMap<RepBucket, (u32, [f64; 3], [f64; 3])> = FxHashMap::default();
    let mut shared_cache: FxHashMap<FlatKey, (u32, [f64; 3], [f64; 3])> = FxHashMap::default();
    let mut accessors = Vec::new();
    let mut meshes = Vec::new();
    let mut materials = Vec::new();
    let mut material_map: FxHashMap<MaterialKey, u32> = FxHashMap::default();
    let mut stats = GltfStats {
        unverified_instance_groups: rep_groups
            .keys()
            .map(|&(rid, _)| rid)
            .collect::<FxHashSet<u128>>()
            .len(),
        ..GltfStats::default()
    };
    let (mut pos_len, mut norm_len, mut idx_len) = (0u64, 0u64, 0u64);
    let mut per_meta = Vec::with_capacity(metas.len());

    for (mi, meta) in metas.iter_mut().enumerate() {
        let finish_bits = material_finishes.bits_at(mi);
        let bucket = rep_of.get(&(mi as u32)).and_then(|&slot| {
            let rid = reps[slot as usize].0;
            (!refused.contains(&rid)).then(|| (rid, MaterialKey::from_bits(meta.color, finish_bits)))
        });
        let rep = bucket.and_then(|b| rep_groups.get(&b).map(|g| (b, g)));
        let placement = [
            meta.origin[0] - scene_center[0],
            meta.origin[1] - scene_center[1],
            meta.origin[2] - scene_center[2],
        ];
        let flat_key = (meta.key, finish_bits);
        let shared = key_counts.get(&flat_key).copied().unwrap_or(1) >= 2;
        let (q_center, q_half) = meta_quant_frame(meta);
        let emit = match rep {
            Some((_, group)) => mi == group.first,
            None => !(shared && shared_cache.contains_key(&flat_key)),
        };
        let vertex_offset =
            if shared || opts.quantize || rep.is_some() { [0.0; 3] } else { placement };
        let (mesh_idx, center, half) = if emit {
            let mesh_idx = emit_planned_mesh(
                meta,
                finish_bits,
                vertex_offset,
                (q_center, q_half),
                opts,
                &mut accessors,
                &mut meshes,
                &mut materials,
                &mut material_map,
                &mut stats,
                (&mut pos_len, &mut norm_len, &mut idx_len),
            );
            if let Some((b, _)) = rep {
                rep_cache.insert(b, (mesh_idx, q_center, q_half));
            } else if shared {
                shared_cache.insert(flat_key, (mesh_idx, q_center, q_half));
            }
            (mesh_idx, q_center, q_half)
        } else if let Some((b, _)) = rep {
            rep_cache[&b]
        } else {
            shared_cache[&flat_key]
        };

        let matrix = rep.map(|(_, group)| {
            let slot = rep_of[&(mi as u32)] as usize;
            occurrence_node_matrix_composed(
                reps[slot].1,
                &group.m_ref_inv,
                space,
                rtc_zup,
                site_zup,
                group.template_origin,
                scene_center,
            )
        });
        let occurrence = matrix.map(|m| (m, opts.quantize.then_some((center, half))));
        let (translation, scale) = if matrix.is_some() {
            (None, None)
        } else if opts.quantize {
            (
                Some([placement[0] + center[0], placement[1] + center[1], placement[2] + center[2]]),
                Some(half),
            )
        } else if shared {
            (
                placement
                    .iter()
                    .any(|c| c.abs() > ifc_lite_geometry::math::tol::IDENTITY_EPS)
                    .then_some(placement),
                None,
            )
        } else {
            (None, None)
        };
        per_meta.push(EmittedPlan { mesh_idx, translation, scale, occurrence });
    }
    stats.materials = materials.len();
    PlannedBuffers { accessors, meshes, materials, per_meta, stats, pos_len, norm_len, idx_len }
}

/// Pass 1 orchestrator: gather metadata, plan buffer layout and glTF JSON, and return
/// the [`BoundedGlbPlan`] for size inspection or writing.
pub(super) fn plan_bounded_glb(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
    retain_budget: u64,
) -> BoundedGlbPlan {
    let mut collected = collect_bounded_metadata(content, opts, &index, retain_budget);
    let (space, rtc_zup, site_zup) = site_restore(&collected.meta_result);
    let (refused, rep_groups, key_counts) = build_rep_and_flat_groups(
        &collected.metas,
        &collected.material_finishes,
        &collected.reps,
        &collected.rep_of,
    );
    let planned = plan_mesh_layouts(
        &mut collected.metas,
        &collected.material_finishes,
        &collected.reps,
        &collected.rep_of,
        &refused,
        &rep_groups,
        &key_counts,
        collected.scene_center,
        (space, rtc_zup, site_zup.as_deref()),
        opts,
    );

    let mut nodes: Vec<Node> = Vec::new();
    let mut scene_parts = SceneNodes::new(opts.name_by_global_id);
    for (meta, emitted) in collected.metas.iter().zip(&planned.per_meta) {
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

    let bin_total = planned.pos_len + planned.norm_len + planned.idx_len;
    let (buffers, buffer_views) = if bin_total == 0 && planned.stats.meshes == 0 {
        (vec![Buffer { byte_length: 0, uri: None }], Vec::new())
    } else {
        let stride = Some(if opts.quantize { 8 } else { 12 });
        (
            vec![Buffer { byte_length: bin_total as u32, uri: None }],
            vec![
                BufferView {
                    buffer: 0,
                    byte_offset: 0,
                    byte_length: planned.pos_len as u32,
                    byte_stride: stride,
                    target: Some(34962),
                },
                BufferView {
                    buffer: 0,
                    byte_offset: planned.pos_len as u32,
                    byte_length: planned.norm_len as u32,
                    byte_stride: stride,
                    target: Some(34962),
                },
                BufferView {
                    buffer: 0,
                    byte_offset: (planned.pos_len + planned.norm_len) as u32,
                    byte_length: planned.idx_len as u32,
                    byte_stride: None,
                    target: Some(34963),
                },
            ],
        )
    };

    let (root_translation, site_rotation) =
        scene_root(collected.scene_center, space, rtc_zup, site_zup.as_deref());
    let scene_nodes = scene_parts.finish(&mut nodes, root_translation, site_rotation);
    let gltf = assemble_gltf_document(
        opts.include_metadata,
        (opts.lit, opts.emissive),
        opts.quantize,
        &planned.stats,
        scene_nodes,
        nodes,
        planned.meshes,
        planned.materials,
        planned.accessors,
        buffer_views,
        buffers,
        GltfTextures::default(),
    );
    let json = serde_json::to_vec(&gltf).expect("glTF JSON serializes");
    let total = glb_container_size(json.len() as u64, bin_total);
    let retained = collected.retention.finish(&collected.metas);
    BoundedGlbPlan {
        metas: collected.metas,
        json,
        pos_len: planned.pos_len,
        norm_len: planned.norm_len,
        bin_total,
        total,
        stats: planned.stats,
        retained,
    }
}
