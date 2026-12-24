// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Allocation-free evaluation of a B-spline surface point and its first
//! partials for point inversion: find the knot span, build only its `p + 1`
//! non-zero basis functions and their derivatives (Piegl & Tiller A2.1, A2.2
//! and eq. 2.7), and sum the `(p_u + 1) (p_v + 1)` control points they
//! weight, in homogeneous coordinates for a rational surface.
//!
//! This is not the tessellation evaluator (`bspline.rs`), whose full-width
//! basis table and end margin the untrimmed grid is pinned to; it only finds
//! parameters. Plain `f64` arithmetic in a fixed order, no trigonometry, so
//! native and wasm32 agree bit for bit.

use super::bspline_budget::MAX_BSPLINE_DEGREE;
use super::bspline_weights::rational_point;
use crate::Point3;
use nalgebra::Vector3;

/// Room for every admitted degree.
const WIDE: usize = MAX_BSPLINE_DEGREE + 1;
/// Room for the degrees real surfaces use, so the common case clears and
/// moves eight values, not sixty-five.
const NARROW: usize = 8;

/// The non-zero basis functions at one parameter: `value[r]` and
/// `derivative[r]` belong to control index `first + r`, `r <= degree < W`.
pub(super) struct SpanBasis<const W: usize> {
    pub(super) first: usize,
    pub(super) value: [f64; W],
    pub(super) derivative: [f64; W],
}

/// A basis of either width up to its degree: the first control index, the
/// values and the derivatives.
type Axis<'a> = (usize, &'a [f64], &'a [f64]);

impl<const W: usize> SpanBasis<W> {
    fn axis(&self, degree: usize) -> Axis<'_> {
        (self.first, &self.value[..=degree], &self.derivative[..=degree])
    }
}

/// Whether a point divided by `weight_sum` is the rational surface's: the
/// weights neither overflowed the sum nor were so small that products of
/// theirs were lost below the `f64` range (#14225).
fn holds(weight_sum: f64, point: &Point3<f64>) -> bool {
    /// A product lost beside a sum this large is far below its rounding.
    const LEAST_SUM: f64 = 1e-200;
    weight_sum.abs() >= LEAST_SUM && point.iter().all(|c| c.is_finite())
}

/// The knot span `i` (`knots[i] <= t < knots[i + 1]`, `degree <= i < count`)
/// that holds `t`, with `t` at or past the domain's end in the last span.
/// Malformed knots never index out of range. The caller has checked
/// `knots.len() > count + degree`.
fn find_span(knots: &[f64], degree: usize, count: usize, t: f64) -> usize {
    let last = count - 1;
    if t >= knots[last + 1] {
        return last;
    }
    if t <= knots[degree] {
        return degree;
    }
    let (mut low, mut high) = (degree, last + 1);
    while high - low > 1 {
        let mid = (low + high) / 2;
        if t < knots[mid] {
            high = mid;
        } else {
            low = mid;
        }
    }
    low
}

/// The basis functions of `degree` (below `W`) at `t` over `count` control
/// points, and their first derivatives.
fn span_basis<const W: usize>(knots: &[f64], degree: usize, count: usize, t: f64) -> SpanBasis<W> {
    let p = degree.min(W - 1);
    let span = find_span(knots, p, count, t);
    let mut out = SpanBasis { first: span - p, value: [0.0; W], derivative: [0.0; W] };
    let (mut left, mut right) = ([0.0; W], [0.0; W]);
    let n = &mut out.value;
    n[0] = 1.0;
    // Degree `p - 1` values, for the derivative.
    let mut lower = [0.0; W];
    for j in 1..=p {
        if j == p {
            lower[..p].copy_from_slice(&n[..p]);
        }
        left[j] = t - knots[span + 1 - j];
        right[j] = knots[span + j] - t;
        let mut saved = 0.0;
        for r in 0..j {
            let denom = right[r + 1] + left[j - r];
            let temp = if denom == 0.0 { 0.0 } else { n[r] / denom };
            n[r] = saved + right[r + 1] * temp;
            saved = left[j - r] * temp;
        }
        n[j] = saved;
    }
    if p > 0 {
        // N'_{k,p} = p (N_{k,p-1} / (t_{k+p} - t_k) - N_{k+1,p-1} / (t_{k+p+1} - t_{k+1})),
        // with `lower[r - 1]` = N_{first+r, p-1}.
        let ratio = |value: f64, a: usize, b: usize| {
            let denom = knots[b] - knots[a];
            if denom == 0.0 { 0.0 } else { value / denom }
        };
        for r in 0..=p {
            let k = out.first + r;
            let from_left = if r > 0 { ratio(lower[r - 1], k, k + p) } else { 0.0 };
            let from_right = if r < p { ratio(lower[r], k + 1, k + p + 1) } else { 0.0 };
            out.derivative[r] = p as f64 * (from_left - from_right);
        }
    }
    out
}

/// A B-spline surface's control data, borrowed from its plan.
#[derive(Clone, Copy)]
pub(super) struct SpanSurface<'a> {
    pub(super) degrees: (usize, usize),
    pub(super) control_points: &'a [Vec<Point3<f64>>],
    /// Control points in every row (`n_v`), checked equal when the plan
    /// built this, so an evaluation never rescans the rows.
    pub(super) columns: usize,
    pub(super) knots: (&'a [f64], &'a [f64]),
    pub(super) weights: Option<&'a [Vec<f64>]>,
}

/// A surface point and its partials along u and v.
pub(super) struct Jet {
    pub(super) point: Point3<f64>,
    pub(super) su: Vector3<f64>,
    pub(super) sv: Vector3<f64>,
    /// Whether the sum was taken a second time (`rational_point`).
    pub(super) twice: bool,
}

impl SpanSurface<'_> {
    fn narrow(&self) -> bool {
        self.degrees.0 < NARROW && self.degrees.1 < NARROW
    }

    fn u_basis<const W: usize>(&self, u: f64) -> SpanBasis<W> {
        span_basis(self.knots.0, self.degrees.0, self.control_points.len(), u)
    }

    fn v_basis<const W: usize>(&self, v: f64) -> SpanBasis<W> {
        span_basis(self.knots.1, self.degrees.1, self.columns, v)
    }

    /// Work units one evaluation costs: the two basis builds and the sum.
    pub(super) fn evaluation_work(&self) -> u64 {
        let (p, q) = (self.degrees.0.min(MAX_BSPLINE_DEGREE) as u64 + 1, self.degrees.1.min(MAX_BSPLINE_DEGREE) as u64 + 1);
        p * p + q * q + p * q
    }

    /// Work units a second sum costs on top: 5 (degree 1) to 12 (degree 64)
    /// evaluations, counted in instructions.
    pub(super) fn second_sum_work(&self) -> u64 {
        10 * self.evaluation_work()
    }

    /// The point and partials at `(u, v)` (each inside the knot domain).
    pub(super) fn jet(&self, u: f64, v: f64) -> Jet {
        if self.narrow() {
            self.jet_from::<NARROW>(&self.u_basis(u), &self.v_basis(v))
        } else {
            self.jet_from::<WIDE>(&self.u_basis(u), &self.v_basis(v))
        }
    }

    /// The points at every `(us[i], vs[j])`, row-major in u, one basis per
    /// row and column, and how many of them were summed twice.
    pub(super) fn grid(&self, us: &[f64], vs: &[f64]) -> (Vec<Point3<f64>>, u64) {
        if self.narrow() {
            self.grid_with::<NARROW>(us, vs)
        } else {
            self.grid_with::<WIDE>(us, vs)
        }
    }

    fn grid_with<const W: usize>(&self, us: &[f64], vs: &[f64]) -> (Vec<Point3<f64>>, u64) {
        let v_bases: Vec<SpanBasis<W>> = vs.iter().map(|&v| self.v_basis(v)).collect();
        let (mut out, mut twice) = (Vec::with_capacity(us.len() * vs.len()), 0);
        for &u in us {
            let bu = self.u_basis(u);
            out.extend(v_bases.iter().map(|bv| {
                let (point, again) = self.point_from(&bu, bv);
                twice += u64::from(again);
                point
            }));
        }
        (out, twice)
    }

    /// The point alone from bases already built, summed as [`Self::jet_from`]
    /// sums it, and whether that took a second sum.
    fn point_from<const W: usize>(&self, bu: &SpanBasis<W>, bv: &SpanBasis<W>) -> (Point3<f64>, bool) {
        let (p, q) = (self.degrees.0.min(W - 1), self.degrees.1.min(W - 1));
        let mut s = [0.0; 4];
        for a in 0..=p {
            let Some(row) = self.control_points.get(bu.first + a) else { continue };
            let row_w = self.weights.and_then(|ws| ws.get(bu.first + a));
            let mut r = [0.0; 4];
            for b in 0..=q {
                let Some(cp) = row.get(bv.first + b) else { continue };
                let w = row_w.and_then(|ws| ws.get(bv.first + b)).copied().unwrap_or(1.0);
                let h = [cp.x * w, cp.y * w, cp.z * w, w];
                for k in 0..4 {
                    r[k] += bv.value[b] * h[k];
                }
            }
            for k in 0..4 {
                s[k] += bu.value[a] * r[k];
            }
        }
        let w = if self.weights.is_some() && s[3] != 0.0 { s[3] } else { 1.0 };
        let point = Point3::new(s[0] / w, s[1] / w, s[2] / w);
        if self.weights.is_none() || holds(s[3], &point) {
            return (point, false);
        }
        let jet = Jet { point, su: Vector3::zeros(), sv: Vector3::zeros(), twice: false };
        (self.second_sum(jet, false, [bu.axis(p), bv.axis(q)], false).point, true)
    }

    /// The point and partials from bases already built for `(u, v)`.
    fn jet_from<const W: usize>(&self, bu: &SpanBasis<W>, bv: &SpanBasis<W>) -> Jet {
        let (p, q) = (self.degrees.0.min(W - 1), self.degrees.1.min(W - 1));
        // Homogeneous sums: [x, y, z, w] of S, dS/du and dS/dv.
        let (mut s, mut su, mut sv) = ([0.0; 4], [0.0; 4], [0.0; 4]);
        for a in 0..=p {
            let Some(row) = self.control_points.get(bu.first + a) else { continue };
            let row_w = self.weights.and_then(|ws| ws.get(bu.first + a));
            // The row's sums over v, then weighted by the u basis.
            let (mut r, mut rv) = ([0.0; 4], [0.0; 4]);
            for b in 0..=q {
                let Some(cp) = row.get(bv.first + b) else { continue };
                let w = row_w.and_then(|ws| ws.get(bv.first + b)).copied().unwrap_or(1.0);
                let h = [cp.x * w, cp.y * w, cp.z * w, w];
                for k in 0..4 {
                    r[k] += bv.value[b] * h[k];
                    rv[k] += bv.derivative[b] * h[k];
                }
            }
            for k in 0..4 {
                s[k] += bu.value[a] * r[k];
                su[k] += bu.derivative[a] * r[k];
                sv[k] += bu.value[a] * rv[k];
            }
        }
        let w = if self.weights.is_some() && s[3] != 0.0 { s[3] } else { 1.0 };
        let point = Point3::new(s[0] / w, s[1] / w, s[2] / w);
        let partial = |d: [f64; 4]| {
            let dw = if self.weights.is_some() { d[3] } else { 0.0 };
            Vector3::new((d[0] - dw * point.x) / w, (d[1] - dw * point.y) / w, (d[2] - dw * point.z) / w)
        };
        let jet = Jet { point, su: partial(su), sv: partial(sv), twice: false };
        let point_holds = self.weights.is_none() || holds(s[3], &point);
        if self.weights.is_none() || (point_holds && finite(&jet.su) && finite(&jet.sv)) {
            return jet;
        }
        self.second_sum(jet, point_holds, [bu.axis(p), bv.axis(q)], true)
    }

    /// `jet` with what does not hold in it taken from [`rational_point`],
    /// where that has an answer. One copy serves both widths.
    #[cold]
    #[inline(never)]
    fn second_sum(&self, mut jet: Jet, point_holds: bool, [u, v]: [Axis<'_>; 2], with_partials: bool) -> Jet {
        jet.twice = true;
        let pairs = |first: usize, values: &[f64]| -> Vec<(usize, f64)> { (first..).zip(values.iter().copied()).collect() };
        let (nu, nv) = (pairs(u.0, u.1), pairs(v.0, v.1));
        let (du, dv) = (pairs(u.0, u.2), pairs(v.0, v.2));
        let partials = [(&du[..], &nv[..]), (&nu[..], &dv[..])];
        let partials = if with_partials { &partials[..] } else { &[] };
        let again = rational_point((&nu, &nv), partials, self.control_points, self.weights.unwrap_or_default());
        if let Some((point, [su, sv])) = again {
            // What holds stays; `point_from` has the same point.
            if !point_holds {
                return Jet { point, su, sv, twice: true };
            }
            if !finite(&jet.su) {
                jet.su = su;
            }
            if !finite(&jet.sv) {
                jet.sv = sv;
            }
        }
        jet
    }
}

fn finite(d: &Vector3<f64>) -> bool {
    d.iter().all(|c| c.is_finite())
}

#[cfg(test)]
#[path = "bspline_span_tests.rs"]
mod tests;
