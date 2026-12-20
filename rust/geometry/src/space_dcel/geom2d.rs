// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::arrangement::segment_intersection_param;
use super::EPS;
use crate::cmp_f64_nan_last;

// Shared plane primitives, moved to `crate::math` (#6871, #7773) and re-exported
// so the sibling modules keep importing them from here.
pub(super) use crate::math::geom2d::{line_intersection, perp_distance};
pub(super) use crate::math::v2::{area_centroid, point_in_polygon, polygon_area};

/// A point that is genuinely INSIDE `poly`.
///
/// Callers classify a whole face by testing one point of it, which is only
/// sound if the point lies in the face. A centroid does not: for a concave
/// ring it sits in the notch, so an L-shaped corridor gets classified by a
/// point in the room next door, and a room with a stub wall in it by a point
/// inside that stub. Both then read as "wall interior" and the room is lost.
///
/// The area centroid is still tried first — it is exact for every convex ring
/// and cheap. Otherwise scan horizontal lines drawn BETWEEN adjacent vertex
/// heights, where no vertex can lie on the line and the crossings therefore
/// alternate outside/inside cleanly, and take the middle of the widest
/// interior span. That span is maximally far from the ring, so the answer does
/// not hinge on a tolerance.
pub(super) fn representative_point(poly: &[[f64; 2]]) -> Option<[f64; 2]> {
    if poly.len() < 3 {
        return None;
    }
    let area = polygon_area(poly);
    if area.abs() > EPS {
        let c = area_centroid(poly, area);
        if c[0].is_finite() && c[1].is_finite() && point_in_polygon(c, poly) {
            return Some(c);
        }
    }
    let mut ys: Vec<f64> = poly.iter().map(|p| p[1]).collect();
    ys.sort_by(|a, b| cmp_f64_nan_last(*a, *b));
    let mut best: Option<([f64; 2], f64)> = None;
    for w in ys.windows(2) {
        if w[1] - w[0] < EPS {
            continue;
        }
        let y = 0.5 * (w[0] + w[1]);
        let mut xs: Vec<f64> = Vec::new();
        for i in 0..poly.len() {
            let p = poly[i];
            let q = poly[(i + 1) % poly.len()];
            if (p[1] > y) != (q[1] > y) {
                xs.push(p[0] + (y - p[1]) / (q[1] - p[1]) * (q[0] - p[0]));
            }
        }
        xs.sort_by(|a, b| cmp_f64_nan_last(*a, *b));
        let mut k = 0;
        while k + 1 < xs.len() {
            let width = xs[k + 1] - xs[k];
            if best.is_none_or(|(_, b)| width > b) {
                best = Some(([0.5 * (xs[k] + xs[k + 1]), y], width));
            }
            k += 2;
        }
    }
    best.map(|(p, _)| p)
}

/// Cheap self-intersection screen for edit feedback: O(n²) edge-pair test on a
/// single face boundary (faces are small). Not a robustness guarantee.
pub(super) fn is_simple_polygon(pts: &[[f64; 2]]) -> bool {
    let n = pts.len();
    if n < 4 {
        return n == 3;
    }
    for i in 0..n {
        let a1 = pts[i];
        let a2 = pts[(i + 1) % n];
        for j in (i + 1)..n {
            // Skip shared-endpoint neighbours.
            if j == i || (i + 1) % n == j || (j + 1) % n == i {
                continue;
            }
            let b1 = pts[j];
            let b2 = pts[(j + 1) % n];
            if segment_intersection_param(a1, a2, b1, b2).is_some() {
                return false;
            }
        }
    }
    true
}

/// `is_simple_polygon` plus the touches it lets through (#14048): two
/// vertices at one point (a pinched bowtie), a vertex on another edge, and an
/// edge doubling back along its neighbour. For a standalone ring such as
/// `add_face`'s input. A face boundary cannot use it, because a bridged room
/// legitimately passes the bridge's ends twice.
pub(super) fn is_strictly_simple(pts: &[[f64; 2]]) -> bool {
    if !is_simple_polygon(pts) {
        return false;
    }
    let n = pts.len();
    (0..n).all(|i| {
        let j = (i + 1) % n;
        let (a, b) = (pts[i], pts[j]);
        pts.iter().enumerate().all(|(k, &p)| k == i || k == j || !on_segment(p, a, b))
    })
}

/// The ray cast alone treats some boundary points as outside. An inset
/// can lie on the original wall wherever its half-thickness is zero.
pub(super) fn point_in_or_on_polygon(p: [f64; 2], poly: &[[f64; 2]]) -> bool {
    point_in_polygon(p, poly)
        || (0..poly.len()).any(|i| on_segment(p, poly[i], poly[(i + 1) % poly.len()]))
}

/// Whether `p` lies within `EPS` of the closed segment `a`–`b`.
fn on_segment(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> bool {
    let d = [b[0] - a[0], b[1] - a[1]];
    let r = [p[0] - a[0], p[1] - a[1]];
    let len = d[0].hypot(d[1]);
    if len == 0.0 {
        // Both the cross and dot products vanish for every p in this case.
        return r[0].hypot(r[1]) <= EPS;
    }
    let along = d[0] * r[0] + d[1] * r[1];
    (d[0] * r[1] - d[1] * r[0]).abs() <= EPS * len
        && along >= -EPS * len
        && along <= len * len + EPS * len
}

type Point = [f64; 2];

/// Intersect the room with the line through each inset edge. In that
/// edge's frame consecutive pairs of crossings bound the interior, just
/// as in representative_point. Include collinear boundary spans as well:
/// a wall of zero thickness can coincide with the inset. A gap in this
/// union is an exterior excursion, even if both corners are in the room.
pub(super) fn edges_inside(centre: &[Point], verts: &[Point]) -> bool {
    let mut hits = Vec::new();
    let mut spans = Vec::new();
    for (i, &a) in verts.iter().enumerate() {
        let b = verts[(i + 1) % verts.len()];
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let len = dx.hypot(dy);
        if len <= EPS {
            continue;
        }
        let (ux, uy) = (dx / len, dy / len);
        let project = |p: Point| {
            let (x, y) = (p[0] - a[0], p[1] - a[1]);
            (ux * x + uy * y, ux * y - uy * x)
        };
        hits.clear();
        spans.clear();
        let (mut x, mut y) = project(centre[centre.len() - 1]);
        for &p in centre {
            let (u, v) = project(p);
            if y.abs() <= EPS && v.abs() <= EPS {
                spans.push((x.min(u), x.max(u)));
            }
            if (y > 0.0) != (v > 0.0) {
                hits.push(x + (u - x) * (y / (y - v)));
            }
            (x, y) = (u, v);
        }
        hits.sort_unstable_by(|a, b| cmp_f64_nan_last(*a, *b));
        spans.extend(hits.chunks_exact(2).map(|pair| (pair[0], pair[1])));
        spans.sort_unstable_by(|a, b| cmp_f64_nan_last(a.0, b.0));
        let mut covered = 0.0_f64;
        for &(start, end) in &spans {
            if start > covered + EPS {
                break;
            }
            covered = covered.max(end);
        }
        if covered + EPS < len {
            return false;
        }
    }
    true
}

/// A flush jog can reduce to one point. Ignore consecutive duplicates
/// while checking for pinches, backtracks and overlaps. Only vertices
/// already shared in the source walk (a bridge) may coincide again.
pub(super) fn no_new_contacts(centre: &[Point], verts: &[Point], caps: &[usize]) -> bool {
    let origin = |i: usize| centre[i - caps.partition_point(|&cap| cap <= i)];
    let coincident = |i: usize, j: usize| {
        (verts[i][0] - verts[j][0]).hypot(verts[i][1] - verts[j][1]) <= EPS
    };
    let ring: Vec<_> = (0..verts.len())
        .filter(|&i| !coincident(i, (i + 1) % verts.len()))
        .collect();
    ring.len() >= 3 && ring.iter().enumerate().all(|(edge, &i)| {
        let j = ring[(edge + 1) % ring.len()];
        ring.iter().all(|&k| {
            k == i || k == j || !on_segment(verts[k], verts[i], verts[j])
                || (coincident(i, k) && origin(i) == origin(k))
                || (coincident(j, k) && origin(j) == origin(k))
        })
    })
}
