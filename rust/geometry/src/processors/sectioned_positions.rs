// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cross-section positions of `IfcSectionedSolidHorizontal`: IFC4x1
//! `IfcDistanceExpression` and IFC4x3 `IfcAxis2PlacementLinear` →
//! `IfcPointByDistanceExpression`, normalised to one structured position.
//! A private child of `sectioned.rs` (same pattern as `surface.rs` →
//! `curve_walk.rs`), split out so the processor stays within its
//! module-size budget.

#[path = "sectioned_positions/station.rs"]
mod station;

use crate::math::{tol, v3};
use ifc_lite_core::slot::{IfcAxis2PlacementLinear, IfcDistanceExpression, IfcPointByDistanceExpression};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcType};
use nalgebra::Vector3;

use crate::{alignment_arc_length::ArcLengthMap, curve_source::admit_f32_range, Error, Result};

/// Structured IFC4x1 `IfcDistanceExpression`. We carry every attribute
/// because the offsets matter even when they're zero — they're the
/// reason girders / railings authored with only two endpoint stations
/// don't collapse onto the directrix.
#[derive(Debug, Clone, Copy)]
pub(super) struct PositionAlongDirectrix {
    /// Cumulative distance along the horizontal alignment. The unit is
    /// the file's length unit (the router applies the metre conversion
    /// downstream of the processor).
    pub(super) distance_along: f64,
    /// Lateral offset perpendicular to the directrix tangent in the
    /// horizontal plane. Positive = right of travel (IFC4x1
    /// convention).
    pub(super) offset_lateral: f64,
    /// Vertical offset along the world +Z axis.
    pub(super) offset_vertical: f64,
    /// Offset along the 3D directrix tangent. Always rare but
    /// implemented for completeness.
    pub(super) offset_longitudinal: f64,
    /// When `true` (default), `distance_along` is measured along the
    /// horizontal projection of the directrix. When `false` it's
    /// measured along the 3D curve including slope.
    pub(super) along_horizontal: bool,
    pub(super) axis: Option<Vector3<f64>>,
    pub(super) ref_direction: Option<Vector3<f64>>,
    pub(super) linear: bool,
}

impl PositionAlongDirectrix {
    /// Accepts both schema generations of `CrossSectionPositions`:
    ///
    /// - IFC4x1 `IfcDistanceExpression` (read by [`Self::parse_distance_expression`]).
    /// - IFC4x3 `IfcAxis2PlacementLinear` whose `Location` is an
    ///   `IfcPointByDistanceExpression(DistanceAlong, OffsetLateral,
    ///   OffsetVertical, OffsetLongitudinal, BasisCurve)`. Its
    ///   `Axis` and `RefDirection` are retained for the section frame.
    ///   IFC4x3 `OffsetLateral` is positive to the left, so it is negated
    ///   for this processor's right-positive convention. `DistanceAlong`
    ///   is the `BasisCurve` parameter: horizontal station on an
    ///   `IfcGradientCurve`, cumulative 3D length on a polyline (converted
    ///   to horizontal station through one shared arc-length map).
    pub(super) fn parse(
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        directrix: &DecodedEntity,
    ) -> Result<Self> {
        if entity.ifc_type != IfcType::IfcAxis2PlacementLinear {
            return Self::parse_distance_expression(entity, decoder);
        }
        let location_id = entity
            .ref_at(IfcAxis2PlacementLinear::LOCATION)
            .ok_or_else(|| {
                Error::geometry("IfcAxis2PlacementLinear missing Location".to_string())
            })?;
        let location = decoder.decode_by_id(location_id)?;
        if location.ifc_type != IfcType::IfcPointByDistanceExpression {
            return Err(Error::geometry(format!(
                "IfcAxis2PlacementLinear.Location must be IfcPointByDistanceExpression, got {:?}",
                location.ifc_type
            )));
        }
        let distance = location.attr(IfcPointByDistanceExpression::DISTANCE_ALONG);
        let distance_along = distance.and_then(|v| v.as_float()).ok_or_else(|| {
            Error::geometry("IfcPointByDistanceExpression.DistanceAlong is required".to_string())
        })?;
        let basis = decoder.decode_by_id(
            location
                .ref_at(IfcPointByDistanceExpression::BASIS_CURVE)
                .ok_or_else(|| {
                    Error::geometry(
                        "IfcPointByDistanceExpression.BasisCurve is required".to_string(),
                    )
                })?,
        )?;
        if basis.id != directrix.id {
            return Err(Error::geometry(
                "CrossSectionPosition BasisCurve differs from Directrix".to_string(),
            ));
        }
        let distance_along =
            if distance.is_some_and(|v| v.typed_value("IFCPARAMETERVALUE").is_some()) {
                station::parameter_distance(distance_along, &basis, decoder)?
            } else {
                distance_along
            };
        let axis = read_direction(entity, IfcAxis2PlacementLinear::AXIS.index(), decoder)?;
        let ref_direction = read_direction(
            entity,
            IfcAxis2PlacementLinear::REF_DIRECTION.index(),
            decoder,
        )?;
        Self {
            distance_along,
            offset_lateral: -location
                .real_at(IfcPointByDistanceExpression::OFFSET_LATERAL)
                .unwrap_or(0.0),
            offset_vertical: location
                .real_at(IfcPointByDistanceExpression::OFFSET_VERTICAL)
                .unwrap_or(0.0),
            offset_longitudinal: location
                .real_at(IfcPointByDistanceExpression::OFFSET_LONGITUDINAL)
                .unwrap_or(0.0),
            // IfcGradientCurve is parameterised by its horizontal BaseCurve
            // ("the value of the parameter equals the parameter value of
            // BaseCurve"), so its DistanceAlong is already a horizontal station.
            along_horizontal: basis.ifc_type == IfcType::IfcGradientCurve,
            axis,
            ref_direction,
            linear: true,
        }
        .admit(location.id, decoder)
    }

    /// Refuse and count the position when a station or offset is beyond the
    /// f32 range of a mesh (`1.E39`); `record` is the record that holds it.
    fn admit(self, record: u32, decoder: &EntityDecoder) -> Result<Self> {
        let Self {
            distance_along,
            offset_lateral,
            offset_vertical,
            offset_longitudinal,
            ..
        } = self;
        admit_f32_range([
            distance_along,
            offset_lateral,
            offset_vertical,
            offset_longitudinal,
        ])
        .map_err(|_| decoder.refuse_record(record))?;
        Ok(self)
    }

    fn parse_distance_expression(entity: &DecodedEntity, decoder: &EntityDecoder) -> Result<Self> {
        // `parse` sends every record that is not an `IfcAxis2PlacementLinear`
        // here without checking for `IfcDistanceExpression`. A record of
        // another type with this field shape is still read (tolerated), so
        // these reads use `.index()` to skip the debug owner assertion.
        let distance_along = entity
            .real_at(IfcDistanceExpression::DISTANCE_ALONG.index())
            .ok_or_else(|| {
                Error::geometry("IfcDistanceExpression.DistanceAlong is required".to_string())
            })?;
        let offset_lateral = entity
            .real_at(IfcDistanceExpression::OFFSET_LATERAL.index())
            .unwrap_or(0.0);
        let offset_vertical = entity
            .real_at(IfcDistanceExpression::OFFSET_VERTICAL.index())
            .unwrap_or(0.0);
        let offset_longitudinal = entity
            .real_at(IfcDistanceExpression::OFFSET_LONGITUDINAL.index())
            .unwrap_or(0.0);
        // AlongHorizontal defaults to TRUE per IFC4x1 if omitted.
        let along_horizontal = entity
            .logical_at(IfcDistanceExpression::ALONG_HORIZONTAL.index())
            .unwrap_or(true);
        Self {
            distance_along,
            offset_lateral,
            offset_vertical,
            offset_longitudinal,
            along_horizontal,
            axis: None,
            ref_direction: None,
            linear: false,
        }
        .admit(entity.id, decoder)
    }

    /// Convert `distance_along` to a horizontal-projection station so
    /// `AlignmentCurve::evaluate` (which is parameterised on horizontal
    /// station) sees a consistent input. When the IFC author specified
    /// the distance as 3D arc length, invert its cumulative mapping.
    pub(super) fn horizontal_station(&self, map: Option<&ArcLengthMap>) -> f64 {
        if self.along_horizontal {
            return self.distance_along;
        }
        let Some(map) = map else {
            return self.distance_along;
        };
        map.horizontal_station(self.distance_along)
    }
}

/// Axis or RefDirection of an `IfcAxis2PlacementLinear` under the leaf rule:
/// an `IfcDirection` of 2 or 3 finite ratios, anything else (another type, a
/// missing or non-numeric ratio, a non-reference value) refused and counted
/// (D3, drift 3.2, PROC-AL-10). Each missing ratio used to read as 0 and the
/// record type was never checked. A zero-length direction is still an error.
fn read_direction(entity: &DecodedEntity, index: usize, decoder: &mut EntityDecoder) -> Result<Option<Vector3<f64>>> {
    let Some(ratios) = decoder.direction3_at(entity, index)? else { return Ok(None) };
    // Rescaled first, so ratios whose squared length overflows normalise
    // instead of collapsing to a zero direction (finite lengths unchanged).
    Vector3::from(v3::unoverflowed(ratios)).try_normalize(tol::DIRECTION_MIN_LEN).map(Some).ok_or_else(|| {
        Error::geometry("IfcAxis2PlacementLinear direction has zero length".to_string())
    })
}

#[cfg(test)]
#[path = "sectioned_positions_tests.rs"]
mod tests;
