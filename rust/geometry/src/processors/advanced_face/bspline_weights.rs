// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Exact power-of-two scaling for rational B-spline (NURBS) weighted sums.
//!
//! Multiplying every rational weight at an evaluation point by one power of two
//! `2^(-shift)` leaves the curve or surface point unchanged while keeping the
//! largest active product near `[1, 2)`. That prevents overflow on weights near
//! `f64::MAX`, prevents underflow on uniformly tiny weights, and preserves
//! `main`'s exact IEEE-754 bits on ordinary inputs (#14225).

/// Unbiased base-2 exponent of a finite non-zero `f64` (exact for normals and
/// subnormals).
fn f64_exp(x: f64) -> i32 {
    let abs = x.abs();
    let biased = ((abs.to_bits() >> 52) & 0x7ff) as i32;
    if biased != 0 {
        biased - 1023
    } else {
        // Subnormal: multiply by 2^54 (exact) to move the leading bit into the
        // normal exponent field.
        let norm = (abs * f64::from_bits(((1023 + 54) as u64) << 52)).to_bits();
        (((norm >> 52) & 0x7ff) as i32) - 1023 - 54
    }
}

/// Multiply `x` by `2^exp` in normal-range steps so large shifts never
/// overflow or underflow the scale factor itself.
pub(super) fn scale_pow2(mut x: f64, mut exp: i32) -> f64 {
    if x == 0.0 || !x.is_finite() || exp == 0 {
        return x;
    }
    const STEP: i32 = 1022;
    let up = f64::from_bits(((1023 + STEP) as u64) << 52);
    let down = f64::from_bits(((1023 - STEP) as u64) << 52);
    while exp > STEP {
        x *= up;
        exp -= STEP;
    }
    while exp < -STEP {
        x *= down;
        exp += STEP;
    }
    if exp != 0 {
        x *= f64::from_bits(((1023 + exp) as u64) << 52);
    }
    x
}

/// Track the largest exact base-2 exponent of `a * b` over finite non-zero
/// factors without multiplying them.
pub(super) fn update_max_exp2(max_exp: &mut Option<i32>, a: f64, b: f64) {
    if a != 0.0 && b != 0.0 && a.is_finite() && b.is_finite() {
        let e = f64_exp(a) + f64_exp(b);
        *max_exp = Some(max_exp.map_or(e, |m| m.max(e)));
    }
}

/// Track the largest exact base-2 exponent of `a * b * c` over finite non-zero
/// factors without multiplying them.
pub(super) fn update_max_exp3(max_exp: &mut Option<i32>, a: f64, b: f64, c: f64) {
    if a != 0.0 && b != 0.0 && c != 0.0 && a.is_finite() && b.is_finite() && c.is_finite() {
        let e = f64_exp(a) + f64_exp(b) + f64_exp(c);
        *max_exp = Some(max_exp.map_or(e, |m| m.max(e)));
    }
}

/// Evaluate `(a * b) * 2^(-shift)` without intermediate overflow or underflow.
pub(super) fn scaled_product2(a: f64, b: f64, shift: i32) -> f64 {
    if !a.is_finite() || !b.is_finite() {
        return a * b;
    }
    if a == 0.0 || b == 0.0 {
        return 0.0;
    }
    let ea = f64_exp(a);
    let eb = f64_exp(b);
    let ma = scale_pow2(a, -ea);
    let mb = scale_pow2(b, -eb);
    scale_pow2(ma * mb, ea + eb - shift)
}

/// Evaluate `(a * b * c) * 2^(-shift)` without intermediate overflow or
/// underflow.
pub(super) fn scaled_product3(a: f64, b: f64, c: f64, shift: i32) -> f64 {
    if !a.is_finite() || !b.is_finite() || !c.is_finite() {
        return a * b * c;
    }
    if a == 0.0 || b == 0.0 || c == 0.0 {
        return 0.0;
    }
    let ea = f64_exp(a);
    let eb = f64_exp(b);
    let ec = f64_exp(c);
    let ma = scale_pow2(a, -ea);
    let mb = scale_pow2(b, -eb);
    let mc = scale_pow2(c, -ec);
    scale_pow2((ma * mb) * mc, ea + eb + ec - shift)
}

/// Whether a sum of weighted basis values is a real denominator, given `size`,
/// the sum of their magnitudes. Weights of both signs can cancel and leave only
/// rounding, which is measured against `size`: a fixed floor also dropped small
/// weights that are valid (#14225). Terms of one sign have `sum == size`.
pub(super) fn is_denominator(sum: f64, size: f64) -> bool {
    /// Above the rounding of one basis build and one sum at any admitted
    /// degree. Unit: `f64::EPSILON` times `size`.
    const CANCEL_ULPS: f64 = 16.0;
    sum.abs() > CANCEL_ULPS * f64::EPSILON * size
}
