// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Single-operand BVH ray parity, regime-2 interface side-occupancy probing,
//! and opposed-difference volume fallback for boolean classification.

use super::super::ray_parity::{exact_seg_hits_tri, point_inside, ray_dir, sound_far};
use super::super::{Arrangement, BoolOp, Tri};
use super::dot3;
use super::surface::BoundaryCentroid;
use crate::kernel::broadphase::{Aabb, Bvh};
use crate::kernel::interner::Vid;

/// BVH-accelerated [`point_inside`]: the `bvh` (built over `tris`) prunes the ray
/// to the triangles whose AABB it may cross, and the EXACT crossing test runs only
/// on those. The BVH candidate set is a conservative superset of the exact hits,
/// so the crossing-parity — hence the inside/outside verdict — is byte-identical
/// to the linear scan (the pinned boolean determinism manifests are unperturbed).
/// O(N) → O(log N + hits) per query, the win on host operands with many triangles.
pub(super) fn point_inside_bvh(
    p: [f64; 3],
    tris: &[Tri],
    bvh: &Bvh,
    far_l: f64,
    scratch: &mut Vec<u32>,
) -> bool {
    // Same far-endpoint soundness guarantee as `point_inside`, taken from the
    // BVH's root AABB (the unpadded bound over every triangle) rather than an
    // O(N) rescan.
    let Some(bb) = bvh.root_aabb() else {
        return false; // empty tree, no crossings to count
    };
    let far = sound_far(p, ray_dir(), far_l, bb);
    scratch.clear();
    bvh.ray_candidates(p, far, scratch);
    scratch
        .iter()
        .filter(|&&i| exact_seg_hits_tri(p, far, &tris[i as usize]))
        .count()
        % 2
        == 1
}

/// Is the OTHER operand's solid present just off `c` along `±dir`?
///
/// `c` is a sub-triangle centroid that may lie EXACTLY on a shared interface plane
/// where the on-plane ray-cast is undefined. We probe an infinitesimal step to
/// EACH side along the (unit-ish) face normal `dir` and ray-cast each probe point
/// — the probe points are strictly off the plane, so the parity test is
/// well-defined. Returns `(in_plus, in_minus)` = solid present on the `+dir` /
/// `−dir` side.
///
/// DETERMINISM: every operation here is FMA-free f64 over input coordinates, and
/// the ray-cast uses the all-`Explicit` `geometry_predicates::orient3d` path (no
/// implicit points, no BigRational escalation, const float error bounds) — so the
/// keep/drop verdict is byte-identical native==wasm, exactly like the existing
/// on-plane centroid classification.
///
/// `other_aabb` is `other`'s box (see [`point_inside`]), hoisted once by the
/// caller rather than rescanned for each of the two probes below.
fn solid_side(c: [f64; 3], dir: [f64; 3], other: &[Tri], far_l: f64, other_aabb: Aabb) -> (bool, bool) {
    // Unit-normalise `dir` so the step magnitude is plane-independent, then step a
    // small fraction of the operand extent off the plane — far enough that the
    // float predicate resolves the probe vs. the plane, near enough that no other
    // feature is crossed.
    let len = (dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]).sqrt();
    if len == 0.0 {
        return (false, false);
    }
    // far_l = 2*extent + 1; a step of far_l * 2^-20 ≈ extent * 2^-19 is ~µm at
    // building scale — well inside a face yet resolvable by orient3d.
    let step = far_l * (1.0 / 1_048_576.0);
    let u = [dir[0] / len * step, dir[1] / len * step, dir[2] / len * step];
    let p_plus = [c[0] + u[0], c[1] + u[1], c[2] + u[2]];
    let p_minus = [c[0] - u[0], c[1] - u[1], c[2] - u[2]];
    (
        point_inside(p_plus, other, far_l, other_aabb),
        point_inside(p_minus, other, far_l, other_aabb),
    )
}

/// Opposite near faces can bound a real overlapping sliver. If the exact
/// arranged centroid is off the other boundary, DIFFERENCE uses solid occupancy
/// symmetrically; the shared-normal table applies to actual boundary points.
/// Co-oriented near faces retain their flush-cap policy (#1007, #7292).
///
/// `eligible` (only opposed near faces, both operands strictly closed) runs
/// only for an opposed DIFFERENCE face, then `on_boundary` only if it holds.
pub(super) fn opposed_difference_uses_volume(
    op: BoolOp, own: [f64; 3], other: [f64; 3], eligible: impl FnOnce() -> bool,
    on_boundary: impl FnOnce() -> bool,
) -> bool {
    matches!(op, BoolOp::Difference) && dot3(own, other) < 0.0 && eligible() && !on_boundary()
}

/// Regime-2 classifier (see `boolean_vids`): a sub-triangle whose centroid `c`
/// lies on the OTHER solid's boundary surface — without a COINCIDENT face there
/// (regime 1 already handled that), so the on-plane centroid ray-cast is undefined.
///
/// Applies ONLY when the other solid's boundary actually passes through `c` —
/// verified at the exact centroid of the original interner points before
/// [`solid_side`] tests the two sides of the face (`op_plus != op_minus`).
/// That is exactly the degenerate
/// case the plain ray-cast can't resolve (the #960 seam end-region: the other
/// solid abuts via a NON-coplanar face, so its solid is present on one side of
/// this coplanar sub-triangle but it has no coincident face there). When the two
/// sides AGREE, `c` is strictly inside or outside the other solid → the plain
/// ray-cast is reliable → return `None` so the caller uses it (preserving every
/// existing in/out classification, incl. the pinned box−box manifests).
///
/// `c` is on the boundary, so the other solid occupies exactly one side. With the
/// outward normal `n` (own-solid on `−n`):
/// * Union — keep iff the other solid is NOT outside (`!op_plus`): an interface
///   with the other solid on the `+n` side is interior to `A∪B` → drop.
/// * Intersection — keep iff the other solid is on the inner side: `op_minus`.
/// * Difference — keep iff the other solid is NOT on the inner side: `!op_minus`.
pub(super) fn on_interface_keep(
    arr: &Arrangement,
    tri: [Vid; 3],
    centroid_normal: ([f64; 3], [f64; 3]),
    other: &[Tri],
    ext_other: f64,
    tree: &Bvh,
    op: BoolOp,
) -> Option<bool> {
    if !BoundaryCentroid::new(arr, tri).is_some_and(|c| c.on_surface_in(other, tree)) {
        return None;
    }
    let (c, n) = centroid_normal;
    // The box of all of `other`, which has a triangle under `c`, so the tree has one.
    let other_aabb = tree.root_aabb()?;
    let (op_plus, op_minus) = solid_side(c, n, other, ext_other, other_aabb);
    if op_plus == op_minus {
        // `c` is strictly inside/outside the other solid — NOT on its boundary;
        // the plain centroid ray-cast is well-defined, so defer to it. This is the
        // common case for every non-coplanar sub-triangle (incl. the pinned
        // box−box cut faces), so regime 2 perturbs nothing there.
        return None;
    }
    Some(match op {
        BoolOp::Union => !op_plus,
        BoolOp::Intersection => op_minus,
        BoolOp::Difference => !op_minus,
    })
}
