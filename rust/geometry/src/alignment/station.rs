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

use super::segments::{h_cum_start, h_length, v_length, v_start};
use super::{AlignmentCurve, AlignmentFrame};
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
pub(super) const ENDPOINT_REL_TOL: f64 = 1e-9;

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
}

impl From<AlignmentCurve> for StationCurve {
    fn from(curve: AlignmentCurve) -> Self {
        Self { curve, authored: AuthoredLengths::default() }
    }
}

/// Only new plan transitions need join correction. A vertical polynomial
/// must not change the stations or frame of the horizontal base.
pub(crate) fn has_plan_transition(curve: &DecodedEntity, decoder: &mut EntityDecoder) -> bool {
    let base;
    let plan = if curve.ifc_type == IfcType::IfcGradientCurve {
        let Some(id) = curve.ref_at(slot::IfcGradientCurve::BASE_CURVE) else { return false };
        let Ok(horizontal) = decoder.decode_by_id(id) else { return false };
        base = horizontal;
        &base
    } else {
        curve
    };
    if plan.ifc_type != IfcType::IfcCompositeCurve {
        return false;
    }
    let Some(refs) = plan.attr(slot::IfcCompositeCurve::SEGMENTS).and_then(|a| a.as_list())
    else { return false };
    refs.iter().filter_map(|a| a.as_entity_ref()).any(|id| {
        let Ok(segment) = decoder.decode_by_id(id) else { return false };
        if segment.ifc_type != IfcType::IfcCurveSegment {
            return false;
        }
        let Some(id) = segment.ref_at(slot::IfcCurveSegment::PARENT_CURVE) else { return false };
        decoder.decode_by_id(id).is_ok_and(|parent| matches!(parent.ifc_type,
            IfcType::IfcSecondOrderPolynomialSpiral | IfcType::IfcThirdOrderPolynomialSpiral
            | IfcType::IfcSeventhOrderPolynomialSpiral | IfcType::IfcSineSpiral
            | IfcType::IfcCosineSpiral | IfcType::IfcPolynomialCurve))
    })
}

impl AlignmentCurve {
    /// Rounded placements can create a short, even backwards, chord at a
    /// join. Keep every point and grade, but take the next usable heading
    /// (previous at the tail). Dense arcs can have genuine sub-5 cm chords.
    pub(crate) fn section_frames(
        &self,
        stations: Vec<f64>,
        transition_scale: Option<f64>,
    ) -> impl Iterator<Item = (f64, AlignmentFrame)> + '_ {
        let length = move |i: usize| self.horizontal.get(i).map_or(0.0, h_length);
        let mut chords = self.horizontal_chords().enumerate().filter_map(move |(i, (a, len))| {
            let longer = length(i.wrapping_sub(1)).max(length(i + 1));
            (len * transition_scale? >= 0.05 || 2.0 * len >= longer).then_some((a, len))
        }).peekable();
        let mut chord = transition_scale.and_then(|_| chords.next());
        stations.into_iter().map(move |s| {
            let mut frame = self.evaluate(s);
            while chord.is_some_and(|(a, len)| s > a + len) && chords.peek().is_some() {
                chord = chords.next();
            }
            if let Some((a, len)) = chord.filter(|&(a, len)| s <= a || s > a + len) {
                frame.right = self.evaluate(a + len * 0.5).right;
                let norm = frame.tangent.x.hypot(frame.tangent.y);
                frame.tangent.x = -frame.right.y * norm;
                frame.tangent.y = frame.right.x * norm;
            }
            (s, frame)
        })
    }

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
