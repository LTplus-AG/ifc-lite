// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Shared bounded-curve station admission and `IfcCurveMeasureSelect`
//! (`IfcLengthMeasure` / `IfcParameterValue`) resolution for alignment and
//! linear-placement consumers (#15022).
//!
//! IFC 4.3.2.0 (ISO 16739-1:2024):
//! - `IfcBoundedCurve` (§8.9.3.10), `IfcCompositeCurve` (§8.9.3.20),
//!   `IfcGradientCurve` (§8.9.3.34), and `IfcPolyline` (§8.9.3.51) have finite
//!   domains `[0, L]` with identifiable start and end points. Neither
//!   `IfcPointByDistanceExpression` (§8.9.3.48) nor
//!   `IfcSectionedSolidHorizontal` (§8.8.3.35) defines clamping or
//!   extrapolation past `[0, L]`.
//! - `IfcCurveMeasureSelect` (§8.9.2.5) permits `IfcLengthMeasure` or
//!   `IfcParameterValue`: `IfcCircle` (§8.9.3.18) is parameterised by plane
//!   angle (`u * angle_scale * Radius`), `IfcLine` (§8.9.3.37) by
//!   `u * Dir.Magnitude`, and curves without a uniform parameter-to-length
//!   mapping (`IfcPolyline` §8.9.3.51, `IfcCurveSegment` §8.9.3.28 Informal
//!   Proposition 1) are refused rather than silently misread as lengths.

use super::{AlignmentCurve, AlignmentFrame};
use crate::{Error, Result};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};

/// Relative endpoint slack (`1e-9 * length.max(1.0)`) at the upper end of a
/// bounded curve so IEEE-754 summation drift, `ArcLengthMap` quadrature
/// inversion, and 10-digit STEP decimal serialization of an authored endpoint
/// station are admitted without admitting genuinely out-of-range stations.
const ENDPOINT_REL_TOL: f64 = 1e-9;

/// Admit a station/distance against a bounded curve whose authored domain has
/// length `domain_length` and whose internal evaluator spans `eval_length`.
///
/// Stations before `0.0` or past `max(domain_length, eval_length) + tol` (or
/// non-finite) are refused with an error. Admitted stations within `[0, upper + tol]`
/// are clamped to `eval_length` so chord-shortened tessellations of curved
/// alignments evaluate at their exact endpoint without extrapolating.
pub(crate) fn admit_station(station: f64, domain_length: f64, eval_length: f64) -> Result<f64> {
    if !station.is_finite()
        || !domain_length.is_finite()
        || domain_length < 0.0
        || !eval_length.is_finite()
        || eval_length < 0.0
    {
        return Err(Error::geometry(
            "Distance must be within the geometric horizontal length",
        ));
    }
    let upper = domain_length.max(eval_length);
    let tol = if upper > 0.0 {
        ENDPOINT_REL_TOL * upper.max(1.0)
    } else {
        0.0
    };
    if station < 0.0 || station > upper + tol {
        return Err(Error::geometry(
            "Distance must be within the geometric horizontal length",
        ));
    }
    Ok(station.clamp(0.0, eval_length))
}

impl AlignmentCurve {
    /// Upper bound of the curve's valid horizontal station domain: the exact
    /// authored segment-length sum for chord-tessellated `IfcCompositeCurve`s
    /// when larger than `horizontal_length()`, otherwise `horizontal_length()`.
    pub(crate) fn domain_length(&self) -> f64 {
        self.authored_length
            .unwrap_or(0.0)
            .max(self.horizontal_length())
    }

    /// Evaluate the alignment frame after verifying `station` lies within the
    /// curve's bounded horizontal domain `[0, domain_length]`.
    pub(crate) fn evaluate_checked(&self, station: f64) -> Result<AlignmentFrame> {
        let admitted = admit_station(station, self.domain_length(), self.horizontal_length())?;
        Ok(self.evaluate(admitted))
    }
}

/// Exact authored length of a length-measured `IfcCompositeCurve` whose
/// segments are all `IfcCurveSegment`s over planar alignment parents
/// (`IfcLine`, `IfcCircle`, `IfcClothoid`, plus zero-length closing markers).
///
/// Curved segments tessellated to chords are slightly shorter than their
/// authored `SegmentLength`; retaining the authored sum lets valid endpoint
/// stations pass domain checks without opening a wide tolerance.
pub(crate) fn authored_composite_length(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<Option<f64>> {
    if curve.ifc_type != IfcType::IfcCompositeCurve {
        return Ok(None);
    }
    let Some(segments) = curve.ref_list_at(slot::IfcCompositeCurve::SEGMENTS) else {
        return Ok(None);
    };
    if segments.is_empty() {
        return Ok(None);
    }
    let mut total = 0.0;
    for seg_id in segments {
        let seg = decoder.decode_by_id(seg_id)?;
        if seg.ifc_type != IfcType::IfcCurveSegment {
            return Ok(None);
        }
        let Some(len_attr) = seg.attr(slot::IfcCurveSegment::SEGMENT_LENGTH) else {
            return Ok(None);
        };
        if len_attr.typed_value("IFCPARAMETERVALUE").is_some() {
            return Ok(None);
        }
        let Some(len) = len_attr.as_float().filter(|v| v.is_finite()) else {
            return Ok(None);
        };
        if len.abs() > 0.0 {
            let Some(parent_id) = seg.ref_at(slot::IfcCurveSegment::PARENT_CURVE) else {
                return Ok(None);
            };
            let parent = decoder.decode_by_id(parent_id)?;
            if !matches!(
                parent.ifc_type,
                IfcType::IfcLine | IfcType::IfcCircle | IfcType::IfcClothoid
            ) {
                return Ok(None);
            }
            total += len.abs();
        }
    }
    Ok((total.is_finite() && total > 0.0).then_some(total))
}

/// Resolve `IfcPointByDistanceExpression.DistanceAlong` (`IfcCurveMeasureSelect`)
/// into a finite distance in the file's length unit, shared between
/// `IfcLinearPlacement` and `IfcSectionedSolidHorizontal`.
pub(crate) fn resolve_distance_along(
    attr: Option<&AttributeValue>,
    basis: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<f64> {
    let value = attr.ok_or_else(|| {
        Error::geometry("IfcPointByDistanceExpression.DistanceAlong is required".to_string())
    })?;
    let raw = value
        .as_float()
        .filter(|v| v.is_finite())
        .ok_or_else(|| {
            Error::geometry("IfcPointByDistanceExpression.DistanceAlong is required".to_string())
        })?;
    match value.as_typed() {
        Some((name, _)) if name.eq_ignore_ascii_case("IFCPARAMETERVALUE") => {
            parameter_distance(raw, basis, decoder)
        }
        Some((name, _))
            if name.eq_ignore_ascii_case("IFCLENGTHMEASURE")
                || name.eq_ignore_ascii_case("IFCNONNEGATIVELENGTHMEASURE") =>
        {
            Ok(raw)
        }
        Some((name, _)) => Err(Error::geometry(format!(
            "Unsupported IfcPointByDistanceExpression.DistanceAlong measure {name}"
        ))),
        None => Ok(raw),
    }
}

fn parameter_distance(
    distance_along: f64,
    basis: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<f64> {
    let converted = match basis.ifc_type {
        // The parameter of a circle is a plane angle in the file's
        // PLANEANGLEUNIT (IFC 4.3.2.0 §8.9.3.18, PROC-AL-15).
        IfcType::IfcCircle => {
            let radius = basis
                .real_at(slot::IfcCircle::RADIUS)
                .filter(|r| r.is_finite() && *r > 0.0)
                .ok_or_else(|| Error::geometry("IfcCircle missing positive Radius".to_string()))?;
            distance_along * decoder.plane_angle_to_radians() * radius
        }
        // The parameter of a line is scaled by Dir.Magnitude (IFC 4.3.2.0 §8.9.3.37).
        IfcType::IfcLine => {
            let vector = decoder.decode_by_id(
                basis
                    .ref_at(slot::IfcLine::DIR)
                    .ok_or_else(|| Error::geometry("IfcLine missing Dir".to_string()))?,
            )?;
            // `Dir`'s target type is not checked, so `.index()` keeps it tolerated.
            let magnitude = vector
                .real_at(slot::IfcVector::MAGNITUDE.index())
                .filter(|m| m.is_finite() && *m > 0.0)
                .ok_or_else(|| {
                    Error::geometry("IfcVector missing positive Magnitude".to_string())
                })?;
            distance_along * magnitude
        }
        _ => {
            return Err(Error::geometry(format!(
                "IfcParameterValue station on {:?} is unsupported",
                basis.ifc_type
            )))
        }
    };
    if !converted.is_finite() {
        return Err(Error::geometry(
            "IfcParameterValue station overflowed to a non-finite distance".to_string(),
        ));
    }
    Ok(converted)
}
