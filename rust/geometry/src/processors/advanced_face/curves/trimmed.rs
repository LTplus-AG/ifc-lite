// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A B-spline under an `IfcTrimmedCurve`, sampled on its own.

use super::super::bspline_span::SpanSurface;
use super::super::bspline_weights::LEAST_SUM;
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
/// parameters could have placed the ends. An inconsistent knot count or
/// an unordered or empty domain cannot define the spans for projection.
pub(in super::super) fn sample_bspline_trimmed(
    curve: &DecodedEntity,
    (first, second): (TrimBound, TrimBound),
    sense: bool,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
) -> Result<Vec<Point3<f64>>, Refused> {
    let Some(parsed) = parse_bspline_curve(curve, decoder)?.filter(BSplineCurve::has_valid_spans) else {
        return Ok(match (first, second) {
            (TrimBound::Point(first), TrimBound::Point(second)) => {
                vec![first.into(), second.into()]
            }
            _ => Vec::new(),
        });
    };
    let (lo, hi) = parsed.domain();
    let at = parsed.evaluator(true);
    let on_curve = |bound| match bound {
        TrimBound::Point(p) => (nearest_parameter(&parsed, &p.into()), p.into()),
        TrimBound::Parameter(t) => {
            let t = t.max(lo).min(hi);
            (t, at(t))
        }
    };
    let ((from, start), (to, end)) = (on_curve(first), on_curve(second));
    let closed = (at(lo) - at(hi)).norm() <= tol::ARC_COINCIDENT_REL * extent(&parsed);
    if !closed && from == to {
        return Ok(vec![start, end]); // Nothing lies between them.
    }
    // On a closed curve the sense decides the way round, over the seam if need be.
    let over_seam = closed && if sense { from >= to } else { from <= to };
    let (before, after) = if sense { (hi, lo) } else { (lo, hi) };
    let spans = if !over_seam {
        [(from, to), (to, to)]
    } else if from == before && after == to {
        [(after, before), (to, to)] // From the seam to itself: the whole curve.
    } else {
        [(from, before), (after, to)]
    };
    let tolerance = quality.chord_tolerance(decoder.length_unit_scale());
    let mut points = Vec::new();
    for (a, b) in spans {
        if a != b {
            let from = if points.is_empty() { start } else { at(a) };
            points.extend(sample_between(&parsed, &from, a <= b, Some((a, b)), quality, tolerance, false));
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

impl BSplineCurve {
    // Each nonempty span k uses exactly the controls k-degree..=k. The
    // convex hull bound below needs ordered knots and positive weights.
    fn has_valid_spans(&self) -> bool {
        self.knots.len() == self.control_points.len() + self.degree + 1
            && self.knots.iter().all(|t| t.is_finite())
            && self.knots.windows(2).all(|w| w[0] <= w[1])
            && self.domain().0 < self.domain().1
    }

    // A curve is a surface with a single row. Its local basis divides by
    // every nonzero knot difference. Use it for trims with tiny knot spans
    // that the full table treats as zero, without changing untrimmed meshes.
    pub(super) fn evaluator(&self, trimmed: bool) -> impl Fn(f64) -> Point3<f64> + '_ {
        let narrow = trimmed
            && self.knots.windows(2).any(|w| w[1] > w[0] && w[1] - w[0] < tol::BASIS_EPS)
            && self.has_valid_spans();
        let curve = SpanSurface {
            degrees: (0, self.degree),
            control_points: std::slice::from_ref(&self.control_points),
            columns: self.control_points.len(),
            knots: (&[0.0, 1.0], &self.knots),
            weights: self.weights.as_ref().map(std::slice::from_ref),
        };
        move |t| if narrow { curve.jet(0.5, t).point } else { self.at(t) }
    }
}

/// One positive-weight control point. Interpolating in homogeneous space
/// keeps both the rational curve and its convex hull property.
#[derive(Clone, Copy)]
struct Pole {
    point: Point3<f64>,
    weight: f64,
}

impl Pole {
    fn blend(self, other: Self, t: f64) -> Self {
        if t == 0.0 {
            return self;
        }
        if t == 1.0 {
            return other;
        }
        if self.weight == other.weight {
            return Self { point: self.point.lerp(&other.point, t), weight: self.weight };
        }
        // Rescale before weighting so uniformly tiny weights still interpolate.
        let scale = self.weight.max(other.weight);
        let left = (1.0 - t) * (self.weight / scale);
        let right = t * (other.weight / scale);
        let weight = left + right;
        Self { point: self.point.lerp(&other.point, right / weight), weight: weight * scale }
    }
}

/// Clamp a single span at both ends by knot insertion. The right edge
/// of the first de Boor triangle is the control polygon after inserting
/// the left knot. The left edge of the second gives the Bézier segment.
/// Weights near the bottom of the f64 range are brought up by one power of two:
/// blended there, they lost the ratios between them (#14225).
fn bezier_span(curve: &BSplineCurve, k: usize) -> Vec<Pole> {
    let (degree, knots) = (curve.degree, &curve.knots);
    let (a, b) = (knots[k], knots[k + 1]);
    let weights = curve.weights.as_ref().map(|w| &w[k - degree..=k]);
    let tiny = weights.is_some_and(|w| w.iter().all(|&w| w < LEAST_SUM));
    let scale = if tiny { 1.0 / LEAST_SUM } else { 1.0 };
    let mut row: Vec<_> = (0..=degree)
        .map(|i| Pole {
            point: curve.control_points[k - degree + i],
            weight: weights.map_or(1.0, |w| w[i] * scale),
        })
        .collect();
    let mut segment = row.clone();
    for level in 1..=degree {
        for j in (level..=degree).rev() {
            let lo = knots[k - degree + j];
            let hi = knots[k + 1 + j - level];
            row[j] = row[j - 1].blend(row[j], (a - lo) / (hi - lo));
        }
        segment[degree - level] = row[degree];
    }
    for level in 1..=degree {
        for j in (level..=degree).rev() {
            let hi = knots[k + 1 + j - level];
            segment[j] = segment[j - 1].blend(segment[j], (b - a) / (hi - a));
        }
    }
    segment
}

/// De Casteljau subdivision. Both children include the exact split point.
fn bisect(mut left: Vec<Pole>) -> (Vec<Pole>, Vec<Pole>) {
    let mut right = left.clone();
    let last = left.len() - 1;
    for level in 1..=last {
        for j in (level..=last).rev() {
            left[j] = left[j - 1].blend(left[j], 0.5);
        }
        right[last - level] = left[last];
    }
    (left, right)
}

/// Per trim point, charge one square of the control count per triangle
/// (two for extracting a span, one for splitting it). Initial box scans
/// are bounded by the parser's degree and control count limits.
const MAX_SEARCH_WORK: usize = 40_000_000;

struct Search {
    target: Point3<f64>,
    parameter: f64,
    distance_sq: f64,
    resolution_sq: f64,
    remaining: usize,
}

impl Search {
    fn consider(&mut self, t: f64, point: Point3<f64>) {
        let d = (point - self.target).norm_squared();
        if d < self.distance_sq || (d == self.distance_sq && t < self.parameter) {
            self.parameter = t;
            self.distance_sq = d;
        }
    }

    fn excluded(&self, a: f64, lower: f64) -> bool {
        lower > self.distance_sq + self.resolution_sq || (self.distance_sq == 0.0 && a >= self.parameter)
    }

    // Only charge a span or child once it passes the distance bound.
    fn charge(&mut self, triangles: usize) -> bool {
        if self.remaining < triangles {
            super::super::bspline_budget::note_curve_capped();
            return false;
        }
        self.remaining -= triangles;
        true
    }

    /// A single knot span can have several distance minima. Visit the
    /// nearer child first, but keep its sibling until its own control box
    /// excludes it. Stop at spatial resolution or adjacent parameters.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn visit(&mut self, a: f64, b: f64, segment: Vec<Pole>) -> bool {
        let bounds = |poles: &[Pole]| Aabb3::from_points(poles.iter().map(|c| c.point.coords.into()));
        let mut pending = vec![(a, b, bounds(&segment), segment)];
        while let Some((a, b, hull, poles)) = pending.pop() {
            if self.excluded(a, box_distance_squared(&hull, &self.target)) {
                continue;
            }
            self.consider(a, poles[0].point);
            self.consider(b, poles[poles.len() - 1].point);
            let mid = a.midpoint(b);
            let size: f64 = (0..3).map(|i| (hull.max[i] - hull.min[i]).powi(2)).sum();
            if mid == a || mid == b || size <= self.resolution_sq {
                continue;
            }
            // If the whole hull lies beyond an endpoint's perpendicular
            // plane, no interior point can be nearer. Keep ties at the
            // right endpoint open in case an earlier parameter also fits.
            let first = poles[0].point;
            let last = poles[poles.len() - 1].point;
            if poles.iter().all(|q| (q.point - first).dot(&(first - self.target)) >= 0.0)
                || poles[..poles.len() - 1].iter().all(|q| (q.point - last).dot(&(last - self.target)) > 0.0)
            {
                continue;
            }
            if !self.charge(1) {
                return false;
            }
            let (left, right) = bisect(poles);
            self.consider(mid, right[0].point);
            let l = (a, mid, bounds(&left), left);
            let r = (mid, b, bounds(&right), right);
            if box_distance_squared(&l.2, &self.target) <= box_distance_squared(&r.2, &self.target) {
                pending.extend([r, l]);
            } else {
                pending.extend([l, r]);
            }
        }
        true
    }
}

/// Search the nearest control box first to seed a distance bound, then
/// every other nonempty knot span that can still contain a closer point.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn nearest_parameter(parsed: &BSplineCurve, p: &Point3<f64>) -> f64 {
    let (degree, knots) = (parsed.degree, &parsed.knots);
    let spans = || (degree..parsed.control_points.len()).filter(|&k| knots[k] < knots[k + 1]);
    let bound = |k: usize| {
        let poles = &parsed.control_points[k - degree..=k];
        let hull = Aabb3::from_points(poles.iter().map(|c| c.coords.into()));
        box_distance_squared(&hull, p)
    };
    let mut search = Search {
        target: *p,
        parameter: parsed.domain().0,
        distance_sq: f64::INFINITY,
        resolution_sq: (tol::TRIM_SEARCH_REL * extent(parsed)).powi(2),
        remaining: MAX_SEARCH_WORK / (degree + 1).pow(2),
    };
    let Some((nearest, _)) = spans().map(|k| (k, bound(k))).min_by(|a, b| a.1.total_cmp(&b.1)) else {
        return search.parameter;
    };
    for k in std::iter::once(nearest).chain(spans().filter(|&k| k != nearest)) {
        if search.excluded(knots[k], bound(k)) {
            continue;
        }
        if !search.charge(2) || !search.visit(knots[k], knots[k + 1], bezier_span(parsed, k)) {
            break;
        }
    }
    search.parameter
}

fn box_distance_squared(bounds: &Aabb3, p: &Point3<f64>) -> f64 {
    (0..3)
        .map(|i| (bounds.min[i] - p[i]).max(p[i] - bounds.max[i]).max(0.0).powi(2))
        .sum()
}
