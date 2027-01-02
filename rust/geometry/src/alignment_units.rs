// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Length unit of an alignment axis: a declared, resolvable `LENGTHUNIT` of the
//! project that owns it. No implicit metre (#7678), and no other project's unit
//! (#14634).

use crate::{Error, Result};
use ifc_lite_core::{extract_length_unit_scale, EntityDecoder, ProjectUnits, UnitScales};

/// Which units each of the given alignments is written in: `None` for a file
/// with one project, else those of each one's own project, whose id is their
/// `project_id`.
pub type AlignmentUnitsOf<'a> = &'a dyn Fn(&[u32], &mut EntityDecoder) -> Option<Vec<UnitScales>>;

/// The unit scale of each alignment, resolved once per file.
pub(crate) struct AlignmentScales {
    file: Option<f64>,
    own: Option<Vec<UnitScales>>,
}

impl AlignmentScales {
    pub(crate) fn resolve(
        ids: &[u32],
        units_of: AlignmentUnitsOf,
        decoder: &mut EntityDecoder,
    ) -> Self {
        let own = units_of(ids, decoder);
        let project = decoder.project_id();
        Self {
            file: resolve_scale(decoder, project),
            own,
        }
    }

    /// One answer for the whole file, and it is that no unit can be read.
    pub(crate) fn none_readable(&self) -> bool {
        self.file.is_none() && self.own.is_none()
    }

    /// Metres per unit of the alignment at `index` of `ids`, with `decoder`
    /// seeded to match when projects differ.
    pub(crate) fn of(&self, index: usize, decoder: &mut EntityDecoder) -> Result<f64> {
        let scale = match self.own.as_ref().and_then(|own| own.get(index)) {
            Some(units) => {
                // Only a project that states no length unit takes the first one's.
                let left_out = units
                    .project_id
                    .is_some_and(|id| ProjectUnits::resolve(decoder, id).leaves_out_length_unit());
                let own = if left_out { self.file } else { resolve_scale(decoder, units.project_id) };
                decoder.seed_unit_scales(own.unwrap_or(1.0), units.plane_angle_to_radians);
                own
            }
            None => self.file,
        };
        scale.ok_or_else(|| Error::geometry(NO_LENGTH_UNIT))
    }
}

pub(crate) const NO_LENGTH_UNIT: &str =
    "No declared, resolvable LENGTHUNIT matching the canonical geometry scale";

fn resolve_scale(decoder: &mut EntityDecoder, project: Option<u32>) -> Option<f64> {
    let id = project?;
    let declared = ProjectUnits::resolve(decoder, id)
        .resolved_for_unit_type("LENGTHUNIT")?
        .si_scale;
    let geometry = extract_length_unit_scale(decoder, id).ok()?;
    (declared.is_finite()
        && declared > 0.0
        && geometry.is_finite()
        && geometry > 0.0
        && (declared - geometry).abs() <= 1e-12 * declared.abs())
    .then_some(geometry)
}
