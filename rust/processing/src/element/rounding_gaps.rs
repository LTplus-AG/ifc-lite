// SPDX-License-Identifier: MPL-2.0
//! Close the gaps of a finished element whose faces store one corner twice (#14824).
//!
//! Every produced element passes [`close`] where it is published, and every element made of
//! copies of shapes as they were cut passes [`close_recovered`]. What may change is limited
//! for the whole element at its own size. So a changed mesh has an identity of its own, which
//! only copies of that size have ([`joined_identity`]), and one of several in its element is
//! no template at all. [`Unjoined`] keeps the shape for the other copies.
use super::*;
use ifc_lite_geometry::{compose_instance_world_row_major, join_rounding_gaps, joined_identity, ElementPart};

/// A mapped shape as it was before [`close`] joined corners of the mesh made from it. Only a
/// changed mesh has one, so without it a template is as it was cut.
pub struct Unjoined {
    /// What the copies of the shape carry.
    pub(crate) rep: u128,
    /// The identity of the joined mesh, if it is the only one of its element.
    pub(crate) shared: Option<u128>,
    pub(crate) cut: MeshData,
}

/// The fingerprint and the closure verdict stay those of the produced shape: both are taken
/// with a tolerance of their own, and the triangles they saw are the ones that ship.
pub(super) fn close(mut output: StyledProduction) -> StyledProduction {
    let alone = output.meshes.len() + output.occurrences.len() == 1;
    output.unjoined = join(&mut output.meshes.iter_mut().map(|m| &mut m.mesh).collect::<Vec<_>>(), alone);
    output
}

/// `meshes` are all of one element, each made from a shape as it was cut.
pub(crate) fn close_recovered(meshes: &mut [&mut MeshData]) {
    join(meshes, false);
}

/// A mesh as [`close`] publishes it: the only one of its element if `alone`.
#[cfg(test)]
pub(crate) fn close_template(mut mesh: MeshData, alone: bool) -> (MeshData, Vec<Unjoined>) {
    let unjoined = join(&mut [&mut mesh], alone);
    (mesh, unjoined)
}

fn join(meshes: &mut [&mut MeshData], alone: bool) -> Vec<Unjoined> {
    let parts: Vec<_> = (meshes.iter())
        .map(|m| ElementPart { positions: &m.positions, indices: &m.indices, origin: m.origin })
        .collect();
    let mut unjoined = Vec::new();
    let Some(joined) = join_rounding_gaps(&parts) else { return unjoined };
    for (mesh, positions) in meshes.iter_mut().zip(joined) {
        if positions == mesh.positions {
            continue;
        }
        let positions = std::mem::replace(&mut mesh.positions, positions);
        let Some(meta) = mesh.instance.as_ref().filter(|meta| meta.instanceable) else { continue };
        let rep = meta.rep_identity;
        let shared = if alone { joined_identity(rep, &compose_instance_world_row_major(meta)) } else { None };
        // Only a mapped shape has copies without a mesh, and its identity is its `u32` id.
        if u32::try_from(rep).is_ok() {
            unjoined.push(Unjoined { rep, shared, cut: MeshData { positions, ..mesh.clone() } });
        }
        if let Some(meta) = &mut mesh.instance {
            meta.instanceable = shared.is_some();
            meta.rep_identity = shared.unwrap_or(rep);
        }
    }
    unjoined
}
