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
    let on_curve = |bound| match bound {
        TrimBound::Point(p) => (nearest_parameter(&parsed, &p.into()), p.into()),
        TrimBound::Parameter(t) => {
            let t = t.max(lo).min(hi);
            (t, parsed.at(t))
        }
    };
    let ((from, start), (to, end)) = (on_curve(first), on_curve(second));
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

/// Where the curve passes `p`, or comes closest to it: the first of equally near
/// places. A search cut short reports the curve as capped.
fn nearest_parameter(parsed: &BSplineCurve, p: &Point3<f64>) -> f64 {
    let (lo, _) = parsed.domain();
    let (degree, knots) = (parsed.degree, &parsed.knots);
    let count = knots.len() - degree - 1;
    // A difference could be too large for a number: a quarter of it never is. Beside
    // such coordinates the very smallest numbers (below 1e-307) are rounded.
    let huge = parsed.control_points.iter().chain([p]).flat_map(|c| c.iter()).any(|c| c.abs() > f64::MAX / 4.0);
    let scale = if huge { 0.25 } else { 1.0 };
    let points: Vec<_> = (0..count)
        .map(|i| {
            // Knots without a point of their own add nothing to the sum, as in
            // `evaluate_bspline_curve`: the origin, or no weight at all.
            let weight = parsed.weights.as_ref().map_or(1.0, |w| w.get(i).copied().unwrap_or(0.0));
            let own = parsed.control_points.get(i).copied().unwrap_or_else(Point3::origin);
            ((own * scale - p * scale).into(), weight)
        })
        .collect();
    // Shorter spans are empty to `evaluate_bspline_curve` too.
    let spans: Vec<_> = (degree..count).filter(|&k| knots[k + 1] - knots[k] >= tol::BASIS_EPS).collect();
    let Some((t, capped)) = nearest_place(degree, &points, knots, &spans, MAX_WORK) else {
        return lo;
    };
    if capped {
        note_curve_capped();
    }
    // The search includes the endpoints. Snapping again by parameter distance
    // alone can cross several short spans and move far in space (#14574).
    t
}

#[cfg(test)]
#[path = "trimmed_tests.rs"]
mod tests;
