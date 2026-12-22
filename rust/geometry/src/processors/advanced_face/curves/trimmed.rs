// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A B-spline under an `IfcTrimmedCurve`, sampled on its own.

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
    let closed = (parsed.at(lo) - parsed.at(hi)).norm() <= seam_gap(&parsed);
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

/// How far apart the two ends of a curve may be to be one seam.
fn seam_gap(parsed: &BSplineCurve) -> f64 {
    let first = parsed.control_points[0];
    let size = parsed
        .control_points
        .iter()
        .map(|p| (p - first).norm())
        .fold(0.0, f64::max);
    tol::ARC_COINCIDENT_REL * size
}

/// Basis cells one point search may evaluate. The search stops there with the
/// nearest place found so far, so its cost stays small at any degree and count
/// `parse_bspline_curve` admits. A cubic span takes about a thousand.
const MAX_SEARCH_CELLS: usize = 20_000_000;

/// Where the curve passes `p`, or comes closest to it: the first of equally near
/// places. Every knot span is searched on its own, however short, nearest first;
/// a span lies within the box of its control points, so most are left out unseen.
fn nearest_parameter(parsed: &BSplineCurve, p: &Point3<f64>) -> f64 {
    let (lo, hi) = parsed.domain();
    let degree = parsed.degree;
    let first = parsed.control_points[0];
    let size = parsed.control_points.iter().map(|c| (c - first).norm()).fold(0.0, f64::max);
    let same = (tol::ARC_COINCIDENT_REL * 1e-3 * size).powi(2);

    let mut spans: Vec<(f64, usize)> = (degree..parsed.knots.len() - degree - 1)
        .filter(|&k| parsed.knots[k + 1] - parsed.knots[k] > tol::BASIS_EPS)
        .map(|k| (box_distance_squared(controls(parsed, k), p), k))
        .collect();
    spans.sort_by(|a, b| a.0.total_cmp(&b.0));

    let samples = 2 * degree + 2;
    let per_span = (samples + 1 + 2 * REFINEMENTS) * (degree * (degree + 1) / 2 + 1);
    let mut best = (lo, f64::INFINITY);
    for (bound, k) in spans.into_iter().take((MAX_SEARCH_CELLS / per_span).max(1)) {
        if bound > best.1 + same {
            break;
        }
        let (t, distance) = nearest_in_span(parsed, k, p, samples);
        if distance < best.1 - same || (distance <= best.1 + same && t < best.0) {
            best = (t, distance);
        }
    }
    [lo, hi]
        .into_iter()
        .find(|end| (best.0 - end).abs() <= tol::ARC_COINCIDENT_REL * 1e-3 * (hi - lo))
        .unwrap_or(best.0)
}

/// Thirds a bracket is narrowed by, to about 1e-10 of its width.
const REFINEMENTS: usize = 56;

/// The nearest place to `p` within the knot span `k`, and its squared distance.
fn nearest_in_span(parsed: &BSplineCurve, k: usize, p: &Point3<f64>, samples: usize) -> (f64, f64) {
    let (from, to) = (parsed.knots[k], parsed.knots[k + 1]);
    let mut scratch = Vec::with_capacity(parsed.degree + 1);
    let mut off = |t: f64| (at_in_span(parsed, k, t, &mut scratch) - p).norm_squared();
    let grid = |i: usize| if i == samples { to } else { from + (to - from) * (i as f64 / samples as f64) };
    let mut best = (0, off(from));
    for i in 1..=samples {
        let distance = off(grid(i));
        if distance < best.1 {
            best = (i, distance);
        }
    }
    let (mut a, mut b) = (grid(best.0.saturating_sub(1)), grid((best.0 + 1).min(samples)));
    for _ in 0..REFINEMENTS {
        let third = (b - a) / 3.0;
        if off(a + third) <= off(b - third) {
            b -= third;
        } else {
            a += third;
        }
    }
    let t = 0.5 * (a + b);
    let distance = off(t);
    // A sample that is as good is exact: a trim point is often a knot.
    if distance < best.1 {
        (t, distance)
    } else {
        (grid(best.0), best.1)
    }
}

/// The control points that shape the knot span `k`.
fn controls(parsed: &BSplineCurve, k: usize) -> &[Point3<f64>] {
    let count = parsed.control_points.len();
    &parsed.control_points[(k - parsed.degree).min(count)..(k + 1).min(count)]
}

fn box_distance_squared(points: &[Point3<f64>], p: &Point3<f64>) -> f64 {
    (0..3)
        .map(|axis| {
            let (lo, hi) = points.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), c| {
                (lo.min(c[axis]), hi.max(c[axis]))
            });
            (lo - p[axis]).max(p[axis] - hi).max(0.0).powi(2)
        })
        .sum()
}

/// The curve at `t` in the knot span `k` by de Boor's algorithm, which reads only
/// the span's own control points where [`BSplineCurve::at`] builds the whole basis.
fn at_in_span(parsed: &BSplineCurve, k: usize, t: f64, scratch: &mut Vec<nalgebra::Vector4<f64>>) -> Point3<f64> {
    let (degree, knots) = (parsed.degree, &parsed.knots);
    scratch.clear();
    scratch.extend((k - degree..=k).map(|i| {
        let weight = parsed.weights.as_ref().and_then(|w| w.get(i)).copied().unwrap_or(1.0);
        parsed.control_points.get(i).map_or_else(nalgebra::Vector4::zeros, |c| {
            nalgebra::Vector4::new(c.x * weight, c.y * weight, c.z * weight, weight)
        })
    }));
    for r in 1..=degree {
        for j in (r..=degree).rev() {
            let (left, right) = (knots[j + k - degree], knots[j + 1 + k - r]);
            let blend = (t - left) / (right - left);
            scratch[j] = scratch[j - 1] * (1.0 - blend) + scratch[j] * blend;
        }
    }
    let sum = scratch[degree];
    let weight = if parsed.weights.is_some() && sum.w > 0.0 { sum.w } else { 1.0 };
    Point3::new(sum.x / weight, sum.y / weight, sum.z / weight)
}
