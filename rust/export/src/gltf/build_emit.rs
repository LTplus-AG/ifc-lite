// SPDX-License-Identifier: MPL-2.0
//! Flat and instanced mesh emission passes for the in-memory glTF builder.
//!
//! **Order.** Every flat part goes out before any instanced one, because a
//! template's occurrences are only known once the whole model is collated. The
//! bounded assembler (`bounded_emit`) streams, so it emits in mesh-stream order.
//! The same model can therefore list its nodes, meshes and materials (and, with
//! `name_by_global_id`, its element nodes) in a different order on each side of
//! the streaming threshold. Both orders are fixed and neither depends on hash
//! iteration. Aligning them would move the bytes of every instanced in-memory GLB
//! to change something glTF gives no meaning. Order is not the only difference:
//! the bounded path cannot run the #3666 reconstruction check (the KNOWN GAP in
//! `bounded_plan`), so a representation-identity collision can place other geometry.
//!
//! **Range.** A singleton's f32 bake and an occurrence's f32 matrix can leave the
//! f32 range when parts sit about 1e39 m apart. These passes write what they get;
//! every caller then refuses the document through `schema::non_finite_part`, as
//! the bounded and multi-buffer assemblers do (#14048, #14185). A quantized or
//! shared flat part is placed by an f64 node `translation` instead. Past
//! `f32::MAX` that is still a finite JSON number, so it is NOT refused.

use std::sync::Arc;

use rustc_hash::FxHashMap;

use crate::material_key::MaterialKey;
use ifc_lite_processing::MeshCoordinateSpace;

use super::build::{InstancedGltfGroup, MeshView};
use super::chunker::Chunker;
use super::element_nodes::SceneNodes;
use super::emit_mesh::{push_mesh, push_mesh_quantized};
use super::material::{attach_texture, geom_color_key, node_extras, push_occurrence_node, FlatKey, TypeInterner};
use super::matrix::OccurrenceMatrixBasis;
use super::options::GltfStats;
use super::schema::{Accessor, Material, Mesh, Node};
use super::texture::TextureTable;

/// Emit the flat remainder in the order `partition_gltf_instances` lists it
/// (parts with no usable instance metadata, then, group by group, the collated
/// occurrences left flat: a whole group, or those dropped from an instanced one),
/// sharing only safe untextured geometry.
#[allow(clippy::too_many_arguments)]
pub(super) fn emit_flat_gltf(
    flat: &[usize],
    visible: &[&MeshView<'_>],
    scene_center: [f64; 3],
    quantize: bool,
    (lit, emissive): (bool, bool),
    include_metadata: bool,
    model_id: Option<&str>,
    ch: &mut Chunker<'_>,
    accessors: &mut Vec<Accessor>,
    meshes: &mut Vec<Mesh>,
    materials: &mut Vec<Material>,
    material_map: &mut FxHashMap<MaterialKey, u32>,
    textures: &mut TextureTable,
    stats: &mut GltfStats,
    nodes: &mut Vec<Node>,
    scene_parts: &mut SceneNodes,
) {
    let flat_keys: Vec<FlatKey> = flat
        .iter()
        .map(|&i| {
            let mesh = visible[i];
            if mesh.appearance.is_some() {
                (0, [0, 0])
            } else {
                (
                    geom_color_key(mesh.positions, mesh.normals, mesh.indices, mesh.color),
                    mesh.material_key().finish_bits(),
                )
            }
        })
        .collect();
    let mut flat_counts: FxHashMap<FlatKey, u32> = FxHashMap::default();
    for (&k, &i) in flat_keys.iter().zip(flat) {
        if visible[i].appearance.is_none() {
            *flat_counts.entry(k).or_insert(0) += 1;
        }
    }
    let mut flat_cache: FxHashMap<FlatKey, (u32, [f64; 3], [f64; 3])> = FxHashMap::default();
    let mut type_intern = TypeInterner::default();
    let model_id: Option<Arc<str>> = model_id.map(Arc::from);
    for (j, &idx) in flat.iter().enumerate() {
        let mesh = visible[idx];
        let placement = [
            mesh.origin[0] - scene_center[0],
            mesh.origin[1] - scene_center[1],
            mesh.origin[2] - scene_center[2],
        ];
        let key = flat_keys[j];
        let shared = mesh.appearance.is_none() && flat_counts.get(&key).copied().unwrap_or(1) >= 2;
        let (mesh_idx, translation, scale) = if quantize {
            let (mi, center, half) = if shared {
                *flat_cache.entry(key).or_insert_with(|| {
                    push_mesh_quantized(
                        ch, accessors, meshes, materials, material_map, mesh, lit, emissive, stats,
                    )
                })
            } else {
                push_mesh_quantized(
                    ch, accessors, meshes, materials, material_map, mesh, lit, emissive, stats,
                )
            };
            (
                mi,
                Some([placement[0] + center[0], placement[1] + center[1], placement[2] + center[2]]),
                Some(half),
            )
        } else if shared {
            let (mi, _, _) = *flat_cache.entry(key).or_insert_with(|| {
                let mi = push_mesh(
                    ch,
                    accessors,
                    meshes,
                    materials,
                    material_map,
                    mesh,
                    [0.0, 0.0, 0.0],
                    lit,
                    emissive,
                    stats,
                );
                (mi, [0.0; 3], [0.0; 3])
            });
            let tr = placement
                .iter()
                .any(|c| c.abs() > ifc_lite_geometry::math::tol::IDENTITY_EPS)
                .then_some(placement);
            (mi, tr, None)
        } else {
            let mi = push_mesh(
                ch, accessors, meshes, materials, material_map, mesh, placement, lit, emissive, stats,
            );
            if let Some(appearance) = mesh.appearance {
                attach_texture(
                    ch,
                    accessors,
                    &mut meshes[mi as usize],
                    materials,
                    textures,
                    appearance,
                    mesh.color,
                    mesh.material_key(),
                    (lit, emissive),
                );
            }
            (mi, None, None)
        };
        let extras = if include_metadata {
            let ifc_type = type_intern.intern(mesh.ifc_type);
            node_extras(true, mesh.express_id, &ifc_type, mesh.global_id.map(str::to_owned), model_id.as_ref())
        } else {
            None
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
            extras,
        });
        scene_parts.push(node_idx, mesh.express_id, mesh.global_id);
    }
}

/// Emit one mesh per exact geometry and material bucket, then place its occurrences.
#[allow(clippy::too_many_arguments)]
pub(super) fn emit_instanced_gltf(
    instanced: Vec<InstancedGltfGroup<'_>>,
    visible: &[&MeshView<'_>],
    scene_center: [f64; 3],
    (space, rtc_zup, site_zup): (MeshCoordinateSpace, [f64; 3], Option<&[f64]>),
    quantize: bool,
    (lit, emissive): (bool, bool),
    include_metadata: bool,
    model_id: Option<&str>,
    ch: &mut Chunker<'_>,
    accessors: &mut Vec<Accessor>,
    meshes: &mut Vec<Mesh>,
    materials: &mut Vec<Material>,
    material_map: &mut FxHashMap<MaterialKey, u32>,
    stats: &mut GltfStats,
    nodes: &mut Vec<Node>,
    scene_parts: &mut SceneNodes,
) {
    let basis = OccurrenceMatrixBasis::new(space, rtc_zup, site_zup, scene_center);
    let mut type_intern = TypeInterner::default();
    let model_id: Option<Arc<str>> = model_id.map(Arc::from);
    for (template, keep, m_ref_inv) in instanced {
        let t_view = visible[template.template_index];
        let t_origin_yup = t_view.origin;
        // First-seen material order keeps emitted mesh/material/node order deterministic.
        let mut bucket_order: Vec<MaterialKey> = Vec::new();
        let mut by_material: FxHashMap<MaterialKey, Vec<usize>> = FxHashMap::default();
        for &oi in &keep {
            let key = visible[template.occurrences[oi].mesh_index].material_key();
            by_material
                .entry(key)
                .or_insert_with(|| {
                    bucket_order.push(key);
                    Vec::new()
                })
                .push(oi);
        }
        for key in &bucket_order {
            let bucket = &by_material[key];
            let bucket_view = visible[template.occurrences[bucket[0]].mesh_index];
            let tmpl_mesh = MeshView {
                express_id: t_view.express_id,
                ifc_type: t_view.ifc_type,
                global_id: t_view.global_id,
                positions: t_view.positions,
                normals: t_view.normals,
                indices: t_view.indices,
                color: bucket_view.color,
                finish: bucket_view.finish,
                origin: t_view.origin,
                instance: None,
                appearance: None,
            };
            let (mesh_idx, dequant) = if quantize {
                let (mi, center, half) = push_mesh_quantized(
                    ch, accessors, meshes, materials, material_map, &tmpl_mesh, lit, emissive, stats,
                );
                (mi, Some((center, half)))
            } else {
                let mi = push_mesh(
                    ch,
                    accessors,
                    meshes,
                    materials,
                    material_map,
                    &tmpl_mesh,
                    [0.0, 0.0, 0.0],
                    lit,
                    emissive,
                    stats,
                );
                (mi, None)
            };
            for &oi in bucket {
                let occ = &template.occurrences[oi];
                let occ_view = visible[occ.mesh_index];
                let occ_meta = occ_view.instance.expect("instanced occurrence has InstanceMeta");
                let matrix = basis.matrix(occ_meta, &m_ref_inv, t_origin_yup);
                let extras = if include_metadata {
                    let ifc_type = type_intern.intern(occ_view.ifc_type);
                    node_extras(
                        true,
                        occ_view.express_id,
                        &ifc_type,
                        occ_view.global_id.map(str::to_owned),
                        model_id.as_ref(),
                    )
                } else {
                    None
                };
                let node_idx = push_occurrence_node(nodes, mesh_idx, matrix, dequant, extras);
                scene_parts.push(node_idx, occ_view.express_id, occ_view.global_id);
            }
        }
    }
}
