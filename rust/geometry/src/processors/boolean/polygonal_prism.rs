// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::BooleanClippingProcessor;
use crate::exact_topology::kernel_grid;
use crate::{ClippingProcessor, GroupCut, GroupReject, Mesh, Point3, Vector3};

impl BooleanClippingProcessor {
    /// Subtract `cutter` from `base`; an accept-gate rejection (#3919) is `None`
    /// like an empty or degenerate result, and any other rejection hands `base`
    /// back un-cut. Used by the batched chain's per-cutter trials and
    /// final subtract so a rejected gate always defers to the sequential path.
    /// Leaves any failures in `clipper` for the caller to drain.
    pub(super) fn subtract_checked(
        clipper: &ClippingProcessor,
        base: &Mesh,
        cutter: &Mesh,
    ) -> Option<Mesh> {
        Self::subtract_or_empty(clipper, base, cutter).filter(|m| !m.is_empty())
    }

    /// [`Self::subtract_checked`], but a cut that leaves nothing of `base` is
    /// an empty mesh, so the caller can tell it from a cut that failed. One to
    /// three triangles of a closed host enclose nothing either: a cut that did
    /// run leaves them on the top of a tilted host that a cutter covers up to f32
    /// rounding. Of an open sheet they can be what is right.
    pub(super) fn subtract_or_empty(
        clipper: &ClippingProcessor,
        base: &Mesh,
        cutter: &Mesh,
    ) -> Option<Mesh> {
        let m = match clipper.subtract_operand(base, cutter) {
            GroupCut::Rejected(GroupReject::GateRejected) => return None,
            GroupCut::Cut(left) if left.triangle_count() < 4 && kernel_grid::is_closed(base) => {
                return Some(Mesh::new());
            }
            outcome => outcome.into_mesh(),
        };
        let checked = m.as_ref().unwrap_or(base);
        (!ClippingProcessor::difference_result_looks_degenerate(base, checked))
            .then(|| m.unwrap_or_else(|| base.clone()))
    }
}

/// True when every host vertex lies on the kept side of the half-space plane or
/// on it. A host that never reaches the removed side loses nothing, and a prism
/// whose base cap is coplanar with the host's own face (a wall clipped at its
/// own top) only hands the kernel a coplanar cut that tears it (census #63466,
/// #7762) (within a relative `1e-6` of the host's extent). `agreement` puts the
/// removed material on the negative normal side, as in the prism builder.
pub(crate) fn host_stays_on_kept_side(
    mesh: &Mesh,
    plane_point: Point3<f64>,
    plane_normal: Vector3<f64>,
    agreement: bool,
) -> bool {
    let Some(normal) = plane_normal.try_normalize(1e-12) else { return false };
    let removed = if agreement { -normal } else { normal };
    let (lo, hi) = mesh.bounds();
    let extent = ((hi.x - lo.x) as f64).hypot((hi.y - lo.y) as f64).hypot((hi.z - lo.z) as f64);
    let eps = 1e-6 * extent.max(1.0);
    !mesh.positions.is_empty()
        && mesh.positions.chunks_exact(3).all(|p| {
            let v = Point3::new(p[0] as f64, p[1] as f64, p[2] as f64) - plane_point;
            v.dot(&removed) <= eps
        })
}

/// True when no triangle of the host reaches above the plane on the kept side
/// by more than f32 rounding can explain, so the half-space covers all of it.
/// The slack is half the gap to the neighbouring f32 towards the plane, per
/// coordinate. That gap halves below a power of two, so the direction counts.
/// [`host_stays_on_kept_side`] is wider: at a 4 m wall it would pass a layer of
/// 5 micrometres, which is real and has to stay.
pub(crate) fn half_space_covers_host(
    mesh: &Mesh,
    plane_point: Point3<f64>,
    plane_normal: Vector3<f64>,
    agreement: bool,
) -> bool {
    let Some(normal) = plane_normal.try_normalize(1e-12) else { return false };
    let kept = if agreement { normal } else { -normal };
    mesh.indices.iter().all(|&i| {
        let corner = mesh.positions.as_chunks::<3>().0.get(i as usize);
        corner.is_some_and(|p| is_covered(p, &plane_point, &kept))
    })
}

/// The rule of [`half_space_covers_host`] for one corner. `kept`: the unit normal
/// towards the kept side.
#[inline(never)]
pub(super) fn is_covered(p: &[f32; 3], plane_point: &Point3<f64>, kept: &Vector3<f64>) -> bool {
    let (mut height, mut slack) = (0.0, 0.0);
    for axis in 0..3 {
        let (c, n) = (f64::from(p[axis]), kept[axis]);
        let neighbour = if n > 0.0 {
            p[axis].next_down()
        } else {
            p[axis].next_up()
        };
        height += (c - plane_point[axis]) * n;
        // The second term is the rounding of this sum itself.
        slack += (0.5 * (c - f64::from(neighbour)).abs() + 4.0 * f64::EPSILON * c.abs()) * n.abs();
    }
    height <= slack
}

#[cfg(test)]
#[path = "half_space_covers_host_tests.rs"]
mod tests;
