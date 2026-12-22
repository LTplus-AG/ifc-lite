// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Union and difference of closed solids in f64, for callers that do not hold a `Mesh`.
//!
//! A `Mesh` stores f32 positions, which would move a coordinate given in f64 before the
//! kernel sees it. These entries take the kernel's own triangles and say why they gave none:
//! the mesh entries answer a budget trip and an empty result alike.

use super::super::arrangement::{
    difference_all_lenient_with_conformity, operands_admitted, union_all, Tri,
};
use super::super::broadphase::{tris_aabb, Aabb};
use super::super::budget;
use super::super::near_band::NearBand;
use super::{
    orient_outward, promote_cutter_verts_onto_host_faces, promote_operands_mutually, snap,
};
use crate::union_find::UnionFind;

/// The most pairs of triangles, or of boxes, that one call compares in the steps the exact-work
/// budget does not count: grouping the solids by their boxes, and moving the corners of one onto
/// the near planes of another. A fixed count, so every target stops at the same operands.
const PAIR_LIMIT: usize = 1 << 27;

/// The pairs a call has compared so far.
#[derive(Default)]
struct Pairs(usize);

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
    finish(out, true)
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
    finish(out, conforming)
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
    finish(out, conforming)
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

fn finish(out: Vec<Tri>, conforming: bool) -> Result<Vec<Tri>, SolidBooleanFailure> {
    if budget::tripped() {
        Err(SolidBooleanFailure::BudgetTripped)
    } else if conforming {
        Ok(out)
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

#[cfg(test)]
#[path = "solid_boolean_tests.rs"]
mod tests;
