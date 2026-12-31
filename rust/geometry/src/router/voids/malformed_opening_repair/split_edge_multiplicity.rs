// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Geometric multiplicity check for split-edge T-junction cutters (#15466).
//!
//! `mesh_check::closed_enough_to_emit` verifies that signed coverage along each
//! supporting line nets to zero, which can still pass a zero-thickness
//! double-sided sheet or a non-manifold doubled skin (`+2 - 2 = 0`) whose edges
//! use distinct welded vertices. This module enforces single-sheet geometric
//! multiplicity and checks each connected shell separately:
//! 1. No two welded triangles share the same canonical vertex triple
//!    `[v0, v1, v2]` regardless of winding (catches double-sided flaps).
//! 2. No two unmatched directed edges overlap collinearly in the same direction
//!    (`cos >= 0.999`) within twice `hairline`'s collinearity band (`0.6 mm`),
//!    preventing a distant split edge from splitting a 4-use interval across
//!    line groups while preserving reverse-direction T-junction pairs and
//!    non-parallel split corners.
//! 3. No already-paired `(1, 1)` edge in the mesh collinearly overlaps any
//!    other edge (paired or unmatched) within weld-scale tolerance (`20 µm`,
//!    `|cos| >= 0.999`), catching both paired-on-unmatched and paired-on-paired
//!    doubled fins without false-rejecting near-edge interior diagonals.
//! 4. Faces meeting on a welded edge or opposite split intervals must not
//!    fold back onto the same side of that edge in the same plane.
//! 5. Each edge-connected shell must enclose volume, including shells whose
//!    opposite sides use different triangulations.

mod components;

use std::cmp::Ordering;

use super::WELD_TOL;
use crate::math::tol::DIRECTION_MIN_LEN;
use crate::math::v3::{dot, norm, normalize, scale, sub, V3};
use crate::mesh_check::EdgeLedger;
use crate::Mesh;

const MAX_SPLIT_UNMATCHED: usize = 64;
const MAX_SPLIT_TOTAL_EDGES: usize = 8192;
const MAX_PAIR_CHECKS: usize = 200_000;
// Twice `mesh_check::hairline`'s 0.2 mm band plus 0.1 mm grid slack: any two
// same-direction unmatched edges that can share a hairline band lie within this
// distance of each other by the triangle inequality.
const UNMATCHED_PAIR_TOL: f64 = 60.0 * WELD_TOL;
// Weld-scale collinearity for paired edges: distinguishes true coincident overlap
// from near-edge interior retriangulation diagonals.
const COINCIDENT_PERP_TOL: f64 = 2.0 * WELD_TOL;
const COINCIDENT_MIN_COS: f64 = 0.999;
const SPLIT_SPAN_EPS: f64 = 0.1 * WELD_TOL;

struct EdgeSeg {
    a: V3,
    b: V3,
    dir: V3,
    len: f64,
    lo: V3,
    hi: V3,
    keys: (i64, i64),
    paired: bool,
}

fn sift_down(arr: &mut [usize], mut root: usize, end: usize, cmp: &dyn Fn(usize, usize) -> Ordering) {
    loop {
        let mut child = root * 2 + 1;
        if child >= end {
            break;
        }
        if child + 1 < end && cmp(arr[child], arr[child + 1]).is_lt() {
            child += 1;
        }
        if !cmp(arr[root], arr[child]).is_lt() {
            break;
        }
        arr.swap(root, child);
        root = child;
    }
}

/// Compact non-generic heapsort over indices (`O(n log n)` worst-case, zero
/// extra allocation, avoids per-type `core::slice::sort*` WASM bloat).
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn sort_indices(order: &mut [usize], cmp: &dyn Fn(usize, usize) -> Ordering) {
    let n = order.len();
    if n < 2 {
        return;
    }
    for start in (0..n / 2).rev() {
        sift_down(order, start, n, cmp);
    }
    for end in (1..n).rev() {
        order.swap(0, end);
        sift_down(order, 0, end, cmp);
    }
}

/// Reuse the index heap across WASM geometry sorts. Break ties by input
/// position so the first candidate at a seam is the same as after a stable
/// sort. Empty, singleton and already ordered inputs need no scratch space.
#[cfg(target_arch = "wasm32")]
pub(crate) fn compact_sort_by<T>(items: &mut [T], cmp: fn(&T, &T) -> Ordering) {
    if items.is_sorted_by(|a, b| cmp(a, b).is_le()) {
        return;
    }
    let mut order: Vec<usize> = (0..items.len()).collect();
    sort_indices(&mut order, &|i, j| {
        cmp(&items[i], &items[j]).then(i.cmp(&j))
    });

    // order[dst] is the original source slot. Each swap puts the correct
    // item in dst and carries the cycle's first item into the next slot.
    for start in 0..order.len() {
        let mut dst = start;
        while order[dst] != start {
            let src = order[dst];
            items.swap(dst, src);
            order[dst] = dst;
            dst = src;
        }
        order[dst] = dst;
    }
}

fn sort_triple(mut k: [u32; 3]) -> [u32; 3] {
    if k[0] > k[1] {
        k.swap(0, 1);
    }
    if k[1] > k[2] {
        k.swap(1, 2);
    }
    if k[0] > k[1] {
        k.swap(0, 1);
    }
    k
}

fn contains_pair(sorted: &[(i64, i64)], a: i64, b: i64) -> bool {
    let target = if a <= b { (a, b) } else { (b, a) };
    let (mut lo, mut hi) = (0usize, sorted.len());
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        match sorted[mid].cmp(&target) {
            Ordering::Less => lo = mid + 1,
            Ordering::Greater => hi = mid,
            Ordering::Equal => return true,
        }
    }
    false
}

fn mesh_point(mesh: &Mesh, key: i64) -> Option<V3> {
    let base = usize::try_from(key).ok()?.checked_mul(3)?;
    let s = mesh.positions.get(base..base + 3)?;
    let p = [f64::from(s[0]), f64::from(s[1]), f64::from(s[2])];
    (p[0].is_finite() && p[1].is_finite() && p[2].is_finite()).then_some(p)
}

fn build_edge_seg(mesh: &Mesh, ka: i64, kb: i64, paired: bool) -> Option<EdgeSeg> {
    let (a, b) = (mesh_point(mesh, ka)?, mesh_point(mesh, kb)?);
    let dir = normalize(sub(b, a), DIRECTION_MIN_LEN)?;
    let len = dot(sub(b, a), dir);
    Some(EdgeSeg {
        a,
        b,
        dir,
        len,
        lo: [a[0].min(b[0]), a[1].min(b[1]), a[2].min(b[2])],
        hi: [a[0].max(b[0]), a[1].max(b[1]), a[2].max(b[2])],
        keys: (ka, kb),
        paired,
    })
}

fn perp_within(x: V3, o: V3, dir: V3, tol: f64) -> bool {
    let w = sub(x, o);
    norm(sub(w, scale(dir, dot(w, dir)))) <= tol
}

fn aabb_overlaps(lo1: V3, hi1: V3, lo2: V3, hi2: V3, tol: f64) -> bool {
    lo1[0] <= hi2[0] + tol
        && lo2[0] <= hi1[0] + tol
        && lo1[1] <= hi2[1] + tol
        && lo2[1] <= hi1[1] + tol
        && lo1[2] <= hi2[2] + tol
        && lo2[2] <= hi1[2] + tol
}

fn segments_collinearly_overlap(
    e1: &EdgeSeg,
    e2: &EdgeSeg,
    perp_tol: f64,
    same_dir_only: bool,
) -> bool {
    if !aabb_overlaps(e1.lo, e1.hi, e2.lo, e2.hi, perp_tol) {
        return false;
    }
    let cos = dot(e1.dir, e2.dir);
    let aligned = if same_dir_only {
        cos >= COINCIDENT_MIN_COS
    } else {
        cos.abs() >= COINCIDENT_MIN_COS
    };
    if !aligned {
        return false;
    }
    let (long, short) = if e1.len >= e2.len { (e1, e2) } else { (e2, e1) };
    if !perp_within(short.a, long.a, long.dir, perp_tol)
        || !perp_within(short.b, long.a, long.dir, perp_tol)
    {
        return false;
    }
    let tc = dot(sub(short.a, long.a), long.dir);
    let td = dot(sub(short.b, long.a), long.dir);
    let overlap = long.len.min(tc.max(td)) - 0.0_f64.max(tc.min(td));
    overlap > SPLIT_SPAN_EPS
}

fn widest_axis(edges: &[EdgeSeg]) -> usize {
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for e in edges {
        for k in 0..3 {
            lo[k] = lo[k].min(e.lo[k]);
            hi[k] = hi[k].max(e.hi[k]);
        }
    }
    let s = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    if s[1] > s[0] && s[1] >= s[2] {
        1
    } else if s[2] > s[0] && s[2] > s[1] {
        2
    } else {
        0
    }
}

/// True iff the welded mesh has no duplicate triangle triples, no same-direction
/// collinear overlap between unmatched edges, and no collinear overlap involving
/// any paired edge. Every shell must enclose volume without coplanar folds.
/// The caller has verified `ledger.each_direction_once()`.
pub(super) fn split_edges_keep_single_multiplicity(mesh: &Mesh, ledger: &EdgeLedger) -> bool {
    debug_assert!(ledger.each_direction_once());
    if !no_duplicate_triangle_triples(mesh) {
        return false;
    }
    let Some(unmatched_undirected) = unmatched_edges_have_no_same_dir_overlap(mesh, ledger) else {
        return false;
    };
    paired_edges_have_no_collinear_overlap(mesh, ledger, &unmatched_undirected)
        && components::shells_have_volume_without_flat_folds(mesh)
}

fn no_duplicate_triangle_triples(mesh: &Mesh) -> bool {
    let tri_count = mesh.indices.len() / 3;
    if tri_count > MAX_SPLIT_TOTAL_EDGES {
        return false;
    }
    let mut tris: Vec<[u32; 3]> = Vec::with_capacity(tri_count);
    for tri in mesh.indices.chunks_exact(3) {
        tris.push(sort_triple([tri[0], tri[1], tri[2]]));
    }
    let mut order: Vec<usize> = (0..tris.len()).collect();
    sort_indices(&mut order, &|i, j| tris[i].cmp(&tris[j]));
    !order.windows(2).any(|w| tris[w[0]] == tris[w[1]])
}

fn unmatched_edges_have_no_same_dir_overlap(
    mesh: &Mesh,
    ledger: &EdgeLedger,
) -> Option<Vec<(i64, i64)>> {
    let mut unmatched: Vec<(i64, i64)> = Vec::new();
    for (ka, kb, _) in ledger.unbalanced() {
        if unmatched.len() >= MAX_SPLIT_UNMATCHED {
            return None;
        }
        unmatched.push((ka[0], kb[0]));
    }
    if unmatched.is_empty() {
        return None;
    }
    let mut order: Vec<usize> = (0..unmatched.len()).collect();
    sort_indices(&mut order, &|i, j| unmatched[i].cmp(&unmatched[j]));
    let mut segs: Vec<EdgeSeg> = Vec::with_capacity(unmatched.len());
    let mut undirected: Vec<(i64, i64)> = Vec::with_capacity(unmatched.len());
    for &idx in &order {
        let (a, b) = unmatched[idx];
        segs.push(build_edge_seg(mesh, a, b, false)?);
        undirected.push(if a <= b { (a, b) } else { (b, a) });
    }
    for (i, e1) in segs.iter().enumerate() {
        for e2 in &segs[i + 1..] {
            if segments_collinearly_overlap(e1, e2, UNMATCHED_PAIR_TOL, true) {
                return None;
            }
        }
    }
    let mut uorder: Vec<usize> = (0..undirected.len()).collect();
    sort_indices(&mut uorder, &|i, j| undirected[i].cmp(&undirected[j]));
    Some(uorder.into_iter().map(|i| undirected[i]).collect())
}

fn paired_edges_have_no_collinear_overlap(
    mesh: &Mesh,
    ledger: &EdgeLedger,
    unmatched_undirected: &[(i64, i64)],
) -> bool {
    let mut edges: Vec<EdgeSeg> = Vec::new();
    for (index, (ka, kb)) in ledger.edges().enumerate() {
        if index >= MAX_SPLIT_TOTAL_EDGES {
            return false;
        }
        // Under `each_direction_once()`, every ledger edge is either `(1, 1)`
        // (paired) or `(1, 0)/(0, 1)` (present in `unmatched_undirected`).
        let paired = !contains_pair(unmatched_undirected, ka[0], kb[0]);
        let Some(seg) = build_edge_seg(mesh, ka[0], kb[0], paired) else {
            return false;
        };
        edges.push(seg);
    }
    let axis = widest_axis(&edges);
    let mut order: Vec<usize> = (0..edges.len()).collect();
    sort_indices(&mut order, &|i, j| {
        let (x, y) = (&edges[i], &edges[j]);
        x.lo[axis]
            .total_cmp(&y.lo[axis])
            .then_with(|| x.hi[axis].total_cmp(&y.hi[axis]))
            .then_with(|| x.keys.cmp(&y.keys))
    });
    let mut checks = 0usize;
    for (pos, &i) in order.iter().enumerate() {
        let e1 = &edges[i];
        for &j in &order[pos + 1..] {
            let e2 = &edges[j];
            if e2.lo[axis] > e1.hi[axis] + COINCIDENT_PERP_TOL {
                break;
            }
            checks += 1;
            if checks > MAX_PAIR_CHECKS {
                return false;
            }
            if (e1.paired || e2.paired)
                && segments_collinearly_overlap(e1, e2, COINCIDENT_PERP_TOL, false)
            {
                return false;
            }
        }
    }
    true
}
