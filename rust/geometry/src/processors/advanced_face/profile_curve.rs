// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A B-spline segment of an area profile's curve (#14115). An edge the
//! sampler cannot follow degrades to a chord between its vertices; a profile
//! doing so would enclose another area. Follow smooth curves by bounding each
//! chord against its Bézier pieces, and keep degree-1 polylines on the edge
//! sampler with cap refusal.

use super::bspline_budget::{
    curve_visits, note_curve_capped, CURVE_TERMS_PER_VISIT, MAX_BSPLINE_DEGREE,
};
use super::curve_breaks::chord_distance;
use super::curve_refine::{closed_retry_tolerance, dist_sq, pole_at, prepare_poles, projected};
use super::curves::{parse_bspline_curve, sample_whole, BSplineCurve};
use crate::math::tol;
use crate::{Error, Point3, Result, TessellationQuality};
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
    if degree == 1 {
        let samples = sample_whole(&parsed, decoder, quality);
        if parsed.overflowed() {
            return Err(refused(curve.id));
        }
        if !parsed.degraded() {
            return (samples.len() >= 2).then_some(samples).ok_or_else(|| refused(curve.id));
        }
        // A capped polygonal chain lost authored corners.
        note_curve_capped();
        return Err(refused(curve.id));
    }
    // Curves above degree 1 always bound chords against their Bézier hulls:
    // fixed probes can vanish on a short span's interior (#14782).
    let mut path = Path {
        id: curve.id,
        tolerance: quality.chord_tolerance(decoder.length_unit_scale()),
        spend: &charge,
        stride: parsed.degree + 1,
        poles: Vec::new(),
        points: Vec::new(),
    };
    path.follow(&parsed, 0.025 / quality.density_factor())?;
    if let [a, b] = path.points.as_slice() {
        if dist_sq(a, b) < tol::SAMPLE_COINCIDENT_SQ {
            return Err(refused(curve.id));
        }
    }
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
    fn follow(&mut self, curve: &BSplineCurve, closed_rel: f64) -> Result<()> {
        let p = curve.degree;
        let mut count = 0usize;
        for span in p..curve.control_points.len() {
            let (Some(&lo), Some(&hi)) = (curve.knots.get(span), curve.knots.get(span + 1)) else {
                continue;
            };
            if lo < hi {
                // Each of p + 1 blossom evaluations takes O(p²) steps.
                (self.spend)((p as u64 + 1).pow(3).div_ceil(CURVE_TERMS_PER_VISIT) as u32)?;
                push_piece(curve, span, lo, hi, &mut self.poles);
                count += 1;
            }
        }
        let Some((start, end, closed)) =
            prepare_poles(&self.poles, &mut self.tolerance, closed_rel)
        else {
            return Err(refused(self.id));
        };
        let mut retries_left = 4u8;
        loop {
            self.points.clear();
            self.points.push(start);
            self.add(0, count, start, end, MAX_HALVINGS_IN_A_ROW)?;
            if !closed {
                return Ok(());
            }
            let Some(next_tol) = closed_retry_tolerance(
                &self.points,
                &self.poles,
                &start,
                self.tolerance,
                closed_rel,
                retries_left,
            ) else {
                return Ok(());
            };
            (self.spend)(count.div_ceil(64) as u32)?;
            self.tolerance = next_tol;
            retries_left -= 1;
        }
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
        let slice = self.poles.get(offset..offset + count * piece_floats).unwrap_or(&[]);
        if off_chord_poles(slice, &start, &end) <= self.tolerance {
            // The end replaces an added point it coincides with, never the start.
            if self.points.len() > 1
                && self
                    .points
                    .last()
                    .is_some_and(|prev| dist_sq(&end, prev) < tol::SAMPLE_COINCIDENT_SQ)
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
            let mid = pole_at(&self.poles, after);
            let result = self
                .add(base, 1, start, mid, in_a_row)
                .and_then(|()| self.add(after, 1, mid, end, in_a_row));
            self.poles.truncate(base);
            return result;
        }
        let half = count / 2;
        let mid_offset = offset + half * piece_floats;
        let mid = pole_at(&self.poles, mid_offset);
        self.add(offset, half, start, mid, in_a_row)?;
        self.add(mid_offset, count - half, mid, end, in_a_row)
    }
}

/// With positive weights the curve stays in the convex hull of its poles.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn off_chord_poles(poles: &[f64], start: &Point3<f64>, end: &Point3<f64>) -> f64 {
    let mut bound = 0.0_f64;
    for pole in poles.as_chunks::<4>().0 {
        let distance = chord_distance(&projected(pole), start, end);
        if !distance.is_finite() {
            return f64::INFINITY;
        }
        if distance > bound {
            bound = distance;
        }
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
    if let Some((left_half, right_half)) =
        poles.get_mut(base..).and_then(|t| t.split_at_mut_checked(piece_floats))
    {
        let dst4 = left_half.as_chunks_mut::<4>().0;
        let work4 = right_half.as_chunks_mut::<4>().0;
        for (step, dst) in dst4.iter_mut().enumerate() {
            if let Some(&first) = work4.first() {
                *dst = first;
            }
            let end = work4.len().saturating_sub(step);
            if let Some(active) = work4.get_mut(..end) {
                for i in 0..active.len().saturating_sub(1) {
                    if let Some([cur, next]) = active.get_mut(i..=i + 1) {
                        for (c, &n) in cur.iter_mut().zip(next.iter()) {
                            *c = (*c + n) * 0.5;
                        }
                    }
                }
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
        for &weight in weights.get(span - p..=span).unwrap_or(&[]) {
            if weight > most {
                most = weight;
            }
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
    let (Some(points), Some(cps)) = (
        buf.get_mut(..=p),
        span.checked_sub(p).and_then(|lo| curve.control_points.get(lo..=span)),
    ) else {
        return [f64::NAN; 4];
    };
    let weights = curve.weights.as_deref().and_then(|ws| ws.get(span - p..=span));
    for (i, (slot, cp)) in points.iter_mut().zip(cps).enumerate() {
        let weight = weights.and_then(|ws| ws.get(i)).map_or(1.0, |&w| w * scale);
        *slot = [cp.x * weight, cp.y * weight, cp.z * weight, weight];
    }
    for level in 1..=p {
        let target = if level <= ends { to } else { from };
        for j in (level..=p).rev() {
            let (Some(&lo), Some(&hi)) =
                (knots.get(span - p + j), knots.get(span + 1 + j - level))
            else {
                continue;
            };
            let share = (target - lo) / (hi - lo);
            let inv = 1.0 - share;
            if let Some([prev, cur]) = points.get_mut(j - 1..=j) {
                for (c, &pr) in cur.iter_mut().zip(prev.iter()) {
                    *c = pr * inv + *c * share;
                }
            }
        }
    }
    points.last().copied().unwrap_or([f64::NAN; 4])
}

/// Whether the knots describe one connected curve over the control points,
/// the rule of `IfcConstraintsParamBSpline`: `points + degree + 1` of them,
/// none decreasing, at most `degree + 1` equal at either end and `degree`
/// between, and a domain that is not empty. Other knots still
/// sample to something, but not to the authored curve.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn has_consistent_knots(curve: &BSplineCurve) -> bool {
    let (p, n, knots) = (curve.degree, curve.control_points.len(), &curve.knots);
    if p < 1 || knots.len() != n + p + 1 {
        return false;
    }
    let non_decreasing =
        knots.iter().zip(knots.get(1..).unwrap_or(&[])).all(|(&a, &b)| a <= b);
    let interior_ok = knots
        .get(1..n)
        .zip(knots.get(1 + p..n + p))
        .is_some_and(|(lo, hi)| lo.iter().zip(hi).all(|(&a, &b)| a < b));
    non_decreasing && interior_ok && knots.get(p).zip(knots.get(n)).is_some_and(|(&a, &b)| a < b)
}
