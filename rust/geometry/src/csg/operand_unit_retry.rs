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
//! Rather than widening the weld band globally for all millimetre operands
//! (which would collapse real 50-120 um steps that already cut cleanly), we
//! run main's file-unit cut first and retry in metres ONLY when main's result
//! is not strictly closed after the same source cleanup (`scale_positions` +
//! `clean_degenerate_exact_indexed`). The metre result is adopted only when,
//! scaled back to file units and after the same cleanup, it is strictly closed
//! (no open edges, no edge used more than twice) and its volume stays within
//! the shift-explained bound of main's raw closed result.

use super::ClippingProcessor;
use crate::exact_topology::strict_closed_mesh;
use crate::kernel::mesh_bridge::{subtract_with_change, SNAP_GRID};
use crate::kernel::near_band::NEAR_BAND_FLOOR;
use crate::mesh::Mesh;
use crate::router::processing::scale_positions;

/// Same f32 ULP factor used by `kernel::near_band::NearBand`.
const F32_ULP_SCALE: f64 = 1.0 / 4_194_304.0;

/// Closed-solid reference metrics of main's raw file-unit kernel cut before
/// consolidation consumes it.
pub(super) struct RawReference {
    strict_closed: bool,
    volume_m3: f64,
    area_m2: f64,
}

impl RawReference {
    /// Capture volume, surface area and strict-closure status of `raw` in
    /// physical metres (`unit_scale`). Only called for sub-metre operand
    /// DIFFERENCE cuts that changed the host.
    pub(super) fn capture(raw: &Mesh, unit_scale: f64) -> Self {
        let strict_closed = strict_closed_mesh(raw);
        let (vol_raw, area_raw) = signed_volume_and_area(raw);
        let s2 = unit_scale * unit_scale;
        Self {
            strict_closed,
            volume_m3: vol_raw * s2 * unit_scale,
            area_m2: area_raw * s2,
        }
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

fn max_abs_coord(mesh: &Mesh) -> f64 {
    mesh.positions
        .iter()
        .map(|&v| (v as f64).abs())
        .filter(|v| v.is_finite())
        .fold(0.0_f64, f64::max)
}

impl ClippingProcessor {
    /// Retry a torn sub-metre `IfcBooleanResult` DIFFERENCE cut once in metres.
    ///
    /// Returns `result` unchanged whenever `result` is already strictly closed
    /// after source cleanup, whenever `raw_ref` was not strictly closed, or
    /// whenever the metre candidate fails any closure, manifoldness, or volume
    /// bound check.
    pub(super) fn retry_operand_in_metres_if_torn(
        &self,
        host_mesh: &Mesh,
        cutter_mesh: &Mesh,
        raw_ref: Option<RawReference>,
        result: Mesh,
    ) -> Mesh {
        let unit_scale = self.length_unit_scale;
        let Some(raw_ref) = raw_ref else {
            return result;
        };
        let eligible = raw_ref.strict_closed
            && unit_scale > 0.0
            && unit_scale < 1.0 - 1.0e-9
            && raw_ref.volume_m3.is_finite()
            && raw_ref.volume_m3 > 0.0
            && raw_ref.area_m2.is_finite();
        if !eligible {
            return result;
        }
        // Step 2: only retry if main's result is open or has doubled edges
        // after the source cleanup. An already-closed cut stays bit-identical.
        if closed_after_source_cleanup(&result, unit_scale) {
            return result;
        }

        let mut host_m = host_mesh.clone();
        let mut cutter_m = cutter_mesh.clone();
        scale_positions(&mut host_m, unit_scale);
        scale_positions(&mut cutter_m, unit_scale);

        crate::kernel::budget::begin();
        let (raw_m, changed_m, _) = subtract_with_change(&host_m, &cutter_m, false);
        if crate::kernel::budget::tripped() || !changed_m || raw_m.is_empty() {
            return result;
        }
        let meter_clipper = ClippingProcessor::new();
        let cand_m = meter_clipper.consolidate_operand(raw_m);
        if cand_m.is_empty() {
            return result;
        }

        let mut cand_file = cand_m;
        scale_positions(&mut cand_file, 1.0 / unit_scale);
        cand_file.origin = result.origin;
        cand_file.rtc_applied = result.rtc_applied;
        cand_file.local_bounds = result.local_bounds;
        cand_file.local_to_world = result.local_to_world;

        // Step 3: require strict closure (no open edges, no edge used > 2
        // times) both back in file units and after the same source cleanup,
        // and require the volume to stay within the shift-explained bound.
        if !self.validate_mesh(&cand_file)
            || !strict_closed_mesh(&cand_file)
            || !closed_after_source_cleanup(&cand_file, unit_scale)
        {
            return result;
        }
        let (cand_vol_file, _) = signed_volume_and_area(&cand_file);
        let cand_vol_m3 = cand_vol_file * unit_scale * unit_scale * unit_scale;
        let max_extent_m = max_abs_coord(&host_m).max(max_abs_coord(&cutter_m));
        let allowed_shift_m = NEAR_BAND_FLOOR.max(max_extent_m * F32_ULP_SCALE) + SNAP_GRID;
        let max_dvol_m3 = raw_ref.area_m2 * allowed_shift_m;
        if !cand_vol_m3.is_finite()
            || cand_vol_m3 <= 0.0
            || (cand_vol_m3 - raw_ref.volume_m3).abs() > max_dvol_m3
        {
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
