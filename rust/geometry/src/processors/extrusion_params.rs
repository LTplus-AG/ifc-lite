// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcExtrudedAreaSolid` attributes 1..=3 (`Position`, `ExtrudedDirection`,
//! `Depth`), decoded once for every reader: `ExtrudedAreaSolidProcessor`,
//! `ExtrudedAreaSolidTaperedProcessor` and the 2D profile extractor.
//!
//! The extractor used to decode them itself and had drifted: a missing `Depth`
//! became 1.0, a zero-length or non-`IfcDirection` `ExtrudedDirection` became
//! +Z, so the drawing showed a profile the 3D path refused (PROC-2, #7690).

use crate::placement::Axis2Placement;
use crate::{Error, Result, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};
use nalgebra::Matrix4;

/// The extrusion axis of an `IfcExtrudedAreaSolid` or a subtype.
pub(crate) struct ExtrusionParams {
    /// `ExtrudedDirection` as authored (unnormalised, never zero-length),
    /// unless its squared length overflows: then it is divided by its largest
    /// |component|, which every consumer's normalisation cancels.
    pub(crate) direction: Vector3<f64>,
    /// `Depth`, in file units.
    pub(crate) depth: f64,
    /// `Position`, in file units; `None` when absent or `$` (the identity).
    /// A Position that is present but does not read is an error.
    pub(crate) position: Option<Matrix4<f64>>,
}

impl ExtrusionParams {
    /// Decode attributes 1..=3 of `entity`. `name` prefixes the error
    /// messages (`"ExtrudedAreaSolid"`, `"ExtrudedAreaSolidTapered"`).
    ///
    /// Errors, in this order: a missing, unresolvable or non-`IfcDirection`
    /// `ExtrudedDirection`, a zero-length one, zero Z (`ValidExtrusionDirection`),
    /// a missing `Depth`, an unparseable `Position`. A zero-length direction
    /// or a zero Z is counted as a refusal of `entity`, like an unreadable
    /// direction or Position.
    pub(crate) fn decode(
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        name: &str,
    ) -> Result<Self> {
        let direction_attr = entity
            .attr(slot::IfcExtrudedAreaSolid::EXTRUDED_DIRECTION)
            .ok_or_else(|| Error::geometry(format!("{name} missing ExtrudedDirection")))?;
        let direction_id = direction_attr
            .as_entity_ref()
            .ok_or_else(|| Error::geometry(format!("{name} ExtrudedDirection is not a reference")))?;
        // The leaf rule: an `IfcDirection` of 2 or 3 finite ratios, anything
        // else refused and counted. A missing Z used to read as 1.0 here
        // (extruding `(1,0)` along `(1,0,1)`); the IFC rule
        // `ValidExtrusionDirection` needs a non-zero Z, so a 2D direction
        // (z = 0) is refused, not given an invented one (D25, D26).
        let ratios = decoder.direction3(direction_id)?;
        let direction = Vector3::from(ratios);
        // A WR refusal of readable input is still refused input: count it on
        // the solid, like the leaf refusals above it (D3, D29). A zero-length
        // direction breaks `ValidExtrusionDirection` too (its Z is zero).
        if direction.norm_squared() <= f64::EPSILON {
            let _counted = decoder.refuse_malformed(entity.id);
            return Err(Error::geometry(format!(
                "{name} has zero-length ExtrudedDirection"
            )));
        }
        if direction.z == 0.0 {
            let _counted = decoder.refuse_malformed(entity.id);
            return Err(Error::geometry(format!(
                "{name} ExtrudedDirection has no Z component (ValidExtrusionDirection)"
            )));
        }
        // Both tests above read the authored ratios: the zero-length test is
        // an overflow-safe `f64::EPSILON` threshold, and only the `z == 0`
        // test is exact. Ratios whose squared length overflows would
        // normalise to a zero axis downstream and extrude along +Z, so they
        // are rescaled; finite lengths are kept bit for bit.
        let direction = Vector3::from(crate::math::v3::unoverflowed(ratios));

        let depth = entity
            .real_at(slot::IfcExtrudedAreaSolid::DEPTH)
            .ok_or_else(|| Error::geometry(format!("{name} missing Depth")))?;

        let position = match decoder.resolve_optional(entity, slot::IfcSweptAreaSolid::POSITION.index())? {
            Some(pos) => Some(Axis2Placement::read_3d(&pos, decoder)?.matrix()),
            None => None,
        };

        Ok(Self { direction, depth, position })
    }
}
