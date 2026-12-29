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
use super::bspline_weights::{is_denominator, scale_pow2, scaled_product3, scaled_product4, ExpTracker};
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

    /// The point and partials at `(u, v)` (each inside the knot domain).
    pub(super) fn jet(&self, u: f64, v: f64) -> Jet {
        if self.narrow() {
            self.jet_from::<NARROW>(&self.u_basis(u), &self.v_basis(v))
        } else {
            self.jet_from::<WIDE>(&self.u_basis(u), &self.v_basis(v))
        }
    }

    /// The points at every `(us[i], vs[j])`, row-major in u, one basis per
    /// row and column.
    pub(super) fn grid(&self, us: &[f64], vs: &[f64]) -> Vec<Point3<f64>> {
        if self.narrow() {
            self.grid_with::<NARROW>(us, vs)
        } else {
            self.grid_with::<WIDE>(us, vs)
        }
    }

    fn grid_with<const W: usize>(&self, us: &[f64], vs: &[f64]) -> Vec<Point3<f64>> {
        let v_bases: Vec<SpanBasis<W>> = vs.iter().map(|&v| self.v_basis(v)).collect();
        let mut out = Vec::with_capacity(us.len() * vs.len());
        for &u in us {
            let bu = self.u_basis(u);
            out.extend(v_bases.iter().map(|bv| self.point_from(&bu, bv)));
        }
        out
    }

    /// The point alone from bases already built, summed as [`Self::jet_from`]
    /// sums it.
    fn point_from<const W: usize>(&self, bu: &SpanBasis<W>, bv: &SpanBasis<W>) -> Point3<f64> {
        if let Some(weights) = self.weights {
            return self.rational_point(bu, bv, weights).0;
        }
        let (p, q) = (self.degrees.0.min(W - 1), self.degrees.1.min(W - 1));
        let mut s = [0.0; 3];
        for a in 0..=p {
            let Some(row) = self.control_points.get(bu.first + a) else { continue };
            let mut r = [0.0; 3];
            for b in 0..=q {
                let Some(cp) = row.get(bv.first + b) else { continue };
                let nb = bv.value[b];
                r[0] += nb * cp.x;
                r[1] += nb * cp.y;
                r[2] += nb * cp.z;
            }
            let na = bu.value[a];
            for k in 0..3 {
                s[k] += na * r[k];
            }
        }
        Point3::new(s[0], s[1], s[2])
    }

    /// Evaluate a rational surface point, scaling active `N_u * N_v * w` terms
    /// by a single power of two `2^(-shift)` so extreme weights never overflow
    /// or underflow (#14225). Returns `(point, weight_sum, shift)` where
    /// `weight_sum` is `0.0` when the denominator cancelled or was empty.
    fn rational_point<const W: usize>(
        &self,
        bu: &SpanBasis<W>,
        bv: &SpanBasis<W>,
        weights: &[Vec<f64>],
    ) -> (Point3<f64>, f64, i32) {
        let (p, q) = (self.degrees.0.min(W - 1), self.degrees.1.min(W - 1));
        let mut exp = ExpTracker::default();
        for a in 0..=p {
            let Some(row) = self.control_points.get(bu.first + a) else { continue };
            let row_w = weights.get(bu.first + a);
            let nu = bu.value[a];
            for b in 0..=q {
                if row.get(bv.first + b).is_none() {
                    continue;
                }
                let w = row_w.and_then(|ws| ws.get(bv.first + b)).copied().unwrap_or(1.0);
                exp.update3(nu, bv.value[b], w);
            }
        }
        let shift = exp.shift(3);
        let mut s = [0.0; 3];
        let (mut w_sum, mut w_size) = (0.0, 0.0);
        for a in 0..=p {
            let Some(row) = self.control_points.get(bu.first + a) else { continue };
            let row_w = weights.get(bu.first + a);
            let nu = bu.value[a];
            for b in 0..=q {
                let Some(cp) = row.get(bv.first + b) else { continue };
                let w = row_w.and_then(|ws| ws.get(bv.first + b)).copied().unwrap_or(1.0);
                let term = scaled_product3(nu, bv.value[b], w, shift);
                if term != 0.0 {
                    s[0] += term * cp.x;
                    s[1] += term * cp.y;
                    s[2] += term * cp.z;
                    w_sum += term;
                    w_size += term.abs();
                }
            }
        }
        if is_denominator(w_sum, w_size) {
            (Point3::new(s[0] / w_sum, s[1] / w_sum, s[2] / w_sum), w_sum, shift)
        } else {
            let point = Point3::new(scale_pow2(s[0], shift), scale_pow2(s[1], shift), scale_pow2(s[2], shift));
            (point, 0.0, shift)
        }
    }

    /// Evaluate one rational surface partial `sum(fa * fb * w * (P - point)) / W`,
    /// scaling each coordinate axis independently over nonzero `cp[k] - point[k]`
    /// terms by `2^(-d_shift[k])` and restoring `2^(d_shift[k] - w_shift)` after
    /// dividing by `w_sum` (#14225).
    fn rational_partial<const W: usize>(
        &self,
        first: (usize, usize),
        factors: (&[f64; W], &[f64; W]),
        weights: &[Vec<f64>],
        point: Point3<f64>,
        denom: (f64, i32),
    ) -> Vector3<f64> {
        let (p, q) = (self.degrees.0.min(W - 1), self.degrees.1.min(W - 1));
        let (fa, fb) = factors;
        let mut exps = [ExpTracker::default(); 3];
        for a in 0..=p {
            let Some(row) = self.control_points.get(first.0 + a) else { continue };
            let f_a = fa[a];
            if f_a == 0.0 {
                continue;
            }
            let row_w = weights.get(first.0 + a);
            for b in 0..=q {
                let Some(cp) = row.get(first.1 + b) else { continue };
                let f_b = fb[b];
                if f_b == 0.0 {
                    continue;
                }
                let w = row_w.and_then(|ws| ws.get(first.1 + b)).copied().unwrap_or(1.0);
                let deltas = [cp.x - point.x, cp.y - point.y, cp.z - point.z];
                for (exp, &delta) in exps.iter_mut().zip(&deltas) {
                    if delta != 0.0 {
                        exp.update4(f_a, f_b, w, delta);
                    }
                }
            }
        }
        let d_shift = [exps[0].shift(4), exps[1].shift(4), exps[2].shift(4)];
        let mut num = [0.0; 3];
        for a in 0..=p {
            let Some(row) = self.control_points.get(first.0 + a) else { continue };
            let f_a = fa[a];
            if f_a == 0.0 {
                continue;
            }
            let row_w = weights.get(first.0 + a);
            for b in 0..=q {
                let Some(cp) = row.get(first.1 + b) else { continue };
                let f_b = fb[b];
                if f_b == 0.0 {
                    continue;
                }
                let w = row_w.and_then(|ws| ws.get(first.1 + b)).copied().unwrap_or(1.0);
                let deltas = [cp.x - point.x, cp.y - point.y, cp.z - point.z];
                for ((sum, &delta), &shift) in num.iter_mut().zip(&deltas).zip(&d_shift) {
                    if delta != 0.0 {
                        *sum += scaled_product4(f_a, f_b, w, delta, shift);
                    }
                }
            }
        }
        let (w_sum, w_shift) = denom;
        if w_sum == 0.0 {
            return Vector3::new(
                scale_pow2(num[0], d_shift[0]),
                scale_pow2(num[1], d_shift[1]),
                scale_pow2(num[2], d_shift[2]),
            );
        }
        Vector3::new(
            scale_pow2(num[0] / w_sum, d_shift[0] - w_shift),
            scale_pow2(num[1] / w_sum, d_shift[1] - w_shift),
            scale_pow2(num[2] / w_sum, d_shift[2] - w_shift),
        )
    }

    /// The point and partials from bases already built for `(u, v)`.
    fn jet_from<const W: usize>(&self, bu: &SpanBasis<W>, bv: &SpanBasis<W>) -> Jet {
        if let Some(weights) = self.weights {
            let (point, w_sum, w_shift) = self.rational_point(bu, bv, weights);
            let first = (bu.first, bv.first);
            let su = self.rational_partial(first, (&bu.derivative, &bv.value), weights, point, (w_sum, w_shift));
            let sv = self.rational_partial(first, (&bu.value, &bv.derivative), weights, point, (w_sum, w_shift));
            return Jet { point, su, sv };
        }
        let (p, q) = (self.degrees.0.min(W - 1), self.degrees.1.min(W - 1));
        let (mut s, mut su, mut sv) = ([0.0; 3], [0.0; 3], [0.0; 3]);
        for a in 0..=p {
            let Some(row) = self.control_points.get(bu.first + a) else { continue };
            let (mut r, mut rv) = ([0.0; 3], [0.0; 3]);
            for b in 0..=q {
                let Some(cp) = row.get(bv.first + b) else { continue };
                let (nb, db) = (bv.value[b], bv.derivative[b]);
                r[0] += nb * cp.x;
                r[1] += nb * cp.y;
                r[2] += nb * cp.z;
                rv[0] += db * cp.x;
                rv[1] += db * cp.y;
                rv[2] += db * cp.z;
            }
            let (na, da) = (bu.value[a], bu.derivative[a]);
            for k in 0..3 {
                s[k] += na * r[k];
                su[k] += da * r[k];
                sv[k] += na * rv[k];
            }
        }
        Jet {
            point: Point3::new(s[0], s[1], s[2]),
            su: Vector3::new(su[0], su[1], su[2]),
            sv: Vector3::new(sv[0], sv[1], sv[2]),
        }
    }
}

#[cfg(test)]
#[path = "bspline_span_tests.rs"]
mod tests;
