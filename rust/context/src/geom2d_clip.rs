// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Clipping, splitting and subtracting 3D polygons in XY, with interpolated Z.

use crate::geom2d::{cross_2d, EPS};

#[inline]
pub(crate) fn tri_area_2d(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> f64 {
    cross_2d([a[0], a[1]], [b[0], b[1]], [c[0], c[1]]).abs() * 0.5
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

/// The part of triangle `src` inside the CCW triangle `clip` in XY.
pub(crate) fn clip_tri_to_tri_xy(src: [[f64; 3]; 3], clip: [[f64; 2]; 3]) -> Vec<[f64; 3]> {
    let mut poly = src.to_vec();
    for i in 0..3 {
        poly = clip_half_plane(&poly, clip[i], clip[(i + 1) % 3]);
        if poly.len() < 3 { return Vec::new(); }
    }
    poly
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

/// Subtract one convex CCW polygon `clip` from a collection of 3D convex polygons in XY,
/// returning only the non-overlapping outside remainder pieces with exact interpolated Z.
pub(crate) fn subtract_convex_xy(polys: Vec<Vec<[f64; 3]>>, clip: &[[f64; 2]]) -> Vec<Vec<[f64; 3]>> {
    // Corners on top of each other have no edge to cut along. Leaving that edge out
    // would open the outline of a needle, and it would cut far beyond its end.
    let mut outline: Vec<[f64; 2]> = Vec::with_capacity(clip.len());
    let apart = |a: [f64; 2], b: [f64; 2]| (b[0] - a[0]).hypot(b[1] - a[1]) >= 1e-9;
    for &p in clip {
        if outline.last().is_none_or(|&last| apart(last, p)) { outline.push(p); }
    }
    while outline.len() > 1 && !apart(outline[outline.len() - 1], outline[0]) { outline.pop(); }
    if outline.len() < 3 { return polys; }
    let clip = &outline;
    let [min_x, min_y, max_x, max_y] = bounds_2d(clip.iter().copied());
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
        for edge in 0..clip.len() {
            let (a, b) = (clip[edge], clip[(edge + 1) % clip.len()]);
            // A repeated corner has no direction, so everything would lie on both sides of it.
            let (in_part, out_part) = split_half_plane_xy(&inside, a, b);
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

/// `[min_x, min_y, max_x, max_y]` of some points.
pub(crate) fn bounds_2d(points: impl IntoIterator<Item = [f64; 2]>) -> [f64; 4] {
    let empty = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
    points.into_iter().fold(empty, |b, p| [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])])
}

/// Whether two boxes share no area.
pub(crate) fn apart(a: [f64; 4], b: [f64; 4]) -> bool {
    a[0] >= b[2] || b[0] >= a[2] || a[1] >= b[3] || b[1] >= a[3]
}
