// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A B-spline segment of an area profile's curve (#14115). An edge the
//! sampler cannot follow degrades to a chord between its vertices; a profile
//! doing so would enclose another area. If the edge sampler hits its cap,
//! follow smooth curves by bounding each chord against its Bézier pieces.

use super::bspline_budget::{curve_visits, note_curve_capped, CURVE_TERMS_PER_VISIT, MAX_BSPLINE_EDGE_SEGMENTS};
use super::curves::{parse_bspline_curve, parse_curve_knots, sample_whole, BSplineCurve};
use super::curve_breaks::chord_distance;
use crate::math::tol;
use crate::{scale_segments, Error, Point3, Result, TessellationQuality, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

/// A whole `IfcBSplineCurveWithKnots` / `IfcRationalBSplineCurveWithKnots`
/// sampled for a profile, both ends included, with the sampler the
/// surface-of-revolution profile and composite edges use.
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
    spend: impl Fn(u32) -> Result<()>,
) -> Result<Vec<Point3<f64>>> {
    let degree = curve.attr(slot::IfcBSplineCurve::DEGREE).and_then(|a| a.as_float()).unwrap_or(3.0) as usize;
    let points = curve.attr(slot::IfcBSplineCurve::CONTROL_POINTS_LIST).and_then(|a| a.as_list()).map_or(0, <[_]>::len);
    let charge = |visits| spend(visits).inspect_err(|_| note_curve_capped());
    charge(curve_visits(degree, points))?;
    let parsed = parse_bspline_curve(curve, decoder)
        .ok()
        .flatten()
        .filter(|parsed| has_consistent_knots(parsed) && has_positive_multiplicities(curve))
        .ok_or_else(|| refused(curve.id))?;
    // The edge sampler can miss smooth bends even just below its short-span
    // probe limit (#14782). Bound those chords before accepting a coarse grid.
    let cap = scale_segments(MAX_BSPLINE_EDGE_SEGMENTS, 1, MAX_BSPLINE_EDGE_SEGMENTS, quality);
    if degree == 1 || points - degree <= cap {
        let samples = sample_whole(&parsed, decoder, quality);
        if parsed.overflowed() {
            return Err(refused(curve.id));
        }
        if !parsed.degraded() {
            return (samples.len() >= 2).then_some(samples).ok_or_else(|| refused(curve.id));
        }
        // A capped polygonal chain lost authored corners.
        if degree == 1 {
            note_curve_capped();
            return Err(refused(curve.id));
        }
    }
    let mut path = Path {
        id: curve.id,
        tolerance: quality.chord_tolerance(decoder.length_unit_scale()),
        spend: &charge,
        points: Vec::new(),
    };
    path.follow(&parsed)?;
    Ok(path.points)
}

fn refused(id: u32) -> Error {
    Error::geometry(format!(
        "B-spline curve #{id} does not describe a profile segment"
    ))
}

/// Stop subdivision when floating-point precision prevents convergence.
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
    /// Bound each chord by the convex hull of the Bézier pieces below it.
    /// Build each nonempty span once and split groups only where needed.
    fn follow(&mut self, curve: &BSplineCurve) -> Result<()> {
        let p = curve.degree;
        let mut pieces = Vec::new();
        for span in p..curve.control_points.len() {
            let (lo, hi) = (curve.knots[span], curve.knots[span + 1]);
            if lo < hi {
                // Each of p + 1 blossom evaluations takes O(p²) steps.
                (self.spend)((p as u64 + 1).pow(3).div_ceil(CURVE_TERMS_PER_VISIT) as u32)?;
                pieces.push(piece(curve, span, lo, hi));
            }
        }
        let start = projected(&pieces[0][0]);
        let end = projected(&pieces[pieces.len() - 1][p]);
        self.points.push(start);
        self.add(&pieces, start, end, MAX_HALVINGS_IN_A_ROW)
    }

    /// Append `end`, the end of consecutive `pieces` that begin at `start`,
    /// after as many points between them as the chords need.
    fn add(
        &mut self,
        pieces: &[Piece],
        start: Point3<f64>,
        end: Point3<f64>,
        in_a_row: u32,
    ) -> Result<()> {
        if pieces
            .iter()
            .all(|piece| off_chord(piece, &start, &end) <= self.tolerance)
        {
            // The end replaces an added point it coincides with, never the start.
            if self.points.len() > 1
                && (end - self.points[self.points.len() - 1]).norm_squared()
                    < tol::SAMPLE_COINCIDENT_SQ
            {
                self.points.pop();
            }
            self.points.push(end);
            return Ok(());
        }
        if let [piece] = pieces {
            let in_a_row = in_a_row.checked_sub(1).ok_or_else(|| {
                note_curve_capped();
                refused(self.id)
            })?;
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

/// With positive weights the curve stays in the convex hull of its poles.
fn off_chord(piece: &[(Vector3<f64>, f64)], start: &Point3<f64>, end: &Point3<f64>) -> f64 {
    let mut bound = 0.0_f64;
    for pole in piece {
        let distance = chord_distance(&projected(pole), start, end);
        if !distance.is_finite() {
            return f64::INFINITY;
        }
        bound = bound.max(distance);
    }
    bound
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
        power_of_two_under(
            weights[span - curve.degree..=span]
                .iter()
                .fold(0.0, |most: f64, &weight| most.max(weight)),
        )
    });
    (0..=curve.degree)
        .map(|ends| {
            blossom(
                curve,
                span,
                scale,
                |level| if level <= ends { to } else { from },
            )
        })
        .collect()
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
fn blossom(
    curve: &BSplineCurve,
    span: usize,
    scale: f64,
    at: impl Fn(usize) -> f64,
) -> (Vector3<f64>, f64) {
    let (p, knots) = (curve.degree, &curve.knots);
    let mut points: Piece = (span - p..=span)
        .map(|i| {
            let weight = curve
                .weights
                .as_ref()
                .map_or(1.0, |weights| weights[i] * scale);
            (curve.control_points[i].coords * weight, weight)
        })
        .collect();
    for level in 1..=p {
        for j in (level..=p).rev() {
            let (lo, hi) = (knots[span - p + j], knots[span + 1 + j - level]);
            let share = (at(level) - lo) / (hi - lo);
            let ((before, weight_before), (point, weight)) = (points[j - 1], points[j]);
            points[j] = (
                before * (1.0 - share) + point * share,
                weight_before * (1.0 - share) + weight * share,
            );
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
