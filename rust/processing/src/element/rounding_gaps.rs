// SPDX-License-Identifier: MPL-2.0
//! Close the gaps of a finished element whose faces store one corner twice (#14824).
//!
//! Every produced element passes [`close`] where it is published, and every copy baked from
//! a shared shape as it was cut passes [`close_copy`]. A copy of a finished template has the
//! corners of the template and is not asked again, so no mesh is changed twice. What that
//! changed on the template grows in a larger copy: [`may_exceed`] says which to keep apart.
use super::*;
use ifc_lite_geometry::{has_open_edges, join_rounding_gaps, ElementPart, Mesh};

/// The fingerprint and the closure verdict stay those of the produced shape: both are taken
/// with a tolerance of their own, and the triangles they saw are the ones that ship.
pub(super) fn close(mut output: StyledProduction) -> StyledProduction {
    join(output.meshes.iter_mut().map(|m| &mut m.mesh).collect());
    output
}

/// `mesh` is baked from the shape as it was cut, never from a mesh that passed [`close`].
pub(crate) fn close_copy(mut mesh: MeshData) -> MeshData {
    join(vec![&mut mesh]);
    mesh
}

/// Whether a copy larger than its template must be baked from `source`, the shape as it was
/// cut: drawn from the template it could change by more than one mesh may. The template is
/// `source` in its place, less the triangles that came out flat. So if every edge of
/// `source` is closed and none of its `indices` is missing there, [`close`] changed nothing.
pub fn may_exceed(source: &Mesh, indices: usize) -> bool {
    let part = ElementPart { positions: &source.positions, indices: &source.indices, origin: source.origin };
    source.indices.len() != indices || has_open_edges(&[part])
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
