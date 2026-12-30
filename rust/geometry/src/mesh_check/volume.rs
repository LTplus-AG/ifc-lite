// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Signed volume of a triangle mesh by the divergence theorem.

use crate::kernel::signed_volume::tetra_volume6;
use crate::mesh::Mesh;

/// Signed volume of a (closed) triangle mesh via the divergence theorem, about
/// [`volume_reference`] of the same mesh. Reads the f32 positions unsnapped; an
/// out-of-range index panics. Positive for outward (CCW) winding.
pub fn signed_volume(mesh: &Mesh) -> f64 {
    signed_volume_about(mesh, &volume_reference(mesh))
}

/// The point [`signed_volume`] sums `mesh` about: the centre of the bounds of
/// the vertices its triangles reference, the rule `kernel::signed_volume` uses,
/// so the two agree. On native, positions are absolute, and an open surface's
/// divergence sum grows with the distance to the reference point, so the point
/// must lie within the operand's extent, not at the world origin. An
/// unreferenced position (left by a triangle cleanup) is not part of that
/// extent: counted, one stray far point moved the centre away from the surface
/// and cost a closed sum its precision. A mesh whose triangles reference no
/// position falls back to the bounds of the whole buffer; an empty one to the
/// origin.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn volume_reference(mesh: &Mesh) -> [f64; 3] {
    if mesh.is_empty() {
        return [0.0; 3];
    }
    let (lo, hi) = referenced_bounds(mesh).unwrap_or_else(|| {
        let (lo, hi) = mesh.bounds();
        ([lo.x, lo.y, lo.z], [hi.x, hi.y, hi.z])
    });
    [0, 1, 2].map(|k| (f64::from(lo[k]) + f64::from(hi[k])) * 0.5)
}

/// f32 bounds of the in-range corners of `mesh`'s whole triangles: the same
/// `min`/`max` fold as `Mesh::bounds`, so a mesh without unreferenced positions
/// gets the same bounds bit for bit. `None` when no corner is in range.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn referenced_bounds(mesh: &Mesh) -> Option<([f32; 3], [f32; 3])> {
    let (mut lo, mut hi, mut any) = ([f32::MAX; 3], [f32::MIN; 3], false);
    for &i in mesh.indices.as_chunks::<3>().0.as_flattened() {
        let Some(p) = (i as usize).checked_mul(3).and_then(|b| mesh.positions.get(b..b.checked_add(3)?)) else {
            continue;
        };
        any = true;
        for k in 0..3 {
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    any.then_some((lo, hi))
}

/// [`signed_volume`] about a caller-chosen `o`, in one walk. A before/after
/// difference over the same host must read both meshes about ONE point (the
/// host's [`volume_reference`]): the flux of a crack the cut did not touch then
/// cancels, where two per-mesh points would leave `(o_after - o_before)·N/6` of
/// it in the removed volume (#4632).
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn signed_volume_about(mesh: &Mesh, o: &[f64; 3]) -> f64 {
    mesh.indices
        .chunks_exact(3)
        .map(|t| tetra_volume6(&vertex(mesh, t[0]), &vertex(mesh, t[1]), &vertex(mesh, t[2]), o))
        .sum::<f64>()
        / 6.0
}

/// Vertex `i` widened to f64. Saturating like `ledger::position`: on wasm32 a
/// wrapping `i * 3` would read another vertex instead of panicking.
#[inline]
fn vertex(mesh: &Mesh, i: u32) -> [f64; 3] {
    let b = (i as usize).saturating_mul(3);
    [mesh.positions[b] as f64, mesh.positions[b + 1] as f64, mesh.positions[b + 2] as f64]
}
