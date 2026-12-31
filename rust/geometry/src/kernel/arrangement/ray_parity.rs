// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::super::broadphase::Aabb;
use super::super::predicates::orient3d_explicit;
use super::super::Sign;
use super::Tri;

// --- ray parity: sound far endpoint + exact inside test -------------------

/// EXACT segment–triangle intersection via `orient3d` (no epsilon): the segment
/// `q1→q2` crosses triangle `t` iff its endpoints straddle `t`'s plane AND the
/// line passes the same side of all three edges ([`edge_side`] breaks a tie).
pub(super) fn exact_seg_hits_tri(q1: [f64; 3], q2: [f64; 3], t: &Tri) -> bool {
    #[cfg(test)]
    SEG_TESTS.with(|c| c.set(c.get() + 1));
    let s1 = orient3d_explicit(t[0], t[1], t[2], q1);
    let s2 = orient3d_explicit(t[0], t[1], t[2], q2);
    if s1 == Sign::Zero || s2 == Sign::Zero || s1 == s2 {
        return false;
    }
    side_of_edges(q1, q2, t) != Sign::Zero
}

/// Whether the segment `q1→q2` meets triangle `t` at all: unlike
/// [`exact_seg_hits_tri`] it also counts an end on `t` and a line through one of
/// its edges or corners, and a segment in the plane of `t`. As exact as the
/// predicates (their products must not underflow), also for a `t` without area.
pub(in crate::kernel) fn exact_seg_touches_tri(q1: [f64; 3], q2: [f64; 3], t: &Tri) -> bool {
    let apart = |k: usize| {
        q1[k].max(q2[k]) < t[0][k].min(t[1][k]).min(t[2][k])
            || q1[k].min(q2[k]) > t[0][k].max(t[1][k]).max(t[2][k])
    };
    if (0..3).any(apart) {
        return false;
    }
    // Of a `t` without area the three sides lie on one line. A segment that is not in
    // one plane with that line has a side of each sign, so it counts as beside too.
    let beside = |s: [Sign; 3]| s.contains(&Sign::Positive) && s.contains(&Sign::Negative);
    let ends = [q1, q2].map(|q| orient3d_explicit(t[0], t[1], t[2], q));
    if ends[0] != Sign::Zero && ends[0] == ends[1] {
        return false;
    }
    !beside([(t[0], t[1]), (t[1], t[2]), (t[2], t[0])].map(|(a, b)| orient3d_explicit(q1, q2, a, b)))
        && (ends != [Sign::Zero; 2] || !apart_in_plane(q1, q2, t))
}

/// Whether a line parts the segment `q1→q2` from triangle `t`, both in one plane.
/// Two convex shapes that don't meet have such a line along a side of one of them;
/// only two on one line don't, and there the bounding boxes tell. A line that parts
/// them in one of the three axis views parts them in space, so no view has to be
/// chosen, and one that shows the plane edge-on just finds none.
fn apart_in_plane(q1: [f64; 3], q2: [f64; 3], t: &Tri) -> bool {
    [(0, 1), (1, 2), (2, 0)].into_iter().any(|(i, j)| {
        let side = |a: [f64; 3], b: [f64; 3], p: [f64; 3]| {
            Sign::from_f64(geometry_predicates::orient2d([a[i], a[j]], [b[i], b[j]], [p[i], p[j]]))
        };
        let beyond = |a, b, c| {
            let s = side(a, b, q1);
            s != Sign::Zero && s == side(a, b, q2) && s != side(a, b, c)
        };
        let corners = t.map(|p| side(q1, q2, p));
        (corners[0] != Sign::Zero && corners == [corners[0]; 3])
            || beyond(t[0], t[1], t[2])
            || beyond(t[1], t[2], t[0])
            || beyond(t[2], t[0], t[1])
    })
}

/// The one side of all three edges of `t` on which the line `q1→q2` passes, or
/// `Zero` when it misses `t`. Of the two triangles at an edge it meets exactly, it
/// passes one. One copy for every caller: the exact test inside it is large.
#[inline(never)]
fn side_of_edges(q1: [f64; 3], q2: [f64; 3], t: &Tri) -> Sign {
    let side = edge_side(q1, q2, t[0], t[1]);
    if side == edge_side(q1, q2, t[1], t[2]) && side == edge_side(q1, q2, t[2], t[0]) {
        side
    } else {
        Sign::Zero
    }
}

/// Whether the ray that starts at `q1` and goes on through `q2` crosses `t`. The
/// line passes the edges on the side of the plane it moves to, so `t` lies ahead
/// of `q1` when `q1` is on the other side.
#[cold]
pub(crate) fn exact_ray_hits_tri(q1: [f64; 3], q2: [f64; 3], t: &Tri) -> bool {
    let to = side_of_edges(q1, q2, t);
    if to == Sign::Zero {
        return false;
    }
    let from = orient3d_explicit(t[0], t[1], t[2], q1);
    from != Sign::Zero && from != to
}

/// The side of the edge `a→b` on which the segment `q1→q2` passes. When it passes
/// exactly through the edge's line, the answer is the one for a far end moved by
/// `(e, e², e³)` with a tiny `e > 0`. Every triangle sees the same moved segment,
/// so the two triangles at an edge count one crossing and not none.
#[inline]
fn edge_side(q1: [f64; 3], q2: [f64; 3], a: [f64; 3], b: [f64; 3]) -> Sign {
    match orient3d_explicit(q1, q2, a, b) {
        Sign::Zero => tie_side(q1, a, b),
        side => side,
    }
}

/// The sign of the first of `e`, `e²`, `e³` that moves the segment off the line
/// `a→b`: the side on which a segment from `q1` along that axis passes. Its length
/// does not matter, so rounding its far end is no error. `Zero` only when `a == b`
/// or `q1` lies on that line, and then `q1` is on the triangle's plane: no crossing.
#[cold]
#[inline(never)]
fn tie_side(q1: [f64; 3], a: [f64; 3], b: [f64; 3]) -> Sign {
    for axis in 0..3 {
        let mut far = q1;
        far[axis] += 1.0 + q1[axis].abs();
        let side = orient3d_explicit(q1, far, a, b);
        if side != Sign::Zero {
            return side;
        }
    }
    Sign::Zero
}

#[cfg(test)]
thread_local! {
    /// Exact segment-triangle tests run on this thread (work measure for tests).
    pub(super) static SEG_TESTS: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// Ray-cast "far" distance: just past the operand's actual extent. Critically NOT
/// a huge constant (1e7) — that blows the orient3d float-filter error bound so
/// EVERY predicate escalates to BigRational (≈5000× slower). Sized to the operand,
/// the float filter resolves the common case and only true grazing escalates.
pub(super) fn operand_extent(tris: &[Tri]) -> f64 {
    let mut hi = 1.0f64;
    for t in tris {
        for v in t {
            for &c in v {
                hi = hi.max(c.abs());
            }
        }
    }
    2.0 * hi + 1.0
}

/// The fixed generic ray direction for parity casts. No two components
/// near-equal and no pairwise ratio near a simple architectural slope (1:1
/// roofs, axis planes). The previous direction had x≈y and dz/dx≈1 — nearly
/// PARALLEL to 45° roof slopes/ridge edges, so a roof-clipped wall's ray grazed
/// the roof and miscounted parity (edge crossings were dropped then) → the
/// sub-ridge gable triangle was wrongly judged inside the cutter and removed
/// (the "missing wall" over-clip). It is a decimal fraction, so whole-millimetre
/// input can still meet an edge exactly; `edge_side` settles those. Shared by [`point_inside`] and the
/// per-component AABB ray prefilter so they can never disagree.
pub(super) fn ray_dir() -> [f64; 3] {
    [0.301_511_3, 0.557_328_1, 0.773_890_1]
}

/// The parity segment's far endpoint, placed strictly outside `[lo, hi]` (the
/// AABB of the mesh being tested) - the soundness condition the parity argument
/// needs, and the one the pre-fix code did not have.
///
/// PRECONDITION: `far_l` must be commensurate with the box, which every caller
/// satisfies by passing `operand_extent` of the SAME mesh (that bounds
/// `esc / far_l` at about 3.3). Hand a `far_l` far smaller than the box and
/// `esc + far_l` is absorbed by f64 rounding, putting the endpoint back inside:
/// measured 33425 of 200000 at box scale 1e10 to 1e18 with `far_l` in [1, 10].
/// The assert below pins that, since the property is otherwise silent.
///
/// `far_l` is `operand_extent(other)`, sized from the coordinates of the OTHER
/// operand. But `p` is a centroid of THIS operand, and can sit outside that
/// envelope along `dir`. Then `p + dir*far_l` lands strictly INSIDE the other
/// solid: the segment counts the ENTRY crossing and never reaches the EXIT, odd
/// parity calls an outside point inside, and in a Difference the triangle is
/// dropped - deleting a whole face of the host and leaving an open shell. That
/// is issue #3341, where two boxes that merely TOUCH lose a face of the host,
/// and a purely DISJOINT pair does the same. The bug is the segment LENGTH; it
/// has nothing to do with touching or coplanarity.
///
/// When the default endpoint falls inside the AABB, walk out along `dir` to the
/// first face of the box it can escape through and add a `far_l` margin. Both
/// endpoints then lie outside the mesh, so both parities are valid; what the
/// extension buys is that the NEW one is reliably so.
///
/// Note what this does NOT claim. Extension fires whenever the old endpoint was
/// inside the AABB, which on a non-convex operand includes points inside the
/// bounding box but outside the solid, where the old parity was already correct.
/// Those queries do get a different, longer segment. The justification is not
/// that they are untouched, it is that both endpoints are outside the solid and
/// so both answers agree. Queries whose endpoint was ALREADY outside the AABB
/// keep a byte-identical segment, because the early return below is literally
/// the pre-fix expression.
///
/// The escape face is chosen per axis by `dir`'s sign, so this holds for any
/// direction and not only the all-positive [`ray_dir`]; pinned by
/// `classify_tests::the_extended_endpoint_clears_the_box_for_any_direction_sign`,
/// which also records why that generality is load-bearing.
///
/// FMA-free f64 throughout, so native and wasm stay bit-identical.
pub(super) fn sound_far(p: [f64; 3], dir: [f64; 3], far_l: f64, (lo, hi): Aabb) -> [f64; 3] {
    let far = [p[0] + dir[0] * far_l, p[1] + dir[1] * far_l, p[2] + dir[2] * far_l];
    if !(0..3).all(|i| far[i] >= lo[i] && far[i] <= hi[i]) {
        return far;
    }
    debug_assert!(
        (0..3).all(|i| !(hi[i] - lo[i]).is_finite() || hi[i] - lo[i] <= far_l * 4.0),
        "far_l={far_l} is too small for the box {lo:?}..{hi:?}; the escape margin \
         would be lost to rounding (see the precondition above)"
    );
    // Inside the box, so on every axis with a nonzero `dir` the ray escapes
    // through `hi` when moving up and `lo` when moving down; either way the
    // parameter is positive. An axis with `dir[i] == 0` never escapes and is
    // skipped. At least one axis has a nonzero component (`dir` is a unit
    // vector), so `esc` is finite.
    // The sign selects which FACE the ray escapes through, not which formula.
    let esc = (0..3)
        .filter(|&i| dir[i] != 0.0)
        .map(|i| ((if dir[i] > 0.0 { hi[i] } else { lo[i] }) - p[i]) / dir[i])
        .fold(f64::MAX, f64::min);
    let l2 = esc + far_l; // clears the escape face by >= |dir_i| * far_l
    [p[0] + dir[0] * l2, p[1] + dir[1] * l2, p[2] + dir[2] * l2]
}

/// Is point `p` inside the closed mesh `tris`? Exact ray-cast parity to a far
/// point (`far_l` past the extent, lengthened by [`sound_far`] whenever that
/// endpoint would land inside the mesh) along a fixed generic direction; each
/// crossing tested by the exact predicate above.
///
/// `aabb` must CONTAIN `tris`'s true box; every caller already holds one, so this
/// takes it rather than rescanning per query. A superset is verdict-identical:
/// [`sound_far`] only uses it to lengthen the far endpoint, and extending past the
/// real AABB crosses no further triangles, so parity is unchanged.
pub(super) fn point_inside(p: [f64; 3], tris: &[Tri], far_l: f64, aabb: Aabb) -> bool {
    if tris.is_empty() {
        return false; // no crossings to count
    }
    let far = sound_far(p, ray_dir(), far_l, aabb);
    tris.iter().filter(|t| exact_seg_hits_tri(p, far, t)).count() % 2 == 1
}

#[cfg(test)]
#[path = "ray_parity_tests.rs"]
mod tests;
