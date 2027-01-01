// SPDX-License-Identifier: MPL-2.0
//! In-memory glTF/GLB document assembly (`MeshView`, rep-identity collation, partitioning, orchestration).

use rustc_hash::FxHashMap;

use crate::material_key::MaterialKey;
use ifc_lite_geometry::{collate_refs_in_basis, InstanceMeshRef, InstanceMeta, InstanceTemplate, Matrix4};
use ifc_lite_processing::style::SpecularMaterial;
use ifc_lite_processing::MeshCoordinateSpace;

use super::build_emit::{emit_flat_gltf, emit_instanced_gltf};
use super::chunker::Chunker;
use super::element_nodes::SceneNodes;
use super::matrix::{affine_inverse, baked_basis_yup, compose_world_meta};
use super::nodes::scene_root;
use super::options::GltfStats;
use super::schema::{assemble_gltf_document, Accessor, Gltf, Material, Mesh, Node};
use super::texture::{TextureTable, ViewTexture};

/// A minimal borrowed view of one renderable mesh for glTF assembly — lets the
/// from-bytes path (`process_geometry`) and the from-meshes path share one assembler.
pub struct MeshView<'a> {
    pub express_id: u32,
    pub ifc_type: &'a str,
    pub global_id: Option<&'a str>,
    pub positions: &'a [f32],
    pub normals: &'a [f32],
    pub indices: &'a [u32],
    pub color: [f32; 4],
    pub origin: [f64; 3],
    pub instance: Option<&'a InstanceMeta>,
    pub appearance: Option<ViewTexture<'a>>,
    pub finish: Option<SpecularMaterial>,
}

impl MeshView<'_> {
    pub(super) fn material_key(&self) -> MaterialKey {
        MaterialKey::new(self.color, self.finish)
    }
}

pub(super) fn view_ok(v: &MeshView) -> bool {
    geometry_ok(v.positions, v.normals, v.indices)
}

/// The one geometry-sanity gate every glTF assembler applies (in-memory,
/// multi-buffer, and both bounded passes, which must agree mesh for mesh):
/// non-empty, matching normals, whole `TRIANGLES` (glTF 2.0 requires an index
/// count divisible by 3), and every index naming one of the mesh's own
/// vertices (§3.7.2.1; an out-of-range index is copied into the BIN chunk
/// verbatim, and in the quantized path also truncated to `u16`).
pub(super) fn geometry_ok(positions: &[f32], normals: &[f32], indices: &[u32]) -> bool {
    if indices.is_empty()
        || positions.len() < 9
        || !positions.len().is_multiple_of(3)
        || normals.len() != positions.len()
        || !indices.len().is_multiple_of(3)
    {
        return false;
    }
    // The max over the block rather than an early-exit `any`: the fold vectorises.
    let max_index = indices.iter().fold(0u32, |m, &i| m.max(i));
    (max_index as usize) < positions.len() / 3
}

/// One template, its exact occurrence indices, and its inverse world placement.
pub(super) type InstancedGltfGroup<'a> = (&'a InstanceTemplate, Vec<usize>, [f64; 16]);

#[allow(clippy::too_many_arguments)]
pub(super) fn build_gltf(
    views: &[MeshView],
    include_metadata: bool,
    model_id: Option<&str>,
    lit: bool,
    emissive: bool,
    space: MeshCoordinateSpace,
    rtc_zup: [f64; 3],
    site_zup: Option<&[f64]>,
    quantize: bool,
    ch: &mut Chunker,
) -> (Gltf, GltfStats) {
    let (lighting, frame) = ((lit, emissive), (space, rtc_zup, site_zup));
    build_gltf_with(
        views,
        include_metadata,
        model_id,
        lighting,
        frame,
        quantize,
        ch,
        TextureTable::default(),
        false,
    )
}

/// Centre of the emitted geometry in world coordinates, before the root transform.
fn gltf_scene_center(visible: &[&MeshView<'_>]) -> [f64; 3] {
    let mut wmin = [f64::INFINITY; 3];
    let mut wmax = [f64::NEG_INFINITY; 3];
    for v in visible {
        let o = v.origin;
        for p in v.positions.chunks_exact(3) {
            for k in 0..3 {
                let w = p[k] as f64 + o[k];
                if w < wmin[k] {
                    wmin[k] = w;
                }
                if w > wmax[k] {
                    wmax[k] = w;
                }
            }
        }
    }
    if visible.is_empty() {
        [0.0, 0.0, 0.0]
    } else {
        super::nodes::bounds_midpoint(wmin, wmax)
    }
}

/// Keep exact-bit instance members; route other members through the flat path.
fn partition_gltf_instances<'a>(
    visible: &[&MeshView<'_>],
    collated: &'a ifc_lite_geometry::Collated,
) -> (Vec<usize>, Vec<InstancedGltfGroup<'a>>) {
    let mut flat: Vec<usize> = collated.flat_indices.clone();
    let mut instanced: Vec<InstancedGltfGroup<'_>> = Vec::with_capacity(collated.templates.len());
    for template in &collated.templates {
        let (keep, drop): (Vec<usize>, Vec<usize>) = (0..template.occurrences.len()).partition(|&oi| {
            let mi = template.occurrences[oi].mesh_index;
            mi == template.template_index
                || visible[mi].instance.and_then(|m| m.canonical_transform).is_none()
        });
        let m_ref_inv = (keep.len() >= 2)
            .then(|| visible[template.template_index].instance)
            .flatten()
            .filter(|_| {
                keep.iter()
                    .all(|&oi| visible[template.occurrences[oi].mesh_index].instance.is_some())
            })
            .and_then(|ti| affine_inverse(&compose_world_meta(ti)));
        match m_ref_inv {
            Some(inv) => {
                flat.extend(drop.iter().map(|&oi| template.occurrences[oi].mesh_index));
                instanced.push((template, keep, inv));
            }
            None => flat.extend(template.occurrences.iter().map(|o| o.mesh_index)),
        }
    }
    (flat, instanced)
}

/// Collate renderable untextured occurrences in the baked Y-up frame.
fn collate_gltf_views(
    visible: &[&MeshView<'_>],
    space: MeshCoordinateSpace,
    rtc_zup: [f64; 3],
    site_zup: Option<&[f64]>,
) -> ifc_lite_geometry::Collated {
    let refs: Vec<InstanceMeshRef> = visible
        .iter()
        .map(|m| InstanceMeshRef {
            positions: m.positions,
            normals: m.normals,
            indices: m.indices,
            origin: m.origin,
            instance_meta: if m.appearance.is_some() { None } else { m.instance },
            entity_id: m.express_id,
            color: m.color,
            item_id: None,
        })
        .collect();
    let baked_basis = Matrix4::from_row_slice(&baked_basis_yup(space, rtc_zup, site_zup));
    collate_refs_in_basis(&refs, 2, [0.0, 0.0, 0.0], Some(&baked_basis))
}

/// [`build_gltf`] with prepared textures (#7955 J5).
#[allow(clippy::too_many_arguments)]
pub(super) fn build_gltf_with(
    views: &[MeshView],
    include_metadata: bool,
    model_id: Option<&str>,
    (lit, emissive): (bool, bool),
    (space, rtc_zup, site_zup): (MeshCoordinateSpace, [f64; 3], Option<&[f64]>),
    quantize: bool,
    ch: &mut Chunker,
    mut textures: TextureTable,
    name_by_global_id: bool,
) -> (Gltf, GltfStats) {
    let visible: Vec<&MeshView> = views.iter().filter(|v| view_ok(v)).collect();
    let scene_center = gltf_scene_center(&visible);

    let mut materials: Vec<Material> = Vec::new();
    let mut material_map: FxHashMap<MaterialKey, u32> = FxHashMap::default();
    let mut accessors: Vec<Accessor> = Vec::new();
    let mut meshes: Vec<Mesh> = Vec::new();
    let mut nodes: Vec<Node> = Vec::with_capacity(visible.len() + 1);
    let mut scene_parts = SceneNodes::with_capacity(name_by_global_id, visible.len());
    let mut stats = GltfStats::default();

    let collated = collate_gltf_views(&visible, space, rtc_zup, site_zup);
    let (flat, instanced) = partition_gltf_instances(&visible, &collated);

    emit_flat_gltf(
        &flat,
        &visible,
        scene_center,
        quantize,
        (lit, emissive),
        include_metadata,
        model_id,
        ch,
        &mut accessors,
        &mut meshes,
        &mut materials,
        &mut material_map,
        &mut textures,
        &mut stats,
        &mut nodes,
        &mut scene_parts,
    );
    emit_instanced_gltf(
        instanced,
        &visible,
        scene_center,
        (space, rtc_zup, site_zup),
        quantize,
        (lit, emissive),
        include_metadata,
        model_id,
        ch,
        &mut accessors,
        &mut meshes,
        &mut materials,
        &mut material_map,
        &mut stats,
        &mut nodes,
        &mut scene_parts,
    );
    stats.materials = materials.len();

    let (root_translation, site_rotation) = scene_root(scene_center, space, rtc_zup, site_zup);
    let scene_nodes = scene_parts.finish(&mut nodes, root_translation, site_rotation);
    ch.flush();
    textures.embed_images(ch);

    let (buffer_views, buffers) = ch.take_buffers();
    let gltf = assemble_gltf_document(
        include_metadata,
        (lit, emissive),
        quantize,
        &stats,
        scene_nodes,
        nodes,
        meshes,
        materials,
        accessors,
        buffer_views,
        buffers,
        textures.into_json(),
    );
    (gltf, stats)
}
