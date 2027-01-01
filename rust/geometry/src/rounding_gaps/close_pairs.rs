// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which corners of an element lie close together (#14824).

use super::{mixed, reach_at, same, weighed, ElementPart, GRID_APART_M, NONE};

/// Comparisons of two corners in one element; past this it stays as it is.
const MAX_COMPARED: usize = 4_000_000;

/// Numbers by a hash, those of one place in a chain.
pub(super) struct Chains {
    heads: Vec<u32>,
    next: Vec<u32>,
}

impl Chains {
    pub fn new(most: usize) -> Self {
        Self { heads: vec![NONE; (most + most / 2).next_power_of_two()], next: Vec::with_capacity(most) }
    }

    fn place(&self, hash: u64) -> usize {
        (hash ^ (hash >> 29)) as usize & (self.heads.len() - 1)
    }

    /// The numbers with this hash, and some others.
    pub fn at(&self, hash: u64) -> impl Iterator<Item = u32> + '_ {
        let some = |id: u32| (id != NONE).then_some(id);
        std::iter::successors(some(self.heads[self.place(hash)]), move |&id| some(self.next[id as usize]))
    }

    /// Adds the next number.
    pub fn push(&mut self, hash: u64) {
        let place = self.place(hash);
        self.next.push(std::mem::replace(&mut self.heads[place], self.next.len() as u32));
    }
}

/// The ends of open edges, each place once. What is left at each stored corner (see
/// [`super::balance`]) becomes its place among them, or [`NONE`].
pub(super) fn open_ends(parts: &[ElementPart], base: &[f64; 3], balance: &mut [[u64; 2]]) -> Vec<[f64; 3]> {
    // What is left where many corners are added up: 0 means that all of them are closed.
    let mut sums = vec![0_u64; (balance.len() / 2).next_power_of_two()];
    let mask = sums.len() - 1;
    for &[hash, left] in balance.iter() {
        let sum = &mut sums[hash as usize & mask];
        *sum = sum.wrapping_add(weighed(hash, left));
    }
    let (mut ends, mut left) = (Vec::new(), Vec::<u64>::new());
    let mut known = Chains::new(balance.len());
    let mut stored = balance.iter_mut();
    for part in parts {
        // The corners first: the other way round one of `stored` is lost after each part.
        for (p, [hash, more]) in part.positions.chunks_exact(3).zip(&mut stored) {
            if sums[*hash as usize & mask] == 0 {
                *more = u64::from(NONE);
                continue;
            }
            let p = part.corner(p, base);
            let found = known.at(*hash).find(|&end| same(&ends[end as usize], &p));
            let end = found.unwrap_or(ends.len() as u32);
            if found.is_none() {
                known.push(*hash);
                ends.push(p);
                left.push(0);
            }
            left[end as usize] = left[end as usize].wrapping_add(*more);
            *more = u64::from(end);
        }
    }
    let mut place = vec![NONE; ends.len()];
    let mut open = 0;
    for end in 0..ends.len() {
        if left[end] != 0 && ends[end].iter().all(|x| x.is_finite()) {
            (ends[open], place[end]) = (ends[end], open as u32);
            open += 1;
        }
    }
    ends.truncate(open);
    for [_, end] in balance {
        *end = place.get(*end as usize).copied().unwrap_or(NONE).into();
    }
    ends
}

/// The pairs among `ends` that the widest reach can join, and some a little farther apart.
/// `None` if there are none.
pub(super) fn close_pairs(ends: &[[f64; 3]]) -> Option<Vec<(u32, u32)>> {
    let widest = ends.iter().fold(GRID_APART_M, |m, p| m.max(reach_at(p, GRID_APART_M)));
    // Cells 16 reaches wide: few corners have to look into the next one.
    let per_m = 1.0 / (16.0 * widest);
    let (mut pairs, mut compared) = (Vec::new(), 0);
    let mut cells = Chains::new(ends.len());
    for (n, p) in ends.iter().enumerate() {
        let [low, own, high] = [-widest, 0.0, widest].map(|by| p.map(|x| ((x + by) * per_m).floor() as i64));
        for x in low[0]..=high[0] {
            for y in low[1]..=high[1] {
                for z in low[2]..=high[2] {
                    for other in cells.at(mixed([x, y, z].map(|c| c as u64))) {
                        compared += 1;
                        let q = &ends[other as usize];
                        // A little more than the reach: the exact distance decides later.
                        if (0..3).map(|k| (p[k] - q[k]) * (p[k] - q[k])).sum::<f64>() <= widest * widest * 1.001 {
                            pairs.push((n as u32, other));
                        }
                    }
                }
            }
        }
        if compared > MAX_COMPARED {
            return None;
        }
        cells.push(mixed(own.map(|c| c as u64)));
    }
    (!pairs.is_empty()).then_some(pairs)
}
