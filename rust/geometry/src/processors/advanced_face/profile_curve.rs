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
use super::curves::{parse_bspline_curve, parse_curve_knots, sample_whole, BSplineCurve};
use crate::math::tol;
use crate::{Error, Point3, Result, TessellationQuality, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

/// A whole `IfcBSplineCurveWithKnots` / `IfcRationalBSplineCurveWithKnots`
/// sampled for a profile, both ends included, with the sampler the
/// surface-of-revolution profile and composite edges use, and [`follow`]ed
/// between its samples. A profile has no segment cap, like a polyline.
///
/// Refused: a degree or point count past its bound, too few points, knots
/// that do not fit them, data that does not resolve, and a curve with a point
/// that is not finite. `spend` charges the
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
            let mut params = Vec::new();
            let points = sample_whole(&parsed, decoder, quality, &mut params);
            let points = follow(&parsed, &params, &points, quality, decoder.length_unit_scale());
            (points.len() >= 2 && !parsed.overflowed()).then_some(points)
        })
        .ok_or_else(|| Error::geometry(format!("B-spline curve #{} does not describe a profile segment", curve.id)))
}

/// `points`, the samples of `curve` at `params`, with more of the curve where
/// a chord between two of them does not follow it.
///
/// Each chord is tested at every knot below it and at three points inside
/// each knot span ([`Fit::holds`]). One that fails is halved at a tested point
/// until its parts hold, or join two neighbouring points: a bend narrower than
/// a quarter of a knot span can still be missed. The sampler has probed a chord
/// inside one knot span at the quality's own step. Across a knot no probe
/// settles it, so there `Medium`'s step counts at every quality, and half of
/// it for the parts of a chord that failed.
fn follow(curve: &BSplineCurve, params: &[f64], points: &[Point3<f64>], quality: TessellationQuality, unit: f64) -> Vec<Point3<f64>> {
    let fit = |quality: TessellationQuality| Fit {
        near: 2.0 * quality.chord_tolerance(unit),
        step: tol::EDGE_SEGMENT_ANGLE / quality.density_factor(),
    };
    let (within, across) = (fit(quality), fit(TessellationQuality::Medium));
    let parts = Fit { near: across.near / 2.0, step: across.step / 2.0 };
    let mut out: Vec<_> = points.first().copied().into_iter().collect();
    for (ends, chord) in params.windows(2).zip(points.windows(2)) {
        let (mut from, to) = (ends[0], ends[1]);
        let mut run = vec![chord[0]];
        let mut whole = &within;
        loop {
            let next = curve.knots.partition_point(|&k| k <= from);
            let knot = curve.knots.get(next).copied().filter(|&k| k < to);
            let span = knot.unwrap_or(to) - from;
            run.extend([0.25, 0.5, 0.75].map(|share| curve.at(from + span * share)));
            let Some(knot) = knot else { break };
            run.push(curve.at(knot));
            (from, whole) = (knot, &across);
        }
        run.push(chord[1]);
        add_chords(&run, whole, &parts, &mut out);
    }
    out
}

/// Append the end of `run`, the curve's points from one sample to the next,
/// after as many of its inner points as its chords need to `hold`. Halving
/// bounds the depth by the logarithm of the points.
fn add_chords(run: &[Point3<f64>], whole: &Fit, parts: &Fit, out: &mut Vec<Point3<f64>>) {
    if run.len() > 2 && !whole.holds(run) {
        let mid = run.len() / 2;
        add_chords(&run[..=mid], parts, parts, out);
        add_chords(&run[mid..], parts, parts, out);
    } else {
        // The end replaces an added point it coincides with, never the start.
        let end = run[run.len() - 1];
        if out.len() > 1 && (end - out[out.len() - 1]).norm_squared() < tol::SAMPLE_COINCIDENT_SQ {
            out.pop();
        }
        out.push(end);
    }
}

/// How well a chord has to follow the curve.
struct Fit {
    /// Within this distance a chord holds whatever the curve does.
    near: f64,
    /// The angle one chord of an arc turns by. Unit: radians.
    step: f64,
}

impl Fit {
    /// Whether the chord from the first to the last point of `run` follows the
    /// curve through all of them: it stays `near`, or the curve would turn
    /// about one `step` at most if it bent everywhere as at its tightest. An
    /// arc does. A bump under a long chord bends too tightly for its length,
    /// however flat it is.
    fn holds(&self, run: &[Point3<f64>]) -> bool {
        /// Room for a sampled arc whose tested points are not evenly bent.
        const SLACK: f64 = 1.25;
        let (a, b) = (&run[0], &run[run.len() - 1]);
        if run.iter().all(|p| chord_distance(p, a, b) <= self.near) {
            return true;
        }
        let (mut tightest, mut length) = (0.0f64, 0.0);
        let mut before: Option<(Vector3<f64>, f64)> = None;
        for pair in run.windows(2) {
            let leg = pair[1] - pair[0];
            let long = leg.norm();
            if long == 0.0 {
                continue;
            }
            length += long;
            if let Some((last, short)) = before {
                // Twice the tangent of half the angle between the legs, which
                // no angle is above, over the half of both legs it bends.
                let bend = 4.0 * last.cross(&leg).norm() / ((short * long + last.dot(&leg)) * (short + long));
                // Turning straight back has no such tangent.
                if !bend.is_finite() {
                    return false;
                }
                tightest = tightest.max(bend);
            }
            before = Some((leg, long));
        }
        tightest * length <= SLACK * self.step
    }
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
