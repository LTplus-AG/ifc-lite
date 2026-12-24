// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Boundary-preserving recovery for holed planar faces when earcut drops
//! turning corners along a collinear hole bridge (#14343).
//!
//! Called directly from `safe_earcut_inner` on the exact ring set that
//! `safe_earcut` admitted and passed to `ear_clip` — never when `safe_earcut`
//! dropped, separated, or modified a ring.
//!
//! Recovery triggers only when `ear_clip` returns fewer than `V + 2H - 2`
//! triangles AND lost a boundary edge at a turning corner (exact `orientation`,
//! no tolerance; faces whose only missing vertices are straight subdivisions
//! along a ring stay unchanged so adjacent faces that also dropped those
//! straight points never gain a T-junction). The bounded Steiner-free CDT
//! result is adopted only when it is strictly CCW, adds no Steiner vertices,
//! matches the exact input corners, traverses every outer edge forward and
//! every hole edge clockwise, pairs every interior edge once each way, and
//! matches `area(outer) - sum(area(holes))`.

use super::ring_geom::point_in_ring;
use crate::math::geom2d::orientation;
use crate::Point2;
use rustc_hash::{FxHashMap, FxHashSet};

/// Upper bound on total admitted vertices accepted for CDT recovery.
const MAX_RECOVERY_VERTICES: usize = 4096;

#[inline]
fn canonical_edge(a: usize, b: usize) -> (usize, usize) {
    if a < b { (a, b) } else { (b, a) }
}

/// Exact lexicographic betweenness for `p` known collinear with `a`-`b`
/// (`orientation(a, p, b) == 0`): no arithmetic, no tolerance.
#[inline]
fn strictly_between(a: [f64; 2], b: [f64; 2], p: [f64; 2]) -> bool {
    let lt = |u: [f64; 2], w: [f64; 2]| u[0] < w[0] || (u[0] == w[0] && u[1] < w[1]);
    (lt(a, p) && lt(p, b)) || (lt(b, p) && lt(p, a))
}

/// Twice the signed area of a 2D ring (positive for CCW, negative for CW).
fn ring_area2(ring: &[Point2<f64>]) -> f64 {
    let n = ring.len();
    let mut sum = 0.0;
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        sum += a.x * b.y - b.x * a.y;
    }
    sum
}

/// True iff `earcut_idx` lost at least one boundary edge at a real turning
/// corner (where consecutive ring edges are not strictly straight under exact
/// `orientation`). When `earcut_idx` only skipped intra-ring straight points
/// along a stretch between two turning corners, returns `false`.
///
/// Runs in O(V + E) time over the admitted vertices and `earcut_idx` edges.
fn lost_turning_corner_edge(
    pts: &[Point2<f64>],
    ring_bounds: &[(usize, usize)],
    earcut_idx: &[usize],
) -> bool {
    let n_total = pts.len();
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n_total];
    for t in earcut_idx.chunks_exact(3) {
        if t[0] >= n_total || t[1] >= n_total || t[2] >= n_total {
            return false;
        }
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            adj[a].push(b);
            adj[b].push(a);
        }
    }

    let mut pos: Vec<usize> = vec![usize::MAX; n_total];
    let mut chain: Vec<usize> = Vec::new();
    let mut reachable: Vec<bool> = Vec::new();

    for &(start, end) in ring_bounds {
        let m = end - start;
        if m < 3 {
            return false;
        }
        // Identify turning corners (any vertex not strictly straight between
        // its ring neighbours under exact orientation).
        let mut turns: Vec<usize> = Vec::with_capacity(m);
        for k in 0..m {
            let prev = pts[start + (k + m - 1) % m];
            let curr = pts[start + k];
            let next = pts[start + (k + 1) % m];
            let is_straight =
                orientation([prev.x, prev.y], [curr.x, curr.y], [next.x, next.y]) == 0
                    && strictly_between([prev.x, prev.y], [next.x, next.y], [curr.x, curr.y]);
            if !is_straight {
                turns.push(k);
            }
        }
        if turns.len() < 3 {
            return false;
        }

        // Check each maximal straight chain `c0 -> m1 -> ... -> c1` between
        // consecutive turning corners: `earcut_idx` must connect `c0` to `c1`
        // monotonically along the chain's vertices.
        for ti in 0..turns.len() {
            let k0 = turns[ti];
            let k1 = turns[(ti + 1) % turns.len()];
            chain.clear();
            let mut k = k0;
            loop {
                chain.push(start + k);
                if k == k1 {
                    break;
                }
                k = (k + 1) % m;
            }
            let len = chain.len();
            if len == 2 {
                if !adj[chain[0]].contains(&chain[1]) {
                    return true;
                }
                continue;
            }
            for (i, &v) in chain.iter().enumerate() {
                pos[v] = i;
            }
            reachable.clear();
            reachable.resize(len, false);
            reachable[0] = true;
            for a in 0..len - 1 {
                if !reachable[a] {
                    continue;
                }
                for &nb in &adj[chain[a]] {
                    let b = pos[nb];
                    if b > a && b < len {
                        reachable[b] = true;
                    }
                }
            }
            let reached = reachable[len - 1];
            for &v in &chain {
                pos[v] = usize::MAX;
            }
            if !reached {
                return true;
            }
        }
    }
    false
}

/// Certify that `indices` over `pts` is a complete, strictly CCW, Steiner-free
/// triangulation over the exact input corners `expected_pts`, traversing the
/// outer boundary forward (CCW), every hole boundary clockwise, every interior
/// edge once in each direction, and matching `expected_area2`.
fn is_complete_holed_triangulation(
    pts: &[Point2<f64>],
    expected_pts: &[Point2<f64>],
    indices: &[usize],
    ring_bounds: &[(usize, usize)],
    hole_cw: &[bool],
    expected_tris: usize,
    expected_area2: f64,
) -> bool {
    let n_total = expected_pts.len();
    if pts.len() != n_total || indices.len() != expected_tris * 3 || pts != expected_pts {
        return false;
    }

    // Required directed boundary edges `(from, to)`:
    // - Outer ring (CCW): CCW triangles traverse `u -> v` forward.
    // - Hole ring: CCW triangles lie outside the hole, so they traverse `u -> v`
    //   forward when the hole is CW and backward (`v -> u`) when the hole is CCW.
    let mut boundary_dir: FxHashSet<(usize, usize)> = FxHashSet::default();
    boundary_dir.reserve(n_total);
    for (ring_idx, &(start, end)) in ring_bounds.iter().enumerate() {
        let len = end - start;
        let forward_along_ring = ring_idx == 0 || hole_cw[ring_idx - 1];
        for i in 0..len {
            let u = start + i;
            let v = start + (i + 1) % len;
            let dir = if forward_along_ring { (u, v) } else { (v, u) };
            if boundary_dir.contains(&(dir.1, dir.0)) || !boundary_dir.insert(dir) {
                return false;
            }
        }
    }
    if boundary_dir.len() != n_total {
        return false;
    }

    let mut uses: FxHashMap<(usize, usize), (usize, usize)> = FxHashMap::default();
    uses.reserve(expected_tris * 2);
    let mut tri_area2 = 0.0;
    for t in indices.chunks_exact(3) {
        if t[0] >= n_total || t[1] >= n_total || t[2] >= n_total {
            return false;
        }
        let [a, b, c] = [pts[t[0]], pts[t[1]], pts[t[2]]];
        if orientation([a.x, a.y], [b.x, b.y], [c.x, c.y]) <= 0 {
            return false;
        }
        tri_area2 += (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        for (u, v) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            let counts = uses.entry(canonical_edge(u, v)).or_default();
            if u < v {
                counts.0 += 1;
            } else {
                counts.1 += 1;
            }
        }
    }

    if !(tri_area2 > 0.0) || (tri_area2 - expected_area2).abs() > 1e-6 * expected_area2 {
        return false;
    }

    boundary_dir.iter().all(|&(a, b)| {
        let want = if a < b { (1, 0) } else { (0, 1) };
        uses.get(&canonical_edge(a, b)) == Some(&want)
    }) && uses.iter().all(|(&(lo, hi), &(f, r))| {
        if boundary_dir.contains(&(lo, hi)) {
            (f, r) == (1, 0)
        } else if boundary_dir.contains(&(hi, lo)) {
            (f, r) == (0, 1)
        } else {
            (f, r) == (1, 1)
        }
    })
}

/// If `earcut_idx` on `safe_earcut`'s admitted `(&coords, &holes)` lost a
/// boundary edge at a turning corner, recover the face with the bounded
/// Steiner-free CDT. Returns `earcut_idx` unchanged otherwise.
pub(super) fn recover_if_deficit(
    coords: &[f64],
    holes: &[usize],
    earcut_idx: Vec<usize>,
) -> Vec<usize> {
    let n_total = coords.len() / 2;
    let hole_count = holes.len();
    if hole_count == 0 || n_total < 6 || n_total > MAX_RECOVERY_VERTICES {
        return earcut_idx;
    }
    let expected_tris = n_total + 2 * hole_count - 2;
    if earcut_idx.len() / 3 >= expected_tris {
        return earcut_idx;
    }

    let mut ring_bounds: Vec<(usize, usize)> = Vec::with_capacity(hole_count + 1);
    let mut start = 0usize;
    for &h in holes {
        if h <= start || h - start < 3 || h > n_total {
            return earcut_idx;
        }
        ring_bounds.push((start, h));
        start = h;
    }
    if n_total - start < 3 {
        return earcut_idx;
    }
    ring_bounds.push((start, n_total));

    let pts: Vec<Point2<f64>> = coords
        .chunks_exact(2)
        .map(|p| Point2::new(p[0], p[1]))
        .collect();

    // Reject duplicate coordinates across or within rings in O(V) before CDT
    // (shared outer/hole corner, self-touching ring, or repeated point).
    let mut seen: FxHashSet<[u64; 3]> = FxHashSet::default();
    seen.reserve(n_total);
    for p in &pts {
        if !seen.insert([(p.x + 0.0).to_bits(), (p.y + 0.0).to_bits(), 0]) {
            return earcut_idx;
        }
    }

    // Require a positively wound (CCW) outer ring, every hole vertex strictly
    // inside it, and positive net area `outer - sum(holes)`.
    let (outer_start, outer_end) = ring_bounds[0];
    let outer_coords = &coords[outer_start * 2..outer_end * 2];
    let outer_pts = &pts[outer_start..outer_end];
    let outer_area2 = ring_area2(outer_pts);
    if !(outer_area2 > 0.0) {
        return earcut_idx;
    }
    let mut hole_pts: Vec<Vec<Point2<f64>>> = Vec::with_capacity(hole_count);
    let mut hole_cw: Vec<bool> = Vec::with_capacity(hole_count);
    let mut hole_area2_sum = 0.0;
    for &(hs, he) in &ring_bounds[1..] {
        let hslice = &pts[hs..he];
        if !hslice.iter().all(|p| point_in_ring(p.x, p.y, outer_coords)) {
            return earcut_idx;
        }
        let ha2 = ring_area2(hslice);
        if ha2 == 0.0 {
            return earcut_idx;
        }
        hole_area2_sum += ha2.abs();
        hole_cw.push(ha2 < 0.0);
        hole_pts.push(hslice.to_vec());
    }
    let expected_area2 = outer_area2 - hole_area2_sum;
    if !(expected_area2 > 0.0) {
        return earcut_idx;
    }

    // Only retry when earcut actually lost a boundary edge at a turning corner;
    // keep earcut's result when only intra-ring straight points were dropped.
    if !lost_turning_corner_edge(&pts, &ring_bounds, &earcut_idx) {
        return earcut_idx;
    }

    let Some((cdt_pts, cdt_idx)) =
        crate::cdt::triangulate_constrained_within_budget(outer_pts, &hole_pts)
    else {
        return earcut_idx;
    };
    if !is_complete_holed_triangulation(
        &cdt_pts,
        &pts,
        &cdt_idx,
        &ring_bounds,
        &hole_cw,
        expected_tris,
        expected_area2,
    ) {
        return earcut_idx;
    }
    cdt_idx
}
