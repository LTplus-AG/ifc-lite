// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Region queries for the trim triangulation, in grid-cell coordinates,
//! linear in the rings' size rather than their size times the grid's: which
//! interior grid points lie inside an odd number of rings and clear of every
//! ring edge, and which constrained-Delaunay triangles lie inside.

use super::bounds::segment_distance_2d;
use crate::math::tol;
use crate::Point3;
use nalgebra::Point2;

/// A loop vertex in a zip: its position round the box, grid point and index.
type Step = (f64, Point2<f64>, usize);

/// For each interior grid point `(i, j)`, `0 < i < nx`, `0 < j < ny`
/// (row-major in i), whether it is inside an odd number of `rings` and
/// farther than `clearance` from each ring edge.
pub(super) fn interior_points(rings: &[Vec<Point2<f64>>], (nx, ny): (usize, usize), clearance: f64) -> Vec<bool> {
    let rows = ny.saturating_sub(1);
    let index = |i: usize, j: usize| (i - 1) * rows + (j - 1);
    let mut keep = vec![false; nx.saturating_sub(1) * rows];
    // Even-odd along each column: the edges crossing the line `x = i`.
    let mut crossings: Vec<Vec<f64>> = vec![Vec::new(); nx.saturating_sub(1)];
    for (a, b) in edges(rings) {
        let (lo, hi) = if a.x < b.x { (a, b) } else { (b, a) };
        // Columns with lo.x <= i < hi.x, the half-open rule of `inside_2d`.
        let first = (lo.x.ceil().max(1.0)) as usize;
        let mut i = first;
        while i < nx && (i as f64) < hi.x {
            let x = i as f64;
            crossings[i - 1].push(lo.y + (x - lo.x) * (hi.y - lo.y) / (hi.x - lo.x));
            i += 1;
        }
    }
    for (column, ys) in crossings.iter_mut().enumerate() {
        ys.sort_by(f64::total_cmp);
        let mut below = 0;
        for j in 1..ny {
            while below < ys.len() && ys[below] < j as f64 {
                below += 1;
            }
            keep[column * rows + (j - 1)] = (ys.len() - below) % 2 == 1;
        }
    }
    // Clearance: only the grid points near each edge are measured.
    for (a, b) in edges(rings) {
        let x_lo = (a.x.min(b.x) - clearance).ceil().max(1.0);
        let x_hi = (a.x.max(b.x) + clearance).floor().min(nx as f64 - 1.0);
        let mut x = x_lo;
        while x <= x_hi {
            let (y_lo, y_hi) = y_range(a, b, x - clearance, x + clearance);
            let mut y = (y_lo - clearance).ceil().max(1.0);
            while y <= (y_hi + clearance).floor().min(ny as f64 - 1.0) {
                let (i, j) = (x as usize, y as usize);
                if keep[index(i, j)] && segment_distance_2d(&Point2::new(x, y), a, b) <= clearance {
                    keep[index(i, j)] = false;
                }
                y += 1.0;
            }
            x += 1.0;
        }
    }
    keep
}

/// Cells `(i, j)`, `0 <= i < nx`, `0 <= j < ny` (row-major in i), wholly in
/// the trimmed region: all four corners are kept interior points
/// ([`interior_points`]) and no ring edge enters the cell. These are meshed
/// as the grid is; only the band between them and the rings is triangulated.
pub(super) fn full_cells(rings: &[Vec<Point2<f64>>], (nx, ny): (usize, usize), keep: &[bool]) -> Vec<bool> {
    let rows = ny.saturating_sub(1);
    let kept = |i: usize, j: usize| i >= 1 && i < nx && j >= 1 && j < ny && keep[(i - 1) * rows + (j - 1)];
    let mut full: Vec<bool> = (0..nx * ny).map(|c| kept(c / ny, c % ny) && kept(c / ny + 1, c % ny) && kept(c / ny, c % ny + 1) && kept(c / ny + 1, c % ny + 1)).collect();
    for (a, b) in edges(rings) {
        let x_lo = a.x.min(b.x).floor().max(0.0);
        let x_hi = a.x.max(b.x).floor().min(nx as f64 - 1.0);
        let mut x = x_lo;
        while x <= x_hi {
            let (y_lo, y_hi) = y_range(a, b, x, x + 1.0);
            let mut y = y_lo.floor().max(0.0);
            while y <= y_hi.floor().min(ny as f64 - 1.0) {
                full[x as usize * ny + y as usize] = false;
                y += 1.0;
            }
            x += 1.0;
        }
    }
    full
}

/// The annulus between `ring` (vertices `0..ring.len()`, on the edge of the
/// grid box `[0, nx] x [0, ny]`, in order round it) and `inner`, the
/// outline of the box shrunk by one cell (counter-clockwise, its vertex
/// indices alongside), zipped: both loops start where they are first round
/// the box, and each step takes the shorter diagonal in `xyz`, the strip
/// rule that keeps a long loop edge from fanning out of one corner.
/// Counter-clockwise triangles, or `None` when the ring doubles back or no
/// counter-clockwise step is left, and the caller triangulates the band.
pub(super) fn zip_box_annulus(ring: &[Point2<f64>], inner: &[(Point2<f64>, usize)], (nx, ny): (usize, usize), xyz: &[Point3<f64>]) -> Option<Vec<usize>> {
    let (w, h) = (nx as f64, ny as f64);
    // Position round the box's perimeter, 0..4, from its corner (0, 0). Near
    // ties go one fixed way, so a loop rebased or rescaled by rounding zips
    // the same.
    let round = |p: &Point2<f64>| {
        let (bottom, right, top, left) = (p.y, w - p.x, h - p.y, p.x);
        let nearest = bottom.min(right).min(top).min(left) + tol::BSPLINE_TRIM_ZIP_TIE;
        if bottom <= nearest {
            (p.x / w).clamp(0.0, 1.0)
        } else if right <= nearest {
            1.0 + (p.y / h).clamp(0.0, 1.0)
        } else if top <= nearest {
            2.0 + ((w - p.x) / w).clamp(0.0, 1.0)
        } else {
            3.0 + ((h - p.y) / h).clamp(0.0, 1.0)
        }
    };
    let mut outer: Vec<(Point2<f64>, usize)> = ring.iter().copied().zip(0..).collect();
    let area: f64 = (0..ring.len()).map(|k| ring[k].x * ring[(k + 1) % ring.len()].y - ring[(k + 1) % ring.len()].x * ring[k].y).sum();
    if area < 0.0 {
        outer.reverse();
    }
    // Each loop from its point nearest the box's start, positions rising.
    let chain = |points: &[(Point2<f64>, usize)]| -> Option<Vec<Step>> {
        let start = (0..points.len()).min_by(|&a, &b| {
            let (sa, sb) = (round(&points[a].0), round(&points[b].0));
            if (sa - sb).abs() <= tol::BSPLINE_TRIM_ZIP_TIE { a.cmp(&b) } else { sa.total_cmp(&sb) }
        })?;
        let mut out: Vec<Step> = (0..points.len()).map(|k| points[(start + k) % points.len()]).map(|(p, i)| (round(&p), p, i)).collect();
        if out.windows(2).any(|pair| pair[1].0 < pair[0].0 - tol::BSPLINE_TRIM_ZIP_TIE) {
            return None;
        }
        let first = out[0];
        out.push((first.0 + 4.0, first.1, first.2));
        Some(out)
    };
    let (outer, inner) = (chain(&outer)?, chain(inner)?);
    let orient = |a: Point2<f64>, b: Point2<f64>, c: Point2<f64>| (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    let (mut i, mut j) = (0, 0);
    let mut triangles = Vec::with_capacity(3 * (outer.len() + inner.len()));
    let length = |a: usize, b: usize| (xyz[a] - xyz[b]).norm();
    while i + 1 < outer.len() || j + 1 < inner.len() {
        let by_outer = (i + 1 < outer.len()).then(|| (outer[i], outer[i + 1], inner[j]));
        let by_inner = (j + 1 < inner.len()).then(|| (outer[i], inner[j + 1], inner[j]));
        let ccw = |t: &(Step, Step, Step)| orient(t.0 .1, t.1 .1, t.2 .1) > 0.0;
        let (by_outer, by_inner) = (by_outer.filter(ccw), by_inner.filter(ccw));
        let take_outer = match (&by_outer, &by_inner) {
            (Some(o), Some(n)) => length(o.1 .2, o.2 .2) <= length(n.0 .2, n.1 .2) * (1.0 + tol::BSPLINE_TRIM_ZIP_TIE),
            (Some(_), None) => true,
            (None, Some(_)) => false,
            (None, None) => return None,
        };
        let (a, b, c) = if take_outer {
            i += 1;
            by_outer?
        } else {
            j += 1;
            by_inner?
        };
        triangles.extend([a.2, b.2, c.2]);
    }
    Some(triangles)
}

/// The rings' edges, each ring closed.
fn edges(rings: &[Vec<Point2<f64>>]) -> impl Iterator<Item = (Point2<f64>, Point2<f64>)> + '_ {
    rings.iter().flat_map(|ring| (0..ring.len()).map(move |k| (ring[k], ring[(k + 1) % ring.len()])))
}

/// The y range of segment `ab` over `x0 <= x <= x1`.
fn y_range(a: Point2<f64>, b: Point2<f64>, x0: f64, x1: f64) -> (f64, f64) {
    let dx = b.x - a.x;
    let (t0, t1) = if dx == 0.0 {
        (0.0, 1.0)
    } else {
        let (s0, s1) = ((x0 - a.x) / dx, (x1 - a.x) / dx);
        (s0.min(s1).clamp(0.0, 1.0), s0.max(s1).clamp(0.0, 1.0))
    };
    let (y0, y1) = (a.y + (b.y - a.y) * t0, a.y + (b.y - a.y) * t1);
    (y0.min(y1), y0.max(y1))
}

/// Which triangles (`triangles` indexes vertices, three per triangle) lie
/// inside an odd number of rings, given the `constraints` (the ring edges,
/// each an edge of the triangulation): parity starts at zero outside the
/// hull and flips across each constraint edge. `None` when a triangle is
/// unreachable from the hull.
pub(super) fn inside_triangles(triangles: &[usize], constraints: &[(usize, usize)]) -> Option<Vec<bool>> {
    let count = triangles.len() / 3;
    let key = |a: usize, b: usize| if a < b { (a, b) } else { (b, a) };
    let mut constrained: Vec<(usize, usize)> = constraints.iter().map(|&(a, b)| key(a, b)).collect();
    constrained.sort_unstable();
    let flips = |e: (usize, usize)| {
        let start = constrained.partition_point(|c| *c < e);
        constrained[start..].iter().take_while(|c| **c == e).count() % 2 == 1
    };
    // Edge ends and triangle in one integer, each an index below 2^32.
    let mut edges: Vec<u128> = Vec::with_capacity(triangles.len());
    for (t, tri) in triangles.chunks_exact(3).enumerate() {
        for k in 0..3 {
            let (a, b) = key(tri[k], tri[(k + 1) % 3]);
            edges.push((a as u128) << 64 | (b as u128) << 32 | t as u128);
        }
    }
    crate::shared_sort::sort_u128s(&mut edges);
    let triangle = |at: usize| edges[at] as u32 as usize;
    let mut parity: Vec<Option<bool>> = vec![None; count];
    let mut queue = std::collections::VecDeque::new();
    let mut neighbours: Vec<Vec<(usize, bool)>> = vec![Vec::new(); count];
    let mut k = 0;
    while k < edges.len() {
        let mut end = k + 1;
        while end < edges.len() && edges[end] >> 32 == edges[k] >> 32 {
            end += 1;
        }
        let flip = flips(((edges[k] >> 64) as usize, (edges[k] >> 32) as u32 as usize));
        if end - k == 1 {
            let t = triangle(k);
            if parity[t].is_none() {
                parity[t] = Some(flip);
                queue.push_back(t);
            }
        } else {
            for a in k..end {
                for b in k..end {
                    if a != b {
                        neighbours[triangle(a)].push((triangle(b), flip));
                    }
                }
            }
        }
        k = end;
    }
    while let Some(t) = queue.pop_front() {
        let here = parity[t]?;
        for &(n, flip) in &neighbours[t] {
            if parity[n].is_none() {
                parity[n] = Some(here ^ flip);
                queue.push_back(n);
            }
        }
    }
    parity.into_iter().collect()
}
