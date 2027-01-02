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
use crate::scalar::magnitude_squared3;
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
    /// a missing `Depth`, a non-positive or non-finite `Depth`, an unparseable
    /// `Position`. A zero-length direction, a zero Z or a non-positive Depth
    /// is counted as a refusal of `entity`, like an unreadable direction or
    /// Position.
    pub(crate) fn decode(
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        name: &str,
    ) -> Result<Self> {
        let direction_attr = entity
            .attr(slot::IfcExtrudedAreaSolid::EXTRUDED_DIRECTION)
            .ok_or_else(|| Error::geometry_fmt(format_args!("{name} missing ExtrudedDirection")))?;
        let direction_id = direction_attr
            .as_entity_ref()
            .ok_or_else(|| Error::geometry_fmt(format_args!("{name} ExtrudedDirection is not a reference")))?;
        // The leaf rule: an `IfcDirection` of 2 or 3 finite ratios, anything
        // else refused and counted. A missing Z used to read as 1.0 here
        // (extruding `(1,0)` along `(1,0,1)`); the IFC rule
        // `ValidExtrusionDirection` needs a non-zero Z, so a 2D direction
        // (z = 0) is refused, not given an invented one (D25, D26).
        let ratios = decoder.direction3(direction_id)?;
        // Ratios whose squared length overflows would normalise to a zero
        // axis downstream and extrude along +Z, so they are rescaled FIRST;
        // finite lengths are kept bit for bit. Both WR tests below read the
        // direction every consumer normalises, not the authored ratios: a
        // tiny Z beside a huge X (`(1e308, 0, 1e-20)`) is non-zero as
        // authored but zero once rescaled, and would shear the solid flat.
        let direction = Vector3::from(crate::math::v3::unoverflowed(ratios));
        // A WR refusal of readable input is still refused input: count it on
        // the solid, like the leaf refusals above it (D3, D29). A zero-length
        // direction breaks `ValidExtrusionDirection` too (its Z is zero).
        // "Zero length" is exactly what cannot be normalised: a squared
        // length of zero (all ratios zero, or so small it underflows). A
        // short but normalisable direction (`(0, 0, 1e-8)`) is admitted, as
        // `analytic::extrusion` admits it.
        let norm_squared = magnitude_squared3(&direction);
        if norm_squared == 0.0 {
            let _counted = decoder.refuse_malformed(entity.id);
            return Err(Error::geometry_fmt(format_args!(
                "{name} has zero-length ExtrudedDirection"
            )));
        }
        // The unit Z the extrusion transform divides out, the same way.
        if direction.z / norm_squared.sqrt() == 0.0 {
            let _counted = decoder.refuse_malformed(entity.id);
            return Err(Error::geometry_fmt(format_args!(
                "{name} ExtrudedDirection has no Z component (ValidExtrusionDirection)"
            )));
        }

        let depth = entity
            .real_at(slot::IfcExtrudedAreaSolid::DEPTH)
            .ok_or_else(|| Error::geometry_fmt(format_args!("{name} missing Depth")))?;
        // `Depth` is an `IfcPositiveLengthMeasure`. A zero, negative or
        // non-finite one has no solid: the mesher refuses it, so the 2D
        // extractor and the topology bounds must not admit it either.
        if !depth.is_finite() || depth <= 0.0 {
            let _counted = decoder.refuse_malformed(entity.id);
            return Err(Error::geometry_fmt(format_args!(
                "{name} Depth must be a positive length"
            )));
        }

        let position = match decoder.resolve_optional(entity, slot::IfcSweptAreaSolid::POSITION.index())? {
            Some(pos) => Some(Axis2Placement::read_3d(&pos, decoder)?.matrix()),
            None => None,
        };

        Ok(Self { direction, depth, position })
    }
}
