// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Shared 2D planar geometry primitives for building massing and terrain clipping.

const EPS: f64 = 1e-12;
const EQ_EPS: f64 = 1e-12;

#[inline]
pub(crate) fn cross_2d(o: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
}

#[inline]
pub(crate) fn approx_eq_2d(a: [f64; 2], b: [f64; 2]) -> bool {
    (a[0] - b[0]).abs() <= EQ_EPS && (a[1] - b[1]).abs() <= EQ_EPS
}

/// Signed area of a closed 2D ring (`first == last`), translated to `ring[0]`
/// to prevent catastrophic cancellation at large projected/UTM coordinates.
pub(crate) fn signed_area_2d(ring: &[[f64; 2]]) -> f64 {
    if ring.len() < 4 {
        return 0.0;
    }
    let o = ring[0];
    ring.windows(2)
        .map(|e| (e[0][0] - o[0]) * (e[1][1] - o[1]) - (e[1][0] - o[0]) * (e[0][1] - o[1]))
        .sum::<f64>()
        * 0.5
}

/// Largest coordinate, elevation or height difference in metres that the context
/// solvers accept. It keeps every derived area and volume finite.
pub(crate) const MAX_METRES: f64 = 1.0e9;

/// Point-in-triangle test for a CCW 2D triangle `(a, b, c)` (inclusive of edges).
#[inline]
pub(crate) fn point_in_triangle_2d(p: [f64; 2], a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> bool {
    cross_2d(a, b, p) >= -1e-10 && cross_2d(b, c, p) >= -1e-10 && cross_2d(c, a, p) >= -1e-10
}

/// Even-odd point-in-polygon test for an open 2D ring.
pub(crate) fn point_in_open_poly_xy(p: [f64; 2], open: &[[f64; 2]]) -> bool {
    let n = open.len();
    if n < 3 {
        return false;
    }
    let mut inside = false;
    for i in 0..n {
        let a = open[i];
        let b = open[(i + 1) % n];
        if (a[1] > p[1]) != (b[1] > p[1])
            && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]
        {
            inside = !inside;
        }
    }
    inside
}

/// True if `p` lies on closed segment `[a, b]` (within tolerance).
pub(crate) fn on_segment_2d(a: [f64; 2], b: [f64; 2], p: [f64; 2]) -> bool {
    let len = (b[0] - a[0]).hypot(b[1] - a[1]);
    if cross_2d(a, b, p).abs() > 1e-9 * len.max(1.0) {
        return false;
    }
    let (min_x, max_x) = if a[0] < b[0] { (a[0], b[0]) } else { (b[0], a[0]) };
    let (min_y, max_y) = if a[1] < b[1] { (a[1], b[1]) } else { (b[1], a[1]) };
    p[0] >= min_x - 1e-9 && p[0] <= max_x + 1e-9 && p[1] >= min_y - 1e-9 && p[1] <= max_y + 1e-9
}

/// True if closed segments `[a, b]` and `[c, d]` intersect (cross, touch, or overlap).
pub(crate) fn segments_intersect_closed(
    a: [f64; 2],
    b: [f64; 2],
    c: [f64; 2],
    d: [f64; 2],
) -> bool {
    if a[0].max(b[0]) < c[0].min(d[0]) - 1e-9
        || c[0].max(d[0]) < a[0].min(b[0]) - 1e-9
        || a[1].max(b[1]) < c[1].min(d[1]) - 1e-9
        || c[1].max(d[1]) < a[1].min(b[1]) - 1e-9
    {
        return false;
    }
    let d1 = cross_2d(c, d, a);
    let d2 = cross_2d(c, d, b);
    let d3 = cross_2d(a, b, c);
    let d4 = cross_2d(a, b, d);
    if ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS))
        && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))
    {
        return true;
    }
    on_segment_2d(c, d, a)
        || on_segment_2d(c, d, b)
        || on_segment_2d(a, b, c)
        || on_segment_2d(a, b, d)
}

/// True if open segments `(a, b)` and `(c, d)` strictly cross each other.
pub(crate) fn segments_intersect_open(
    a: [f64; 2],
    b: [f64; 2],
    c: [f64; 2],
    d: [f64; 2],
) -> bool {
    if approx_eq_2d(a, c) || approx_eq_2d(a, d) || approx_eq_2d(b, c) || approx_eq_2d(b, d) {
        return false;
    }
    let d1 = cross_2d(c, d, a);
    let d2 = cross_2d(c, d, b);
    let d3 = cross_2d(a, b, c);
    let d4 = cross_2d(a, b, d);
    ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS))
        && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))
}

/// True if `target` lies inside the local CCW interior cone at vertex `curr`
/// with neighbors `prev -> curr -> next`.
pub(crate) fn in_cone_ccw(prev: [f64; 2], curr: [f64; 2], next: [f64; 2], target: [f64; 2]) -> bool {
    if cross_2d(prev, curr, next) >= 0.0 {
        cross_2d(prev, curr, target) > -EPS && cross_2d(curr, next, target) > -EPS
    } else {
        cross_2d(prev, curr, target) > EPS || cross_2d(curr, next, target) > EPS
    }
}

/// Safe deterministic ear-clipping triangulation of a CCW simple (or weakly-simple
/// hole-bridged) 2D polygon given as an open ring. Never emits inverted fallback triangles.
pub(crate) fn triangulate_ccw(pts: &[[f64; 2]]) -> Result<Vec<[usize; 3]>, String> {
    if pts.len() < 3 {
        return Err("polygon ring requires at least 3 distinct vertices".into());
    }
    let mut active: Vec<usize> = Vec::with_capacity(pts.len());
    for i in 0..pts.len() {
        if active.last().is_none_or(|&prev| !approx_eq_2d(pts[prev], pts[i])) {
            active.push(i);
        }
    }
    while active.len() > 1 && approx_eq_2d(pts[*active.first().unwrap()], pts[*active.last().unwrap()]) {
        active.pop();
    }
    if active.len() < 3 {
        return Err("polygon ring requires at least 3 distinct vertices".into());
    }

    let mut tris = Vec::with_capacity(active.len().saturating_sub(2));
    let mut guard = active.len().saturating_mul(active.len()).min(2_000_000);
    while active.len() > 3 {
        if guard == 0 {
            return Err("polygon triangulation did not converge".into());
        }
        guard -= 1;
        let n = active.len();
        let mut clipped = false;
        for i in 0..n {
            let prev = active[(i + n - 1) % n];
            let curr = active[i];
            let next = active[(i + 1) % n];
            let (a, b, c) = (pts[prev], pts[curr], pts[next]);
            if cross_2d(a, b, c) <= EPS {
                continue;
            }
            let contains = active.iter().any(|&k| {
                k != prev
                    && k != curr
                    && k != next
                    && !approx_eq_2d(pts[k], a)
                    && !approx_eq_2d(pts[k], b)
                    && !approx_eq_2d(pts[k], c)
                    && point_in_triangle_2d(pts[k], a, b, c)
            });
            if contains {
                continue;
            }
            let crosses_edge = (0..n).any(|j| {
                let u = pts[active[j]];
                let v = pts[active[(j + 1) % n]];
                segments_intersect_open(u, v, a, c)
                    || segments_intersect_open(u, v, a, b)
                    || segments_intersect_open(u, v, b, c)
            });
            if crosses_edge {
                continue;
            }
            tris.push([prev, curr, next]);
            active.remove(i);
            clipped = true;
            break;
        }
        if !clipped {
            // Remove a collinear or zero-area duplicate vertex without emitting an inverted triangle.
            let mut removed = false;
            for i in 0..n {
                let prev = active[(i + n - 1) % n];
                let curr = active[i];
                let next = active[(i + 1) % n];
                let (a, b, c) = (pts[prev], pts[curr], pts[next]);
                let degenerate = approx_eq_2d(a, b)
                    || approx_eq_2d(b, c)
                    || approx_eq_2d(a, c)
                    || (cross_2d(a, b, c).abs() <= EPS && on_segment_2d(a, c, b));
                if degenerate {
                    active.remove(i);
                    removed = true;
                    break;
                }
            }
            if !removed {
                return Err("polygon triangulation failed: self-intersecting or invalid ring".into());
            }
        }
    }
    if active.len() == 3 {
        let cr = cross_2d(pts[active[0]], pts[active[1]], pts[active[2]]);
        if cr > EPS {
            tris.push([active[0], active[1], active[2]]);
        } else if cr < -EPS {
            return Err("polygon triangulation failed: inverted final triangle".into());
        }
    }
    if tris.is_empty() {
        return Err("polygon triangulation produced zero area".into());
    }
    Ok(tris)
}
