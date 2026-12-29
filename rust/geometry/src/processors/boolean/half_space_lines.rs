// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Exact identity of the line through an edge (#15161). Two edges get one
//! key exactly when all four ends are collinear, without any tolerance.

use super::super::sections::{owner_range, sort_u64_u32};
use super::{point, unpack, Edge, Packed};
use crate::mesh_check::Key3;
use num_rational::BigRational;
use num_traits::ToPrimitive;
use rustc_hash::FxHashMap;

/// The first varying coordinate is the parameter along the line.
#[cfg_attr(test, derive(Debug))]
#[derive(Eq, PartialEq)]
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
    let whole = if exponent == 0 { fraction } else { fraction | 0x80_0000 };
    if whole == 0 { return None; }
    let zeros = whole.trailing_zeros();
    let odd = i128::from(whole >> zeros);
    let sign = if bits >> 31 == 0 { odd } else { -odd };
    Some((sign, exponent.max(1) - 150 + zeros as i32))
}

fn gcd(a: u128, b: u128) -> u128 {
    if a == 0 || b == 0 { return a | b; }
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
#[inline(never)]
fn div_rem_u128(n: u128, d: u128) -> (u128, u128) {
    if (n | d) <= u128::from(u64::MAX) {
        let (n, d) = (n as u64, d as u64);
        return (u128::from(n / d), u128::from(n % d));
    }
    if n < d { return (0, n); }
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

fn div_i128(a: i128, b: i128) -> i128 {
    let q = div_rem_u128(a.unsigned_abs(), b.unsigned_abs()).0 as i128;
    if (a < 0) != (b < 0) { -q } else { q }
}

fn div_euclid_i128(a: i128, b: i128) -> i128 {
    let (q, r) = div_rem_u128(a.unsigned_abs(), b.unsigned_abs());
    let q = if (a < 0) != (b < 0) { -(q as i128) } else { q as i128 };
    if a < 0 && r != 0 { if b > 0 { q - 1 } else { q + 1 } } else { q }
}

impl Lines {
    #[cfg(test)]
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
        let axis = (0..3).find(|&i| a[i] != b[i]).expect("distinct endpoints");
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

fn axis_aligned_key((a, b): Edge) -> Option<(usize, [[i128; 3]; 2])> {
    let axis = (0..3).find(|&i| a[i] != b[i]).expect("distinct endpoints");
    let other = [(axis + 1) % 3, (axis + 2) % 3];
    if a[other[0]] != b[other[0]] || a[other[1]] != b[other[1]] {
        return None;
    }
    // Primitive lattice directions have gcd == 1; tag 2 is disjoint from them.
    let mut tag = [0i128; 3];
    tag[axis] = 2;
    let mut origin = [i128::from(a[0]), i128::from(a[1]), i128::from(a[2])];
    origin[axis] = 0;
    Some((axis, [tag, origin]))
}

fn insert_slot(
    slots: &mut FxHashMap<[[i128; 3]; 2], u32>,
    groups: &mut Vec<(usize, Vec<u32>)>,
    axis: usize,
    key: [[i128; 3]; 2],
    idx: u32,
) -> u32 {
    let slot = *slots.entry(key).or_insert_with(|| {
        let id = groups.len() as u32;
        groups.push((axis, Vec::new()));
        id
    });
    groups[slot as usize].1.push(idx);
    slot
}

/// Group packed edges by their exact supporting line, returning `(axis, indices)`
/// per distinct line without hashing `BigRational` keys.
#[inline(never)]
pub(super) fn group(edges: &[Packed]) -> Vec<(usize, Vec<u32>)> {
    if edges.is_empty() { return Vec::new(); }
    let mut slots: FxHashMap<[[i128; 3]; 2], u32> = Default::default();
    let mut groups: Vec<(usize, Vec<u32>)> = Vec::new();
    let mut sloped_edges = Vec::new();
    let (mut low, mut high) = (i32::MAX, i32::MIN);
    for (idx, &packed) in edges.iter().enumerate() {
        let edge = unpack(packed);
        if let Some((axis, key)) = axis_aligned_key(edge) {
            insert_slot(&mut slots, &mut groups, axis, key, idx as u32);
        } else {
            let (e_low, e_high) = edge_span(edge);
            low = low.min(e_low);
            high = high.max(e_high);
            sloped_edges.push(idx as u32);
        }
    }
    if sloped_edges.is_empty() { return groups; }
    // An odd part has at most 24 bits, and a difference one more than its operands.
    if high.saturating_sub(low) <= 100 {
        for idx in sloped_edges {
            let edge = unpack(edges[idx as usize]);
            let axis = (0..3).find(|&i| edge.0[i] != edge.1[i]).expect("distinct endpoints");
            insert_slot(&mut slots, &mut groups, axis, lattice(low, edge), idx);
        }
    } else {
        group_mixed(edges, &sloped_edges, &mut slots, &mut groups);
    }
    groups
}

#[cold] #[inline(never)]
fn dominant_unit(edges: &[Packed], sloped_edges: &[u32]) -> Option<i32> {
    let mut diff = [0i32; 280];
    for &idx in sloped_edges {
        let (e_low, e_high) = edge_span(unpack(edges[idx as usize]));
        if e_low <= e_high && e_high.saturating_sub(e_low) <= 100 {
            let lo = (e_high - 100).max(-150) + 150;
            let hi = e_low.min(127) + 150;
            diff[lo as usize] += 1;
            diff[hi as usize + 1] -= 1;
        }
    }
    let (mut cur, mut best_count, mut best_u) = (0i32, 0i32, 0usize);
    for (u, &delta) in diff.iter().enumerate().take(278) {
        cur += delta;
        if cur > best_count {
            best_count = cur;
            best_u = u;
        }
    }
    (best_count > 0).then_some(best_u as i32 - 150)
}

#[cold] #[inline(never)]
fn line_fingerprint(line: &Line) -> u64 {
    let mut h = (line.axis() as u64).wrapping_add(17);
    if let Line::Sloped(_, affine) = line {
        for (slope, intercept) in affine.iter() {
            for r in [slope, intercept] {
                let bits = r.to_f64().map_or(0, |x| if x == 0.0 { 0 } else { x.to_bits() });
                h = h.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ bits;
            }
        }
    }
    h
}

#[cold] #[inline(never)]
fn group_outliers(edges: &[Packed], outliers: &[u32], lines: &Lines) -> Vec<(Line, Vec<u32>)> {
    let mut keys = Vec::with_capacity(outliers.len());
    let mut order = Vec::with_capacity(outliers.len());
    for (local, &idx) in outliers.iter().enumerate() {
        let key = lines.line(unpack(edges[idx as usize]));
        order.push((line_fingerprint(&key), local as u32));
        keys.push(key);
    }
    sort_u64_u32(&mut order);
    let mut out: Vec<(Line, Vec<u32>)> = Vec::new();
    let mut pos = 0;
    while pos < order.len() {
        let fp = order[pos].0;
        let start = out.len();
        while pos < order.len() && order[pos].0 == fp {
            let local = order[pos].1 as usize;
            let idx = outliers[local];
            if let Some((_, members)) = out[start..].iter_mut().find(|(k, _)| *k == keys[local]) {
                members.push(idx);
            } else {
                let moved = std::mem::replace(&mut keys[local], Line::Axis(0, [0; 3]));
                out.push((moved, vec![idx]));
            }
            pos += 1;
        }
    }
    out
}

/// Keep normal sloped edges in the lattice hash table and route only outlier
/// edges past the 100-bit window to the cold exact rational path.
#[cold] #[inline(never)]
fn group_mixed(
    edges: &[Packed],
    sloped_edges: &[u32],
    slots: &mut FxHashMap<[[i128; 3]; 2], u32>,
    groups: &mut Vec<(usize, Vec<u32>)>,
) {
    let unit = dominant_unit(edges, sloped_edges);
    let first_normal = groups.len();
    let mut normal_dirs: Vec<([i128; 3], u32)> = Vec::new();
    let mut outliers = Vec::new();
    for &idx in sloped_edges {
        let edge = unpack(edges[idx as usize]);
        let (e_low, e_high) = edge_span(edge);
        if let Some(u) = unit.filter(|&u| e_low >= u && e_high <= u + 100) {
            let axis = (0..3).find(|&i| edge.0[i] != edge.1[i]).expect("distinct endpoints");
            let key = lattice(u, edge);
            let before = groups.len();
            let slot = insert_slot(slots, groups, axis, key, idx);
            if groups.len() > before { normal_dirs.push((key[0], slot)); }
        } else {
            outliers.push(idx);
        }
    }
    if outliers.is_empty() { return; }
    let normal_end = groups.len();
    let lines = Lines { unit: None };
    let o_groups = group_outliers(edges, &outliers, &lines);
    let small_outliers = o_groups.len() <= 16;
    let mut normal_fps: Option<(Vec<(u64, u32)>, Vec<Line>)> = None;
    for (o_line, o_members) in o_groups {
        let rep = unpack(edges[o_members[0] as usize]);
        let (e_low, e_high) = edge_span(rep);
        let mut merged = false;
        if first_normal < normal_end {
            if small_outliers && e_low <= e_high && e_high.saturating_sub(e_low) <= 100 {
                let o_dir = lattice(e_low, rep)[0];
                for &(dir, slot) in &normal_dirs {
                    if dir == o_dir {
                        let n_rep = unpack(edges[groups[slot as usize].1[0] as usize]);
                        if lines.line(n_rep) == o_line {
                            groups[slot as usize].1.extend(o_members.iter().copied());
                            merged = true;
                            break;
                        }
                    }
                }
            } else {
                let (fps, n_lines) = normal_fps.get_or_insert_with(|| {
                    let count = normal_end - first_normal;
                    let mut n_lines = Vec::with_capacity(count);
                    let mut fps = Vec::with_capacity(count);
                    for g in first_normal..normal_end {
                        let line = lines.line(unpack(edges[groups[g].1[0] as usize]));
                        fps.push((line_fingerprint(&line), (g - first_normal) as u32));
                        n_lines.push(line);
                    }
                    sort_u64_u32(&mut fps);
                    (fps, n_lines)
                });
                if let Some(range) = owner_range(fps, line_fingerprint(&o_line)) {
                    for &(_, local) in &fps[range] {
                        if n_lines[local as usize] == o_line {
                            groups[first_normal + local as usize].1.extend(o_members.iter().copied());
                            merged = true;
                            break;
                        }
                    }
                }
            }
        }
        if !merged { groups.push((o_line.axis(), o_members)); }
    }
}

#[inline(never)]
fn lattice(unit: i32, (a, b): Edge) -> [[i128; 3]; 2] {
    let at = |k: Key3| k.map(|c| odd(c).map_or(0, |(n, power)| n << (power - unit)));
    let (p, q) = (at(a), at(b));
    let mut d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    let common = gcd(gcd(d[0].unsigned_abs(), d[1].unsigned_abs()), d[2].unsigned_abs()) as i128;
    let first = if d[0] != 0 { d[0] } else if d[1] != 0 { d[1] } else { d[2] };
    let divisor = if first > 0 { common } else { -common };
    if divisor != 1 {
        d = [div_i128(d[0], divisor), div_i128(d[1], divisor), div_i128(d[2], divisor)];
    }
    // The lattice points of the line are one primitive step apart. Count
    // from the longest coordinate, so that no product outgrows `p`.
    let mut long = 0;
    if d[1].unsigned_abs() > d[long].unsigned_abs() { long = 1; }
    if d[2].unsigned_abs() > d[long].unsigned_abs() { long = 2; }
    let steps = div_euclid_i128(p[long], d[long]);
    [d, [p[0] - steps * d[0], p[1] - steps * d[1], p[2] - steps * d[2]]]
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
