// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Six-times-the-signed-volume of a triangle list (divergence theorem), the
//! orientation + volume-magnitude primitive for [`super::mesh_bridge`].

use super::arrangement::Tri;

/// Six times the SIGNED volume of the tetrahedron `(o, a, b, c)`:
/// `(a−o)·((b−o)×(c−o))`.
///
/// THE single tetrahedron determinant behind every divergence-theorem sum in
/// the crate — [`signed_volume6`] below and the per-segment volume in
/// [`crate::geom_hash::GeometryHasher`] both fold this one expression, so the
/// two cannot drift into subtly different arithmetic (or differing
/// associativity, which on a near-cancelling sum is a real difference). Plain
/// FMA-free `f64` for native==wasm bit-parity, same as the caller below.
///
/// Summed over a CLOSED, consistently-wound surface this telescopes to `6·V`
/// and is independent of `o`. Over an OPEN one it is not: the boundary-loop
/// flux scales with `|o|`, which is why callers must establish closedness
/// before reading the total as a volume.
#[inline]
pub(crate) fn tetra_volume6(a: &[f64; 3], b: &[f64; 3], c: &[f64; 3], o: &[f64; 3]) -> f64 {
    let a = [a[0] - o[0], a[1] - o[1], a[2] - o[2]];
    let b = [b[0] - o[0], b[1] - o[1], b[2] - o[2]];
    let c = [c[0] - o[0], c[1] - o[1], c[2] - o[2]];
    let cr = [
        b[1] * c[2] - b[2] * c[1],
        b[2] * c[0] - b[0] * c[2],
        b[0] * c[1] - b[1] * c[0],
    ];
    a[0] * cr[0] + a[1] * cr[1] + a[2] * cr[2]
}

/// Twice-the-signed-volume sum for a triangle list (divergence theorem, ×6):
/// `Σ (v0−o)·((v1−o)×(v2−o))`, ABOUT THE OPERAND'S OWN AABB CENTER `o`. A closed
/// outward-wound mesh has this `> 0`; an inward-wound one `< 0`. Computed in
/// plain FMA-free f64 over the snapped operand coords, so only its SIGN is
/// consumed for orientation — byte-identical native==wasm. A before/after
/// volume difference reads [`signed_volume6_about`] instead, so both sides
/// share one reference point.
///
/// WHY the local reference point: for a CLOSED mesh
/// the sign is translation-invariant, so the reference is free. But an operand
/// that re-enters a SEQUENTIAL void-cut loop can carry sliver cracks from the
/// previous subtract (flush-interface seams, the open-edge family) — and for an
/// OPEN surface the divergence sum is translation-VARIANT: the boundary-loop
/// flux grows linearly with the distance to the reference point. Referenced to
/// the WORLD origin, a 250–410 m-out tunnel wall with a 2.65 m sliver crack read
/// `vol < 0` (e.g. −59.8 from a +0.30 m³ solid), which made [`orient_outward`]
/// flip the whole host inside-out and invert the next cut (#198779's −49.3
/// cascade). About the AABB center the crack flux is bounded by the operand's
/// own extent — the sign is decided by the solid, not by where the model sits.
pub(crate) fn signed_volume6(tris: &[Tri]) -> f64 {
    signed_volume6_of(tris.iter().copied())
}

/// [`signed_volume6`] over any re-walkable triangle source, so a caller that
/// holds its triangles in an index buffer or a scratch pool (the orienter in
/// `mesh_orient`) shares this reference-point rule instead of carrying its own
/// copy of it. Two passes: one for the AABB centre, one for the sum.
pub(crate) fn signed_volume6_of(tris: impl Iterator<Item = Tri> + Clone) -> f64 {
    match aabb_centre(tris.clone()) {
        Some(o) => sum_about(tris, &o),
        None => 0.0,
    }
}

/// The point [`signed_volume6`] sums `tris` about: the centre of the AABB of
/// the vertices they reference (the origin for an empty list).
pub(crate) fn volume_reference(tris: &[Tri]) -> [f64; 3] {
    aabb_centre(tris.iter().copied()).unwrap_or([0.0; 3])
}

/// [`signed_volume6`] about a caller-chosen `o`. A before/after difference over
/// one host must read both triangle lists about ONE point (the host's
/// [`volume_reference`]): the flux of a crack the cut did not touch then
/// cancels, where each list's own centre would leave `(o_after − o_before)`
/// times that flux in the difference (#4632, #4693).
pub(crate) fn signed_volume6_about(tris: &[Tri], o: &[f64; 3]) -> f64 {
    sum_about(tris.iter().copied(), o)
}

/// AABB centre of all points, given in groups of `N` (3 for triangles).
pub(crate) fn aabb_centre<const N: usize>(
    groups: impl Iterator<Item = [[f64; 3]; N]>,
) -> Option<[f64; 3]> {
    bounds(groups).map(|(lo, hi)| centre(lo, hi))
}

fn centre(lo: [f64; 3], hi: [f64; 3]) -> [f64; 3] {
    [
        (lo[0] + hi[0]) * 0.5,
        (lo[1] + hi[1]) * 0.5,
        (lo[2] + hi[2]) * 0.5,
    ]
}

fn bounds<const N: usize>(
    groups: impl Iterator<Item = [[f64; 3]; N]>,
) -> Option<([f64; 3], [f64; 3])> {
    let mut lo = [f64::MAX; 3];
    let mut hi = [f64::MIN; 3];
    let mut any = false;
    for group in groups {
        any = true;
        for v in &group {
            for k in 0..3 {
                lo[k] = lo[k].min(v[k]);
                hi[k] = hi[k].max(v[k]);
            }
        }
    }
    any.then_some((lo, hi))
}

#[cold]
#[inline(never)]
fn bounds_dyn(len: usize, tri: &dyn Fn(usize) -> Tri) -> Option<([f64; 3], [f64; 3])> {
    if len == 0 {
        return None;
    }
    let mut lo = [f64::MAX; 3];
    let mut hi = [f64::MIN; 3];
    for i in 0..len {
        for v in &tri(i) {
            for k in 0..3 {
                lo[k] = lo[k].min(v[k]);
                hi[k] = hi[k].max(v[k]);
            }
        }
    }
    Some((lo, hi))
}

#[cold]
#[inline(never)]
fn sum_about_dyn(len: usize, tri: &dyn Fn(usize) -> Tri, o: &[f64; 3]) -> f64 {
    let mut total = 0.0;
    for i in 0..len {
        let t = tri(i);
        total += tetra_volume6(&t[0], &t[1], &t[2], o);
    }
    total
}

/// Non-generic cold counterpart to [`signed_volume6_of`] for dynamic triangle
/// callbacks on boundary-joined shells.
#[cold]
#[inline(never)]
pub(crate) fn signed_volume6_dyn(len: usize, tri: &dyn Fn(usize) -> Tri) -> f64 {
    bounds_dyn(len, tri).map_or(0.0, |(lo, hi)| sum_about_dyn(len, tri, &centre(lo, hi)))
}

/// Signed sixfold volume for newly joined, consistently oriented shells of
/// finite `f32` vertices. Falls back to exact rational arithmetic only when the
/// `f64` sum is within its own rounding bound; displacement is checked by the
/// caller.
#[cold]
#[inline(never)]
pub(crate) fn joined_volume6_of(len: usize, tri: &dyn Fn(usize) -> Tri) -> f64 {
    if len < 4 {
        return 0.0;
    }
    let Some((lo, hi)) = bounds_dyn(len, tri) else {
        return 0.0;
    };
    let box_volume = (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2]);
    if !box_volume.is_finite() || box_volume == 0.0 {
        return 0.0;
    }
    let vol6 = sum_about_dyn(len, tri, &centre(lo, hi));
    let n = len as f64;
    let error = 12.0 * n * (n + 16.0) * f64::EPSILON * box_volume;
    if vol6.abs() > error {
        return vol6;
    }
    exact_f32_volume6(len, tri)
}

/// Exact sixfold signed volume for finite vertices, reusing the kernel's
/// existing `BigRational` determinant when the `f64` sum is within its own
/// rounding bound.
#[cold]
#[inline(never)]
fn exact_f32_volume6(len: usize, tri: &dyn Fn(usize) -> Tri) -> f64 {
    use super::rational::{det3, vec};
    use num_rational::BigRational;
    use num_traits::{Signed, ToPrimitive, Zero};

    let total = (0..len).fold(BigRational::zero(), |acc, i| {
        let [a, b, c] = tri(i);
        acc + det3(&vec(a), &vec(b), &vec(c))
    });
    if total.is_zero() {
        return 0.0;
    }
    total.to_f64().unwrap_or_else(|| {
        if total.is_negative() {
            -f64::MIN_POSITIVE
        } else {
            f64::MIN_POSITIVE
        }
    })
}

pub(crate) fn sum_about(tris: impl Iterator<Item = Tri>, o: &[f64; 3]) -> f64 {
    tris.map(|t| tetra_volume6(&t[0], &t[1], &t[2], o)).sum()
}

/// Enclosed volume of a closed triangle soup, in the operands' own units.
///
/// [`signed_volume6`] returns SIX times the volume: it skips the constant
/// divide per tetrahedron, which is free for the sign tests the boolean's
/// keep/flip rules use it for. A caller that wants the VOLUME divides once,
/// here, rather than growing a second hand-rolled sum in another module, which
/// is how two producers of the same number start to disagree.
pub(crate) fn signed_volume_of(tris: &[Tri]) -> f64 {
    signed_volume6(tris) / 6.0
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A near-closed box with a thin sliver crack along one top edge: the
    /// two triangles that should share vertex `p6` instead use two slightly
    /// different copies of it, `eps` apart. The result is an OPEN surface
    /// (not a full missing face, a genuine narrow gap), same defect shape as
    /// #198779's flush-interface seam. `offset` places the whole box at a
    /// given distance from the world origin without changing its own
    /// geometry at all — same sliver, same box, only translated.
    fn box_with_sliver_crack(offset: [f64; 3]) -> Vec<Tri> {
        let lo = [offset[0], offset[1], offset[2]];
        let hi = [offset[0] + 2.2, offset[1] + 2.2, offset[2] + 2.2];
        let eps = 0.9; // sliver, comparable scale to #198779's 2.65 m crack
        let p0 = [lo[0], lo[1], lo[2]];
        let p1 = [hi[0], lo[1], lo[2]];
        let p2 = [hi[0], hi[1], lo[2]];
        let p3 = [lo[0], hi[1], lo[2]];
        let p4 = [lo[0], lo[1], hi[2]];
        let p5 = [hi[0], lo[1], hi[2]];
        let p6 = [hi[0], hi[1], hi[2]];
        // Asymmetric perturbation (NOT parallel to the offset vector below,
        // i.e. not a scalar multiple of [1,1,1]) — a shift parallel to a
        // uniform per-axis translation cancels out of the
        // reference-point-dependence term entirely (t×delta = 0 when both
        // are multiples of the same vector), which would silently make this
        // fixture insensitive to the very regression it exists to catch.
        // Only ONE of the two top-face triangles sees this copy, so the
        // shared edge `(p4, p6)` no longer matches vertex-for-vertex between
        // them: a thin open boundary, not a full missing face.
        let p6_cracked = [hi[0] + eps, hi[1] + eps * 0.6, hi[2] + eps * 1.3];
        let p7 = [lo[0], hi[1], hi[2]];
        vec![
            // bottom (closed)
            [p0, p3, p2],
            [p0, p2, p1],
            // top (cracked: first tri uses p6_cracked, second uses p6)
            [p4, p5, p6_cracked],
            [p4, p6, p7],
            // sides (closed)
            [p0, p4, p7],
            [p0, p7, p3],
            [p1, p2, p6],
            [p1, p6, p5],
            [p0, p1, p5],
            [p0, p5, p4],
            [p3, p7, p6],
            [p3, p6, p2],
        ]
    }

    /// The #198779 orientation-sign regression, directly on
    /// [`signed_volume6`]: a box carrying a thin sliver crack (open surface,
    /// same defect shape as the flush-interface seam in #198779's tunnel
    /// wall) must read the SAME sign whether it sits near the world origin
    /// or hundreds of metres out — because the AABB-centre reference
    /// co-moves with the operand, unlike a world-origin reference, whose
    /// boundary-loop flux term grows with the distance to the reference
    /// point and previously flipped an outward-wound operand's sign
    /// negative purely from being far away (issue #198779's −59.8 from a
    /// +0.30 m³ solid). The control (near the origin, where both reference
    /// choices coincide) and the far case (translated only, same sliver)
    /// isolate the reference-point choice as the only thing that can
    /// explain a sign difference between them.
    #[test]
    fn far_from_origin_sliver_crack_does_not_flip_the_sign_198779() {
        let near = box_with_sliver_crack([0.0, 0.0, 0.0]);
        let far = box_with_sliver_crack([300.0, 250.0, 410.0]); // #198779's tunnel wall sat 250-410 m out

        let v_near = signed_volume6(&near);
        let v_far = signed_volume6(&far);

        assert!(
            v_near > 0.0,
            "control (near origin) should read outward-wound positive, got {v_near}"
        );
        assert!(
            v_far > 0.0,
            "far-from-origin operand flipped sign to {v_far} (near-origin control was \
             {v_near}): the AABB-centre reference should make the sign independent of \
             where the operand sits, same defect shape as #198779"
        );
    }
}
