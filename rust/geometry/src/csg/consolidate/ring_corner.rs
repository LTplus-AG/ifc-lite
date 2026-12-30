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
use rustc_hash::FxHashMap;

type P = Point2<f64>;

/// Sentinel for a point met more than once in `ring` or claimed by more than
/// one welded record.
const AMBIGUOUS: u32 = u32::MAX;
/// High-bit tag marking a unique ring index claimed once by `welded`.
const CLAIMED: u32 = 1 << 31;

fn point_key(p: P) -> [u64; 2] {
    [p.x.to_bits(), p.y.to_bits()]
}

fn pack_u32_pair(a: u32, b: u32) -> u64 {
    (u64::from(a) << 32) | u64::from(b)
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn intern_u64(ids: &mut FxHashMap<u64, u32>, bits: u64) -> u32 {
    let next = ids.len() as u32;
    *ids.entry(bits).or_insert(next)
}

fn lookup_key(coords: &FxHashMap<u64, u32>, p: P) -> Option<u64> {
    Some(pack_u32_pair(*coords.get(&p.x.to_bits())?, *coords.get(&p.y.to_bits())?))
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
    if ring.len() >= (CLAIMED - 1) as usize { return ends; }
    // Reuse `FxHashMap<u64, u32>` (already instantiated in `mesh_tjunction_edges`)
    // so multi-weld rings stay O(W + N) without adding a new RawTable in wasm32.
    let mut coords: FxHashMap<u64, u32> = FxHashMap::default();
    let mut at_of: FxHashMap<u64, u32> = FxHashMap::default();
    for (at, &p) in ring.iter().enumerate() {
        let key = pack_u32_pair(
            intern_u64(&mut coords, p.x.to_bits()),
            intern_u64(&mut coords, p.y.to_bits()),
        );
        let slot = at_of.entry(key).or_insert(at as u32);
        if *slot != at as u32 { *slot = AMBIGUOUS; }
    }
    for gone in welded {
        let Some(key) = lookup_key(&coords, gone.kept) else { continue };
        let slot = at_of.entry(key).or_insert(AMBIGUOUS);
        if *slot != AMBIGUOUS {
            *slot = if *slot & CLAIMED != 0 { AMBIGUOUS } else { *slot | CLAIMED };
        }
    }
    for gone in welded {
        let Some(v) = lookup_key(&coords, gone.kept).and_then(|k| at_of.get(&k).copied()) else {
            continue;
        };
        if v != AMBIGUOUS && v & CLAIMED != 0 {
            push_if_crossing(ring, (v & !CLAIMED) as usize, *gone, eps, &mut ends);
        }
    }
    ends
}
