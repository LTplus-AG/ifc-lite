// SPDX-License-Identifier: MPL-2.0
//! One renderable mesh as the multi-buffer assembler reads it, and the check
//! every assembler makes before it writes a mesh.

use crate::material_key::MaterialKey;
use ifc_lite_processing::style::SpecularMaterial;

/// A borrowed Y-up mesh with its material.
pub(super) struct MeshView<'a> {
    pub(super) positions: &'a [f32],
    pub(super) normals: &'a [f32],
    pub(super) indices: &'a [u32],
    pub(super) color: [f32; 4],
    pub(super) finish: Option<SpecularMaterial>,
}

impl MeshView<'_> {
    pub(super) fn material_key(&self) -> MaterialKey {
        MaterialKey::new(self.color, self.finish)
    }
}

/// The one geometry-sanity gate every glTF assembler applies: non-empty, matching
/// normals, whole `TRIANGLES` (glTF 2.0 requires an index count divisible by 3),
/// and every index naming one of the mesh's own vertices (§3.7.2.1; the assemblers
/// read and write indices as they are).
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
