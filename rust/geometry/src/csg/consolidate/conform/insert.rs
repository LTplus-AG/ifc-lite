// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Insertion of seam vertices into the ring edges they lie on.

use super::candidates::Keyed;
use super::{Candidates, CONFORM_TOL};
use nalgebra::Point2;

/// [`insert_on_edges`] for a short list of candidates.
pub(super) fn conform_ring(ring: &mut Vec<Point2<f64>>, cands: &[Point2<f64>]) -> bool {
    insert_on_edges(ring, &Candidates::linear(cands), &[])
}

/// [`insert_on_edges_with_tol`] at [`CONFORM_TOL`].
pub(super) fn insert_on_edges(
    ring: &mut Vec<Point2<f64>>,
    cands: &Candidates<'_>,
    carried: &[bool],
) -> bool {
    insert_on_edges_with_tol(ring, cands, carried, CONFORM_TOL)
}

/// Insert every candidate that lies STRICTLY INTERIOR to one of `ring`'s edges
/// (within `perp_tol` perpendicular) into that edge, ordered along it. Returns
/// whether anything moved. A candidate whose `carried` flag is set is left out;
/// an empty `carried` leaves none out.
///
/// Conforming by ADDITION is the point: it cannot defeat the phantom merge
/// `simplify_2d_collinear` exists to perform (blanket retention did), it only puts
/// back the boundary vertices an abutting bucket still has.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn insert_on_edges_with_tol(
    ring: &mut Vec<Point2<f64>>,
    cands: &Candidates<'_>,
    carried: &[bool],
    perp_tol: f64,
) -> bool {
    let n = ring.len();
    if n < 3 || cands.points().is_empty() {
        return false;
    }
    let mut out: Vec<Point2<f64>> = Vec::with_capacity(n);
    let mut inserted = false;
    let mut hits: Vec<Keyed> = Vec::new();
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        out.push(a);
        let (ex, ey) = (b.x - a.x, b.y - a.y);
        let len2 = ex * ex + ey * ey;
        if len2 <= 0.0 {
            continue;
        }
        let len = len2.sqrt();
        hits.clear();
        for &(_, at) in cands.near_edge(a, b, perp_tol) {
            let q = cands.points()[at];
            let (dx, dy) = (q.x - a.x, q.y - a.y);
            let t = (dx * ex + dy * ey) / len2;
            // strictly interior — a candidate at an endpoint is already in the ring
            if t * len <= CONFORM_TOL || (1.0 - t) * len <= CONFORM_TOL {
                continue;
            }
            if (dx * ey - dy * ex).abs() / len > perp_tol {
                continue;
            }
            if carried.get(at) != Some(&true) {
                hits.push((t, at));
            }
        }
        if hits.is_empty() {
            continue;
        }
        // Equal `t` in list order: a lookup may hand them out in another.
        crate::shared_sort::sort_by_value_then_index(&mut hits);
        let mut last_t = f64::NEG_INFINITY;
        for &(t, at) in &hits {
            // Two seam verts can land in adjacent quantisation cells; inserting both
            // would leave a sub-0.1 mm pair that the needle backstop then drops,
            // re-opening the very edge we are conforming.
            if (t - last_t) * len <= CONFORM_TOL {
                continue;
            }
            out.push(cands.points()[at]);
            last_t = t;
            inserted = true;
        }
    }
    if inserted {
        *ring = out;
    }
    inserted
}
