// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Transition curves beside the clothoid: the polynomial, cosine and sine
//! spirals, and `IfcPolynomialCurve` (the cubic parabola), #16116.
//!
//! A spiral is its heading over arc length, `heading(s) = ∫κ ds`, and the
//! walker integrates `(cos, sin)` of it exactly as it does for a clothoid.
//! IFC 4.3.2.0 gives every term `A` of a spiral as a length:
//!
//! - §8.9.3.60, .72, .63 (second, third, seventh order), figures A and C:
//!   `κ = Σ Aₙ·sⁿ / |Aₙ|ⁿ⁺²` for odd `n` and `Σ sⁿ / Aₙⁿ⁺¹` for even `n`,
//!   which are both `sign(Aₙ)·sⁿ / |Aₙ|ⁿ⁺¹`.
//! - §8.9.3.24 (cosine): `κ = 1/A₀ + cos(πs/L)/A₁`.
//! - §8.9.3.64 (sine): `θ = s/A₀ + sign(A₁)·(s/A₁)²/2 - L/(2πA₂)·(cos(2πs/L) - 1)`.
//!   The curvature printed below it is not the derivative of that heading (its
//!   terms are not 1/length); the heading agrees with the curvature of
//!   SINECURVE in §8.7.2.2.
//!
//! `L` is the "full length of segment" (§8.7.2.2, table B), so a cosine or
//! sine spiral depends on the `SegmentLength` of the segment that uses it. The
//! file has no other field for it: a segment that is only a piece of a longer
//! wave cannot say so, and is drawn as a whole one.

use ifc_lite_core::{slot, AttributeValue, DecodedEntity, IfcType};
use nalgebra::Vector2;

use super::interval_steps;

/// Highest order of a polynomial, in `s` or in the curve parameter, plus one.
const TERMS: usize = 8;

fn horner(terms: &[f64; TERMS], s: f64) -> f64 {
    terms.iter().rev().fold(0.0, |sum, term| sum * s + term)
}

pub(super) struct Spiral {
    /// `heading / s` of the polynomial part, lowest order first.
    terms: [f64; TERMS],
    /// Curvature amplitude and angular frequency of the cosine or sine term.
    amplitude: f64,
    frequency: f64,
    sine: bool,
}

impl Spiral {
    /// `None` when a required term is missing, or a given one is not a usable
    /// length. An omitted optional term (`$`) adds no curvature.
    pub(super) fn read(parent: &DecodedEntity, segment_length: f64) -> Option<Self> {
        // The attributes after Position run from the highest order down to the
        // constant. The cosine or sine term stands first, above the others.
        let (count, half_waves) = match parent.ifc_type {
            IfcType::IfcSecondOrderPolynomialSpiral => (3, 0.0),
            IfcType::IfcThirdOrderPolynomialSpiral => (4, 0.0),
            IfcType::IfcSeventhOrderPolynomialSpiral => (8, 0.0),
            IfcType::IfcCosineSpiral => (2, 1.0),
            IfcType::IfcSineSpiral => (3, 2.0),
            _ => return None,
        };
        let mut spiral =
            Self { terms: [0.0; TERMS], amplitude: 0.0, frequency: 1.0, sine: half_waves == 2.0 };
        let position = slot::IfcSpiral::POSITION.index();
        for i in 1..=count {
            let order = count - i;
            let value = match parent.attr(position + i) {
                None | Some(AttributeValue::Null) if i > 1 => continue,
                value => value?.as_float().filter(|a| a.is_finite() && *a != 0.0)?,
            };
            if i == 1 && half_waves > 0.0 {
                // A zero-length closing marker has no wave to draw.
                if segment_length != 0.0 {
                    spiral.amplitude = 1.0 / value;
                    spiral.frequency = half_waves * std::f64::consts::PI / segment_length.abs();
                }
            } else {
                let power = order as i32 + 1;
                spiral.terms[order] = value.signum() / (value.abs().powi(power) * power as f64);
            }
        }
        Some(spiral)
    }

    pub(super) fn heading(&self, s: f64) -> f64 {
        let heading = horner(&self.terms, s) * s;
        if self.amplitude == 0.0 {
            return heading;
        }
        let (sin, cos) = (self.frequency * s).sin_cos();
        let wave = if self.sine { 1.0 - cos } else { sin };
        heading + self.amplitude / self.frequency * wave
    }
}

/// `x(t)`, `y(t)` of an `IfcPolynomialCurve` and their derivatives. Its
/// parameter is not a length, so `advance` converts the authored lengths.
pub(super) struct Polynomial {
    point: [[f64; TERMS]; 2],
    tangent: [[f64; TERMS]; 2],
}

impl Polynomial {
    /// `None` for anything but a readable plan curve of at most seventh order.
    pub(super) fn read(parent: &DecodedEntity) -> Option<Self> {
        let list = |at: slot::Slot<slot::kind::List>| -> Option<[f64; TERMS]> {
            let mut terms = [0.0; TERMS];
            let values = parent.list_at(at)?;
            if values.is_empty() { return None; }
            for (i, value) in values.iter().enumerate() {
                let value = value.as_float().filter(|v| v.is_finite())?;
                match terms.get_mut(i) {
                    Some(term) => *term = value,
                    None if value == 0.0 => {}
                    None => return None,
                }
            }
            Some(terms)
        };
        let z = parent.attr(slot::IfcPolynomialCurve::COEFFICIENTS_Z);
        if z.is_some_and(|z| !z.is_null())
            && list(slot::IfcPolynomialCurve::COEFFICIENTS_Z)?.iter().any(|c| *c != 0.0)
        {
            return None;
        }
        let point = [
            list(slot::IfcPolynomialCurve::COEFFICIENTS_X)?,
            list(slot::IfcPolynomialCurve::COEFFICIENTS_Y)?,
        ];
        let tangent = point.map(|terms| {
            let mut slopes = [0.0; TERMS];
            for (i, slope) in slopes.iter_mut().enumerate().take(TERMS - 1) {
                *slope = terms[i + 1] * (i + 1) as f64;
            }
            slopes
        });
        Some(Self { point, tangent })
    }

    /// A constant derivative needs only the two endpoints, even when tilted.
    pub(super) fn is_linear(&self) -> bool {
        self.tangent.iter().all(|terms| terms[1..].iter().all(|&v| v == 0.0))
    }

    fn tangent(&self, t: f64) -> Vector2<f64> {
        Vector2::from(self.tangent.each_ref().map(|terms| horner(terms, t)))
    }

    pub(super) fn point(&self, t: f64) -> Vector2<f64> {
        Vector2::from(self.point.each_ref().map(|terms| horner(terms, t)))
    }

    pub(super) fn heading(&self, t: f64) -> f64 {
        let d = self.tangent(t);
        d.y.atan2(d.x)
    }

    /// Parameter change per unit of arc length.
    pub(super) fn rate(&self, t: f64) -> f64 {
        1.0 / self.tangent(t).norm()
    }

    /// The parameter an arc length `length` past `t`: Runge-Kutta over the
    /// same steps that Simpson's rule takes on a spiral.
    pub(super) fn advance(&self, mut t: f64, length: f64, step: f64) -> f64 {
        let n = interval_steps(0.0, length, step);
        #[cfg(test)]
        super::budget::count_integrated(n);
        let h = length / n as f64;
        for _ in 0..n {
            let a = self.rate(t);
            let b = self.rate(t + 0.5 * h * a);
            let c = self.rate(t + 0.5 * h * b);
            let d = self.rate(t + h * c);
            t += h / 6.0 * (a + 2.0 * (b + c) + d);
        }
        t
    }
}
