// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Phase 1 deduplication and per-instance column collection for optimized Parquet output.

use crate::services::parquet_instancing::{
    collate_rotation_aware_placements, mesh_geometry_key, rotation_zup_to_yup, MeshGeometryKey,
    IDENTITY_ROTATION,
};
use crate::services::parquet_schema::ABSENT_SOURCE_ID;
use crate::types::MeshData;
use ifc_lite_geometry::math::frame::zup_to_yup;
use rustc_hash::FxHashMap;

/// Material key for deduplication.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) struct MaterialKey {
    pub(super) r: u8,
    pub(super) g: u8,
    pub(super) b: u8,
    pub(super) a: u8,
}

impl MaterialKey {
    pub(super) fn from_color(color: &[f32; 4]) -> Self {
        let [r, g, b, a] = ifc_lite_processing::Rgba(*color).to_rgba8();
        Self { r, g, b, a }
    }
}

/// Parallel columns collected for the optimized Parquet instance table.
pub(super) struct InstanceColumns<'a> {
    pub(super) entity_ids: Vec<u32>,
    pub(super) ifc_types: Vec<&'a str>,
    pub(super) mesh_indices: Vec<u32>,
    pub(super) material_indices: Vec<u32>,
    pub(super) origin_x: Vec<f64>,
    pub(super) origin_y: Vec<f64>,
    pub(super) origin_z: Vec<f64>,
    pub(super) geometry_class: Vec<u8>,
    pub(super) geometry_item_ids: Vec<u32>,
    pub(super) material_ids: Vec<u32>,
    pub(super) finishes: [Vec<f32>; 2],
    pub(super) rotation: [Vec<f32>; 9],
    pub(super) emitted_non_identity_rotation: bool,
}

impl<'a> InstanceColumns<'a> {
    fn with_capacity(capacity: usize) -> Self {
        Self {
            entity_ids: Vec::with_capacity(capacity),
            ifc_types: Vec::with_capacity(capacity),
            mesh_indices: Vec::with_capacity(capacity),
            material_indices: Vec::with_capacity(capacity),
            origin_x: Vec::with_capacity(capacity),
            origin_y: Vec::with_capacity(capacity),
            origin_z: Vec::with_capacity(capacity),
            geometry_class: Vec::with_capacity(capacity),
            geometry_item_ids: Vec::with_capacity(capacity),
            material_ids: Vec::with_capacity(capacity),
            finishes: Default::default(),
            rotation: Default::default(),
            emitted_non_identity_rotation: false,
        }
    }
}

/// Deduplicated meshes, materials, and per-instance columns ready for table encoding.
pub(super) struct DeduplicatedScene<'a> {
    pub(super) unique_meshes: Vec<&'a MeshData>,
    pub(super) unique_materials: Vec<MaterialKey>,
    pub(super) instances: InstanceColumns<'a>,
}

/// Deduplicate meshes (content-hashed and rotation-aware) and materials across instances.
pub(super) fn deduplicate_scene<'a>(
    meshes: &'a [MeshData],
    baked_basis: Option<&ifc_lite_geometry::Matrix4<f64>>,
) -> DeduplicatedScene<'a> {
    // Rotation-aware dedup (#3575): occurrences of one representation at
    // DIFFERENT orientations. Content-hashing baked vertices (below) can
    // never merge these — rotation is baked into the vertex values.
    let rotated_placements = collate_rotation_aware_placements(meshes, baked_basis);

    let mut unique_meshes: Vec<&MeshData> = Vec::new();
    let mut mesh_lookup: FxHashMap<MeshGeometryKey, u32> = FxHashMap::default();
    // Rotation-aware groups key by the TEMPLATE's index in `meshes`, not by
    // content hash: the template geometry is what every occurrence in the
    // group was verified against.
    let mut template_lookup: FxHashMap<usize, u32> = FxHashMap::default();
    let mut unique_materials: Vec<MaterialKey> = Vec::new();
    let mut material_lookup: FxHashMap<MaterialKey, u32> = FxHashMap::default();

    // Per-instance placement + provenance (issue #1841). Dedup merges meshes
    // whose vertex buffers are bit-identical — which, in an origin-relative
    // frame, is exactly two occurrences of the same shape at DIFFERENT origins.
    // Without a per-instance origin those repeats all render at the shared
    // template coordinates ("N slabs collapse to one"). Carrying the origin (in
    // the same Y-up frame as the vertices) lets the client place each instance
    // via world = origin + template_position. Zero for world-baked meshes.
    //
    // `geometry_item_ids` / `material_ids` are PER INSTANCE, not per template
    // (#3215): the dedup key is vertex data, so two instances sharing a
    // template can come from different source items. `finishes` are per
    // instance too (#5984): the material table dedups COLOUR only, and two
    // instances of one colour can carry different authored finishes.
    // `rotation` is row-major 3x3, Y-up (#3575): world = origin +
    // R * template_position, with `emitted_non_identity_rotation` gating both
    // the wire version and the rotation columns' presence.
    let mut instances = InstanceColumns::with_capacity(meshes.len());

    for (mesh_index, mesh) in meshes.iter().enumerate() {
        let (mesh_idx, origin_yup, rotation_yup) = match rotated_placements.get(&mesh_index) {
            Some(placement) => {
                let template = &meshes[placement.template_mesh_index];
                let idx = *template_lookup
                    .entry(placement.template_mesh_index)
                    .or_insert_with(|| {
                        let idx = unique_meshes.len() as u32;
                        unique_meshes.push(template);
                        idx
                    });
                (
                    idx,
                    zup_to_yup(placement.origin_zup),
                    rotation_zup_to_yup(&placement.rotation_zup),
                )
            }
            None => {
                let geo_key = mesh_geometry_key(mesh);
                let idx = *mesh_lookup.entry(geo_key).or_insert_with(|| {
                    let idx = unique_meshes.len() as u32;
                    unique_meshes.push(mesh);
                    idx
                });
                (idx, zup_to_yup(mesh.origin), IDENTITY_ROTATION)
            }
        };

        let mat_key = MaterialKey::from_color(&mesh.color);
        let material_idx = *material_lookup.entry(mat_key).or_insert_with(|| {
            let idx = unique_materials.len() as u32;
            unique_materials.push(mat_key);
            idx
        });

        // Record instance. Origin is emitted in the same Z-up→Y-up frame as the
        // vertices (X stays, new Y = old Z, new Z = -old Y) so the client
        // reconstructs world = origin + R * template_position in Y-up.
        instances.entity_ids.push(mesh.express_id);
        instances.ifc_types.push(&mesh.ifc_type);
        instances.mesh_indices.push(mesh_idx);
        instances.material_indices.push(material_idx);
        instances.origin_x.push(origin_yup[0]);
        instances.origin_y.push(origin_yup[1]);
        instances.origin_z.push(origin_yup[2]);
        instances.geometry_class.push(mesh.geometry_class);
        instances
            .geometry_item_ids
            .push(mesh.geometry_item_id.unwrap_or(ABSENT_SOURCE_ID));
        instances
            .material_ids
            .push(mesh.material_id.unwrap_or(ABSENT_SOURCE_ID));
        for (col, value) in instances.finishes.iter_mut().zip(mesh.finish_wire()) {
            col.push(value);
        }
        instances.emitted_non_identity_rotation |= rotation_yup != IDENTITY_ROTATION;
        for (col, value) in instances.rotation.iter_mut().zip(rotation_yup.iter()) {
            col.push(*value);
        }
    }

    DeduplicatedScene {
        unique_meshes,
        unique_materials,
        instances,
    }
}
