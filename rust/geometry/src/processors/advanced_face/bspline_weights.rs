// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Exact power-of-two scaling for rational B-spline (NURBS) weighted sums.
//!
//! Multiplying every rational weight at an evaluation point by one power of two
//! `2^(-shift)` leaves the curve or surface point unchanged while keeping
//! `sum(|scaled_term|) < 1.0`. That prevents overflow on weights near
//! `f64::MAX` or coordinates near `f64::MAX`, prevents underflow on uniformly
//! tiny weights, and preserves `main`'s exact IEEE-754 bits on ordinary inputs
//! (#14225).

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

/// Smallest exponent `k` with `2^k >= count` (`0` for `count <= 1`).
fn ceil_log2(count: u32) -> i32 {
    if count <= 1 {
        0
    } else {
        (u32::BITS - (count - 1).leading_zeros()) as i32
    }
}

/// Tracks the largest exact base-2 exponent and count of active finite
/// non-zero products in one evaluation sum (#14225).
#[derive(Clone, Copy, Default)]
pub(super) struct ExpTracker {
    max_exp: Option<i32>,
    count: u32,
}

impl ExpTracker {
    fn push(&mut self, exp: i32) {
        self.max_exp = Some(self.max_exp.map_or(exp, |m| m.max(exp)));
        self.count = self.count.saturating_add(1);
    }

    /// Track `a * b` over finite non-zero factors without multiplying them.
    pub(super) fn update2(&mut self, a: f64, b: f64) {
        if a != 0.0 && b != 0.0 && a.is_finite() && b.is_finite() {
            self.push(f64_exp(a) + f64_exp(b));
        }
    }

    /// Track `a * b * c` over finite non-zero factors without multiplying them.
    pub(super) fn update3(&mut self, a: f64, b: f64, c: f64) {
        if a != 0.0 && b != 0.0 && c != 0.0 && a.is_finite() && b.is_finite() && c.is_finite() {
            self.push(f64_exp(a) + f64_exp(b) + f64_exp(c));
        }
    }

    /// Track `a * b * c * d` over finite non-zero factors without multiplying them.
    pub(super) fn update4(&mut self, a: f64, b: f64, c: f64, d: f64) {
        if a != 0.0
            && b != 0.0
            && c != 0.0
            && d != 0.0
            && a.is_finite()
            && b.is_finite()
            && c.is_finite()
            && d.is_finite()
        {
            self.push(f64_exp(a) + f64_exp(b) + f64_exp(c) + f64_exp(d));
        }
    }

    /// Power-of-two shift for `factors`-term products guaranteeing
    /// `sum(|scaled_term|) < 1.0`, so coordinate accumulation retains headroom
    /// and never overflows before division.
    pub(super) fn shift(self, factors: i32) -> i32 {
        match self.max_exp {
            Some(e) => e + factors + ceil_log2(self.count),
            None => 0,
        }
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

/// Evaluate `(a * b * c * d) * 2^(-shift)` without intermediate overflow or
/// underflow.
pub(super) fn scaled_product4(a: f64, b: f64, c: f64, d: f64, shift: i32) -> f64 {
    if !a.is_finite() || !b.is_finite() || !c.is_finite() || !d.is_finite() {
        return ((a * b) * c) * d;
    }
    if a == 0.0 || b == 0.0 || c == 0.0 || d == 0.0 {
        return 0.0;
    }
    let ea = f64_exp(a);
    let eb = f64_exp(b);
    let ec = f64_exp(c);
    let ed = f64_exp(d);
    let ma = scale_pow2(a, -ea);
    let mb = scale_pow2(b, -eb);
    let mc = scale_pow2(c, -ec);
    let md = scale_pow2(d, -ed);
    scale_pow2(((ma * mb) * mc) * md, ea + eb + ec + ed - shift)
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
