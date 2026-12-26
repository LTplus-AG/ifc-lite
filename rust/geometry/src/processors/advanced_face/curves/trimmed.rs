// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A B-spline under an `IfcTrimmedCurve`, sampled on its own.

use super::super::bspline_budget::note_curve_capped;
use super::nearest::{nearest_place, MAX_WORK};
use super::{parse_bspline_curve, sample_between, BSplineCurve, Refused};
use crate::curve_source::TrimBound;
use crate::math::tol;
use crate::{Point3, TessellationQuality};
use ifc_lite_core::{DecodedEntity, EntityDecoder};

/// The trimmed curve from `Trim1` to `Trim2`, both included. A parameter is
/// evaluated on the curve, held to its domain; a point keeps its coordinates,
/// and the curve is followed from where it passes that point. A parameter the
/// file gives beside a selected point is not used: the two may disagree, and
/// the curve would run past its own end and back (#14574). An unusable basis
/// leaves the chord between two authored points, and nothing where only its
/// parameters could have placed the ends.
pub(in super::super) fn sample_bspline_trimmed(
    curve: &DecodedEntity,
    (first, second): (TrimBound, TrimBound),
    sense: bool,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
) -> Result<Vec<Point3<f64>>, Refused> {
    let Some(parsed) = parse_bspline_curve(curve, decoder)? else {
        return Ok(match (first, second) {
            (TrimBound::Point(first), TrimBound::Point(second)) => {
                vec![first.into(), second.into()]
            }
            _ => Vec::new(),
        });
    };
    let (lo, hi) = parsed.domain();
    let on_curve = |bound| -> Result<_, Refused> {
        Ok(match bound {
            TrimBound::Point(p) => (nearest_parameter(&parsed, &p.into())?, p.into()),
            TrimBound::Parameter(t) => {
                let t = t.max(lo).min(hi);
                (t, parsed.at(t))
            }
        })
    };
    let ((from, start), (to, end)) = (on_curve(first)?, on_curve(second)?);
    let closed = (parsed.at(lo) - parsed.at(hi)).norm() <= tol::ARC_COINCIDENT_REL * extent(&parsed);
    if !closed && (from - to).abs() <= tol::TRIM_SPAN_MIN {
        return Ok(vec![start, end]); // Nothing lies between them.
    }
    // On a closed curve the sense decides the way round, over the seam if need be.
    let over_seam = closed && if sense { from >= to } else { from <= to };
    let (before, after) = if sense { (hi, lo) } else { (lo, hi) };
    let empty = |(a, b): (f64, f64)| (a - b).abs() <= tol::TRIM_SPAN_MIN;
    let spans = if !over_seam {
        [(from, to), (to, to)]
    } else if empty((from, before)) && empty((after, to)) {
        [(after, before), (to, to)] // From the seam to itself: the whole curve.
    } else {
        [(from, before), (after, to)]
    };
    let tolerance = quality.chord_tolerance(decoder.length_unit_scale());
    let mut points = Vec::new();
    for (a, b) in spans {
        if !empty((a, b)) {
            let from = if points.is_empty() { start } else { parsed.at(a) };
            points.extend(sample_between(&parsed, &from, a <= b, Some((a, b)), quality, tolerance));
        }
    }
    points.push(end);
    Ok(points)
}

/// The size of the control polygon, seen from its first point.
fn extent(parsed: &BSplineCurve) -> f64 {
    let first = parsed.control_points[0];
    parsed.control_points.iter().map(|p| (p - first).norm()).fold(0.0, f64::max)
}

/// A capped or numerically unresolved search cannot locate a trim. Propagate
/// refusal through the same path as an unreadable control point (#14574).
fn nearest_parameter(parsed: &BSplineCurve, p: &Point3<f64>) -> Result<f64, Refused> {
    let (degree, knots) = (parsed.degree, &parsed.knots);
    let count = knots.len() - degree - 1;
    // Make room for subtraction and the norm. Refuse if this would round
    // away even part of a subnormal input beside a huge one.
    let coordinates = || parsed.control_points.iter().chain([p]).flat_map(|c| c.iter());
    let scale = if coordinates().any(|c| c.abs() > f64::MAX / 8.0) {
        0.125
    } else {
        1.0
    };
    if coordinates().any(|&c| (c * scale) / scale != c) {
        return Err(Refused);
    }
    let points: Vec<_> = (0..count)
        .map(|i| {
            // The non-rational evaluator treats spare knots as origin controls.
            let weight = parsed.weights.as_ref().map_or(1.0, |w| w.get(i).copied().unwrap_or(0.0));
            let own = parsed.control_points.get(i).copied().unwrap_or_else(Point3::origin);
            ((own * scale - p * scale).into(), weight)
        })
        .collect();
    // A positive span below BASIS_EPS is invisible to the shared sampler.
    let spans: Vec<_> = (degree..count)
        .filter(|&k| knots[k + 1] - knots[k] >= tol::BASIS_EPS)
        .collect();
    let (t, capped) = nearest_place(degree, &points, knots, &spans, MAX_WORK).ok_or(Refused)?;
    if capped {
        note_curve_capped();
        return Err(Refused);
    }
    Ok(t)
}

#[cfg(test)]
#[path = "trimmed_tests.rs"]
mod tests;
