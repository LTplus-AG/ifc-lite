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

use super::plan_line::PlanLine;
use super::segments::{h_cum_start, h_length, v_length, v_start, HSeg, VSeg};
use super::{AlignmentCurve, AlignmentFrame};
use crate::curve_segment::budget;
use crate::math::tol;
use crate::{Error, Result};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};

pub(crate) use super::authored_length::{
    authored_sampled_lengths, ellipse_arc_length, ellipse_local_sample,
};
pub(crate) use super::station_map::AuthoredDomain;

/// Relative endpoint slack (`1e-9 * length`) at the upper end of a
/// bounded curve so IEEE-754 summation drift, `ArcLengthMap` quadrature
/// inversion, and 10-digit STEP decimal serialization of an authored endpoint
/// station are admitted without admitting genuinely out-of-range stations.
pub(crate) const ENDPOINT_REL_TOL: f64 = 1e-9;

/// Exact analytic lengths retained alongside a chord-tessellated
/// [`AlignmentCurve`] so curved endpoints stay admitted without opening a wide
/// tolerance on polylines, and every station keeps its own position (#15022).
#[derive(Debug, Default)]
pub(crate) struct AuthoredLengths {
    /// Horizontal (XY) domain when the base curve is planar horizontal.
    pub(crate) horizontal: Option<AuthoredDomain>,
    /// 3D domain of a sampled directrix (planar or non-planar).
    pub(crate) arc_3d: Option<AuthoredDomain>,
}

pub(crate) fn range_error() -> Error {
    Error::geometry("Distance must be within the geometric horizontal length")
}

/// Admit a station/distance against a bounded curve of length `domain_length`.
///
/// Stations before `0.0` or past `domain_length + tol` (or non-finite) are
/// refused with an error. Only that endpoint rounding is clamped. A curve
/// whose chords are shorter than its authored length converts the admitted
/// station with [`AuthoredDomain::chord_at`].
pub(crate) fn admit_station(station: f64, domain_length: f64) -> Result<f64> {
    if !station.is_finite() || !domain_length.is_finite() || domain_length < 0.0 {
        return Err(range_error());
    }
    if station < 0.0 || station > domain_length + ENDPOINT_REL_TOL * domain_length {
        return Err(range_error());
    }
    Ok(station.min(domain_length))
}

/// Bounded consumers need the authored domain as well as the sampled frame.
/// Keep the extrapolating AlignmentCurve independent of station admission.
pub(crate) struct StationCurve {
    pub(crate) curve: AlignmentCurve,
    pub(super) authored: AuthoredLengths,
    /// The plan read from its own segments (see [`Self::parse_on_plan`]).
    pub(super) plan: Option<PlanLine>,
}

impl From<AlignmentCurve> for StationCurve {
    fn from(curve: AlignmentCurve) -> Self {
        Self { curve, authored: AuthoredLengths::default(), plan: None }
    }
}

impl AlignmentCurve {
    /// Stations in `[0, end]` where heading or grade may change abruptly.
    /// `vertices` are the authored stations of a sampled chain, which replace
    /// the chord distances of its edges.
    pub(super) fn breaks_until(&self, end: f64, vertices: Option<&[f64]>) -> Vec<f64> {
        let mut breaks = vec![0.0, end];
        if let Some(vertices) = vertices {
            breaks.extend_from_slice(vertices);
        } else {
            for seg in &self.horizontal {
                breaks.push(h_cum_start(seg));
                breaks.push(h_cum_start(seg) + h_length(seg));
            }
            for seg in &self.vertical {
                breaks.push(v_start(seg));
                breaks.push(v_start(seg) + v_length(seg));
            }
        }
        if let Some(profile) = &self.gradient {
            breaks.extend(profile.station_breaks().map(|s| s - profile.first_station()));
        }
        breaks.retain(|s| s.is_finite() && *s >= 0.0 && *s <= end);
        breaks.sort_by(f64::total_cmp);
        // Close knots can bound a real edge with a different heading (#15022).
        breaks.dedup();
        breaks
    }
}

impl StationCurve {
    pub(crate) fn parse(
        directrix: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Option<Self>> {
        AlignmentCurve::parse_with_policy(directrix, decoder, false)
    }

    /// [`Self::parse`], with position and heading taken from the plan's own line,
    /// arc and clothoid segments where `directrix` is an `IfcGradientCurve` over
    /// such a plan. Linear placements and sectioned solids read it, so an object
    /// keeps its distance to the deck it stands on. Swept disks and the drawn
    /// axis walk the chords.
    pub(crate) fn parse_on_plan(directrix: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<Option<Self>> {
        let Some(mut curve) = Self::parse(directrix, decoder)? else {
            return Ok(None);
        };
        if directrix.ifc_type == IfcType::IfcGradientCurve {
            if let Some(base) = directrix.ref_at(slot::IfcGradientCurve::BASE_CURVE) {
                let base = decoder.decode_by_id(base)?;
                curve.plan = budget::repeat(|| PlanLine::from_base(&base, decoder))?;
            }
        }
        Ok(Some(curve))
    }

    /// Stations between which heading and grade change smoothly. `None` for a
    /// chain of straight edges: polylines and sampled curves.
    pub(crate) fn smooth_breaks(&self) -> Option<Vec<f64>> {
        if let Some(plan) = &self.plan {
            return Some(self.curve.breaks_until(plan.length(), Some(plan.ends())));
        }
        let curved = self.curve.gradient.is_some()
            || self.curve.horizontal.iter().any(|seg| !matches!(seg, HSeg::Line { .. }))
            || self.curve.vertical.iter().any(|seg| !matches!(seg, VSeg::Line { .. }));
        curved.then(|| self.station_breaks())
    }

    pub(crate) fn station_breaks(&self) -> Vec<f64> {
        let vertices = self.authored.horizontal.as_ref().and_then(AuthoredDomain::vertex_stations);
        self.curve.breaks_until(self.domain_length(), vertices)
    }

    /// Upper bound of the curve's valid horizontal station domain: the exact
    /// authored horizontal length for chord-tessellated planar curves when
    /// larger than `horizontal_length()`, otherwise `horizontal_length()`.
    pub(crate) fn domain_length(&self) -> f64 {
        self.authored
            .horizontal
            .as_ref()
            .map_or(0.0, |domain| domain.length)
            .max(self.curve.horizontal_length())
    }

    /// Authored 3D domain when a sampled directrix was chord-tessellated.
    pub(crate) fn spatial_domain(&self) -> Option<&AuthoredDomain> {
        self.authored.arc_3d.as_ref()
    }

    /// Evaluate the alignment frame after verifying `station` lies within the
    /// curve's bounded horizontal domain `[0, domain_length]`.
    pub(crate) fn evaluate_checked(&self, station: f64) -> Result<AlignmentFrame> {
        let end = self.domain_length();
        let admitted = admit_station(station, end)?;
        if let Some(plan) = &self.plan {
            return Ok(self.curve.frame_on(plan.at(admitted), admitted));
        }
        // XY is read along the chords, at the point that carries the authored
        // station. A gradient's elevation uses the base station itself.
        let chords = self.curve.horizontal_length();
        let xy = match &self.authored.horizontal {
            Some(domain) => domain.chord_at(admitted, chords),
            None => admitted.min(chords),
        };
        let height_at = if self.curve.gradient.is_some() { admitted } else { xy };
        Ok(self.curve.frame_at(xy, height_at))
    }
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
        // PLANEANGLEUNIT (IFC 4.3.2.0 §8.9.3.18, PROC-AL-15), with domain
        // 0 <= u <= 2*pi.
        IfcType::IfcCircle => {
            let radius = basis
                .real_at(slot::IfcCircle::RADIUS)
                .filter(|r| r.is_finite() && *r > 0.0)
                .ok_or_else(|| Error::geometry("IfcCircle missing positive Radius".to_string()))?;
            let mut radians = distance_along * decoder.plane_angle_to_radians();
            // An 8-digit DEGREE factor (e.g. 0.017453293) maps 360 deg ~1.7e-7
            // rad past TAU; snap overshoots within SURFACE_ANGLE_LIMIT_EPS so
            // the inclusive 0 <= u <= 2*pi bound holds without loosening
            // distance bounds elsewhere.
            if radians > std::f64::consts::TAU
                && radians <= std::f64::consts::TAU + tol::SURFACE_ANGLE_LIMIT_EPS
            {
                radians = std::f64::consts::TAU;
            }
            if !radians.is_finite() || !(0.0..=std::f64::consts::TAU).contains(&radians) {
                return Err(Error::geometry(
                    "IfcCircle IfcParameterValue must be within [0, 2*pi]".to_string(),
                ));
            }
            radians * radius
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
