// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Shared 2D planar geometry primitives for earthworks, building massing,
//! and terrain clipping.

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

#[inline]
pub(crate) fn tri_area_2d(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> f64 {
    cross_2d([a[0], a[1]], [b[0], b[1]], [c[0], c[1]]).abs() * 0.5
}

/// Largest coordinate, elevation or height difference in metres that the context
/// solvers accept. It keeps every derived area and volume finite.
pub(crate) const MAX_METRES: f64 = 1.0e9;

/// Thinnest triangle in metres whose loss to f32 rounding matters. Clipping and
/// ear cutting leave thinner slivers, whose loss opens no visible gap.
const MIN_TRIANGLE_HEIGHT: f64 = 1e-3;

/// Whether a triangle survives as f32 vertices relative to `origin`. `Ok(false)`
/// is a negligible sliver to leave out; a triangle that matters is refused when
/// rounding would collapse it or turn it over.
pub(crate) fn survives_f32(tri: [[f64; 3]; 3], origin: [f64; 3]) -> Result<bool, String> {
    let normal = |[a, b, c]: [[f64; 3]; 3]| {
        let ab: [f64; 3] = std::array::from_fn(|k| b[k] - a[k]);
        let ac: [f64; 3] = std::array::from_fn(|k| c[k] - a[k]);
        [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]]
    };
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let exact = normal(tri);
    let rounded = normal(tri.map(|p| std::array::from_fn(|k| f64::from((p[k] - origin[k]) as f32))));
    if dot(rounded, exact) > 0.0 { return Ok(true); }
    let longest = (0..3)
        .map(|i| { let e: [f64; 3] = std::array::from_fn(|k| tri[(i + 1) % 3][k] - tri[i][k]); dot(e, e).sqrt() })
        .fold(0.0, f64::max);
    if dot(exact, exact).sqrt() <= longest * MIN_TRIANGLE_HEIGHT { return Ok(false); }
    Err("geometry is too far from its origin for its detail to survive f32 coordinates".into())
}

/// Unsigned XY area of a 3D convex/simple polygon.
pub(crate) fn poly_area_2d_3d(poly: &[[f64; 3]]) -> f64 {
    if poly.len() < 3 {
        return 0.0;
    }
    let o = [poly[0][0], poly[0][1]];
    let mut sum = 0.0;
    for i in 1..(poly.len() - 1) {
        sum += cross_2d(o, [poly[i][0], poly[i][1]], [poly[i + 1][0], poly[i + 1][1]]);
    }
    sum.abs() * 0.5
}

/// Point-in-triangle test for a CCW 2D triangle `(a, b, c)` (inclusive of edges).
#[inline]
pub(crate) fn point_in_triangle_2d(p: [f64; 2], a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> bool {
    cross_2d(a, b, p) >= -1e-10 && cross_2d(b, c, p) >= -1e-10 && cross_2d(c, a, p) >= -1e-10
}

/// Even-odd point-in-polygon test for a closed 2D ring (`first == last`).
pub(crate) fn point_in_poly_xy(p: [f64; 2], ring: &[[f64; 2]]) -> bool {
    let mut inside = false;
    for edge in ring.windows(2) {
        let (a, b) = (edge[0], edge[1]);
        if (a[1] > p[1]) != (b[1] > p[1])
            && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]
        {
            inside = !inside;
        }
    }
    inside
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

/// Clip a 3D polygon in XY against directed half-plane `a -> b` (CCW inside = left).
pub(crate) fn clip_half_plane(poly: &[[f64; 3]], a: [f64; 2], b: [f64; 2]) -> Vec<[f64; 3]> {
    if poly.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(poly.len() + 1);
    let n = poly.len();
    for i in 0..n {
        let curr = poly[i];
        let next = poly[(i + 1) % n];
        let dc = cross_2d(a, b, [curr[0], curr[1]]);
        let dn = cross_2d(a, b, [next[0], next[1]]);
        let ic = dc >= -EPS;
        let inx = dn >= -EPS;
        if ic {
            out.push(curr);
        }
        if ic != inx {
            let denom = dc - dn;
            if denom.abs() > 1e-15 {
                let t = (dc / denom).clamp(0.0, 1.0);
                out.push([
                    curr[0] + (next[0] - curr[0]) * t,
                    curr[1] + (next[1] - curr[1]) * t,
                    curr[2] + (next[2] - curr[2]) * t,
                ]);
            }
        }
    }
    out
}

/// Split a 3D polygon in XY by directed line `a -> b` into `(left_inside, right_outside)`.
pub(crate) fn split_half_plane_xy(
    poly: &[[f64; 3]],
    a: [f64; 2],
    b: [f64; 2],
) -> (Vec<[f64; 3]>, Vec<[f64; 3]>) {
    if poly.is_empty() {
        return (Vec::new(), Vec::new());
    }
    let mut inside = Vec::with_capacity(poly.len() + 1);
    let mut outside = Vec::with_capacity(poly.len() + 1);
    let n = poly.len();
    for i in 0..n {
        let curr = poly[i];
        let next = poly[(i + 1) % n];
        let dc = cross_2d(a, b, [curr[0], curr[1]]);
        let dn = cross_2d(a, b, [next[0], next[1]]);
        if dc >= -EPS {
            inside.push(curr);
        }
        if dc <= EPS {
            outside.push(curr);
        }
        if (dc < -EPS && dn > EPS) || (dc > EPS && dn < -EPS) {
            let denom = dc - dn;
            if denom.abs() > 1e-15 {
                let t = (dc / denom).clamp(0.0, 1.0);
                let cut = [
                    curr[0] + (next[0] - curr[0]) * t,
                    curr[1] + (next[1] - curr[1]) * t,
                    curr[2] + (next[2] - curr[2]) * t,
                ];
                inside.push(cut);
                outside.push(cut);
            }
        }
    }
    (inside, outside)
}

/// Subtract one CCW 2D triangle `clip` from a collection of 3D convex polygons in XY,
/// returning only the non-overlapping outside remainder pieces with exact interpolated Z.
pub(crate) fn subtract_triangle_xy(
    polys: Vec<Vec<[f64; 3]>>,
    clip: [[f64; 2]; 3],
) -> Vec<Vec<[f64; 3]>> {
    let min_x = clip[0][0].min(clip[1][0]).min(clip[2][0]);
    let max_x = clip[0][0].max(clip[1][0]).max(clip[2][0]);
    let min_y = clip[0][1].min(clip[1][1]).min(clip[2][1]);
    let max_y = clip[0][1].max(clip[1][1]).max(clip[2][1]);
    let mut next = Vec::with_capacity(polys.len());
    for poly in polys {
        if poly.len() < 3 {
            continue;
        }
        let disjoint = poly.iter().all(|p| p[0] <= min_x + EPS)
            || poly.iter().all(|p| p[0] >= max_x - EPS)
            || poly.iter().all(|p| p[1] <= min_y + EPS)
            || poly.iter().all(|p| p[1] >= max_y - EPS);
        if disjoint {
            next.push(poly);
            continue;
        }
        let mut inside = poly;
        for edge in 0..3 {
            let (in_part, out_part) =
                split_half_plane_xy(&inside, clip[edge], clip[(edge + 1) % 3]);
            if out_part.len() >= 3 && poly_area_2d_3d(&out_part) > 1e-10 {
                next.push(out_part);
            }
            inside = in_part;
            if inside.len() < 3 || poly_area_2d_3d(&inside) <= 1e-10 {
                break;
            }
        }
    }
    next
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
