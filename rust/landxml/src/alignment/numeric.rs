// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Deterministic, mesh-free horizontal-alignment evaluation.

mod geometry;
mod render;
mod station;

use super::{LandXmlAlignment, LandXmlAlignmentSegment, LandXmlStationEquation};
use crate::LandXmlSourceId;
use geometry::{distance_between, evaluate_segment, segment_endpoints, validate_segment};
pub use render::LandXmlAlignmentRenderSpan;

pub(super) const EPSILON: f64 = 1e-9;
/// Maximum number of equal displayed-station matches returned to an
/// interactive caller. More is an explicit refusal, not an unbounded result.
pub const MAX_INTERACTIVE_STATION_PROBES: usize = 128;
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LandXmlNumericDiagnostic {
    pub source_id: LandXmlSourceId,
    pub code: &'static str,
    pub message: String,
}
impl std::fmt::Display for LandXmlNumericDiagnostic {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for LandXmlNumericDiagnostic {}
pub(super) type Result<T> = std::result::Result<T, LandXmlNumericDiagnostic>;

/// All station labels at a geometric boundary. Equations deliberately retain
/// both sides: a displayed label can be duplicated or a numeric gap can occur.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct LandXmlStationMapping {
    pub geometric_distance: f64,
    pub displayed_back: f64,
    pub displayed_ahead: f64,
    pub is_equation_boundary: bool,
}
/// A source-level pick/probe result, independent of renderer chunks and IFC.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct LandXmlAlignmentProbe {
    pub alignment_source_id: LandXmlSourceId,
    pub segment_source_id: LandXmlSourceId,
    pub geometric_distance: f64,
    pub station: LandXmlStationMapping,
    pub northing: f64,
    pub easting: f64,
    pub tangent_northing: f64,
    pub tangent_easting: f64,
}

fn validate_numeric_alignment(alignment: &LandXmlAlignment) -> Result<()> {
    valid_alignment_length(alignment)?;
    let end = finite_add(
        &alignment.source_id,
        alignment.sta_start,
        alignment.length,
        "alignment station range overflows",
    )?;
    if alignment.segments.is_empty() {
        return Err(diagnostic(
            &alignment.source_id,
            "LXMLA224",
            "alignment has no numeric geometry",
        ));
    }
    let mut total: f64 = 0.0;
    let mut previous_end = None;
    for segment in &alignment.segments {
        let length = validate_segment(segment)?;
        let (start, finish) = segment_endpoints(segment)?;
        if let Some(previous) = previous_end {
            if distance_between(previous, start)
                > crate::numeric::declared_length_tolerance(total.max(length))
            {
                return Err(diagnostic(
                    &segment.source_id,
                    "LXMLA225",
                    "ordered alignment segments are discontinuous",
                ));
            }
        }
        total = finite_add(
            &alignment.source_id,
            total,
            length,
            "alignment segment lengths overflow",
        )?;
        previous_end = Some(finish);
    }
    if (alignment.length - total).abs()
        > crate::numeric::declared_length_tolerance(alignment.length.max(total))
    {
        return Err(diagnostic(
            &alignment.source_id,
            "LXMLA226",
            "alignment length is inconsistent with ordered segment spans",
        ));
    }
    validate_station_equations(alignment, end)
}
fn valid_alignment_length(alignment: &LandXmlAlignment) -> Result<()> {
    if !alignment.length.is_finite() || alignment.length <= EPSILON {
        return Err(diagnostic(
            &alignment.source_id,
            "LXMLA200",
            "alignment length must be positive and finite",
        ));
    }
    if !alignment.sta_start.is_finite() {
        return Err(diagnostic(
            &alignment.source_id,
            "LXMLA200",
            "alignment start station must be finite",
        ));
    }
    Ok(())
}
fn station_mapping(
    source_id: &LandXmlSourceId,
    sta_start: f64,
    internal: f64,
    equations: &[LandXmlStationEquation],
) -> Result<LandXmlStationMapping> {
    let mut previous_internal = sta_start;
    let mut displayed = sta_start;
    let mut direction = 1.0;
    for (index, equation) in equations.iter().enumerate() {
        if !equation.sta_internal.is_finite() || out_of_order(index, equation, previous_internal) {
            return Err(diagnostic(
                source_id,
                "LXMLA207",
                "station equations must be strictly increasing",
            ));
        }
        // Absolute 1e-9 is below one ULP for stations >= ~1e7, so the
        // boundary test must scale with the station magnitude. One signed
        // delta: two separately rounded comparisons could both fail and put
        // a point just before the boundary on the ahead axis.
        let tolerance = station_tolerance(internal, equation.sta_internal);
        let delta = internal - equation.sta_internal;
        if delta < -tolerance {
            let value = displayed + direction * (internal - previous_internal);
            return Ok(LandXmlStationMapping {
                geometric_distance: internal - sta_start,
                displayed_back: value,
                displayed_ahead: value,
                is_equation_boundary: false,
            });
        }
        if delta <= tolerance {
            return Ok(LandXmlStationMapping {
                geometric_distance: internal - sta_start,
                displayed_back: equation
                    .sta_back
                    .unwrap_or(displayed + direction * (internal - previous_internal)),
                displayed_ahead: equation.sta_ahead,
                is_equation_boundary: true,
            });
        }
        previous_internal = equation.sta_internal;
        displayed = equation.sta_ahead;
        direction = equation_direction(equation);
    }
    let value = displayed + direction * (internal - previous_internal);
    Ok(LandXmlStationMapping {
        geometric_distance: internal - sta_start,
        displayed_back: value,
        displayed_ahead: value,
        is_equation_boundary: false,
    })
}
fn validate_station_equations(alignment: &LandXmlAlignment, end: f64) -> Result<()> {
    let mut previous = alignment.sta_start;
    let mut displayed = alignment.sta_start;
    let mut direction = 1.0;
    for (index, equation) in alignment.station_equations.iter().enumerate() {
        if !equation.sta_internal.is_finite()
            || !equation.sta_ahead.is_finite()
            || equation.sta_back.is_some_and(|value| !value.is_finite())
            || equation.sta_internal - end > station_tolerance(end, equation.sta_internal)
            || out_of_order(index, equation, previous)
        {
            return Err(diagnostic(
                &alignment.source_id,
                "LXMLA207",
                "station equations must lie on the alignment and be strictly ordered",
            ));
        }
        // A later reset can hide overflow of the preceding display axis,
        // even when this equation has no explicit back label.
        finite_add(
            &alignment.source_id,
            displayed,
            direction * (equation.sta_internal - previous),
            "station equation derived station overflows",
        )?;
        // Forward `displayed + dir*(internal-previous)` and inverse
        // `previous + (back-displayed)/dir` round differently, so a staBack
        // at the tolerance edge can pass a forward check and still miss the
        // lookup. Validate with the lookup's own candidate and slack.
        if equation.sta_back.is_some_and(|back| {
            !sta_back_matches_inverse_lookup(
                previous,
                displayed,
                direction,
                back,
                equation.sta_internal,
            )
        }) {
            return Err(diagnostic(
                &equation.source_id,
                "LXMLA227",
                "StaEquation staBack is inconsistent with the preceding station axis",
            ));
        }
        previous = equation.sta_internal;
        displayed = equation.sta_ahead;
        direction = equation_direction(equation);
    }
    let _ = finite_add(
        &alignment.source_id,
        displayed,
        direction * (end - previous),
        "station equation derived station overflows",
    )?;
    Ok(())
}
fn finite_add(
    source_id: &LandXmlSourceId,
    left: f64,
    right: f64,
    message: &'static str,
) -> Result<f64> {
    let value = left + right;
    if value.is_finite() {
        Ok(value)
    } else {
        Err(diagnostic(source_id, "LXMLA228", message))
    }
}
/// Shared by validation and mapping so both agree on what "strictly
/// increasing" means at every station magnitude.
fn out_of_order(index: usize, equation: &LandXmlStationEquation, previous: f64) -> bool {
    let tolerance = station_tolerance(previous, equation.sta_internal);
    let gap = equation.sta_internal - previous;
    if index == 0 {
        gap < -tolerance
    } else {
        // Each boundary owns a +/- tolerance window; overlapping windows
        // would put one internal station on both equations.
        gap <= 2.0 * tolerance
    }
}
fn station_tolerance(left: f64, right: f64) -> f64 {
    left.abs().max(right.abs()).mul_add(1e-12, EPSILON)
}
/// Internal station the inverse lookup computes for a displayed label.
fn inverse_internal_station(lower: f64, display_start: f64, direction: f64, station: f64) -> f64 {
    lower + (station - display_start) / direction
}
/// Acceptance slack the inverse lookup grants at one span endpoint.
fn inverse_endpoint_slack(station: f64, display_start: f64, candidate: f64, endpoint: f64) -> f64 {
    station_tolerance(station, display_start).max(station_tolerance(candidate, endpoint))
}
/// An authored staBack is consistent only when the inverse lookup lands on
/// this equation, using the lookup's own arithmetic.
fn sta_back_matches_inverse_lookup(
    previous: f64,
    displayed: f64,
    direction: f64,
    back: f64,
    sta_internal: f64,
) -> bool {
    let candidate = inverse_internal_station(previous, displayed, direction, back);
    candidate.is_finite()
        && (candidate - sta_internal).abs()
            <= inverse_endpoint_slack(back, displayed, candidate, sta_internal)
}
fn equation_direction(equation: &LandXmlStationEquation) -> f64 {
    if equation.sta_increment.as_deref() == Some("decreasing") {
        -1.0
    } else {
        1.0
    }
}
pub(super) fn diagnostic(
    source_id: &LandXmlSourceId,
    code: &'static str,
    message: impl Into<String>,
) -> LandXmlNumericDiagnostic {
    LandXmlNumericDiagnostic {
        source_id: source_id.clone(),
        code,
        message: message.into(),
    }
}
