// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Plane vectors and ring primitives over `[f64; 2]`: the one home for the
//! 2D kit that `geom2d`, `bool2d`, `scan_outline`, the triangulator, the
//! export plates and the processing PDF/scan code each used to carry a copy
//! of (#7773). Every function is FMA-free with the op order written out; see
//! the [module conventions](super).
//!
//! Rings are *implicitly closed* (edge `i` runs `ring[i] -> ring[(i + 1) % n]`).
//! The `_by` forms take an index accessor instead of a slice so a flat
//! `[x0, y0, x1, y1, ..]` buffer, a nalgebra `Point2` contour or a half-edge
//! cycle run through the very same loop without being copied first.
//!
//! The exact (Shewchuk) predicates live in [`geom2d`](super::geom2d).

/// A plane point or vector.
pub type P2 = [f64; 2];

#[inline]
pub fn add(a: P2, b: P2) -> P2 {
    [a[0] + b[0], a[1] + b[1]]
}

#[inline]
pub fn sub(a: P2, b: P2) -> P2 {
    [a[0] - b[0], a[1] - b[1]]
}

#[inline]
pub fn scale(a: P2, s: f64) -> P2 {
    [a[0] * s, a[1] * s]
}

/// `a0*b0 + a1*b1`, never fused.
#[inline]
pub fn dot(a: P2, b: P2) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

/// The z component of the 3D cross product: `a0*b1 - a1*b0`, never fused.
#[inline]
pub fn cross(a: P2, b: P2) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

/// Euclidean length, `dot(a, a).sqrt()`.
#[inline]
pub fn norm(a: P2) -> f64 {
    dot(a, a).sqrt()
}

/// Distance via `hypot` (no intermediate overflow).
#[inline]
pub fn dist(a: P2, b: P2) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

/// Squared distance, `dx*dx + dy*dy`.
#[inline]
pub fn dist2(a: P2, b: P2) -> f64 {
    let dx = a[0] - b[0];
    let dy = a[1] - b[1];
    dx * dx + dy * dy
}

/// Twice the signed shoelace area of the closed ring `at(0..n)`: positive for
/// counter-clockwise. No degenerate guard (`n < 3` sums to zero or the
/// caller's own NaN); [`polygon_area`] adds it.
#[inline]
pub fn shoelace2_by(n: usize, at: impl Fn(usize) -> P2) -> f64 {
    shoelace2_edges((0..n).map(|i| (at(i), at((i + 1) % n))))
}

/// [`shoelace2_by`] over explicit directed edges `(from, to)`, for a cycle
/// that is not stored as a vertex array (a half-edge loop).
#[inline]
pub fn shoelace2_edges(edges: impl IntoIterator<Item = (P2, P2)>) -> f64 {
    let mut acc = 0.0;
    for (p, q) in edges {
        acc += p[0] * q[1] - q[0] * p[1];
    }
    acc
}

/// Twice the signed shoelace area of the closed ring `at(0..n)` with a proven
/// exact sign (positive for counter-clockwise, `0` below three vertices).
///
/// Step 1 sums `t1 - t2` in the exact order of [`shoelace2_by`] alongside
/// `abs_sum = sum(|t1| + |t2|)`. Each product `t = p*q` suffers 1 mul, 1 sub,
/// and at most `n - 1` adds (`<= n + 1` roundings of `u = 2^-53`), and
/// `abs_sum` rounds at most `n` times, so for `n < 2^50` Higham's `gamma`
/// bound gives `|sum - exact| < (n + 2) * EPSILON * abs_sum + 2 * n * MIN_POSITIVE`.
/// Whenever `sum.abs() > bound` (both finite, `n < 2^50`), `sum` has the proven
/// exact sign and equals [`shoelace2_by`] bit-for-bit.
///
/// If a product overflows in Step 1, `sum` or `abs_sum` becomes non-finite, so
/// Step 1 falls through to Step 2, whose `[1e-140, 1e140]` coordinate gate
/// returns Step 1's `sum` (`main`'s result) unchanged.
///
/// Otherwise Step 2 falls back to an exact Shewchuk expansion (compressed
/// whenever length reaches 64, bounding scratch to <= 68 `f64` limbs across
/// `[-1074, 1023]`). If the ring lies outside `[1e-140, 1e140]`, contains any
/// non-finite or subnormal coordinate, hits a non-zero product `< 1e-290` where
/// `two_product` could underflow, or has exact area `0.0`, Step 3 returns
/// Step 1's `sum` unchanged.
#[inline]
pub(crate) fn shoelace2_exact_by(n: usize, at: impl Fn(usize) -> P2) -> f64 {
    if n < 3 {
        return 0.0;
    }
    let mut sum = 0.0;
    let mut abs_sum = 0.0;
    let mut p = at(0);
    let first = p;
    for i in 1..n {
        let q = at(i);
        let t1 = p[0] * q[1];
        let t2 = q[0] * p[1];
        sum += t1 - t2;
        abs_sum += t1.abs() + t2.abs();
        p = q;
    }
    let t1 = p[0] * first[1];
    let t2 = first[0] * p[1];
    sum += t1 - t2;
    abs_sum += t1.abs() + t2.abs();

    let nf = n as f64;
    let bound = (nf + 2.0) * f64::EPSILON * abs_sum + 2.0 * nf * f64::MIN_POSITIVE;
    if (n as u64) < (1u64 << 50) && sum.is_finite() && abs_sum.is_finite() && sum.abs() > bound {
        return sum;
    }
    shoelace2_exact_slow(n, at, sum)
}

/// Shewchuk Theorem 23 compression: converts a nonoverlapping expansion into
/// a nonadjacent one of at most ~42 non-zero `f64` limbs across `[-1074, 1023]`.
fn compress_expansion(e: &[f64], out: &mut Vec<f64>) {
    use geometry_predicates::predicates::fast_two_sum;
    let len = e.len();
    if len <= 1 {
        out.clear();
        out.extend_from_slice(e);
        return;
    }
    out.resize(len, 0.0);
    let mut bottom = len - 1;
    let mut q = e[bottom];
    for &enow in e[..len - 1].iter().rev() {
        let [lo, hi] = fast_two_sum(q, enow);
        if lo != 0.0 {
            out[bottom] = hi;
            bottom -= 1;
            q = lo;
        } else {
            q = hi;
        }
    }
    let mut top = 0usize;
    for i in (bottom + 1)..len {
        let [lo, hi] = fast_two_sum(out[i], q);
        if lo != 0.0 {
            out[top] = lo;
            top += 1;
        }
        q = hi;
    }
    out[top] = q;
    out.truncate(top + 1);
}

#[cold]
#[inline(never)]
fn shoelace2_exact_slow(n: usize, at: impl Fn(usize) -> P2, fallback: f64) -> f64 {
    use geometry_predicates::predicates::{grow_expansion_zeroelim, two_product};
    use super::tol::{EXACT_AREA_COORD_MAX, EXACT_AREA_COORD_MIN, EXACT_AREA_PRODUCT_MIN};
    const COMPRESS_AT: usize = 64;

    let mut max_abs = 0.0_f64;
    for i in 0..n {
        let p = at(i);
        if !p[0].is_finite()
            || !p[1].is_finite()
            || (p[0] != 0.0 && p[0].abs() < f64::MIN_POSITIVE)
            || (p[1] != 0.0 && p[1].abs() < f64::MIN_POSITIVE)
        {
            return fallback;
        }
        max_abs = max_abs.max(p[0].abs()).max(p[1].abs());
    }
    if !(EXACT_AREA_COORD_MIN..=EXACT_AREA_COORD_MAX).contains(&max_abs) {
        return fallback;
    }

    let mut acc = Vec::with_capacity(COMPRESS_AT + 4);
    let mut tmp = Vec::with_capacity(COMPRESS_AT + 4);
    acc.push(0.0);

    let push_term = |acc: &mut Vec<f64>, tmp: &mut Vec<f64>, term: f64| -> bool {
        if term == 0.0 {
            return true;
        }
        if !term.is_finite() {
            return false;
        }
        tmp.resize(acc.len() + 1, 0.0);
        let new_len = grow_expansion_zeroelim(acc, term, tmp);
        tmp.truncate(new_len);
        std::mem::swap(acc, tmp);
        acc.last().is_some_and(|v| v.is_finite())
    };

    let first = at(0);
    let mut prev = first;
    for i in 1..=n {
        let next = if i < n { at(i) } else { first };
        let [lo1, hi1] = two_product(prev[0], next[1]);
        let [lo2, hi2] = two_product(next[0], prev[1]);
        if !hi1.is_finite()
            || !hi2.is_finite()
            || (prev[0] != 0.0 && next[1] != 0.0 && hi1.abs() < EXACT_AREA_PRODUCT_MIN)
            || (next[0] != 0.0 && prev[1] != 0.0 && hi2.abs() < EXACT_AREA_PRODUCT_MIN)
        {
            return fallback;
        }
        for term in [lo1, hi1, -lo2, -hi2] {
            if !push_term(&mut acc, &mut tmp, term) {
                return fallback;
            }
        }
        if acc.len() >= COMPRESS_AT {
            compress_expansion(&acc, &mut tmp);
            std::mem::swap(&mut acc, &mut tmp);
        }
        prev = next;
    }

    compress_expansion(&acc, &mut tmp);
    let top = *tmp.last().unwrap_or(&0.0);
    if top == 0.0 || !top.is_finite() {
        return fallback;
    }
    top
}

/// Area centroid of a ring whose signed area is `area` (non-zero): the
/// `(p + q) * cross` moment sum over six times the area. Non-finite when the
/// area is zero; the caller screens that.
pub fn area_centroid(poly: &[P2], area: f64) -> P2 {
    let (mut cx, mut cy) = (0.0, 0.0);
    for i in 0..poly.len() {
        let p = poly[i];
        let q = poly[(i + 1) % poly.len()];
        let cross = p[0] * q[1] - q[0] * p[1];
        cx += (p[0] + q[0]) * cross;
        cy += (p[1] + q[1]) * cross;
    }
    [cx / (6.0 * area), cy / (6.0 * area)]
}

/// Signed shoelace area of the closed ring `at(0..n)`; `0` below three
/// vertices. Non-finite coordinates propagate as NaN.
#[inline]
pub fn signed_area_by(n: usize, at: impl Fn(usize) -> P2) -> f64 {
    if n < 3 {
        return 0.0;
    }
    shoelace2_by(n, at) * 0.5
}

/// Signed shoelace area: positive for a counter-clockwise ring, `0` below
/// three vertices.
pub fn polygon_area(pts: &[P2]) -> f64 {
    signed_area_by(pts.len(), |i| pts[i])
}

/// Even-odd ray cast of `p` against the closed ring `at(0..n)`; `false` below
/// three vertices. A point on the boundary is decided by the half-open
/// crossing rule (an edge counts when exactly one endpoint is above `p.y` and
/// `p.x` is strictly left of the crossing), and a NaN comparison never counts
/// as a crossing.
#[inline]
pub fn point_in_ring_by(p: P2, n: usize, at: impl Fn(usize) -> P2) -> bool {
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let (pi, pj) = (at(i), at(j));
        let (xi, yi) = (pi[0], pi[1]);
        let (xj, yj) = (pj[0], pj[1]);
        if ((yi > p[1]) != (yj > p[1])) && (p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Ray-cast point-in-polygon for an arbitrary simple ring.
pub fn point_in_polygon(p: P2, poly: &[P2]) -> bool {
    point_in_ring_by(p, poly.len(), |i| poly[i])
}

/// Bounding box `[min_x, min_y, max_x, max_y]` of `points`; the empty set
/// gives `[+INF, +INF, -INF, -INF]`. `f64::min`/`max` skip NaN, so a NaN
/// coordinate never poisons the box.
pub fn bbox(points: impl IntoIterator<Item = P2>) -> [f64; 4] {
    let mut b = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
    for p in points {
        b = [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])];
    }
    b
}

/// Distance from `p` to the closed segment `a-b` (the point distance when
/// the segment is a point).
pub fn point_segment_distance(p: P2, a: P2, b: P2) -> f64 {
    let d = [b[0] - a[0], b[1] - a[1]];
    let q = [p[0] - a[0], p[1] - a[1]];
    let n = d[0] * d[0] + d[1] * d[1];
    let t = if n == 0. {
        0.
    } else {
        ((q[0] * d[0] + q[1] * d[1]) / n).clamp(0., 1.)
    };
    (q[0] - t * d[0]).hypot(q[1] - t * d[1])
}
