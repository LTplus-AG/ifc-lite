// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Conservative f64 bounds tests that skip exact predicate calls. A rejected
//! triangle provably cannot matter, so topology never depends on this module.

use super::SubTri;
use crate::kernel::interner::{Interner, Vid};
use crate::kernel::{fixed, DropAxis, ImplicitPoint};
use std::collections::BTreeMap;

/// Minimum working-set size before the f64-AABB broadphase prefilters engage.
/// Below this the exact scan is already short, so the cache/AABB bookkeeping
/// would be pure overhead (it measurably slowed boolean-dense-but-simple models);
/// above it the O(N²) exact-predicate blow-up dominates and the prefilter wins.
/// Purely a performance gate — it never changes which triangles `locate` accepts.
pub(crate) const PREFILTER_MIN: usize = 32;

/// `p`'s coordinates dropped to the kept 2D plane for projection `axis`.
#[inline]
pub(crate) fn project2d(p: [f64; 3], axis: DropAxis) -> [f64; 2] {
    match axis {
        DropAxis::X => [p[1], p[2]],
        DropAxis::Y => [p[0], p[2]],
        DropAxis::Z => [p[0], p[1]],
    }
}

/// Fast 2D f64 approximation for conservative AABB broadphase prefilters ONLY.
/// Uses the interner's already-cached f64 interval lambda whenever the quotient
/// interval is tighter than `1e-11 * (1 + |mid|)` (well inside the `1e-6` AABB
/// margin), falling back to exact `fixed::point_to_f64` only on wide/invalid
/// intervals. Never enters any exact predicate decision.
pub(super) fn coord2d_approx(it: &Interner, v: Vid, axis: DropAxis) -> Option<[f64; 2]> {
    if let ImplicitPoint::Explicit(p3) = *it.get(v) {
        let p2 = project2d(p3, axis);
        return (p2[0].is_finite() && p2[1].is_finite()).then_some(p2);
    }
    let (lam, d) = it.lam_iv(v);
    if d.lo.is_finite() && d.hi.is_finite() && ((d.lo > 0.0 && d.hi > 0.0) || (d.lo < 0.0 && d.hi < 0.0)) {
        let (i, j) = match axis { DropAxis::X => (1, 2), DropAxis::Y => (0, 2), DropAxis::Z => (0, 1) };
        let qmid = |k: usize| -> Option<f64> {
            if !lam[k].lo.is_finite() || !lam[k].hi.is_finite() || lam[k].lo > lam[k].hi {
                return None;
            }
            let (q0, q1, q2, q3) = (lam[k].lo / d.lo, lam[k].lo / d.hi, lam[k].hi / d.lo, lam[k].hi / d.hi);
            let lo = q0.min(q1).min(q2).min(q3);
            let hi = q0.max(q1).max(q2).max(q3);
            let span = hi - lo;
            let mid = lo + 0.5 * span;
            (lo.is_finite() && hi.is_finite() && span.is_finite() && mid.is_finite()
                && span <= (crate::math::tol::DIRECTION_MIN_LEN * 10.0) * (1.0 + mid.abs()))
                .then_some(mid)
        };
        if let (Some(x), Some(y)) = (qmid(i), qmid(j)) {
            return Some([x, y]);
        }
    }
    fixed::point_to_f64(it.get(v)).map(|p3| project2d(p3, axis))
}

/// Cached 2D f64 image of vertex `v` (dropped to `axis`). `None` when the
/// implicit point has no finite f64 image (degenerate construction). Used ONLY
/// by the [`super::insert_point`] broadphase, never by an exact decision; cached
/// because the same vertices are re-scanned on every point insertion.
#[inline]
pub(crate) fn coord2d_cached(
    it: &Interner,
    v: Vid,
    axis: DropAxis,
    cache: &mut BTreeMap<Vid, Option<[f64; 2]>>,
) -> Option<[f64; 2]> {
    if let ImplicitPoint::Explicit(p3) = *it.get(v) {
        let p2 = project2d(p3, axis);
        return (p2[0].is_finite() && p2[1].is_finite()).then_some(p2);
    }
    if let Some(&c) = cache.get(&v) {
        return c;
    }
    let c = coord2d_approx(it, v, axis);
    cache.insert(v, c);
    c
}

/// True when `p2` (a point's 2D f64 image) lies outside `tri`'s f64 AABB widened
/// by a generous margin ⇒ `tri` provably cannot contain it. The margin (absolute
/// floor + magnitude-relative term) dwarfs the worst f64 rounding / implicit-
/// point image error by many orders, so this is a CONSERVATIVE reject: it never
/// excludes a triangle that genuinely contains the point, on any platform. A
/// vertex without a finite f64 image disables the reject for `tri` (keep it).
#[inline]
pub(super) fn aabb_excludes(
    it: &Interner,
    tri: SubTri,
    p2: [f64; 2],
    axis: DropAxis,
    cache: &mut BTreeMap<Vid, Option<[f64; 2]>>,
) -> bool {
    let (a, b, c) = match (
        coord2d_cached(it, tri[0], axis, cache),
        coord2d_cached(it, tri[1], axis, cache),
        coord2d_cached(it, tri[2], axis, cache),
    ) {
        (Some(a), Some(b), Some(c)) => (a, b, c),
        _ => return false,
    };
    let min_x = a[0].min(b[0]).min(c[0]);
    let max_x = a[0].max(b[0]).max(c[0]);
    let min_y = a[1].min(b[1]).min(c[1]);
    let max_y = a[1].max(b[1]).max(c[1]);
    let mx = 1e-6 + p2[0].abs() * 1e-9;
    let my = 1e-6 + p2[1].abs() * 1e-9;
    p2[0] < min_x - mx || p2[0] > max_x + mx || p2[1] < min_y - my || p2[1] > max_y + my
}

/// True when triangle `tri`'s 2D f64 AABB is disjoint (beyond a generous margin)
/// from the box `bx` = `[min_x, min_y, max_x, max_y]` ⇒ no edge of `tri` can
/// cross a segment contained in `bx`. Conservative (margin dwarfs the f64 /
/// implicit-point error); a vertex with no finite f64 image disables the reject.
#[inline]
pub(crate) fn tri_aabb_disjoint(
    it: &Interner,
    tri: SubTri,
    bx: [f64; 4],
    axis: DropAxis,
    cache: &mut BTreeMap<Vid, Option<[f64; 2]>>,
) -> bool {
    let (a, b, c) = match (
        coord2d_cached(it, tri[0], axis, cache),
        coord2d_cached(it, tri[1], axis, cache),
        coord2d_cached(it, tri[2], axis, cache),
    ) {
        (Some(a), Some(b), Some(c)) => (a, b, c),
        _ => return false,
    };
    let tmin_x = a[0].min(b[0]).min(c[0]);
    let tmax_x = a[0].max(b[0]).max(c[0]);
    let tmin_y = a[1].min(b[1]).min(c[1]);
    let tmax_y = a[1].max(b[1]).max(c[1]);
    let m = 1e-6 + bx[2].abs().max(bx[3].abs()).max(tmax_x.abs()).max(tmax_y.abs()) * 1e-9;
    tmax_x < bx[0] - m || tmin_x > bx[2] + m || tmax_y < bx[1] - m || tmin_y > bx[3] + m
}
