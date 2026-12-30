// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which of two near-coincident ring vertices is the corner.
//!
//! A cut line that runs just past a corner of a face crosses the face's own
//! diagonal right beside it. The crossing lies on the cut line, so it says
//! nothing about the outline, but it is a ring vertex like the corner. The rim
//! weld keeps the vertex it meets first, and the two caps of a prism walk their
//! rings in opposite directions: one cap kept the corner and the other the
//! crossing, 244 um short of it, while the side faces ended at the corner
//! (#15450). Moving the crossing to f32 bends the edge it lies on, so the
//! collinear simplify does not see it as a point of that edge either.

use super::{weld_reach, within_conform_tol, Welded};
use crate::csg::consolidate::conform::CONFORM_TOL;
use crate::kernel::mesh_bridge::SNAP_GRID;
use nalgebra::Point2;

type P = Point2<f64>;

fn point_key(p: P) -> [u64; 2] {
    [p.x.to_bits(), p.y.to_bits()]
}

/// Sort `order` in place using `is_less(a, b)` on the elements at indices `a`
/// and `b`. One non-generic heapsort (`&dyn Fn`) avoids per-type `driftsort`
/// and `hashbrown` monomorphizations in wasm32 while staying O(N log N).
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(in crate::csg::consolidate) fn sort_indices(
    order: &mut [usize],
    is_less: &dyn Fn(usize, usize) -> bool,
) {
    let n = order.len();
    if n < 2 { return; }
    let sift = |slice: &mut [usize], mut root: usize, end: usize| {
        while root * 2 + 1 < end {
            let left = root * 2 + 1;
            let right = left + 1;
            let best = if right < end && is_less(slice[left], slice[right]) { right } else { left };
            if is_less(slice[root], slice[best]) {
                slice.swap(root, best);
                root = best;
            } else {
                break;
            }
        }
    };
    for start in (0..n / 2).rev() {
        sift(order, start, n);
    }
    for end in (1..n).rev() {
        order.swap(0, end);
        sift(order, 0, end);
    }
}

/// The distance of `x` from the edge `a`-`b`. `None` where the foot of `x` is
/// not strictly between the two ends, or a coordinate is not finite.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn off_edge(a: P, b: P, x: P) -> Option<f64> {
    let (edge, to_x) = (b - a, x - a);
    let len2 = edge.norm_squared();
    let along = to_x.dot(&edge);
    (along > 0.0 && along < len2)
        .then(|| (to_x.x * edge.y - to_x.y * edge.x).abs() / len2.sqrt())
}

/// Whether `x` is a point of the edge `a`-`b`: no farther off it than one step
/// of the grid the kernel snaps its operands to.
fn is_on_edge(a: P, b: P, x: P) -> bool {
    off_edge(a, b, x).is_some_and(|off| off <= SNAP_GRID)
}

/// Whether `crossing` is only a point of the ring edge `from`-`corner`, while
/// the ring turns at `corner` by more than the cross-bucket conform can put back.
/// `to` is the ring vertex on the far side of `corner`. A pair within the
/// conform's reach is not looked at: either vertex will do there.
///
/// `from` and `to` must be outside the weld's reach `eps` of the pair: among
/// three or more vertices that close together, no single one is the corner.
#[inline(never)]
pub(super) fn is_crossing_beside_corner(from: P, crossing: P, corner: P, to: P, eps: f64) -> bool {
    let apart = |a: P, b: P| (a - b).norm_squared() >= eps * eps;
    !within_conform_tol(crossing, corner)
        && apart(from, crossing)
        && apart(corner, to)
        && is_on_edge(from, corner, crossing)
        && off_edge(crossing, to, corner).is_none_or(|off| off > CONFORM_TOL)
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn push_if_crossing(ring: &[P], at: usize, gone: Welded, eps: f64, ends: &mut Vec<P>) {
    let n = ring.len();
    let (previous, next) = (ring[(at + n - 1) % n], ring[(at + 1) % n]);
    let (from, to) = if gone.before { (previous, next) } else { (next, previous) };
    if is_crossing_beside_corner(from, gone.dropped, gone.kept, to, eps) {
        ends.push(from);
        ends.push(gone.kept);
    }
}

/// Both ends of each edge of `ring` that lost such a crossing to its corner: the
/// corner, and the vertex at the other end of the edge. The corner may have come
/// first or second, so the test runs from the side the crossing was on.
///
/// `ring` is the welded and simplified ring, `welded` what the weld merged away
/// from it. A corner that took more than one vertex, or that the ring meets
/// twice, does not say which edge the crossing was on and is left out.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(in crate::csg::consolidate) fn crossing_seam_ends(ring: &[P], welded: &[Welded]) -> Vec<P> {
    let mut ends = Vec::new();
    if welded.is_empty() { return ends; }
    let Some(eps) = weld_reach(ring) else { return ends };
    if let [gone] = welded {
        let wanted = point_key(gone.kept);
        let mut found = None;
        for (at, &p) in ring.iter().enumerate() {
            if point_key(p) == wanted {
                if found.is_some() { found = None; break; }
                found = Some(at);
            }
        }
        if let Some(at) = found { push_if_crossing(ring, at, *gone, eps, &mut ends); }
        return ends;
    }
    let mut ring_ord: Vec<usize> = (0..ring.len()).collect();
    sort_indices(&mut ring_ord, &|a, b| point_key(ring[a]) < point_key(ring[b]));
    let mut welded_ord: Vec<usize> = (0..welded.len()).collect();
    sort_indices(&mut welded_ord, &|a, b| point_key(welded[a].kept) < point_key(welded[b].kept));
    let mut unique = vec![true; welded.len()];
    for pair in welded_ord.windows(2) {
        if point_key(welded[pair[0]].kept) == point_key(welded[pair[1]].kept) {
            unique[pair[0]] = false;
            unique[pair[1]] = false;
        }
    }
    for (wi, &gone) in welded.iter().enumerate() {
        if !unique[wi] { continue; }
        let wanted = point_key(gone.kept);
        let (mut lo, mut hi) = (0, ring_ord.len());
        while lo < hi {
            let mid = lo + ((hi - lo) >> 1);
            if point_key(ring[ring_ord[mid]]) < wanted { lo = mid + 1; } else { hi = mid; }
        }
        if lo < ring_ord.len()
            && point_key(ring[ring_ord[lo]]) == wanted
            && !(lo + 1 < ring_ord.len() && point_key(ring[ring_ord[lo + 1]]) == wanted)
        {
            push_if_crossing(ring, ring_ord[lo], gone, eps, &mut ends);
        }
    }
    ends
}
