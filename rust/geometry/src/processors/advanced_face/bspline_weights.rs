// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A rational B-spline surface at any weights `f64` can hold (#14225).
//!
//! Both surface evaluators sum `basis * weight * point` as they stand and keep
//! that result while it can be trusted. Weights near an end of the `f64` range
//! overflow the sum or lose it, although the surface is an ordinary one: only
//! the ratios of the weights matter. Then this sum decides.
//!
//! No single scale for the weights works. The largest weight may have no say
//! at this parameter, and a partial has its own largest term, which a knot
//! range of 1e-160 or 1e160 moves far from the point's. So each sum adds up
//! the exponents of its products first and scales by its own largest one; the
//! exponents meet again in the quotient. Integer arithmetic and powers of two
//! only, so native and wasm32 agree bit for bit.

use crate::Point3;
use nalgebra::Vector3;

/// Control indices along one axis with their basis values or derivatives.
pub(super) type AxisBasis = [(usize, f64)];

/// A finite, non-zero value as `mantissa * 2^exponent`, `1 <= |mantissa| < 2`.
fn split(value: f64) -> (f64, i32) {
    const FIELD: u64 = 0x7ff << 52;
    // A subnormal has no exponent field of its own.
    let (value, shift) = if value.abs() < f64::MIN_POSITIVE { (value * power_of_two(64), 64) } else { (value, 0) };
    let bits = value.to_bits();
    let exponent = ((bits & FIELD) >> 52) as i32 - 1023 - shift;
    (f64::from_bits(bits & !FIELD | 1023 << 52), exponent)
}

/// `2^exponent`, held at the ends of the normal range.
fn power_of_two(exponent: i32) -> f64 {
    f64::from_bits(((exponent.clamp(-1022, 1023) + 1023) as u64) << 52)
}

/// A rational surface's control points and weights.
#[derive(Clone, Copy)]
struct Net<'a> {
    control_points: &'a [Vec<Point3<f64>>],
    weights: &'a [Vec<f64>],
}

/// `sum(N_i N_j w_ij (P_ij - anchor, 1))`, times `2^-exponent`.
struct Sum {
    value: [f64; 4],
    /// The sum of the magnitudes `value[3]` adds up.
    size: f64,
    exponent: i32,
}

impl<'a> Net<'a> {
    /// Every product `N_i N_j w_ij` that is not 0, as mantissa and exponent,
    /// with its control point. A missing weight is 1, as in the evaluators.
    fn products(self, u: &'a AxisBasis, v: &'a AxisBasis) -> impl Iterator<Item = (f64, i32, &'a Point3<f64>)> {
        u.iter().filter_map(move |&(i, n_i)| Some((i, n_i, self.control_points.get(i)?))).flat_map(move |(i, n_i, row)| {
            v.iter().filter_map(move |&(j, n_j)| {
                let w = self.weights.get(i).and_then(|row| row.get(j)).copied().unwrap_or(1.0);
                let point = row.get(j)?;
                if n_i == 0.0 || n_j == 0.0 || w == 0.0 {
                    return None;
                }
                let ((a, ea), (b, eb), (c, ec)) = (split(n_i), split(n_j), split(w));
                Some((a * b * c, ea + eb + ec, point))
            })
        })
    }

    /// The largest exponent of a product, and its control point. `None` when
    /// every product is 0.
    fn heaviest(self, u: &'a AxisBasis, v: &'a AxisBasis) -> Option<(i32, &'a Point3<f64>)> {
        self.products(u, v).map(|(_, e, point)| (e, point)).max_by_key(|&(e, _)| e)
    }

    fn sum(self, u: &'a AxisBasis, v: &'a AxisBasis, anchor: &Point3<f64>) -> Option<Sum> {
        // The products stay below 2^-13, so thousands of them add up to no
        // more than the largest control point.
        let exponent = self.heaviest(u, v)?.0 + 16;
        let mut out = Sum { value: [0.0; 4], size: 0.0, exponent };
        for (mantissa, e, point) in self.products(u, v) {
            let weighted = mantissa * power_of_two(e - exponent);
            let from = point - anchor;
            for (total, h) in out.value.iter_mut().zip([from.x, from.y, from.z, 1.0]) {
                *total += weighted * h;
            }
            out.size += weighted.abs();
        }
        Some(out)
    }
}

/// The surface point, and its partials along u and v for the basis
/// derivatives in `partials` (a `(u, v)` pair of axes each).
///
/// Control points are taken from the heaviest one here. Where that one decides
/// alone, the quotient rule would subtract two equal large terms and leave
/// their rounding as the partial; measured from it, both are small.
///
/// `None` when this sum has no answer either, and the caller's own stands: no
/// product differs from 0, products of both signs (malformed knots) cancel to
/// their rounding, or the point is not finite.
#[cold]
#[inline(never)]
pub(super) fn rational_point<const N: usize>(
    (u, v): (&AxisBasis, &AxisBasis),
    partials: [(&AxisBasis, &AxisBasis); N],
    control_points: &[Vec<Point3<f64>>],
    weights: &[Vec<f64>],
) -> Option<(Point3<f64>, [Vector3<f64>; N])> {
    /// Above the rounding of one basis build and one sum at any admitted
    /// degree. Unit: `f64::EPSILON` times the size of the sum.
    const CANCEL_ULPS: f64 = 16.0;
    let net = Net { control_points, weights };
    let (_, anchor) = net.heaviest(u, v)?;
    let s = net.sum(u, v, anchor)?;
    let w = s.value[3];
    let from = Vector3::new(s.value[0] / w, s.value[1] / w, s.value[2] / w);
    let point = anchor + from;
    if w.abs() <= CANCEL_ULPS * f64::EPSILON * s.size || !point.iter().all(|c| c.is_finite()) {
        return None;
    }
    let partials = partials.map(|(u, v)| {
        let Some(d) = net.sum(u, v, anchor) else { return Vector3::zeros() };
        // In two steps: the exponents of six factors can pass one power's range.
        let scale = d.exponent - s.exponent;
        let (half, rest) = (power_of_two(scale / 2), power_of_two(scale - scale / 2));
        let along = |k: usize| (d.value[k] - d.value[3] * from[k]) / w * half * rest;
        Vector3::new(along(0), along(1), along(2))
    });
    Some((point, partials))
}

#[cfg(test)]
#[path = "bspline_weights_tests.rs"]
mod tests;
