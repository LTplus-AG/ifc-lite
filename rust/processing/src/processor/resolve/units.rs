// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The unit scales of the pass, and of a file whose projects differ in them.

use super::Scanned;
use crate::prepass::UnitScales;

/// Resolve BOTH unit scales once via the shared resolver, before the quick
/// bootstrap so its storey elevations come out in metres (PROCESSING-18). The
/// scan recorded IFCPROJECT's id, so this is an O(1) decode. Seed the shared
/// decoder so every later consumer (opening filter, metadata phase,
/// deferred-style replay) inherits them.
pub(super) fn unit_phase(content: &[u8], s: &mut Scanned<'_>) -> UnitScales {
    let unit_scales = tracing::debug_span!(target: "ifc_lite_processing::processor", "unit_scale")
        .in_scope(|| crate::prepass::resolve_unit_scales(content, s.project_id, &mut s.decoder));
    tracing::debug!(target: "ifc_lite_processing::processor",
        length_unit_scale = unit_scales.length_unit_scale,
        plane_angle_to_radians = unit_scales.plane_angle_to_radians,
        "Resolved unit scales"
    );
    unit_scales.seed(&mut s.decoder);
    s.project_units =
        crate::project_units::units_per_project(content, s.project_id, &s.later_project_ids, &mut s.decoder);
    if let Some(units) = &s.project_units {
        let elements: Vec<u32> = s.jobs.iter().map(|job| job.id).collect();
        for note in crate::project_units::notes(units, &elements, &mut s.decoder) {
            tracing::warn!(target: "ifc_lite_processing::processor", "{note}");
        }
    }
    unit_scales
}
