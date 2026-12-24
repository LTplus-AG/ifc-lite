// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Narrow metre-unit retry for a sub-metre `IfcBooleanResult` DIFFERENCE
//! operand cut that tears open under source cleanup (#14671, #2684).
//!
//! In a millimetre-authored file (`length_unit_scale = 0.001`), the kernel's
//! near-coplanar plane-weld band (`8 * SNAP_GRID` in caller units) is 1,000x
//! narrower physically (`0.122 um` vs `122 um` in metres). A cutter face
//! tilted by tens of micrometres (e.g. `54 um` on S_Office `#92642` step 3)
//! survives the file-unit boolean as a closed razor wedge that consolidation
//! or post-scale source hygiene then drops and tears open.
//!
//! Main's file-unit cut runs first. On the common clean path, we check only the
//! cheap question (`needs_degenerate_cleanup_scaled` and `strict_closed_mesh`)
//! without cloning `result` or inspecting `raw`. Only when main's result is
//! torn after source cleanup do we inspect `raw` and retry once in metres under
//! a saved/restored work budget. The retry is adopted only when, scaled back to
//! file units and after the same cleanup, it is strictly closed (no open edges,
//! no edge used more than twice), passes accept gates, and stays within the
//! tighter of `raw_area * actual_shift` (using the shift actually performed in
//! this retry) and `1%` of `raw_volume`.

use super::ClippingProcessor;
use crate::exact_topology::strict_closed_mesh;
use crate::kernel::budget;
use crate::kernel::mesh_bridge::subtract_operand_with_max_shift;
use crate::mesh::Mesh;
use crate::router::processing::scale_positions;

/// Maximum relative volume change allowed when adopting a metre-unit retry.
const MAX_RELATIVE_VOLUME_DELTA: f64 = 0.01;

/// RAII guard restoring all per-op, per-element, and incidence-work budget
/// counters (and therefore `budget::tripped()`) on every exit path so a retry
/// never consumes budget belonging to later cuts of the same element.
struct RetryBudgetGuard {
    snapshot: (u64, u64, budget::incidence_work::Snapshot),
}

impl RetryBudgetGuard {
    fn enter() -> Self {
        Self {
            snapshot: budget::snapshot_counters(),
        }
    }
}

impl Drop for RetryBudgetGuard {
    fn drop(&mut self) {
        budget::restore_counters(self.snapshot);
    }
}

/// Whether `mesh` (in file units) is strictly closed (every geometric edge
/// paired once forward and once reverse; no open edges, no edge used > 2 times)
/// after scaling to metres and running `SourceHygiene::BooleanOperand`.
fn closed_after_source_cleanup(mesh: &Mesh, unit_scale: f64) -> bool {
    if mesh.is_empty() {
        return false;
    }
    let mut physical = mesh.clone();
    scale_positions(&mut physical, unit_scale);
    physical.clean_degenerate_exact_indexed();
    strict_closed_mesh(&physical)
}

fn signed_volume_and_area(mesh: &Mesh) -> (f64, f64) {
    let mut vol6 = 0.0_f64;
    let mut area2 = 0.0_f64;
    let vertex_count = mesh.positions.len() / 3;
    for t in mesh.indices.chunks_exact(3) {
        if (t[0] as usize) >= vertex_count
            || (t[1] as usize) >= vertex_count
            || (t[2] as usize) >= vertex_count
        {
            continue;
        }
        let p = |i: u32| -> [f64; 3] {
            let b = i as usize * 3;
            [
                mesh.positions[b] as f64,
                mesh.positions[b + 1] as f64,
                mesh.positions[b + 2] as f64,
            ]
        };
        let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
        let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let cx = ab[1] * ac[2] - ab[2] * ac[1];
        let cy = ab[2] * ac[0] - ab[0] * ac[2];
        let cz = ab[0] * ac[1] - ab[1] * ac[0];
        area2 += (cx * cx + cy * cy + cz * cz).sqrt();
        vol6 += a[0] * (b[1] * c[2] - b[2] * c[1])
            + a[1] * (b[2] * c[0] - b[0] * c[2])
            + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    (vol6 / 6.0, area2 * 0.5)
}

impl ClippingProcessor {
    /// Retry a torn sub-metre `IfcBooleanResult` DIFFERENCE cut once in metres.
    ///
    /// Fast path on clean cuts: checks `needs_degenerate_cleanup_scaled` and
    /// `strict_closed_mesh(&result)` before any clone, cleanup, or `raw`
    /// inspection. Returns `result` unchanged whenever `result` is already
    /// strictly closed after cleanup, whenever `raw` was not strictly closed,
    /// or whenever the metre candidate fails any closure, manifoldness, volume,
    /// or accept-gate check.
    pub(super) fn retry_operand_in_metres_if_torn(
        &self,
        host_mesh: &Mesh,
        cutter_mesh: &Mesh,
        changed: bool,
        raw: &Mesh,
        result: Mesh,
    ) -> Mesh {
        let unit_scale = self.length_unit_scale;
        if !(changed && unit_scale > 0.0 && unit_scale < 1.0 - 1.0e-9) {
            return result;
        }

        // Cheap question first: if `result` has nothing for source cleanup to
        // drop and is already strictly closed, return immediately with zero
        // clones and without inspecting `raw`.
        if result.needs_degenerate_cleanup_scaled(unit_scale) {
            if closed_after_source_cleanup(&result, unit_scale) {
                return result;
            }
        } else if strict_closed_mesh(&result) {
            return result;
        }

        // Only now inspect `raw`: require main's raw cut to have been a
        // strictly closed positive-volume solid before attempting a retry.
        if !strict_closed_mesh(raw) {
            return result;
        }
        let (vol_raw, area_raw) = signed_volume_and_area(raw);
        let s2 = unit_scale * unit_scale;
        let raw_vol_m3 = vol_raw * s2 * unit_scale;
        let raw_area_m2 = area_raw * s2;
        if !(raw_vol_m3.is_finite() && raw_vol_m3 > 0.0 && raw_area_m2.is_finite()) {
            return result;
        }

        // Save all element/op/incidence work budget counters (and derived
        // tripped state) and restore them on drop whether adopted or rejected.
        let _budget_guard = RetryBudgetGuard::enter();

        let mut host_m = host_mesh.clone();
        let mut cutter_m = cutter_mesh.clone();
        scale_positions(&mut host_m, unit_scale);
        scale_positions(&mut cutter_m, unit_scale);

        budget::begin();
        let (raw_m, changed_m, actual_shift_m) = subtract_operand_with_max_shift(&host_m, &cutter_m);
        if budget::tripped() || !changed_m || raw_m.is_empty() {
            return result;
        }
        let meter_clipper = ClippingProcessor::new();
        let cand_m = meter_clipper.consolidate_operand(&raw_m);
        if cand_m.is_empty() {
            return result;
        }

        let mut cand_file = cand_m;
        scale_positions(&mut cand_file, 1.0 / unit_scale);
        cand_file.origin = result.origin;
        cand_file.rtc_applied = result.rtc_applied;
        cand_file.local_bounds = result.local_bounds;
        cand_file.local_to_world = result.local_to_world;

        // Require strict closure (no open edges, no edge used > 2 times) both
        // back in file units and after the same source cleanup.
        if !self.validate_mesh(&cand_file)
            || !strict_closed_mesh(&cand_file)
            || !closed_after_source_cleanup(&cand_file, unit_scale)
        {
            return result;
        }

        // Tight volume bound: at most the actual vertex shift made by this
        // retry times raw surface area, AND at most 1% of raw volume.
        let (cand_vol_file, _) = signed_volume_and_area(&cand_file);
        let cand_vol_m3 = cand_vol_file * s2 * unit_scale;
        let shift_bound_m3 = raw_area_m2 * actual_shift_m;
        let rel_bound_m3 = raw_vol_m3 * MAX_RELATIVE_VOLUME_DELTA;
        let max_dvol_m3 = shift_bound_m3.min(rel_bound_m3);
        let vol_ok = cand_vol_m3.is_finite()
            && cand_vol_m3 > 0.0
            && max_dvol_m3.is_finite()
            && (cand_vol_m3 - raw_vol_m3).abs() <= max_dvol_m3;
        if !vol_ok {
            return result;
        }

        // Guard against accept gates on a fresh probe processor so a rejected
        // retry never pollutes `self.failures`.
        let gate_probe = ClippingProcessor::with_unit_scale(unit_scale);
        if gate_probe.accept_gates_reject(crate::diagnostics::BoolOp::Difference, &cand_file) {
            return result;
        }

        cand_file
    }
}
