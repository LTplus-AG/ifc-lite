// SPDX-License-Identifier: MPL-2.0
//! Close the gaps of a finished element whose faces store one corner twice (#14824).
//!
//! Every produced element passes [`close`] where it is published, and every copy of a
//! shared shape that becomes a mesh of its own passes [`close_copy`]. Nothing else makes
//! the meshes that ship.
use super::*;
use ifc_lite_geometry::{join_rounding_gaps, ElementPart};

/// The fingerprint and the closure verdict stay those of the produced shape: both are taken
/// with a tolerance of their own, and the triangles they saw are the ones that ship.
pub(super) fn close(mut output: StyledProduction) -> StyledProduction {
    join(output.meshes.iter_mut().map(|m| &mut m.mesh).collect());
    output
}

/// A copy is baked from the shape as it was cut, not from an element that ships.
pub(crate) fn close_copy(mut mesh: MeshData) -> MeshData {
    join(vec![&mut mesh]);
    mesh
}

fn join(meshes: Vec<&mut MeshData>) {
    let parts: Vec<_> = (meshes.iter())
        .map(|m| ElementPart { positions: &m.positions, indices: &m.indices, origin: m.origin })
        .collect();
    if let Some(joined) = join_rounding_gaps(&parts) {
        for (mesh, positions) in meshes.into_iter().zip(joined) {
            mesh.positions = positions;
        }
    }
}
