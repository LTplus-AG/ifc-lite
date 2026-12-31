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
//! collinear simplify may not see it as a point of that edge either.
//!
//! Where it does, the weld leaves the pair to the topology guard, which may keep
//! both vertices (`defer_corner_weld`, #4692). The rule here settles the rest. A
//! crossing lost either way is recorded alike, because the repair of the edge it
//! was on (`source_corners.rs`) starts from that record.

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

/// Record the crossings the weld left to the topology guard and the guard let go,
/// as if the weld had merged each onto its corner. `deferred` numbers them in the
/// welded `ring`, and `simplified` is what the guarded simplify kept of it.
///
/// The corner is the nearer neighbour: the pair is within the weld's reach, and the
/// vertex on the crossing's other side is outside it.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn record_removed_crossings(
    ring: &[P],
    deferred: &[usize],
    simplified: &[P],
    welded: &mut Vec<Welded>,
) {
    if deferred.is_empty() { return; }
    let n = ring.len();
    let mut is_deferred = vec![false; n];
    for &k in deferred { is_deferred[k] = true; }
    // The simplify only deletes vertices, so one walk along both rings finds them.
    let mut survivors = simplified.iter().peekable();
    for (k, &dropped) in ring.iter().enumerate() {
        if survivors.next_if(|&&p| p == dropped).is_some() || !is_deferred[k] { continue; }
        let (previous, next) = (ring[(k + n - 1) % n], ring[(k + 1) % n]);
        let before = (next - dropped).norm_squared() < (previous - dropped).norm_squared();
        welded.push(Welded { kept: if before { next } else { previous }, dropped, before });
    }
}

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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::csg::consolidate::ring_ops::{simplify_with_guard, weld_near_coincident_2d_tracked};

    /// #15450 beside #4692: the first crossing bends its edge and the weld takes it, the
    /// second does not and is left to the guard. Both edges must name their two ends.
    /// Where the guard keeps its crossing, only the first edge does.
    #[test]
    fn a_crossing_lost_to_either_rule_names_its_edge_15450() {
        let p = P::new;
        let [c0, c1, c2, c3] = [p(0.0, 0.0), p(4.0, 0.0), p(4.0, 4.0), p(0.0, 4.0)];
        let (bent, straight) = (p(4.0 - 2.0e-4, -1.0 / 131_072.0), p(4.0 - 2.0e-4, 4.0));
        let mut ring = vec![c0, bent, c1, c2, straight, c3];
        for turn in 0..2 * ring.len() {
            let (kept, welded, deferred) = weld_near_coincident_2d_tracked(&ring);
            assert_eq!(kept.len(), 5, "premise: the weld takes one, turn {turn}");
            assert_eq!(deferred.iter().map(|&k| kept[k]).collect::<Vec<_>>(), [straight]);
            assert_eq!(welded.len(), 1, "premise: turn {turn}");
            for admits in [true, false] {
                let simplified = simplify_with_guard(&kept, &deferred, |_, _, _, _, _, _| admits);
                assert_eq!(simplified.contains(&straight), !admits, "turn {turn}");
                let mut record = welded.clone();
                record_removed_crossings(&kept, &deferred, &simplified, &mut record);
                let ends = crossing_seam_ends(&simplified, &record);
                let expected = if admits { vec![c0, c1, c3, c2] } else { vec![c0, c1] };
                assert_eq!(ends, expected, "turn {turn}, admits {admits}");
            }
            ring.rotate_left(1);
            if turn + 1 == ring.len() { ring.reverse(); }
        }
    }
}
