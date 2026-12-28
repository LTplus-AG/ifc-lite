// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A rational B-spline surface at any weights `f64` can hold (#14225).
//!
//! Only the ratios of the weights matter, but near an end of the `f64` range
//! `basis * weight * point` overflows or vanishes. No scale for the weights
//! mends that: the largest one may have no say at this parameter, and a partial
//! over a knot range of 1e-160 or 1e160 lives far from its point. So where the
//! evaluators' own sum fails, the trim evaluator's is taken again, the same
//! operations in the same order, over numbers whose exponent has no end. A
//! rounding does not depend on the exponent: wherever `f64` was enough, the
//! result has the same bits. Integer arithmetic and powers of two only, so
//! native and wasm32 agree.

use super::bspline_budget::MAX_BSPLINE_DEGREE;
use crate::Point3;
use nalgebra::Vector3;

/// 2^-664, about 1e-200. A product lost beside a sum this large is far below its
/// rounding, and sums of products up to its inverse stay finite.
pub(super) const LEAST_SUM: f64 = f64::from_bits((1023 - 664) << 52);

/// Control indices along one axis with their basis values or derivatives.
pub(super) type AxisBasis = [(usize, f64)];

/// `mantissa * 2^exponent`. The mantissa of a value or product is 0 or within
/// a few powers of two of 1; only a sum that cancels makes it small.
#[derive(Clone, Copy)]
struct Wide {
    mantissa: f64,
    exponent: i32,
}

/// `2^exponent`: infinite above the `f64` range, 0 below its normal numbers.
fn power_of_two(exponent: i32) -> f64 {
    f64::from_bits(((exponent.clamp(-1023, 1024) + 1023) as u64) << 52)
}

impl Wide {
    const ZERO: Self = Self { mantissa: 0.0, exponent: 0 };

    fn new(value: f64) -> Self {
        const FIELD: u64 = 0x7ff << 52;
        if value == 0.0 || !value.is_finite() {
            return Self { mantissa: value, exponent: 0 };
        }
        // A subnormal has no exponent field of its own.
        let (value, shift) = if value.abs() < f64::MIN_POSITIVE { (value * power_of_two(64), 64) } else { (value, 0) };
        let bits = value.to_bits();
        Self {
            mantissa: f64::from_bits(bits & !FIELD | 1023 << 52),
            exponent: ((bits & FIELD) >> 52) as i32 - 1023 - shift,
        }
    }

    fn times(self, other: Self) -> Self {
        Self { mantissa: self.mantissa * other.mantissa, exponent: self.exponent + other.exponent }
    }

    fn add(&mut self, other: Self) {
        if other.mantissa == 0.0 {
            return;
        }
        // A sum of 0 has no exponent to measure the next term by.
        let shift = other.exponent - self.exponent;
        *self = if self.mantissa == 0.0 {
            other
        } else if shift > 0 {
            Self { mantissa: self.mantissa * power_of_two(-shift) + other.mantissa, exponent: other.exponent }
        } else {
            Self { mantissa: self.mantissa + other.mantissa * power_of_two(shift), exponent: self.exponent }
        };
    }

    /// `self / other` as an `f64`, in two steps: the difference of two
    /// exponents can pass the range of one power.
    fn over(self, other: Self) -> f64 {
        let exponent = self.exponent - other.exponent;
        let half = exponent / 2;
        self.mantissa / other.mantissa * power_of_two(half) * power_of_two(exponent - half)
    }
}

/// `sum(N_i N_j w_ij (x, y, z, 1))`, a row at a time as `SpanSurface` sums it.
/// A missing weight is 1, as in the evaluators.
#[inline(never)]
fn homogeneous(u: &AxisBasis, v: &AxisBasis, control_points: &[Vec<Point3<f64>>], weights: &[Vec<f64>]) -> [Wide; 4] {
    let mut sum = [Wide::ZERO; 4];
    for &(i, n_i) in u {
        let Some(row) = control_points.get(i) else { continue };
        let mut along = [Wide::ZERO; 4];
        for &(j, n_j) in v {
            let Some(cp) = row.get(j) else { continue };
            let (n_j, w) = (Wide::new(n_j), Wide::new(weights.get(i).and_then(|row| row.get(j)).copied().unwrap_or(1.0)));
            for (total, h) in along.iter_mut().zip([cp.x, cp.y, cp.z, 1.0]) {
                total.add(n_j.times(Wide::new(h).times(w)));
            }
        }
        for (total, r) in sum.iter_mut().zip(along) {
            total.add(Wide::new(n_i).times(r));
        }
    }
    sum
}

/// The surface point, and its partials along u and v for the basis
/// derivatives in `partials` (a `(u, v)` pair of axes each), 0 without them.
///
/// `None` when this sum has no answer either, and the caller's own stands: the
/// weights add up to 0, or the point is not finite. Also for more basis values
/// than a degree gives, or negative ones: malformed knots, whose sum may be only
/// the rounding of what cancelled, and whose work would have no bound here.
#[cold]
#[inline(never)]
pub(super) fn rational_point(
    (u, v): (&AxisBasis, &AxisBasis),
    partials: &[(&AxisBasis, &AxisBasis)],
    control_points: &[Vec<Point3<f64>>],
    weights: &[Vec<f64>],
) -> Option<(Point3<f64>, [Vector3<f64>; 2])> {
    if [u, v].iter().any(|axis| axis.len() > MAX_BSPLINE_DEGREE + 1 || axis.iter().any(|&(_, n)| n < 0.0)) {
        return None;
    }
    let s = homogeneous(u, v, control_points, weights);
    let w = s[3];
    let point = Point3::new(s[0].over(w), s[1].over(w), s[2].over(w));
    if w.mantissa == 0.0 || !point.iter().all(|c| c.is_finite()) {
        return None;
    }
    let mut slopes = [Vector3::zeros(); 2];
    for (slope, (u, v)) in slopes.iter_mut().zip(partials) {
        let d = homogeneous(u, v, control_points, weights);
        let along = |k: usize| {
            let mut slope = d[k];
            slope.add(d[3].times(Wide::new(-point[k])));
            slope.over(w)
        };
        *slope = Vector3::new(along(0), along(1), along(2));
    }
    Some((point, slopes))
}
