// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Union and difference of closed solids in f64, for callers that do not hold a `Mesh`.
//!
//! A `Mesh` stores f32 positions, which would move a coordinate given in f64 before the
//! kernel sees it. These entries take the kernel's own triangles and say why they gave none:
//! the mesh entries answer a budget trip and an empty result alike.

use std::collections::btree_map::{BTreeMap, Entry};

use rustc_hash::FxHashMap;

use super::super::arrangement::{
    difference_all_lenient_with_conformity, operands_admitted, union_all, Tri,
};
use super::super::broadphase::{tris_aabb, Aabb};
use super::super::budget;
use super::super::near_band::NearBand;
use super::{
    orient_outward, promote_cutter_verts_onto_host_faces, promote_operands_mutually, snap,
    SNAP_GRID,
};
use crate::union_find::UnionFind;

/// The most pairs of triangles, or of boxes, that one call compares in the steps the exact-work
/// budget does not count: grouping the solids by their boxes, moving the corners of one onto the
/// near planes of another, and closing thin gaps. A fixed count, so every target stops at the same
/// operands.
const PAIR_LIMIT: usize = 1 << 27;

/// How far a corner of a gap may lie from the line through the gap's two furthest corners for the
/// gap to be closed. Of 21 gaps that crossing drills left, 20 were at most 15 steps of the grid
/// wide, and one was 78. This is about twice the 15. For a caller whose unit is 1/16 m it is 31
/// micrometres; those gaps were 0.02 to 14, and 74.
pub(super) const WIDEST_GAP: f64 = 32.0 * SNAP_GRID;

/// The pairs a call has compared so far.
#[derive(Default)]
pub(super) struct Pairs(usize);

impl Pairs {
    /// Counts each of `a` against each of `b`, before that work starts.
    fn add(&mut self, a: usize, b: usize) -> Result<(), SolidBooleanFailure> {
        self.0 = self.0.saturating_add(a.saturating_mul(b));
        if self.0 > PAIR_LIMIT {
            Err(SolidBooleanFailure::BudgetTripped)
        } else {
            Ok(())
        }
    }
}

/// Why [`union_solids`] or [`subtract_solids`] gave no triangles.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SolidBooleanFailure {
    /// The call's work limits stopped it: the exact-work budget ([`budget`]), or the pairs of
    /// triangles it would have to compare.
    BudgetTripped,
    /// The arrangement did not conform, or refused an operand
    /// ([`operands_admitted`]): no result can be trusted.
    Nonconforming,
}

/// The union of closed solids. Coordinates are in the caller's unit and are snapped to the
/// kernel's 2^-16 grid first, as every operand is.
///
/// Solids whose boxes stay clear of each other do not meet, so each group of the others is united
/// by itself. One that meets no other comes back as it is, turned outwards.
pub fn union_solids(operands: &[Vec<Tri>]) -> Result<Vec<Tri>, SolidBooleanFailure> {
    admit(operands.iter().map(Vec::as_slice))?;
    budget::begin();
    let mut pairs = Pairs::default();
    let solids = operands.iter().map(|o| snapped(o)).collect();
    let mut out = Vec::new();
    // Past the near band no corner moves and no face counts as touching.
    for group in groups(solids, 1.0, NearBand::default(), &mut pairs)? {
        out.extend(unite(group, &mut pairs)?);
    }
    finish(out, true, &mut pairs)
}

/// `host` minus every solid of `cutters`, all closed, snapped as in [`union_solids`]. The cutters
/// may overlap or touch.
pub fn subtract_solids(
    host: &[Tri],
    cutters: &[Vec<Tri>],
) -> Result<Vec<Tri>, SolidBooleanFailure> {
    admit(std::iter::once(host).chain(cutters.iter().map(Vec::as_slice)))?;
    budget::begin();
    let mut pairs = Pairs::default();
    let host = orient_outward(snapped(host));
    // The arrangement does not intersect one cutter with another, so those that may meet become
    // one first. Five bands: each of two cutters can move by one when its group is united, and by
    // one more towards the same plane of the host.
    let cutters = cutters.iter().map(|c| snapped(c)).collect();
    let mut parts: Vec<Vec<Tri>> = Vec::new();
    for mut group in groups(cutters, 5.0, NearBand::from_tris(&host), &mut pairs)? {
        if group.len() == 1 {
            parts.append(&mut group);
        } else {
            parts.push(snapped(&unite(group, &mut pairs)?));
        }
    }
    // Sheets without volume can unite to nothing.
    parts.retain(|part| !part.is_empty());
    let triangles = parts.iter().map(Vec::len).fold(0, usize::saturating_add);
    pairs.add(triangles, host.len())?;
    for part in &mut parts {
        promote_cutter_verts_onto_host_faces(part, &host);
        *part = orient_outward(std::mem::take(part));
    }
    let refs: Vec<&[Tri]> = parts.iter().map(Vec::as_slice).collect();
    let (out, _, conforming) = difference_all_lenient_with_conformity(&host, &refs);
    finish(out, conforming, &mut pairs)
}

/// The union of solids that may meet, already on the grid.
fn unite(mut solids: Vec<Vec<Tri>>, pairs: &mut Pairs) -> Result<Vec<Tri>, SolidBooleanFailure> {
    if solids.len() > 1 {
        let triangles = solids.iter().map(Vec::len).fold(0, usize::saturating_add);
        pairs.add(triangles, triangles)?;
        promote_operands_mutually(&mut solids);
    }
    let solids: Vec<Vec<Tri>> = solids.into_iter().map(orient_outward).collect();
    let refs: Vec<&[Tri]> = solids.iter().map(Vec::as_slice).collect();
    let (out, conforming) = union_all(&refs);
    finish(out, conforming, pairs)
}

/// The solids, those together whose boxes come within `bands` near bands of each other, directly
/// or through a third. Groups and their members keep the order of `solids`. `band` covers what
/// else the solids meet.
fn groups(
    mut solids: Vec<Vec<Tri>>,
    bands: f64,
    mut band: NearBand,
    pairs: &mut Pairs,
) -> Result<Vec<Vec<Vec<Tri>>>, SolidBooleanFailure> {
    solids.retain(|s| !s.is_empty());
    let n = solids.len();
    pairs.add(n, n)?;
    solids.iter().for_each(|s| band.observe_tris(s));
    let reach = bands * band.radius();
    let boxes: Vec<Aabb> = solids.iter().map(|s| tris_aabb(s)).collect();
    let mut sets = UnionFind::new(n);
    for (i, a) in boxes.iter().enumerate() {
        for (j, b) in boxes.iter().enumerate().skip(i + 1) {
            if (0..3).all(|k| a.0[k] - b.1[k] <= reach && b.0[k] - a.1[k] <= reach) {
                sets.union(i as u32, j as u32);
            }
        }
    }
    let mut group_of = vec![None; n];
    let mut groups: Vec<Vec<Vec<Tri>>> = Vec::new();
    for (i, solid) in solids.into_iter().enumerate() {
        let group = *group_of[sets.find(i as u32) as usize].get_or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[group].push(solid);
    }
    Ok(groups)
}

fn admit<'a>(mut operands: impl Iterator<Item = &'a [Tri]>) -> Result<(), SolidBooleanFailure> {
    if operands.all(|o| operands_admitted(&[o])) {
        Ok(())
    } else {
        Err(SolidBooleanFailure::Nonconforming)
    }
}

fn finish(
    out: Vec<Tri>,
    conforming: bool,
    pairs: &mut Pairs,
) -> Result<Vec<Tri>, SolidBooleanFailure> {
    if budget::tripped() {
        Err(SolidBooleanFailure::BudgetTripped)
    } else if conforming {
        close_thin_gaps(out, pairs)
    } else {
        Err(SolidBooleanFailure::Nonconforming)
    }
}

/// The triangles on the snap grid. One whose corners meet there is dropped: its other two edges
/// run along each other, so the surface stays closed.
fn snapped(tris: &[Tri]) -> Vec<Tri> {
    tris.iter()
        .map(|t| t.map(|p| p.map(snap)))
        .filter(|[a, b, c]| a != b && b != c && c != a)
        .collect()
}

/// A point by the bits of its coordinates, -0 as 0.
pub(super) type Place = [u64; 3];

/// The open edges, by the place they start from: those that run more often one way than back.
pub(super) type OpenEdges = BTreeMap<Place, Vec<Place>>;

/// The surface with its thin gaps closed.
///
/// The kernel asks for each triangle, by one point close to it, whether it belongs to the result.
/// Beside a line where two surfaces cross, a triangle can be so thin that the point answers for
/// its neighbour. One is then missing, or left over. The corners around it are all there, so the
/// gap closes without a new point. One wider than [`WIDEST_GAP`] stays open, and so does one that
/// only a triangle without area would close: the caller sees an open surface and refuses it.
fn close_thin_gaps(mut out: Vec<Tri>, pairs: &mut Pairs) -> Result<Vec<Tri>, SolidBooleanFailure> {
    let mut open = open_edges(&out);
    if open.is_empty() {
        return Ok(out);
    }
    while let Some(ring) = next_ring(&mut open, pairs)? {
        pairs.add(ring.len(), ring.len())?;
        if !is_thin(&ring) {
            continue;
        }
        pairs.add(ring.len(), out.len())?;
        // The ring runs the way the surface around it does, and what is missing the other way. A
        // triangle that runs like the ring itself is one left over.
        let on_ring: Vec<Tri> = out
            .iter()
            .filter(|t| t.iter().all(|p| ring.contains(p)))
            .copied()
            .collect();
        for [a, b, c] in fan(&ring, &on_ring).unwrap_or_default() {
            pairs.add(1, out.len())?;
            if let Some(at) = out.iter().position(|t| same_triangle(t, &[a, b, c])) {
                out.swap_remove(at);
            } else {
                out.push([a, c, b]);
            }
        }
    }
    Ok(out)
}

pub(super) fn open_edges(tris: &[Tri]) -> OpenEdges {
    let mut runs: FxHashMap<(Place, Place), i64> = FxHashMap::default();
    for tri in tris {
        let places = tri.map(|p| p.map(|v| (v + 0.0).to_bits()));
        for k in 0..3 {
            let (from, to) = (places[k], places[(k + 1) % 3]);
            if from < to {
                *runs.entry((from, to)).or_default() += 1;
            } else if to < from {
                *runs.entry((to, from)).or_default() -= 1;
            }
        }
    }
    let mut open = OpenEdges::new();
    for ((a, b), n) in runs {
        let (from, to) = if n > 0 { (a, b) } else { (b, a) };
        for _ in 0..n.unsigned_abs() {
            open.entry(from).or_default().push(to);
        }
    }
    // The map above has no order of its own.
    open.values_mut().for_each(|ends| ends.sort_unstable());
    open
}

/// Takes one ring of open edges that passes no point twice. As many edges end at a point as start
/// there, so a walk along them always comes back to a point it has passed.
pub(super) fn next_ring(
    open: &mut OpenEdges,
    pairs: &mut Pairs,
) -> Result<Option<Vec<[f64; 3]>>, SolidBooleanFailure> {
    let Some(mut at) = open.keys().next().copied() else {
        return Ok(None);
    };
    let mut path: Vec<Place> = Vec::new();
    loop {
        pairs.add(1, path.len())?;
        if let Some(first) = path.iter().position(|p| *p == at) {
            let ring = path.split_off(first);
            // The way to the ring is still open.
            path.push(at);
            for step in path.windows(2) {
                open.entry(step[0]).or_default().push(step[1]);
            }
            let point = |p: Place| p.map(f64::from_bits);
            return Ok(Some(ring.into_iter().map(point).collect()));
        }
        path.push(at);
        let Entry::Occupied(mut ends) = open.entry(at) else {
            return Ok(None);
        };
        let next = ends.get_mut().pop();
        if ends.get().is_empty() {
            ends.remove();
        }
        let Some(next) = next else {
            return Ok(None);
        };
        at = next;
    }
}

/// Whether every corner lies within [`WIDEST_GAP`] of the line through the two furthest apart.
pub(super) fn is_thin(ring: &[[f64; 3]]) -> bool {
    let square = |v: [f64; 3]| dot3(v, v);
    let mut ends = (ring[0], [0.0; 3], 0.0);
    for (k, &a) in ring.iter().enumerate() {
        for &b in &ring[k + 1..] {
            let along = sub3(b, a);
            let length = square(along);
            if length > ends.2 {
                ends = (a, along, length);
            }
        }
    }
    let (from, along, length) = ends;
    let most = WIDEST_GAP * WIDEST_GAP * length;
    ring.iter()
        .all(|&p| square(cross3(sub3(p, from), along)) <= most)
}

/// The ring as triangles around one of its corners, each with an area: the corner that finds them
/// all `left_over`, else the first.
fn fan(ring: &[[f64; 3]], left_over: &[Tri]) -> Option<Vec<Tri>> {
    let n = ring.len();
    let around = |s: usize| -> Vec<Tri> {
        (1..n - 1)
            .map(|k| [ring[s], ring[(s + k) % n], ring[(s + k + 1) % n]])
            .collect()
    };
    let has_area = |[a, b, c]: &Tri| cross3(sub3(*b, *a), sub3(*c, *a)) != [0.0; 3];
    let is_left = |t: &Tri| left_over.iter().any(|l| same_triangle(l, t));
    let mut fans: Vec<Vec<Tri>> = (0..n).map(around).collect();
    fans.retain(|tris| tris.iter().all(has_area));
    let best = fans.iter().position(|tris| tris.iter().all(is_left));
    (!fans.is_empty()).then(|| fans.swap_remove(best.unwrap_or(0)))
}

/// The same corners, running the same way.
fn same_triangle(t: &Tri, [a, b, c]: &Tri) -> bool {
    [[*a, *b, *c], [*b, *c, *a], [*c, *a, *b]].contains(t)
}

pub(super) fn sub3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub(super) fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub(super) fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[cfg(test)]
#[path = "solid_boolean_tests.rs"]
mod tests;
