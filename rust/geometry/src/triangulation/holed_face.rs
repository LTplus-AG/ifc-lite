// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Boundary-preserving recovery for holed planar faces when earcut drops
//! collinear vertices along a hole bridge (#14343).
//!
//! When `earcutr` links a hole to the outer ring (or another hole) along a
//! bridge that is collinear with an adjacent ring edge, its post-bridge
//! `filter_points` deletes the collinear bridge corners from one side of the
//! bridge. That collapses several ring edges into a single long edge, leaving
//! fewer than `V + 2H - 2` triangles and opening a seam against adjacent faces.
//!
//! Faces without holes never reach this module, and holed faces whose earcut
//! triangulation already has the full `V + 2H - 2` triangle count return
//! immediately with zero allocations. Only on a bounded deficit with distinct
//! corners do we run the budgeted Steiner-free CDT and adopt its result if it
//! is strictly CCW, adds no Steiner vertices, uses the exact input corners,
//! carries every outer and hole edge once, and pairs every interior edge once
//! in each direction. Any declined retry returns `earcut_idx` unchanged.

use crate::math::geom2d::orientation;
use crate::Point2;
use rustc_hash::{FxHashMap, FxHashSet};

/// Upper bound on total deduplicated vertices accepted for CDT recovery.
/// Keeps failed retries on pathological or malformed huge faces strictly
/// bounded while covering real architectural holed planar faces.
const MAX_RECOVERY_VERTICES: usize = 4096;

/// Count vertices remaining after stripping consecutive and wrap-around
/// closing bitwise duplicates, matching `safe_earcut`.
fn dedup_len(ring: &[Point2<f64>]) -> usize {
    let n = ring.len();
    if n == 0 {
        return 0;
    }
    let mut count = 1usize;
    for i in 1..n {
        if ring[i] != ring[i - 1] {
            count += 1;
        }
    }
    if count > 1 && ring[0] == ring[n - 1] {
        count -= 1;
    }
    count
}

/// Strip consecutive and wrap-around closing bitwise duplicates from `ring`,
/// appending each kept vertex's index in `outer ++ valid_holes` to `orig`.
fn dedup_ring(ring: &[Point2<f64>], base: usize, orig: &mut Vec<usize>) -> Vec<Point2<f64>> {
    let mut pts: Vec<Point2<f64>> = Vec::with_capacity(ring.len());
    for (i, &p) in ring.iter().enumerate() {
        if pts.last().is_some_and(|&prev| prev == p) {
            continue;
        }
        pts.push(p);
        orig.push(base + i);
    }
    if pts.len() >= 2 && pts[0] == pts[pts.len() - 1] {
        pts.pop();
        orig.pop();
    }
    pts
}

fn canonical_edge(a: usize, b: usize) -> (usize, usize) {
    if a < b { (a, b) } else { (b, a) }
}

/// Certify that `indices` over `pts` is a complete, strictly CCW, Steiner-free
/// triangulation over the exact input corners `expected_pts` of the disjoint
/// simple rings described by `ring_lens`.
fn is_complete_holed_triangulation(
    pts: &[Point2<f64>],
    expected_pts: &[Point2<f64>],
    indices: &[usize],
    ring_lens: &[usize],
    expected_tris: usize,
) -> bool {
    let n_total = expected_pts.len();
    if pts.len() != n_total || indices.len() != expected_tris * 3 || pts != expected_pts {
        return false;
    }
    let mut boundary: FxHashSet<(usize, usize)> = FxHashSet::default();
    boundary.reserve(n_total);
    let mut base = 0usize;
    for &len in ring_lens {
        for i in 0..len {
            let a = base + i;
            let b = base + (i + 1) % len;
            boundary.insert(canonical_edge(a, b));
        }
        base += len;
    }
    if boundary.len() != n_total {
        return false;
    }

    let mut uses: FxHashMap<(usize, usize), (usize, usize)> = FxHashMap::default();
    uses.reserve(expected_tris * 2);
    for t in indices.chunks_exact(3) {
        if t[0] >= n_total || t[1] >= n_total || t[2] >= n_total {
            return false;
        }
        let [a, b, c] = [pts[t[0]], pts[t[1]], pts[t[2]]];
        if orientation([a.x, a.y], [b.x, b.y], [c.x, c.y]) <= 0 {
            return false;
        }
        for (u, v) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            let counts = uses.entry(canonical_edge(u, v)).or_default();
            if u < v {
                counts.0 += 1;
            } else {
                counts.1 += 1;
            }
        }
    }

    boundary
        .iter()
        .all(|e| uses.get(e).is_some_and(|&(f, r)| f + r == 1))
        && uses.iter().all(|(e, &(f, r))| {
            if boundary.contains(e) {
                f + r == 1
            } else {
                f == 1 && r == 1
            }
        })
}

/// If `earcut_idx` has fewer triangles than a complete triangulation of
/// `(outer, holes)` requires, recover the face with the bounded Steiner-free
/// CDT. Returns `earcut_idx` unchanged when there is no deficit, when the face
/// exceeds [`MAX_RECOVERY_VERTICES`], when distinct rings or non-consecutive
/// positions share a coordinate, or when the rings are malformed.
pub(super) fn recover_if_deficit(
    outer: &[Point2<f64>],
    holes: &[Vec<Point2<f64>>],
    earcut_idx: Vec<usize>,
) -> Vec<usize> {
    let outer_n = dedup_len(outer);
    if outer_n < 3 {
        return earcut_idx;
    }
    let mut total_verts = outer_n;
    let mut hole_count = 0usize;
    for h in holes {
        if h.len() < 3 {
            continue;
        }
        let hn = dedup_len(h);
        if hn >= 3 {
            total_verts += hn;
            hole_count += 1;
        }
    }
    if hole_count == 0 || total_verts > MAX_RECOVERY_VERTICES {
        return earcut_idx;
    }
    let expected_tris = total_verts + 2 * hole_count - 2;
    if earcut_idx.len() / 3 >= expected_tris {
        return earcut_idx;
    }

    let mut orig: Vec<usize> = Vec::with_capacity(total_verts);
    let clean_outer = dedup_ring(outer, 0, &mut orig);
    let mut clean_holes: Vec<Vec<Point2<f64>>> = Vec::with_capacity(hole_count);
    let mut ring_lens: Vec<usize> = Vec::with_capacity(1 + hole_count);
    ring_lens.push(clean_outer.len());

    // Match `triangulate_polygon_with_holes`, which indexes `outer` followed
    // by every hole with `len >= 3`.
    let mut offset = outer.len();
    for h in holes {
        if h.len() < 3 {
            continue;
        }
        let mark = orig.len();
        let clean = dedup_ring(h, offset, &mut orig);
        offset += h.len();
        if clean.len() >= 3 {
            ring_lens.push(clean.len());
            clean_holes.push(clean);
        } else {
            orig.truncate(mark);
        }
    }

    // Reject non-consecutive repeated points (e.g. a hole touching the outer
    // ring at a shared corner, a self-touching ring, or duplicate holes) in
    // O(V) before entering the CDT: the CDT skips duplicate coordinates and
    // can never emit a Steiner-free triangulation over all distinct indices.
    let mut expected_pts: Vec<Point2<f64>> = Vec::with_capacity(orig.len());
    let mut seen: FxHashSet<[u64; 2]> = FxHashSet::default();
    seen.reserve(orig.len());
    for p in clean_outer
        .iter()
        .chain(clean_holes.iter().flat_map(|h| h.iter()))
    {
        if !seen.insert([(p.x + 0.0).to_bits(), (p.y + 0.0).to_bits()]) {
            return earcut_idx;
        }
        expected_pts.push(*p);
    }

    let Some((pts, cdt_idx)) =
        crate::cdt::triangulate_constrained_within_budget(&clean_outer, &clean_holes)
    else {
        return earcut_idx;
    };
    if !is_complete_holed_triangulation(&pts, &expected_pts, &cdt_idx, &ring_lens, expected_tris) {
        return earcut_idx;
    }
    cdt_idx.into_iter().map(|i| orig[i]).collect()
}
