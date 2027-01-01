// SPDX-License-Identifier: MPL-2.0
//! Close the gaps of a finished element whose faces store one corner twice (#14824).
//!
//! Every produced element passes [`close`] where it is published, and every copy baked from
//! a shape that was not joined passes [`close_copy`]. A copy of a finished template has the
//! corners of the template and is not asked again, so no mesh is changed twice. What changed
//! on the template grows in a larger copy: [`Unjoined`] keeps the corners for those.
use super::*;
use ifc_lite_geometry::{join_rounding_gaps, ElementPart, InstanceMeta};

/// A mesh that others may be copies of, with the corners it had before [`close`] joined some.
/// Only a changed mesh has one, so without it a template is as it was cut.
pub struct Unjoined {
    express_id: u32,
    instance: InstanceMeta,
    positions: Vec<f32>,
}

impl Unjoined {
    /// `template` as it was before, if this belongs to it.
    pub(crate) fn of(&self, template: &MeshData) -> Option<MeshData> {
        let key = |i: &InstanceMeta| (i.rep_identity, i.transform.map(f64::to_bits), i.local_transform.map(|t| t.map(f64::to_bits)));
        let own = self.express_id == template.express_id
            && self.positions.len() == template.positions.len()
            && template.instance.as_ref().is_some_and(|i| key(i) == key(&self.instance));
        own.then(|| MeshData { positions: self.positions.clone(), ..template.clone() })
    }
}

/// The fingerprint and the closure verdict stay those of the produced shape: both are taken
/// with a tolerance of their own, and the triangles they saw are the ones that ship.
pub(super) fn close(mut output: StyledProduction) -> StyledProduction {
    output.unjoined = join(output.meshes.iter_mut().map(|m| &mut m.mesh).collect()).unwrap_or_default();
    output
}

/// `mesh` is baked from a shape that was not joined. Whether that changed it comes with it.
pub(crate) fn close_copy(mut mesh: MeshData) -> (MeshData, bool) {
    let changed = join(vec![&mut mesh]).is_some();
    (mesh, changed)
}

/// A template as [`close`] publishes it.
#[cfg(test)]
pub(crate) fn close_template(mut mesh: MeshData) -> (MeshData, Vec<Unjoined>) {
    let unjoined = join(vec![&mut mesh]).unwrap_or_default();
    (mesh, unjoined)
}

/// `None` if nothing changed.
fn join(meshes: Vec<&mut MeshData>) -> Option<Vec<Unjoined>> {
    let parts: Vec<_> = (meshes.iter())
        .map(|m| ElementPart { positions: &m.positions, indices: &m.indices, origin: m.origin })
        .collect();
    let joined = join_rounding_gaps(&parts)?;
    let mut unjoined = Vec::new();
    for (mesh, positions) in meshes.into_iter().zip(joined) {
        let positions = std::mem::replace(&mut mesh.positions, positions);
        if let Some(instance) = mesh.instance.clone().filter(|i| i.instanceable && positions != mesh.positions) {
            unjoined.push(Unjoined { express_id: mesh.express_id, instance, positions });
        }
    }
    Some(unjoined)
}
