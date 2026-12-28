// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Exact identity of the line through an edge (#15161). Two edges get one
//! key exactly when all four ends are collinear, without any tolerance.

use super::{point, Edge};
use crate::mesh_check::Key3;
use num_rational::BigRational;

/// The first varying coordinate is the parameter along the line.
#[derive(Debug, Eq, PartialEq, Hash)]
pub(super) enum Line {
    Axis(usize, Key3),
    /// The primitive direction and the first lattice point of the line.
    Lattice(usize, [[i128; 3]; 2]),
    /// The two other coordinates as affine functions of the parameter.
    Sloped(usize, Box<[(BigRational, BigRational); 2]>),
}

impl Line {
    pub(super) fn axis(&self) -> usize {
        let (Self::Axis(axis, _) | Self::Lattice(axis, _) | Self::Sloped(axis, _)) = *self;
        axis
    }
}

/// How the lines of one set of edges are keyed. An f32 is an integer times a
/// power of two, so the ends lie on a lattice whose unit is the lowest power
/// among them. Keys of different sets do not compare.
pub(super) struct Lines {
    /// The exponent of that unit. `None` where the set spans too many bits for
    /// i128, and its keys are rational.
    unit: Option<i32>,
}

/// `c` as an odd integer times two to the returned power.
fn odd(bits: i64) -> Option<(i128, i32)> {
    let bits = bits as u32;
    let exponent = (bits >> 23 & 0xff) as i32;
    let fraction = bits & 0x7f_ffff;
    let whole = if exponent == 0 {
        fraction
    } else {
        fraction | 0x80_0000
    };
    if whole == 0 {
        return None;
    }
    let zeros = whole.trailing_zeros();
    let odd = i128::from(whole >> zeros);
    let sign = if bits >> 31 == 0 { odd } else { -odd };
    Some((sign, exponent.max(1) - 150 + zeros as i32))
}

fn gcd(a: u128, b: u128) -> u128 {
    if a == 0 || b == 0 {
        return a | b;
    }
    let twos = (a | b).trailing_zeros();
    let (mut a, mut b) = (a >> a.trailing_zeros(), b >> b.trailing_zeros());
    while a != b {
        if let (Ok(x), Ok(y)) = (u64::try_from(a), u64::try_from(b)) {
            return u128::from(odd_gcd(x, y)) << twos;
        }
        (a, b) = (a.max(b) - a.min(b), a.min(b));
        a >>= a.trailing_zeros();
    }
    a << twos
}

fn odd_gcd(mut a: u64, mut b: u64) -> u64 {
    while a != b {
        (a, b) = (a.abs_diff(b), a.min(b));
        a >>= a.trailing_zeros();
    }
    a
}

impl Lines {
    pub(super) fn of<'a>(edges: impl Iterator<Item = (&'a Key3, &'a Key3)>) -> Self {
        let (mut low, mut high) = (i32::MAX, i32::MIN);
        for (_, power) in edges
            .flat_map(|(a, b)| a.iter().chain(b))
            .filter_map(|&c| odd(c))
        {
            low = low.min(power);
            high = high.max(power);
        }
        // An odd part has at most 24 bits, and a difference one more than
        // its operands.
        Self {
            unit: (high.saturating_sub(low) <= 100).then_some(low),
        }
    }

    pub(super) fn line(&self, (a, b): Edge) -> Line {
        let axis = (0..3).find(|&i| a[i] != b[i]).expect("distinct endpoints");
        let other = [(axis + 1) % 3, (axis + 2) % 3];
        if other.iter().all(|&i| a[i] == b[i]) {
            let mut origin = a;
            origin[axis] = 0;
            return Line::Axis(axis, origin);
        }
        match self.unit {
            Some(unit) => Line::Lattice(axis, lattice(unit, (a, b))),
            None => Line::Sloped(axis, sloped(axis, other, (a, b))),
        }
    }
}

fn lattice(unit: i32, (a, b): Edge) -> [[i128; 3]; 2] {
    let at = |k: Key3| k.map(|c| odd(c).map_or(0, |(n, power)| n << (power - unit)));
    let (p, q) = (at(a), at(b));
    let mut d: [i128; 3] = std::array::from_fn(|i| q[i] - p[i]);
    let common = d.iter().fold(0, |g, c| gcd(g, c.unsigned_abs())) as i128;
    let forward = d.iter().find(|&&c| c != 0).is_some_and(|&c| c > 0);
    let divisor = if forward { common } else { -common };
    if divisor != 1 {
        d = d.map(|c| c / divisor);
    }
    // The lattice points of the line are one primitive step apart. Count
    // from the longest coordinate, so that no product outgrows `p`.
    let long = (0..3).fold(0, |m, i| if d[i].abs() > d[m].abs() { i } else { m });
    let steps = p[long].div_euclid(d[long]);
    [d, std::array::from_fn(|i| p[i] - steps * d[i])]
}

fn sloped(axis: usize, other: [usize; 2], (a, b): Edge) -> Box<[(BigRational, BigRational); 2]> {
    let exact = |k| point(k).map(|c| BigRational::from_float(c).expect("finite coordinate"));
    let (p, q) = (exact(a), exact(b));
    let span = &q[axis] - &p[axis];
    Box::new(other.map(|i| {
        let slope = (&q[i] - &p[i]) / &span;
        let intercept = &p[i] - &slope * &p[axis];
        (slope, intercept)
    }))
}

#[cfg(test)]
#[path = "half_space_lines_tests.rs"]
mod tests;
