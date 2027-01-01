// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which edges of an element are open, without a table of them (#14824).

use super::{ElementPart, NONE};

/// A hash of three numbers.
pub(super) fn mixed(p: [u64; 3]) -> u64 {
    p.iter().fold(0x51_7c_c1_b7, |h, x| {
        let h = (h ^ x).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        h ^ (h >> 32)
    })
}

/// For each stored corner a hash of its place, unless each edge is met by one that runs back:
/// then, or if an index is wrong, `None`. Every edge adds a value of its two ends that is the
/// negative one the other way round, so a closed element sums to 0. That needs no table.
pub(super) fn open_hashes(parts: &[ElementPart]) -> Option<Vec<u64>> {
    let base = parts.first()?.origin;
    let (mut hashes, mut sum) = (Vec::with_capacity(parts.iter().map(|p| p.positions.len() / 3).sum()), 0_u64);
    for part in parts {
        let first = hashes.len();
        hashes.extend(part.corners(&base).map(|p| mixed(p.map(f64::to_bits))));
        let own = &hashes[first..];
        for t in part.indices.chunks_exact(3) {
            let [a, b, c] = [*own.get(t[0] as usize)?, *own.get(t[1] as usize)?, *own.get(t[2] as usize)?];
            let [x, y, z] = [a, b, c].map(|h| h.rotate_left(32));
            sum = sum.wrapping_add(a.wrapping_mul(y.wrapping_sub(z)));
            sum = sum.wrapping_add(b.wrapping_mul(z.wrapping_sub(x)));
            sum = sum.wrapping_add(c.wrapping_mul(x.wrapping_sub(y)));
        }
    }
    (sum != 0).then_some(hashes)
}

/// The hash of each stored corner, and what its edges leave there: each adds the hash of its
/// other end, or takes it away, by the way it runs. Where every edge is met by one that runs
/// back, the copies of a corner together have 0.
pub(super) fn balance(parts: &[ElementPart], hashes: &[u64]) -> Vec<[u64; 2]> {
    let (mut stored, mut first): (Vec<_>, _) = (hashes.iter().map(|&hash| [hash, 0]).collect(), 0);
    for part in parts {
        let own = &mut stored[first..];
        first += part.positions.len() / 3;
        for t in part.indices.chunks_exact(3) {
            let t = [t[0], t[1], t[2]].map(|i| i as usize);
            let [a, b, c] = t.map(|i| own[i][0]);
            for (i, more) in t.into_iter().zip([b.wrapping_sub(c), c.wrapping_sub(a), a.wrapping_sub(b)]) {
                own[i][1] = own[i][1].wrapping_add(more);
            }
        }
    }
    stored
}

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

/// Adds `times` the open and the doubled ones of these edges to the sum each belongs to. An
/// edge is the number of its sum and the hashes of its ends.
pub(super) fn tally(edges: impl ExactSizeIterator<Item = (u32, u64, u64)>, times: i32, sums: &mut [[i32; 2]]) {
    let mut known = Chains::new(edges.len());
    let mut ways: Vec<((u32, u64, u64), [u32; 2])> = Vec::with_capacity(edges.len());
    for (n, a, b) in edges.filter(|(_, a, b)| a != b) {
        let edge = (n, a.min(b), a.max(b));
        let found = known.at(a ^ b).find(|&i| ways[i as usize].0 == edge);
        let i = found.map_or(ways.len(), |i| i as usize);
        if found.is_none() {
            known.push(a ^ b);
            ways.push((edge, [0; 2]));
        }
        ways[i].1[usize::from(a > b)] += 1;
    }
    for ((n, ..), [there, back]) in ways {
        let sum = &mut sums[n as usize];
        sum[0] += times * i32::from(there != back);
        sum[1] += times * i32::from(there > 1 || back > 1);
    }
}
