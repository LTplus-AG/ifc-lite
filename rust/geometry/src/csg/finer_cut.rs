// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A cut that leaves nothing is looked at again on a finer grid (#14988).
//!
//! The kernel's grid and near band are fixed numbers in the caller's unit. In
//! metres it takes faces 0.12 mm apart for one, so a cutter that ends that far
//! before the end of its host removes the strip beside it too. For a host that
//! loses everything this decides whether the element exists at all.
//!
//! Scaled up, the same operands meet a grid below their own f32 rounding, and
//! the band is that rounding. Faces an author drew flush are still one there. A
//! scale by a power of two changes no digit of a coordinate, either way.

use super::{record_csg_op, ClippingProcessor, GroupCut};
use crate::diagnostics::BoolOp;
use crate::kernel::{
    budget,
    mesh_bridge::{subtract_many_with_conformity, subtract_with_change, BatchSubtract},
};
use crate::mesh::Mesh;
use crate::mesh_check::{signed_volume, surface_area};

/// From a largest coordinate of 512 on, the f32 rounding term of the kernel's
/// near band exceeds its fixed floor. One step more leaves the floor no say.
const FINE_REACH: f32 = 1024.0;

/// The most the operands are scaled by. An element that needs more is smaller
/// than a millimetre in a file in metres.
const MAX_SCALE: f32 = 1_048_576.0;

impl ClippingProcessor {
    /// Subtract opening mesh from host mesh using CSG boolean operations
    /// on the pure-Rust exact mesh-arrangement kernel.
    ///
    /// Returns the same [`GroupCut`] as [`Self::subtract_mesh_many`], a group
    /// of one. It used to return the host un-cut on every bail, the shape of
    /// a real cut, and callers guessed which one happened from the triangle
    /// count and a 0.1 % volume test that read a small real cut as no cut
    /// (#4692). A rejection leaves the host untouched. A cutter the kernel
    /// classifies as not reaching the host solid still produces the
    /// consolidated arrangement output, as it always did; it comes back as
    /// [`GroupCut::Retessellated`], not as a cut, unless the arrangement did
    /// not conform and the output has the host's triangle count, which comes
    /// back as `Rejected(Nonconforming)` (#5362).
    ///
    /// Unlike the group path, the single cutter records a
    /// [`crate::diagnostics::BoolFailure`] (drainable via
    /// [`Self::take_failures`]) for an empty cutter (`EmptyOperand`), a missed
    /// bounds overlap (`NoBoundsOverlap`) and a budget trip
    /// (`OperandTooLarge`), as well as for `InvalidOutput` and `GateRejected`.
    /// `EmptyHost` records nothing. `Cut` and `Retessellated` pass the same
    /// validation and gates. The accept path also runs `record_topology_tear`
    /// (#3440 step 1): diagnostic only, never gates, in every build.
    /// `topology_gate_reject` (#3440 step 2) runs the same closure predicate
    /// but, ONLY when the crate is built with the `csg_topology_gate` feature
    /// (off by default; no downstream crate turns it on), rejects a torn result
    /// the same way `KernelOutputInvalid` does.
    ///
    /// Weld policy (#6940): this entry point welds the cutter with the
    /// opening-only policy (the incidence-retaining weld), the one the void
    /// router needs. That is a change for external callers of this exported
    /// method, which used to get the plain weld; on some hosts the two
    /// policies produce different meshes. [`Self::subtract_operand`] keeps
    /// the plain weld for `IfcBooleanResult` operands, and the kernel-level
    /// `mesh_bridge::subtract` is unchanged.
    ///
    /// A cut that leaves no solid is tried again on a finer grid (#14988); what
    /// that leaves counts only as a closed solid thicker than the operands'
    /// rounding, and only if it passes the same validation and gates. Otherwise
    /// the first cut stands, with what it recorded.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn subtract_mesh(&self, host_mesh: &Mesh, opening_mesh: &Mesh) -> GroupCut {
        self.subtract_with_finer_retry(host_mesh, opening_mesh, true)
    }

    /// Boolean DIFFERENCE operand: the same cut, validation, gates and failure records
    /// as [`Self::subtract_mesh`], preserving pre-#6940 welding. The extended-opening
    /// guard changed 21 elements in two of 121 models: 11 improved, 7 worsened, 3 unchanged.
    /// Twenty had no openings and escaped that census. Keep operand semantics unchanged.
    ///
    /// A cut that leaves no solid is tried again on a finer grid; what that
    /// leaves counts only as a closed solid thicker than the operands' rounding, and
    /// only if it passes the same validation and gates. Otherwise the first cut stands,
    /// with what it recorded.
    pub fn subtract_operand(&self, base_mesh: &Mesh, operand_mesh: &Mesh) -> GroupCut {
        self.subtract_with_finer_retry(base_mesh, operand_mesh, false)
    }

    fn subtract_with_finer_retry(
        &self,
        base_mesh: &Mesh,
        operand_mesh: &Mesh,
        opening: bool,
    ) -> GroupCut {
        let before = self.failure_count();
        match self.subtract_single(base_mesh, operand_mesh, opening) {
            // Fewer than four triangles enclose nothing.
            GroupCut::Cut(left) if left.triangle_count() < 4 => {
                let rest = finer_rest_for(base_mesh, operand_mesh, opening)
                    .filter(|rest| self.accepts(rest));
                let Some(rest) = rest else {
                    return GroupCut::Cut(left);
                };
                // What was recorded is about the result this one replaces.
                self.truncate_failures(before);
                self.record_topology_tear(BoolOp::Difference, &rest);
                GroupCut::Cut(rest)
            }
            outcome => outcome,
        }
    }

    /// Like [`finer_rest_for`], for a single-arrangement group cut whose first
    /// pass left nothing of `host`.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn finer_rest_many(
        &self,
        host: &Mesh,
        cutters: &[&Mesh],
        opening: bool,
    ) -> Option<Mesh> {
        let (reach, scale) = finer_scale(host, cutters)?;
        let scaled_host = scaled(host, scale);
        let scaled_cutters: Vec<Mesh> = cutters.iter().map(|c| scaled(c, scale)).collect();
        let cutter_refs: Vec<&Mesh> = scaled_cutters.iter().collect();

        let cutter_tris: usize = cutters.iter().map(|c| c.triangle_count()).sum();
        record_csg_op(0, host.triangle_count(), cutter_tris);
        // Charged to the element like any other cut, whatever comes of it (#1109).
        budget::begin();
        let (raw, conforming, _) =
            subtract_many_with_conformity(&scaled_host, &cutter_refs, opening, false);
        if budget::tripped() {
            budget::begin();
            return None;
        }
        let BatchSubtract::Cut(rest) = raw else {
            return None;
        };
        if !conforming {
            return None;
        }
        let rest = finish_finer_rest(rest, scale, reach)?;
        self.accepts(&rest).then_some(rest)
    }

    /// Whether `rest` passes what every cut has to pass. A refusal is not recorded:
    /// it is about a mesh the caller never sees.
    fn accepts(&self, rest: &Mesh) -> bool {
        let before = self.failure_count();
        let accepted =
            self.validate_mesh(rest) && !self.accept_gates_reject(BoolOp::Difference, rest);
        self.truncate_failures(before);
        accepted
    }
}

/// What a finer grid leaves of `base`, if that is a closed solid.
///
/// It comes as the kernel made it. Merging its faces would drop triangles whose
/// short side is this much shorter than the long one, and open it.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn finer_rest_for(base: &Mesh, operand: &Mesh, opening: bool) -> Option<Mesh> {
    let (reach, scale) = finer_scale(base, &[operand])?;

    record_csg_op(0, base.triangle_count(), operand.triangle_count());
    // Charged to the element like any other cut, whatever comes of it (#1109).
    budget::begin();
    let (rest, changed, conforming) =
        subtract_with_change(&scaled(base, scale), &scaled(operand, scale), opening);
    if budget::tripped() {
        // The first cut did run to its end, and its result is the one returned: a
        // limit of this cut alone must not mark it as cut short. The element's
        // limit stays tripped, and refuses the cuts that follow.
        budget::begin();
        return None;
    }
    if !changed || !conforming {
        return None;
    }
    finish_finer_rest(rest, scale, reach)
}

#[cfg(test)]
fn finer_rest(base: &Mesh, operand: &Mesh) -> Option<Mesh> {
    finer_rest_for(base, operand, false)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn finer_scale(host: &Mesh, cutters: &[&Mesh]) -> Option<(f32, f32)> {
    // Match mesh_to_tris: an unused point or a discarded triangle must
    // not coarsen the grid. Index triples directly to avoid wasm32 overflow.
    let mut reach = 0.0_f32;
    for slice in [std::slice::from_ref(&host), cutters] {
        for &mesh in slice {
            let points = mesh.positions.as_chunks::<3>().0;
            'face: for face in mesh.indices.as_chunks::<3>().0 {
                let mut candidate = reach;
                for &index in face {
                    let Some(point) = points.get(index as usize) else {
                        continue 'face;
                    };
                    for &c in point {
                        if !c.is_finite() {
                            continue 'face;
                        }
                        candidate = candidate.max(c.abs());
                    }
                }
                if candidate >= FINE_REACH {
                    return None;
                }
                reach = candidate;
            }
        }
    }
    if reach == 0.0 {
        return None;
    }
    let mut scale = 1.0_f32;
    while reach * scale < FINE_REACH && scale < MAX_SCALE {
        scale *= 2.0;
    }
    Some((reach, scale))
}

fn finish_finer_rest(mut rest: Mesh, scale: f32, reach: f32) -> Option<Mesh> {
    scale_positions(&mut rest, 1.0 / scale);

    // Twice the volume over the area is the thickness of a thin plate. NaN, for
    // a mesh without an area, is not more than anything.
    let rounding = f64::from(reach) * 2.0 * f64::from(f32::EPSILON); // as the near band
    let area = surface_area(&rest).unwrap_or(f64::NAN);
    let is_solid = 2.0 * signed_volume(&rest) > area * rounding;
    (is_solid && crate::exact_topology::strict_closed_mesh(&rest)).then_some(rest)
}

fn scaled(mesh: &Mesh, scale: f32) -> Mesh {
    let mut mesh = mesh.clone();
    scale_positions(&mut mesh, scale);
    mesh
}

fn scale_positions(mesh: &mut Mesh, scale: f32) {
    for c in &mut mesh.positions {
        *c *= scale;
    }
}

#[cfg(test)]
#[path = "finer_cut_tests.rs"]
mod tests;
