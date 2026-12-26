// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A B-spline under an `IfcTrimmedCurve`, sampled on its own.

use super::super::bspline_span::SpanSurface;
use super::{parse_bspline_curve, sample_between, BSplineCurve, Refused};
use crate::curve_source::TrimBound;
use crate::math::{aabb::Aabb3, tol};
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

/// Work units ([`SpanSurface::evaluation_work`]) one point search may take. It
/// stops there with the nearest place found so far, so its cost stays small at any
/// degree and count `parse_bspline_curve` admits. A cubic span takes about 2,500,
/// so every cubic curve is searched whole.
const MAX_SEARCH_WORK: u64 = 40_000_000;

/// Where the curve passes `p`, or comes closest to it: the first of equally near
/// places. Every knot span is searched on its own, however short, the nearest one
/// first; a span lies within the box of its control points, so most are left out
/// unseen.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn nearest_parameter(parsed: &BSplineCurve, p: &Point3<f64>) -> f64 {
    let (lo, _) = parsed.domain();
    let (degree, knots) = (parsed.degree, &parsed.knots);
    let count = knots.len() - degree - 1;
    let near = tol::ARC_COINCIDENT_REL * 1e-3;
    let same = (near * extent(parsed)).powi(2);
    // A curve is a surface of one row, evaluated without its whole basis.
    let curve = SpanSurface {
        degrees: (0, degree),
        control_points: std::slice::from_ref(&parsed.control_points),
        columns: count,
        knots: (&[0.0, 1.0], knots),
        weights: parsed.weights.as_ref().map(std::slice::from_ref),
    };

    let spans = || (degree..count).filter(|&k| knots[k + 1] - knots[k] > tol::BASIS_EPS);
    let bound = |k: usize| box_distance_squared(controls(parsed, k), p);
    let Some((nearest, _)) = spans()
        .map(|k| (k, bound(k)))
        .min_by(|a, b| a.1.total_cmp(&b.1))
    else {
        return lo;
    };
    let samples = 2 * degree + 2;
    let per_span = (samples + 2 + 2 * REFINEMENTS) as u64 * curve.evaluation_work();
    let mut left = (MAX_SEARCH_WORK / per_span).max(1);
    let mut best = (lo, f64::INFINITY);
    // Seed the distance bound first, charging each searched span just once.
    for k in std::iter::once(nearest).chain(spans().filter(|&k| k != nearest)) {
        if left == 0 {
            break;
        }
        if bound(k) > best.1 + same {
            continue;
        }
        left -= 1;
        let (t, distance) = nearest_in_span(&curve, (knots[k], knots[k + 1]), p, samples);
        if distance < best.1 - same || (distance <= best.1 + same && t < best.0) {
            best = (t, distance);
        }
    }
    // The search includes the endpoints. Snapping again by parameter distance
    // alone can cross several short spans and move far in space (#14574).
    best.0
}

/// Thirds a bracket is narrowed by, to about 1e-10 of its width.
const REFINEMENTS: usize = 56;

/// The nearest place to `p` within one knot span, and its squared distance.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn nearest_in_span(
    curve: &SpanSurface<'_>,
    (from, to): (f64, f64),
    p: &Point3<f64>,
    samples: usize,
) -> (f64, f64) {
    let off = |t: f64| (curve.jet(0.5, t).point - p).norm_squared();
    let grid = |i: usize| if i == samples { to } else { from + (to - from) * (i as f64 / samples as f64) };
    let mut best = (0, f64::INFINITY);
    for i in 0..=samples {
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
    let bounds = Aabb3::from_points(points.iter().map(|c| c.coords.into()));
    (0..3)
        .map(|i| (bounds.min[i] - p[i]).max(p[i] - bounds.max[i]).max(0.0).powi(2))
        .sum()
}
