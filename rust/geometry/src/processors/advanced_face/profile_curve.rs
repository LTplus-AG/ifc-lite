// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A B-spline segment of an area profile's curve (#14115). An edge the
//! sampler cannot follow degrades to a chord between its vertices; a profile
//! doing so would enclose another area. Here a curve that does not describe a
//! segment is refused, and where the edge sampler's segment cap or its probes
//! leave a bend out, [`follow`] adds the points that are missing.

use super::bspline_budget::{curve_visits, note_curve_capped};
use super::curve_breaks::chord_distance;
use super::curves::{parse_bspline_curve, parse_curve_knots, sample_whole, BSplineCurve, ChordFit};
use crate::math::tol;
use crate::{Error, Point3, Result, TessellationQuality, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

/// A whole `IfcBSplineCurveWithKnots` / `IfcRationalBSplineCurveWithKnots`
/// sampled for a profile, both ends included, with the sampler the
/// surface-of-revolution profile and composite edges use, and [`follow`]ed
/// between its samples. A profile has no segment cap, like a polyline.
///
/// Refused: a degree or point count past its bound, too few points, knots
/// that do not fit them, data that does not resolve, a curve with a point that
/// is not finite, and one that [`hides_a_bend`]. `spend` charges the
/// profile's traversal budget with the sampling work before any control point
/// is read; a refusal there is reported through `take_curve_capped`, like the
/// other bounds.
pub(crate) fn sample_bspline_profile_curve(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    spend: impl FnOnce(u32) -> Result<()>,
) -> Result<Vec<Point3<f64>>> {
    let degree = curve.attr(slot::IfcBSplineCurve::DEGREE).and_then(|a| a.as_float()).unwrap_or(3.0) as usize;
    let points = curve.attr(slot::IfcBSplineCurve::CONTROL_POINTS_LIST).and_then(|a| a.as_list()).map_or(0, <[_]>::len);
    spend(curve_visits(degree, points)).inspect_err(|_| note_curve_capped())?;
    parse_bspline_curve(curve, decoder)
        .ok()
        .flatten()
        .filter(|parsed| has_consistent_knots(parsed) && has_positive_multiplicities(curve))
        .and_then(|parsed| {
            // The tolerance alone, as for a trimmed circle of a profile: the
            // angle step lets a chord of a wide flat arc off by centimetres.
            let fit = ChordFit { tolerance: quality.chord_tolerance(decoder.length_unit_scale()), turn_ratio: 0.0 };
            let mut params = Vec::new();
            let points = sample_whole(&parsed, quality, &fit, &mut params);
            let points = follow(&parsed, &params, &points, fit.tolerance);
            (points.len() >= 2 && !parsed.overflowed() && !hides_a_bend(&parsed, fit.tolerance)).then_some(points)
        })
        .ok_or_else(|| Error::geometry(format!("B-spline curve #{} does not describe a profile segment", curve.id)))
}

/// `points`, the samples of `curve` at `params`, with more of the curve where
/// a chord between two of them leaves it by more than `tolerance`.
///
/// Each chord is tested at every knot below it and at three points inside
/// each knot span. One that is off is halved at a tested point until its parts
/// hold, or join two neighbouring points: a bend narrower than a quarter of a
/// knot span can still be missed.
fn follow(curve: &BSplineCurve, params: &[f64], points: &[Point3<f64>], tolerance: f64) -> Vec<Point3<f64>> {
    let mut out: Vec<_> = points.first().copied().into_iter().collect();
    for (ends, chord) in params.windows(2).zip(points.windows(2)) {
        let (mut from, to) = (ends[0], ends[1]);
        let mut run = vec![chord[0]];
        loop {
            let next = curve.knots.partition_point(|&k| k <= from);
            let knot = curve.knots.get(next).copied().filter(|&k| k < to);
            run.extend(quarters(from, knot.unwrap_or(to)).map(|t| curve.at(t)));
            let Some(knot) = knot else { break };
            run.push(curve.at(knot));
            from = knot;
        }
        run.push(chord[1]);
        add_chords(&run, tolerance, &mut out);
    }
    out
}

fn quarters(from: f64, to: f64) -> [f64; 3] {
    [0.25, 0.5, 0.75].map(|share| from + (to - from) * share)
}

/// Append the end of `run`, the curve's points from one sample to the next,
/// after as many of its inner points as its chords need. Halving bounds the
/// depth by the logarithm of the points.
fn add_chords(run: &[Point3<f64>], tolerance: f64, out: &mut Vec<Point3<f64>>) {
    let (start, end) = (run[0], run[run.len() - 1]);
    if run.len() > 2 && !run.iter().all(|p| chord_distance(p, &start, &end) <= tolerance) {
        let mid = run.len() / 2;
        add_chords(&run[..=mid], tolerance, out);
        add_chords(&run[mid..], tolerance, out);
        return;
    }
    // The end replaces an added point it coincides with, never the start.
    if out.len() > 1 && (end - out[out.len() - 1]).norm_squared() < tol::SAMPLE_COINCIDENT_SQ {
        out.pop();
    }
    out.push(end);
}

/// Whether the curve leaves its chord by more than `tolerance` over a knot span
/// too short for f64 to hold three numbers inside it: no sample shows that. The
/// span's Bezier points enclose the curve, and take only the knots to compute.
fn hides_a_bend(curve: &BSplineCurve, tolerance: f64) -> bool {
    let p = curve.degree;
    (p..curve.control_points.len()).any(|span| {
        let (from, to) = (curve.knots[span], curve.knots[span + 1]);
        let [a, b, c] = quarters(from, to);
        if from >= to || (from < a && a < b && b < c && c < to) {
            return false;
        }
        let hull: Vec<_> = (0..=p).map(|ends| blossom(curve, span, |level| if level <= ends { to } else { from })).collect();
        !hull.iter().all(|point| chord_distance(point, &hull[0], &hull[p]) <= tolerance)
    })
}

/// The curve's polar form over knot span `span` (Piegl & Tiller, A1.7's
/// de Boor steps with one argument per level, `at(1..=degree)`).
fn blossom(curve: &BSplineCurve, span: usize, at: impl Fn(usize) -> f64) -> Point3<f64> {
    let (p, knots) = (curve.degree, &curve.knots);
    let mut points: Vec<(Vector3<f64>, f64)> = (span - p..=span)
        .map(|i| {
            let weight = curve.weights.as_ref().map_or(1.0, |weights| weights[i]);
            (curve.control_points[i].coords * weight, weight)
        })
        .collect();
    for level in 1..=p {
        for j in (level..=p).rev() {
            let (lo, hi) = (knots[span - p + j], knots[span + 1 + j - level]);
            let share = (at(level) - lo) / (hi - lo);
            let ((before, weight_before), (point, weight)) = (points[j - 1], points[j]);
            points[j] = (before * (1.0 - share) + point * share, weight_before * (1.0 - share) + weight * share);
        }
    }
    let (point, weight) = points[p];
    Point3::from(point / weight)
}

/// Whether every authored knot counts at least once, the same rule: expanding
/// the vector drops one that does not, so its absence shows nowhere else.
fn has_positive_multiplicities(curve: &DecodedEntity) -> bool {
    matches!(parse_curve_knots(curve), Ok(Some((multiplicities, _))) if multiplicities.iter().all(|&count| count > 0))
}

/// Whether the knots describe one connected curve over the control points,
/// the rule of `IfcConstraintsParamBSpline`: `points + degree + 1` of them,
/// none decreasing, at most `degree + 1` equal at either end and `degree`
/// between, and a domain that is not empty. Other knots still
/// sample to something, but not to the authored curve.
fn has_consistent_knots(curve: &BSplineCurve) -> bool {
    let (p, n, knots) = (curve.degree, curve.control_points.len(), &curve.knots);
    p >= 1
        && knots.len() == n + p + 1
        && knots.windows(2).all(|pair| pair[0] <= pair[1])
        && (1..n).all(|i| knots[i] < knots[i + p])
        && knots[p] < knots[n]
}
