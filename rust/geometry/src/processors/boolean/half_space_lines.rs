// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Exact identity of the line through an edge (#15161). Two edges get one
//! key exactly when all four ends are collinear, without any tolerance.

use super::super::sections::sort_u64_u32;
use super::{point, Edge};
use crate::mesh_check::Key3;
use num_rational::BigRational;
use num_traits::ToPrimitive;

/// The first varying coordinate is the parameter along the line.
#[cfg(test)]
#[derive(Debug, Eq, PartialEq)]
pub(super) enum Line {
    Axis(usize, Key3),
    /// The primitive direction and the first lattice point of the line.
    Lattice(usize, [[i128; 3]; 2]),
    /// The two other coordinates as affine functions of the parameter.
    Sloped(usize, Box<[(BigRational, BigRational); 2]>),
}

#[cfg(test)]
impl Line {
    pub(super) fn axis(&self) -> usize {
        let (Self::Axis(axis, _) | Self::Lattice(axis, _) | Self::Sloped(axis, _)) = *self;
        axis
    }
}

/// How the lines of one set of edges are keyed. An f32 is an integer times a
/// power of two, so the ends lie on a lattice whose unit is the lowest power
/// among them. Keys of different sets do not compare.
#[cfg(test)]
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
    let whole = if exponent == 0 { fraction } else { fraction | 0x80_0000 };
    if whole == 0 {
        return None;
    }
    let zeros = whole.trailing_zeros();
    let odd = i128::from(whole >> zeros);
    let sign = if bits >> 31 == 0 { odd } else { -odd };
    Some((sign, exponent.max(1) - 150 + zeros as i32))
}

#[cold] #[inline(never)]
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

/// Exact unsigned 128-bit quotient and remainder, taking native `u64` division
/// on the common small-span path so wasm does not link software `i128` division.
#[cold] #[inline(never)]
fn div_rem_u128(n: u128, d: u128) -> (u128, u128) {
    if (n | d) <= u128::from(u64::MAX) {
        let (n, d) = (n as u64, d as u64);
        return (u128::from(n / d), u128::from(n % d));
    }
    if n < d {
        return (0, n);
    }
    let shift = d.leading_zeros() - n.leading_zeros();
    let (mut rem, mut quo, mut div, mut bit) = (n, 0u128, d << shift, 1u128 << shift);
    while bit != 0 {
        if rem >= div {
            rem -= div;
            quo |= bit;
        }
        div >>= 1;
        bit >>= 1;
    }
    (quo, rem)
}

#[cold] #[inline(never)]
fn div_i128(a: i128, b: i128) -> i128 {
    let q = div_rem_u128(a.unsigned_abs(), b.unsigned_abs()).0 as i128;
    if (a < 0) != (b < 0) { -q } else { q }
}

#[cold] #[inline(never)]
fn div_euclid_i128(a: i128, b: i128) -> i128 {
    let (q, r) = div_rem_u128(a.unsigned_abs(), b.unsigned_abs());
    let q = if (a < 0) != (b < 0) { -(q as i128) } else { q as i128 };
    if a < 0 && r != 0 {
        if b > 0 { q - 1 } else { q + 1 }
    } else {
        q
    }
}

#[inline]
fn edge_axis((a, b): Edge) -> usize {
    if a[0] != b[0] { 0 } else if a[1] != b[1] { 1 } else { 2 }
}

#[cfg(test)]
impl Lines {
    pub(super) fn of<'a>(edges: impl Iterator<Item = (&'a Key3, &'a Key3)>) -> Self {
        let (mut low, mut high) = (i32::MAX, i32::MIN);
        for (_, power) in edges.flat_map(|(a, b)| a.iter().chain(b)).filter_map(|&c| odd(c)) {
            low = low.min(power);
            high = high.max(power);
        }
        // An odd part has at most 24 bits, and a difference one more than its operands.
        Self { unit: (high.saturating_sub(low) <= 100).then_some(low) }
    }

    pub(super) fn line(&self, (a, b): Edge) -> Line {
        let axis = edge_axis((a, b));
        let other = [(axis + 1) % 3, (axis + 2) % 3];
        if a[other[0]] == b[other[0]] && a[other[1]] == b[other[1]] {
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

#[cold] #[inline(never)]
fn edge_span((a, b): Edge) -> (i32, i32) {
    let (mut low, mut high) = (i32::MAX, i32::MIN);
    for c in [a[0], a[1], a[2], b[0], b[1], b[2]] {
        if let Some((_, power)) = odd(c) {
            low = low.min(power);
            high = high.max(power);
        }
    }
    (low, high)
}

#[cold] #[inline(never)]
fn hash_lattice(key: &[[i128; 3]; 2]) -> u64 {
    let mut h = 0x517c_c1b7_2722_0a95u64;
    for row in key {
        for &v in row {
            let u = v as u128;
            h = h.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ (u as u64);
            h = h.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ ((u >> 64) as u64);
        }
    }
    h
}

#[cold] #[inline(never)]
fn sloped_fingerprint(axis: usize, affine: &[(BigRational, BigRational); 2]) -> u64 {
    let mut h = (axis as u64).wrapping_add(17);
    for (slope, intercept) in affine.iter() {
        for r in [slope, intercept] {
            let bits = r.to_f64().map_or(0, |x| if x == 0.0 { 0 } else { x.to_bits() });
            h = h.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ bits;
        }
    }
    h
}

type RationalKey = (usize, Box<[(BigRational, BigRational); 2]>);

#[cold] #[inline(never)]
fn sort_rational_run(items: &mut [(u64, u32)], keys: &[RationalKey]) {
    fn sift_down(slice: &mut [(u64, u32)], keys: &[RationalKey], mut root: usize, end: usize) {
        loop {
            let mut child = root * 2 + 1;
            if child >= end { break; }
            if child + 1 < end && keys[slice[child].1 as usize] < keys[slice[child + 1].1 as usize] {
                child += 1;
            }
            if keys[slice[root].1 as usize] < keys[slice[child].1 as usize] {
                slice.swap(root, child);
                root = child;
            } else {
                break;
            }
        }
    }
    let n = items.len();
    for start in (0..n / 2).rev() {
        sift_down(items, keys, start, n);
    }
    for end in (1..n).rev() {
        items.swap(0, end);
        sift_down(items, keys, 0, end);
    }
}

#[cold] #[inline(never)]
fn group_rational(edges: &[Edge], sloped_edges: &[u32], groups: &mut Vec<(usize, Vec<u32>)>) {
    let mut keys: Vec<RationalKey> = Vec::with_capacity(sloped_edges.len());
    let mut order = Vec::with_capacity(sloped_edges.len());
    for (local, &idx) in sloped_edges.iter().enumerate() {
        let edge = edges[idx as usize];
        let axis = edge_axis(edge);
        let other = [(axis + 1) % 3, (axis + 2) % 3];
        let affine = sloped(axis, other, edge);
        order.push((sloped_fingerprint(axis, &affine), local as u32));
        keys.push((axis, affine));
    }
    sort_u64_u32(&mut order);
    let mut pos = 0;
    while pos < order.len() {
        let fp = order[pos].0;
        let run_start = pos;
        while pos < order.len() && order[pos].0 == fp {
            pos += 1;
        }
        if pos - run_start > 1 {
            sort_rational_run(&mut order[run_start..pos], &keys);
        }
        let mut i = run_start;
        while i < pos {
            let rep = order[i].1 as usize;
            let mut members = vec![sloped_edges[rep]];
            i += 1;
            while i < pos && keys[order[i].1 as usize] == keys[rep] {
                members.push(sloped_edges[order[i].1 as usize]);
                i += 1;
            }
            groups.push((keys[rep].0, members));
        }
    }
}

/// Group edges by their exact supporting line, returning `(axis, indices)`
/// per distinct line without instantiating extra hash tables.
#[cold] #[inline(never)]
pub(super) fn group(edges: &[Edge]) -> Vec<(usize, Vec<u32>)> {
    if edges.is_empty() {
        return Vec::new();
    }
    let mut axis_buckets: [Vec<(u64, u32)>; 3] = [Vec::new(), Vec::new(), Vec::new()];
    let mut sloped_edges: Vec<u32> = Vec::new();
    let (mut low, mut high) = (i32::MAX, i32::MIN);
    for (idx, &edge) in edges.iter().enumerate() {
        let axis = edge_axis(edge);
        let other = [(axis + 1) % 3, (axis + 2) % 3];
        if edge.0[other[0]] == edge.1[other[0]] && edge.0[other[1]] == edge.1[other[1]] {
            let key = (u64::from(edge.0[other[0]] as u32) << 32)
                | u64::from(edge.0[other[1]] as u32);
            axis_buckets[axis].push((key, idx as u32));
        } else {
            let (e_low, e_high) = edge_span(edge);
            low = low.min(e_low);
            high = high.max(e_high);
            sloped_edges.push(idx as u32);
        }
    }
    let mut groups: Vec<(usize, Vec<u32>)> = Vec::new();
    for (axis, mut bucket) in axis_buckets.into_iter().enumerate() {
        if bucket.is_empty() {
            continue;
        }
        sort_u64_u32(&mut bucket);
        let mut pos = 0;
        while pos < bucket.len() {
            let key = bucket[pos].0;
            let mut members = Vec::new();
            while pos < bucket.len() && bucket[pos].0 == key {
                members.push(bucket[pos].1);
                pos += 1;
            }
            groups.push((axis, members));
        }
    }
    if sloped_edges.is_empty() {
        return groups;
    }
    // An odd part has at most 24 bits, and a difference one more than its operands.
    if high.saturating_sub(low) <= 100 {
        let mut keys = Vec::with_capacity(sloped_edges.len());
        let mut order = Vec::with_capacity(sloped_edges.len());
        for (local, &idx) in sloped_edges.iter().enumerate() {
            let key = lattice(low, edges[idx as usize]);
            order.push((hash_lattice(&key), local as u32));
            keys.push(key);
        }
        sort_u64_u32(&mut order);
        let mut reps: Vec<u32> = Vec::new();
        let mut pos = 0;
        while pos < order.len() {
            let fp = order[pos].0;
            let start = groups.len();
            reps.clear();
            while pos < order.len() && order[pos].0 == fp {
                let local = order[pos].1 as usize;
                let idx = sloped_edges[local];
                let mut matched = None;
                for (offset, &rep) in reps.iter().enumerate() {
                    if keys[rep as usize] == keys[local] {
                        matched = Some(start + offset);
                        break;
                    }
                }
                if let Some(g) = matched {
                    groups[g].1.push(idx);
                } else {
                    groups.push((edge_axis(edges[idx as usize]), vec![idx]));
                    reps.push(local as u32);
                }
                pos += 1;
            }
        }
    } else {
        group_rational(edges, &sloped_edges, &mut groups);
    }
    groups
}

#[cold] #[inline(never)]
fn lattice(unit: i32, (a, b): Edge) -> [[i128; 3]; 2] {
    let at = |k: Key3| k.map(|c| odd(c).map_or(0, |(n, power)| n << (power - unit)));
    let (p, q) = (at(a), at(b));
    let mut d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    let common = gcd(gcd(d[0].unsigned_abs(), d[1].unsigned_abs()), d[2].unsigned_abs()) as i128;
    let first = if d[0] != 0 { d[0] } else if d[1] != 0 { d[1] } else { d[2] };
    let divisor = if first > 0 { common } else { -common };
    if divisor != 1 {
        for v in &mut d {
            *v = div_i128(*v, divisor);
        }
    }
    // The lattice points of the line are one primitive step apart. Count
    // from the longest coordinate, so that no product outgrows `p`.
    let mut long = usize::from(d[1].unsigned_abs() > d[0].unsigned_abs());
    if d[2].unsigned_abs() > d[long].unsigned_abs() { long = 2; }
    let steps = div_euclid_i128(p[long], d[long]);
    let mut origin = [0i128; 3];
    for k in 0..3 {
        origin[k] = p[k] - steps * d[k];
    }
    [d, origin]
}

#[cold] #[inline(never)]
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

/// Order-preserving IEEE-754 f32 bit bijection matching `f32::total_cmp`.
#[inline]
pub(super) fn f32_sort_key(bits: u32) -> u32 {
    let mask = ((bits as i32) >> 31) as u32 | 0x8000_0000;
    bits ^ mask
}

#[cfg(test)]
#[path = "half_space_lines_tests.rs"]
mod tests;
