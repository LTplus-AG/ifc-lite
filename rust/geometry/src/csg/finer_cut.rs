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

use super::{ClippingProcessor, GroupCut};
use crate::diagnostics::BoolOp;
use crate::kernel::{budget, mesh_bridge::subtract_with_change};
use crate::mesh::Mesh;
use crate::mesh_check::{signed_volume, surface_area};

/// From a largest coordinate of 512 on, the f32 rounding term of the kernel's
/// near band exceeds its fixed floor. One step more leaves the floor no say.
const FINE_REACH: f32 = 1024.0;

/// The most the operands are scaled by. An element that needs more is smaller
/// than a millimetre in a file in metres.
const MAX_SCALE: f32 = 1_048_576.0;

impl ClippingProcessor {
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
        let before = self.failure_count();
        match self.subtract_single(base_mesh, operand_mesh, false) {
            // Fewer than four triangles enclose nothing.
            GroupCut::Cut(left) if left.triangle_count() < 4 => {
                let rest = finer_rest(base_mesh, operand_mesh).filter(|rest| self.accepts(rest));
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
fn finer_rest(base: &Mesh, operand: &Mesh) -> Option<Mesh> {
    // Match mesh_to_tris: an unused point or a discarded triangle must
    // not coarsen the grid. Index triples directly to avoid wasm32 overflow.
    let mut reach = 0.0_f32;
    for mesh in [base, operand] {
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
    if reach == 0.0 {
        return None;
    }
    let mut scale = 1.0_f32;
    while reach * scale < FINE_REACH && scale < MAX_SCALE {
        scale *= 2.0;
    }

    // Charged to the element like any other cut, whatever comes of it (#1109).
    budget::begin();
    let (mut rest, changed, conforming) =
        subtract_with_change(&scaled(base, scale), &scaled(operand, scale), false);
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
