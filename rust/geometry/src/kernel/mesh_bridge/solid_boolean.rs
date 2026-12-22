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
use super::super::budget;
use super::{
    orient_outward, promote_cutter_verts_onto_host_faces, promote_operands_mutually, snap,
};

/// Why [`union_solids`] or [`subtract_solid`] gave no triangles.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SolidBooleanFailure {
    /// The exact-work budget ([`budget`]) stopped the call.
    BudgetTripped,
    /// The arrangement did not conform, or refused an operand
    /// ([`operands_admitted`]): no result can be trusted.
    Nonconforming,
}

/// The union of closed solids. Coordinates are in the caller's unit and are snapped to the
/// kernel's 2^-16 grid first, as every operand is.
pub fn union_solids(operands: &[Vec<Tri>]) -> Result<Vec<Tri>, SolidBooleanFailure> {
    admit(operands.iter().map(Vec::as_slice))?;
    budget::begin();
    let mut solids: Vec<Vec<Tri>> = operands.iter().map(|o| snapped(o)).collect();
    promote_operands_mutually(&mut solids);
    let solids: Vec<Vec<Tri>> = solids.into_iter().map(orient_outward).collect();
    let refs: Vec<&[Tri]> = solids.iter().map(Vec::as_slice).collect();
    let (out, conforming) = union_all(&refs);
    finish(out, conforming)
}

/// `host` minus `cutter`, both closed solids, snapped as in [`union_solids`]. Cutters that
/// overlap or touch must be united first: the arrangement does not intersect a cutter with itself.
pub fn subtract_solid(host: &[Tri], cutter: &[Tri]) -> Result<Vec<Tri>, SolidBooleanFailure> {
    admit([host, cutter].into_iter())?;
    budget::begin();
    let host = orient_outward(snapped(host));
    let mut cutter = snapped(cutter);
    promote_cutter_verts_onto_host_faces(&mut cutter, &host);
    let cutter = orient_outward(cutter);
    let (out, _, conforming) = difference_all_lenient_with_conformity(&host, &[&cutter]);
    finish(out, conforming)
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
