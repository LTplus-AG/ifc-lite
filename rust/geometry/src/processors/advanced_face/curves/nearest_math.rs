// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Enclosures for rational Bézier control points. Keep independent exponents
//! for Xw, Yw, Zw and w until projection. A tiny share of a huge coordinate
//! can matter even if the share itself would underflow (#14574).

/// `[lo, hi] × 2^exp`. Aligning two intervals can discard a tiny term, so
/// round outwards even when its rounded contribution is zero.
#[derive(Clone, Copy)]
struct Range {
    lo: f64,
    hi: f64,
    exp: i32,
}

/// Normal powers of two. Callers enclose any discarded subnormal terms.
pub(super) fn pow2(exp: i32) -> f64 {
    if exp < -1022 {
        0.0
    } else {
        f64::from_bits(((exp + 1023) as u64) << 52)
    }
}

impl Range {
    const ZERO: Self = Self {
        lo: 0.0,
        hi: 0.0,
        exp: 0,
    };
    const ONE: Self = Self {
        lo: 1.0,
        hi: 1.0,
        exp: 0,
    };
    const HALF: Self = Self {
        lo: 1.0,
        hi: 1.0,
        exp: -1,
    };

    fn exact(x: f64) -> Self {
        Self::new(x, x, 0)
    }

    fn new(lo: f64, hi: f64, exp: i32) -> Self {
        let largest = lo.abs().max(hi.abs());
        if largest == 0.0 {
            return Self::ZERO;
        }
        if largest < f64::MIN_POSITIVE {
            return Self::new(lo * pow2(64), hi * pow2(64), exp - 64);
        }
        let shift = ((largest.to_bits() >> 52) as i32 - 1023).min(1022);
        let factor = pow2(-shift);
        let (a, b) = (lo * factor, hi * factor);
        Self {
            lo: if a / factor == lo { a } else { a.next_down() },
            hi: if b / factor == hi { b } else { b.next_up() },
            exp: exp + shift,
        }
    }

    fn zero(self) -> bool {
        self.lo == 0.0 && self.hi == 0.0
    }

    fn plus(self, b: Self) -> Self {
        if self.zero() {
            return b;
        }
        if b.zero() {
            return self;
        }
        let exp = self.exp.max(b.exp);
        let (l, r) = (pow2(self.exp - exp), pow2(b.exp - exp));
        let lo = self.lo * l + b.lo * r;
        let hi = self.hi * l + b.hi * r;
        // Preserve exact dyadic midpoints, especially coincident points and
        // exact cancellations. TwoSum's residual vanishes iff the sum is exact.
        if self.lo == self.hi && b.lo == b.hi && l != 0.0 && r != 0.0 {
            let a = self.lo * l;
            let v = lo - a;
            if (a - (lo - v)) + (b.lo * r - v) == 0.0 {
                return Self::new(lo, lo, exp);
            }
        }
        // A lost aligned addend can exceed one ulp near a zero interval
        // endpoint. Each normalized mantissa has magnitude below four.
        let pad = if l == 0.0 || r == 0.0 {
            4.0 * f64::MIN_POSITIVE
        } else if l < 1.0 || r < 1.0 {
            f64::from_bits(1)
        } else {
            0.0
        };
        Self::new((lo - pad).next_down(), (hi + pad).next_up(), exp)
    }

    /// The multiplier here is always nonnegative.
    fn times(self, factor: Self) -> Self {
        if factor.zero() || self.zero() {
            return Self::ZERO;
        }
        let exp = self.exp + factor.exp;
        if factor.lo == 1.0 && factor.hi == 1.0 {
            return Self { exp, ..self };
        }
        let lo = self.lo * if self.lo < 0.0 { factor.hi } else { factor.lo };
        let hi = self.hi * if self.hi < 0.0 { factor.lo } else { factor.hi };
        Self::new(lo.next_down(), hi.next_up(), exp)
    }

    fn over(self, positive: Self) -> Self {
        if self.zero() {
            return Self::ZERO;
        }
        let exp = self.exp - positive.exp;
        if positive.lo == 1.0 && positive.hi == 1.0 {
            return Self { exp, ..self };
        }
        let lo = self.lo / if self.lo < 0.0 { positive.lo } else { positive.hi };
        let hi = self.hi / if self.hi < 0.0 { positive.hi } else { positive.lo };
        Self::new(lo.next_down(), hi.next_up(), exp)
    }

    fn limits(self) -> (f64, f64) {
        if self.zero() {
            return (0.0, 0.0);
        }
        if self.exp < -1022 {
            // Scale into the subnormal range only in the final operation.
            let small = pow2(self.exp + 64);
            return (
                (self.lo * small * pow2(-64)).next_down(),
                (self.hi * small * pow2(-64)).next_up(),
            );
        }
        let factor = pow2(self.exp);
        let (a, b) = (self.lo * factor, self.hi * factor);
        (
            if a / factor == self.lo { a } else { a.next_down() },
            if b / factor == self.hi { b } else { b.next_up() },
        )
    }
}

#[derive(Clone, Copy)]
pub(super) struct Shares(Range, Range);

impl Shares {
    pub(super) const HALF: Self = Self(Range::HALF, Range::HALF);

    pub(super) fn between(t: f64, low: f64, high: f64) -> Self {
        if t == low {
            return Self(Range::ONE, Range::ZERO);
        }
        if t == high {
            return Self(Range::ZERO, Range::ONE);
        }
        let gap = |a, b: f64| Range::exact(a).plus(Range::exact(-b));
        let (left, right) = (gap(high, t), gap(t, low));
        if left.lo == left.hi && right.lo == right.hi && left.exp == right.exp && left.lo == right.lo {
            return Self::HALF;
        }
        let width = gap(high, low);
        Self(left.over(width), right.over(width))
    }
}

#[derive(Clone, Copy)]
pub(super) struct Weighted([Range; 4]);

impl Weighted {
    pub(super) fn new(at: [f64; 3], weight: f64) -> Self {
        let w = Range::exact(weight);
        let [x, y, z] = at.map(|x| Range::exact(x).times(w));
        Self([x, y, z, w])
    }

    pub(super) fn project(self) -> [(f64, f64); 3] {
        std::array::from_fn(|i| self.0[i].over(self.0[3]).limits())
    }
}

fn mean(a: &Weighted, b: &Weighted, shares: &Shares) -> Weighted {
    Weighted(std::array::from_fn(|i| a.0[i].times(shares.0).plus(b.0[i].times(shares.1))))
}

/// The shares every step of `blossom` takes in the knot span `k`, for its start
/// and for its end: `degree + 1` per level, the first `level` of them unused.
pub(super) fn span_shares(knots: &[f64], k: usize, degree: usize) -> [Vec<Shares>; 2] {
    [knots[k], knots[k + 1]].map(|t| {
        let steps = (1..=degree).flat_map(|level| (0..=degree).map(move |i| (level, i)));
        steps
            .map(|(level, i)| Shares::between(t, knots[(k + i).saturating_sub(degree)], knots[k + 1 + i.max(level) - level]))
            .collect()
    })
}

/// Bézier control point `j` of a knot span: the curve's blossom at the span's
/// start `degree - j` times and its end `j` times.
pub(super) fn blossom(own: &[Weighted], shares: &[Vec<Shares>; 2], j: usize) -> Weighted {
    let degree = own.len() - 1;
    let mut row = own.to_vec();
    for level in 1..=degree {
        let shares = &shares[usize::from(level <= j)][(level - 1) * (degree + 1)..];
        for i in (level..=degree).rev() {
            row[i] = mean(&row[i - 1], &row[i], &shares[i]);
        }
    }
    row[degree]
}

/// The piece's parts before and after the place with these `shares` (de
/// Casteljau). A rounded middle parameter is not quite half way where only few fit.
pub(super) fn split(mut points: Vec<Weighted>, shares: &Shares) -> (Vec<Weighted>, Vec<Weighted>) {
    let mut left = Vec::with_capacity(points.len());
    for level in 0..points.len() {
        left.push(points[0]);
        for i in 0..points.len() - 1 - level {
            points[i] = mean(&points[i], &points[i + 1], shares);
        }
    }
    (left, points)
}
