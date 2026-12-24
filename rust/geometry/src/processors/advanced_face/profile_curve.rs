// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A B-spline segment of an area profile's curve (#14115). An edge the
//! sampler cannot follow degrades to a chord between its vertices; a profile
//! doing so would enclose another area. Here a curve that does not describe a
//! segment is refused, and where the edge sampler's segment cap or its probes
//! leave a bend out, [`Path::follow`] adds the points that are missing.

use super::bspline_budget::{curve_visits, note_curve_capped};
use super::curve_breaks::chord_distance;
use super::curves::{parse_bspline_curve, parse_curve_knots, sample_whole, BSplineCurve, ChordFit};
use crate::math::tol;
use crate::{Error, Point3, Result, TessellationQuality, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

/// A whole `IfcBSplineCurveWithKnots` / `IfcRationalBSplineCurveWithKnots`
/// sampled for a profile, both ends included, with the sampler the
/// surface-of-revolution profile and composite edges use, and
/// [followed](Path::follow) between its samples. A profile has no segment cap, like a polyline.
///
/// Refused: a degree or point count past its bound, too few points, knots
/// that do not fit them, data that does not resolve, and a curve [`Path::follow`]
/// cannot follow. `spend` charges the profile's traversal budget, with the
/// sampling before any control point is read and with each halving; a refusal
/// there is reported through `take_curve_capped`, like the other bounds.
pub(crate) fn sample_bspline_profile_curve(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    spend: impl Fn(u32) -> Result<()>,
) -> Result<Vec<Point3<f64>>> {
    let spend = |visits| spend(visits).inspect_err(|_| note_curve_capped());
    let degree = curve.attr(slot::IfcBSplineCurve::DEGREE).and_then(|a| a.as_float()).unwrap_or(3.0) as usize;
    let points = curve.attr(slot::IfcBSplineCurve::CONTROL_POINTS_LIST).and_then(|a| a.as_list()).map_or(0, <[_]>::len);
    spend(curve_visits(degree, points))?;
    let parsed = parse_bspline_curve(curve, decoder)
        .ok()
        .flatten()
        .filter(|parsed| has_consistent_knots(parsed) && has_positive_multiplicities(curve))
        .ok_or_else(|| refused(curve.id))?;
    // The tolerance alone, as for a trimmed circle of a profile: the angle
    // step lets a chord of a wide flat arc off by centimetres.
    let fit = ChordFit { tolerance: quality.chord_tolerance(decoder.length_unit_scale()), turn_ratio: 0.0 };
    let mut params = Vec::new();
    let mut points = sample_whole(&parsed, quality, &fit, &mut params);
    // A closed curve that no sample leaves is one point, but its whole domain
    // still lies between that point and itself.
    if points.len() == 1 {
        let (first, last) = parsed.domain();
        params = vec![first, last];
        points.push(points[0]);
    }
    let mut path = Path { id: curve.id, tolerance: fit.tolerance, spend: &spend, points: Vec::new() };
    path.follow(&parsed, &params, &points)?;
    // Points no further apart than f64 rounds there are one point, no segment.
    let on_the_first = |point: &Point3<f64>| {
        let start = &path.points[0];
        (point - start).norm() <= 4.0 * f64::EPSILON * start.coords.amax()
    };
    if path.points.iter().all(on_the_first) {
        return Err(refused(curve.id));
    }
    Ok(path.points)
}

fn refused(id: u32) -> Error {
    Error::geometry(format!("B-spline curve #{id} does not describe a profile segment"))
}

/// Most times one piece is halved again and again. Its chord is by then off by
/// a share of f64's own rounding, or its weights span more than f64 resolves.
const MAX_HALVINGS_IN_A_ROW: u32 = 40;

/// The Bezier points of a polynomial piece of the curve, each times its
/// weight, with that weight.
type Piece = Vec<(Vector3<f64>, f64)>;

/// The points of curve `#id` for a profile.
struct Path<'a> {
    id: u32,
    tolerance: f64,
    spend: &'a dyn Fn(u32) -> Result<()>,
    points: Vec<Point3<f64>>,
}

impl Path<'_> {
    /// `points`, the samples of `curve` at `params`, with more of the curve
    /// where a chord between two of them leaves it by more than the tolerance.
    /// Each chord is held against the Bezier points of every piece of the curve
    /// below it, which enclose the piece, so nothing between samples can hide.
    /// Refused where a point is not finite or the halvings do not settle.
    fn follow(&mut self, curve: &BSplineCurve, params: &[f64], points: &[Point3<f64>]) -> Result<()> {
        self.points.extend(points.first());
        for (ends, chord) in params.windows(2).zip(points.windows(2)) {
            let (mut from, to) = (ends[0], ends[1]);
            let mut pieces = Vec::new();
            while from < to {
                let next = curve.knots.partition_point(|&knot| knot <= from);
                let until = curve.knots.get(next).map_or(to, |knot| knot.min(to));
                pieces.push(piece(curve, next - 1, from, until));
                from = until;
            }
            self.add(&pieces, chord[0], chord[1], MAX_HALVINGS_IN_A_ROW)?;
        }
        Ok(())
    }

    /// Append `end`, the end of consecutive `pieces` that begin at `start`,
    /// after as many points between them as the chords need.
    fn add(&mut self, pieces: &[Piece], start: Point3<f64>, end: Point3<f64>, in_a_row: u32) -> Result<()> {
        if pieces.iter().all(|piece| off_chord(piece, &start, &end) <= self.tolerance) {
            // The end replaces an added point it coincides with, never the start.
            if self.points.len() > 1
                && (end - self.points[self.points.len() - 1]).norm_squared() < tol::SAMPLE_COINCIDENT_SQ
            {
                self.points.pop();
            }
            self.points.push(end);
            return Ok(());
        }
        if let [piece] = pieces {
            let in_a_row = in_a_row.checked_sub(1).ok_or_else(|| refused(self.id))?;
            (self.spend)(1)?;
            let (before, after) = halves(piece.clone());
            let mid = projected(&after[0]);
            self.add(&[before], start, mid, in_a_row)?;
            return self.add(&[after], mid, end, in_a_row);
        }
        let (before, after) = pieces.split_at(pieces.len() / 2);
        let mid = projected(&after[0][0]);
        self.add(before, start, mid, in_a_row)?;
        self.add(after, mid, end, in_a_row)
    }
}

fn projected(&(point, weight): &(Vector3<f64>, f64)) -> Point3<f64> {
    Point3::from(point / weight)
}

/// How far `piece` can lie from the chord `start`-`end`: a point of it is an
/// average of its Bezier points, in which the inner ones have at most the
/// share they reach at the middle. NaN or infinite if one of them is.
fn off_chord(piece: &[(Vector3<f64>, f64)], start: &Point3<f64>, end: &Point3<f64>) -> f64 {
    let last = piece.len() - 1;
    let farthest = |points: &[(Vector3<f64>, f64)]| {
        points.iter().map(|point| chord_distance(&projected(point), start, end)).fold(0.0, |farthest: f64, distance| {
            if distance <= farthest || farthest.is_nan() { farthest } else { distance }
        })
    };
    let ends = farthest(&[piece[0], piece[last]]);
    let inner = farthest(&piece[1..last]);
    if inner <= ends {
        return ends;
    }
    let heaviest = piece[1..last].iter().fold(0.0, |heaviest: f64, point| heaviest.max(point.1));
    let (outer, inner_share) = (0.5f64.powi(last as i32 - 1), heaviest / piece[0].1.min(piece[last].1));
    let share = (1.0 - outer) * inner_share / (outer + (1.0 - outer) * inner_share);
    ends + (inner - ends) * share
}

/// Both halves of `piece`, by de Casteljau.
fn halves(mut after: Piece) -> (Piece, Piece) {
    let mut before = Vec::with_capacity(after.len());
    for left in (0..after.len()).rev() {
        before.push(after[0]);
        for i in 0..left {
            let ((point, weight), (next, next_weight)) = (after[i], after[i + 1]);
            after[i] = ((point + next) * 0.5, (weight + next_weight) * 0.5);
        }
    }
    (before, after)
}

/// The piece of `curve` from `from` to `to`, inside knot span `span`. It takes
/// only the knots to compute, so a span too short for f64 to hold a parameter
/// in it has one like any other.
///
/// The weights are taken over the largest in play there: a product with one at
/// the end of the f64 range overflows.
fn piece(curve: &BSplineCurve, span: usize, from: f64, to: f64) -> Piece {
    let scale = curve.weights.as_ref().map_or(1.0, |weights| {
        power_of_two_under(weights[span - curve.degree..=span].iter().fold(0.0, |most: f64, &weight| most.max(weight)))
    });
    (0..=curve.degree).map(|ends| blossom(curve, span, scale, |level| if level <= ends { to } else { from })).collect()
}

/// The power of two that brings a finite `value >= 0` next to 1, as far as f64
/// has one. Multiplying by it changes no other bit.
fn power_of_two_under(value: f64) -> f64 {
    // Biased exponents, as f64 stores them: 1023 is 2^0, 1 and 2046 the ends.
    f64::from_bits(2046u64.saturating_sub(value.to_bits() >> 52).max(1) << 52)
}

/// The curve's polar form over knot span `span` (Piegl & Tiller, A1.7's
/// de Boor steps with one argument per level, `at(1..=degree)`), times its
/// weight. `scale`: a factor for all weights.
fn blossom(curve: &BSplineCurve, span: usize, scale: f64, at: impl Fn(usize) -> f64) -> (Vector3<f64>, f64) {
    let (p, knots) = (curve.degree, &curve.knots);
    let mut points: Piece = (span - p..=span)
        .map(|i| {
            let weight = curve.weights.as_ref().map_or(1.0, |weights| weights[i] * scale);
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
    points[p]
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
