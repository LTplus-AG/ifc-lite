// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A B-spline segment of an area profile's curve (#14115). An edge the
//! sampler cannot follow degrades to a chord between its vertices; a profile
//! doing so would enclose another area. If the edge sampler hits its cap,
//! follow smooth curves by bounding each chord against its Bézier pieces.

use super::bspline_budget::{
    curve_visits, note_curve_capped, CURVE_TERMS_PER_VISIT, MAX_BSPLINE_DEGREE,
    MAX_BSPLINE_EDGE_SEGMENTS,
};
use super::curve_breaks::chord_distance;
use super::curves::{parse_bspline_curve, sample_whole, BSplineCurve};
use crate::math::tol;
use crate::{scale_segments, Error, Point3, Result, TessellationQuality};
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
    sample_bspline_profile_curve_inner(curve, decoder, quality, &spend)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn sample_bspline_profile_curve_inner(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    spend: &dyn Fn(u32) -> Result<()>,
) -> Result<Vec<Point3<f64>>> {
    let degree = curve.attr(slot::IfcBSplineCurve::DEGREE).and_then(|a| a.as_float()).unwrap_or(3.0) as usize;
    let points = curve.attr(slot::IfcBSplineCurve::CONTROL_POINTS_LIST).and_then(|a| a.as_list()).map_or(0, <[_]>::len);
    let charge = |visits| spend(visits).inspect_err(|_| note_curve_capped());
    charge(curve_visits(degree, points))?;
    let parsed = parse_bspline_curve(curve, decoder)
        .ok()
        .flatten()
        .filter(|parsed| parsed.positive_multiplicities && has_consistent_knots(parsed))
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
        stride: parsed.degree + 1,
        poles: Vec::new(),
        points: Vec::new(),
    };
    path.follow(&parsed)?;
    Ok(path.points)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn refused(id: u32) -> Error {
    Error::geometry(format!(
        "B-spline curve #{id} does not describe a profile segment"
    ))
}

/// Stop subdivision when floating-point precision prevents convergence.
const MAX_HALVINGS_IN_A_ROW: u32 = 40;

/// The points of curve `#id` for a profile.
///
/// Homogeneous Bézier poles are packed into one flat `Vec<f64>` as
/// `[x * w, y * w, z * w, w]` per pole, `stride = degree + 1` poles per piece,
/// avoiding nested `Vec` monomorphizations and per-halving allocations.
struct Path<'a> {
    id: u32,
    tolerance: f64,
    spend: &'a dyn Fn(u32) -> Result<()>,
    stride: usize,
    poles: Vec<f64>,
    points: Vec<Point3<f64>>,
}

impl Path<'_> {
    /// Bound each chord by the convex hull of the Bézier pieces below it.
    /// Build each nonempty span once and split groups only where needed.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn follow(&mut self, curve: &BSplineCurve) -> Result<()> {
        let p = curve.degree;
        let mut count = 0usize;
        for span in p..curve.control_points.len() {
            let (lo, hi) = (curve.knots[span], curve.knots[span + 1]);
            if lo < hi {
                // Each of p + 1 blossom evaluations takes O(p²) steps.
                (self.spend)((p as u64 + 1).pow(3).div_ceil(CURVE_TERMS_PER_VISIT) as u32)?;
                push_piece(curve, span, lo, hi, &mut self.poles);
                count += 1;
            }
        }
        let start = projected(&self.poles[..4]);
        let end = projected(&self.poles[self.poles.len() - 4..]);
        self.points.push(start);
        self.add(0, count, start, end, MAX_HALVINGS_IN_A_ROW)
    }

    /// Append `end`, the end of `count` consecutive pieces starting at `offset`
    /// in `self.poles` that begin at `start`, after as many points between them
    /// as the chords need.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn add(
        &mut self,
        offset: usize,
        count: usize,
        start: Point3<f64>,
        end: Point3<f64>,
        in_a_row: u32,
    ) -> Result<()> {
        let piece_floats = self.stride * 4;
        if off_chord_poles(&self.poles[offset..offset + count * piece_floats], &start, &end)
            <= self.tolerance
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
        if count == 1 {
            let in_a_row = in_a_row.checked_sub(1).ok_or_else(|| {
                note_curve_capped();
                refused(self.id)
            })?;
            (self.spend)(1)?;
            let base = self.poles.len();
            halves_into(&mut self.poles, offset, self.stride);
            let after = base + piece_floats;
            let mid = projected(&self.poles[after..after + 4]);
            let result = self
                .add(base, 1, start, mid, in_a_row)
                .and_then(|()| self.add(after, 1, mid, end, in_a_row));
            self.poles.truncate(base);
            return result;
        }
        let half = count / 2;
        let mid_offset = offset + half * piece_floats;
        let mid = projected(&self.poles[mid_offset..mid_offset + 4]);
        self.add(offset, half, start, mid, in_a_row)?;
        self.add(mid_offset, count - half, mid, end, in_a_row)
    }
}

fn projected(pole: &[f64]) -> Point3<f64> {
    let weight = pole[3];
    Point3::new(pole[0] / weight, pole[1] / weight, pole[2] / weight)
}

/// With positive weights the curve stays in the convex hull of its poles.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn off_chord_poles(poles: &[f64], start: &Point3<f64>, end: &Point3<f64>) -> f64 {
    let mut bound = 0.0_f64;
    for pole in poles.chunks_exact(4) {
        let distance = chord_distance(&projected(pole), start, end);
        if !distance.is_finite() {
            return f64::INFINITY;
        }
        bound = bound.max(distance);
    }
    bound
}

/// Append both halves of the piece at `offset` to `poles`, by de Casteljau.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn halves_into(poles: &mut Vec<f64>, offset: usize, stride: usize) {
    let piece_floats = stride * 4;
    let base = poles.len();
    poles.reserve(piece_floats * 2);
    poles.resize(base + piece_floats, 0.0);
    poles.extend_from_within(offset..offset + piece_floats);
    let after = base + piece_floats;
    for step in 0..stride {
        let left = stride - 1 - step;
        let dst = base + step * 4;
        poles.copy_within(after..after + 4, dst);
        for i in 0..left {
            let cur = after + i * 4;
            let next = cur + 4;
            for a in 0..4 {
                poles[cur + a] = (poles[cur + a] + poles[next + a]) * 0.5;
            }
        }
    }
}

/// Append the Bézier piece of `curve` from `from` to `to`, inside knot span
/// `span`, into `out`. It takes only the knots to compute, so a span too short
/// for f64 to hold a parameter in it has one like any other.
///
/// The weights are taken over the largest in play there: a product with one at
/// the end of the f64 range overflows.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn push_piece(curve: &BSplineCurve, span: usize, from: f64, to: f64, out: &mut Vec<f64>) {
    let p = curve.degree;
    let scale = curve.weights.as_ref().map_or(1.0, |weights| {
        let mut most = 0.0_f64;
        for &weight in &weights[span - p..=span] {
            most = most.max(weight);
        }
        power_of_two_under(most)
    });
    for ends in 0..=p {
        let pole = blossom(curve, span, scale, ends, from, to);
        out.extend_from_slice(&pole);
    }
}

/// The power of two that brings a finite `value >= 0` next to 1, as far as f64
/// has one. Multiplying by it changes no other bit.
fn power_of_two_under(value: f64) -> f64 {
    // Biased exponents, as f64 stores them: 1023 is 2^0, 1 and 2046 the ends.
    f64::from_bits(2046u64.saturating_sub(value.to_bits() >> 52).max(1) << 52)
}

/// The curve's polar form over knot span `span` (Piegl & Tiller, A1.7's
/// de Boor steps with `to` for levels `1..=ends` and `from` above), times its
/// weight. `scale`: a factor for all weights.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn blossom(
    curve: &BSplineCurve,
    span: usize,
    scale: f64,
    ends: usize,
    from: f64,
    to: f64,
) -> [f64; 4] {
    let (p, knots) = (curve.degree, &curve.knots);
    let mut buf = [[0.0_f64; 4]; MAX_BSPLINE_DEGREE + 1];
    let points = &mut buf[..=p];
    let cps = &curve.control_points[span - p..=span];
    let weights = curve.weights.as_deref().map(|ws| &ws[span - p..=span]);
    for (i, slot) in points.iter_mut().enumerate() {
        let weight = weights.map_or(1.0, |ws| ws[i] * scale);
        let cp = cps[i];
        *slot = [cp.x * weight, cp.y * weight, cp.z * weight, weight];
    }
    for level in 1..=p {
        let target = if level <= ends { to } else { from };
        for j in (level..=p).rev() {
            let (lo, hi) = (knots[span - p + j], knots[span + 1 + j - level]);
            let share = (target - lo) / (hi - lo);
            let inv = 1.0 - share;
            for a in 0..4 {
                points[j][a] = points[j - 1][a] * inv + points[j][a] * share;
            }
        }
    }
    points[p]
}

/// Whether the knots describe one connected curve over the control points,
/// the rule of `IfcConstraintsParamBSpline`: `points + degree + 1` of them,
/// none decreasing, at most `degree + 1` equal at either end and `degree`
/// between, and a domain that is not empty. Other knots still
/// sample to something, but not to the authored curve.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn has_consistent_knots(curve: &BSplineCurve) -> bool {
    let (p, n, knots) = (curve.degree, curve.control_points.len(), &curve.knots);
    p >= 1
        && knots.len() == n + p + 1
        && knots.windows(2).all(|pair| pair[0] <= pair[1])
        && (1..n).all(|i| knots[i] < knots[i + p])
        && knots[p] < knots[n]
}
