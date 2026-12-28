// SPDX-License-Identifier: MPL-2.0
use crate::math::v3::{norm, tri_normal, V3};
use crate::mesh::Mesh;

/// Triangle `t`'s corners widened to f64, or `None` when one names a vertex
/// the mesh does not have. The one corner read of [`surface_area`] and
/// `shape::triangle_shape`.
pub(super) fn corners(mesh: &Mesh, t: &[u32; 3]) -> Option<[V3; 3]> {
    let point = |i: u32| -> Option<V3> {
        let start = (i as usize).checked_mul(3)?;
        let p = mesh.positions.get(start..start.checked_add(3)?)?;
        Some([f64::from(p[0]), f64::from(p[1]), f64::from(p[2])])
    };
    Some([point(t[0])?, point(t[1])?, point(t[2])?])
}

/// Total triangle area in the mesh's local frame. Invalid geometry has no
/// measurement: an index past the positions, a non-finite sum, or an index
/// buffer that is not whole triangles (its trailing indices are unchecked).
pub(crate) fn surface_area(mesh: &Mesh) -> Option<f64> {
    let (triangles, rest) = mesh.indices.as_chunks::<3>();
    if !rest.is_empty() {
        return None;
    }
    let area = triangles.iter().try_fold(0.0, |area, t| {
        let [a, b, c] = corners(mesh, t)?;
        Some(area + 0.5 * norm(tri_normal(a, b, c)))
    })?;
    area.is_finite().then_some(area)
}
