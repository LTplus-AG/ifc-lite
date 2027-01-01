// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14824: the same corners become one as in a plain search, which builds a table of every
//! edge and tries each step on the whole element.

use super::*;
use rustc_hash::FxHashMap;

type Key = [u64; 3];

fn key(p: [f64; 3]) -> Key {
    p.map(f64::to_bits)
}

/// Every corner in the order of the triangles, and every edge with how often it runs each way.
struct Edges {
    corners: Vec<[f64; 3]>,
    uses: Vec<u32>,
    all: Vec<((usize, usize), [u32; 2])>,
}

impl Edges {
    fn of(parts: &[ElementPart]) -> Self {
        let (mut corners, mut uses) = (Vec::new(), Vec::new());
        let (mut ids, mut ways) = (FxHashMap::default(), FxHashMap::<_, [u32; 2]>::default());
        for t in parts.iter().flat_map(|p| p.triangles(&parts[0].origin)) {
            let [a, b, c] = t.map(|p| {
                let id = *ids.entry(key(p)).or_insert(corners.len());
                if id == corners.len() {
                    corners.push(p);
                    uses.push(0);
                }
                uses[id] += 1;
                id
            });
            for (a, b) in [(a, b), (b, c), (c, a)].into_iter().filter(|(a, b)| a != b) {
                ways.entry((a.min(b), a.max(b))).or_default()[usize::from(a > b)] += 1;
            }
        }
        Self { corners, uses, all: ways.into_iter().collect() }
    }

    /// How many are open, and how many are used twice the same way.
    fn counted(&self) -> [usize; 2] {
        let count = |is: fn(&[u32; 2]) -> bool| self.all.iter().filter(|(_, ways)| is(ways)).count();
        [count(|[there, back]| there != back), count(|[there, back]| *there > 1 || *back > 1)]
    }

    fn targets(&self, reach: f64) -> FxHashMap<Key, [f64; 3]> {
        let at = |id: usize| &self.corners[id];
        let mut ends: Vec<usize> = self.all.iter().filter(|(_, [there, back])| there != back).flat_map(|&((a, b), _)| [a, b]).collect();
        ends.sort_unstable();
        ends.dedup();
        ends.retain(|&id| at(id).iter().all(|x| x.is_finite()));
        let mut one = UnionFind::new(self.corners.len());
        for (n, &a) in ends.iter().enumerate() {
            for &b in &ends[..n] {
                if apart(at(a), at(b)) <= reach_at(at(a), reach) {
                    one.union(a as u32, b as u32);
                }
            }
        }
        let root: Vec<u32> = (0..self.corners.len() as u32).map(|id| one.find(id)).collect();
        let mut to = FxHashMap::default();
        for &id in &ends {
            let set = ends.iter().copied().filter(|&other| root[other] == root[id]);
            let target = set.reduce(|best, other| if self.uses[other] > self.uses[best] { other } else { best }).unwrap_or(id);
            let real = self.all.iter().any(|&((a, b), _)| root[a] == root[id] && root[b] == root[id]);
            if target != id && !real && apart(at(id), at(target)) <= farthest(at(id), reach) {
                to.insert(key(*at(id)), *at(target));
            }
        }
        to
    }
}

fn plainly_joined(parts: &[ElementPart]) -> Option<Vec<Vec<f32>>> {
    let base = parts[0].origin;
    let mut best: Option<Vec<Vec<f32>>> = None;
    for reach in [ROUNDED_APART_M, GRID_APART_M] {
        let now = view(best.as_deref(), parts);
        let edges = Edges::of(&now);
        let to = edges.targets(reach);
        let moved = |part: &ElementPart| -> Vec<f32> {
            let (by, stored) = (part.by(&base), part.positions.chunks_exact(3).zip(part.corners(&base)));
            stored.flat_map(|(p, at)| to.get(&key(at)).map_or([p[0], p[1], p[2]], |to| [0, 1, 2].map(|k| (to[k] - by[k]) as f32))).collect()
        };
        let next: Vec<_> = now.iter().map(moved).collect();
        let then = view(Some(&next), parts);
        let ([open, doubled], [was_open, was_doubled]) = (Edges::of(&then).counted(), edges.counted());
        let kept = |(a, b): (&ElementPart, &ElementPart)| {
            let (after, before) = (Edges::of(&[*b]).counted(), Edges::of(&[*a]).counted());
            is_near(a, b, &base, reach) && after[0] <= before[0] && after[1] <= before[1] && is_as_large(&[*a], &[*b], &base)
        };
        if open < was_open && doubled <= was_doubled && is_as_large(parts, &then, &base) && parts.iter().zip(&then).all(kept) {
            best = Some(next);
        }
    }
    best
}

/// Numbers that look random and are the same everywhere.
struct Numbers(u64);

impl Numbers {
    fn below(&mut self, n: u64) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n) as usize
    }
}

/// Boxes that touch or overlap, in up to three parts, with corners a little off, and
/// with faces that are missing or laid over one another.
fn element(r: &mut Numbers) -> Vec<(Vec<f32>, Vec<u32>, [f64; 3])> {
    const QUADS: [[usize; 4]; 6] = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    const SIZES: [[f32; 3]; 5] = [[1.0, 0.1, 2.7], [0.5, 0.5, 0.5], [1e-5, 0.3, 0.3], [0.2, 0.02, 0.1], [0.3, 0.1, 0.2]];
    let far = [0.0, 0.0, 3.0, 40.0, 300.0][r.below(5)];
    let step = [1e-7, 4e-7, 9e-7, 4e-6, 1.3e-5, 2e-5][r.below(6)];
    let (odds, parts) = (1 + r.below(20) as u64, 1 + r.below(3));
    let mut part = |n: usize| {
        let origin = if r.below(3) == 0 { [0.1 * r.below(5) as f64, 0.3, 1.0 / 3.0] } else { [0.0; 3] };
        let (mut positions, mut indices) = (Vec::new(), Vec::new());
        for of in 0..1 + r.below(3) {
            let (size, x) = (SIZES[r.below(5)], far + (of + n) as f32 * [0.0, 0.5, 1.0][r.below(3)]);
            for t in QUADS.iter().flat_map(|q| [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]) {
                let copies = [1, 2, 0][if r.below(20) == 0 { 1 + r.below(2) } else { 0 }];
                for copy in 0..copies {
                    let first = positions.len() as u32 / 3;
                    for (c, k) in t.into_iter().flat_map(|c| [(c, 0), (c, 1), (c, 2)]) {
                        let off = if r.below(odds) == 0 { step * (r.below(5) as f32 - 2.0) } else { 0.0 };
                        let at = if c >> k & 1 == 1 { size[k] } else { 0.0 };
                        positions.push(at + if k == 0 { x } else { 0.0 } - origin[k] as f32 + off);
                    }
                    let turned = u32::from(copy == 1 && r.below(2) == 0);
                    indices.extend([first, first + 1 + turned, first + 2 - turned]);
                }
            }
        }
        (positions, indices, origin)
    };
    (0..parts).map(&mut part).collect()
}

const COUNT: usize = 12_000;

#[test]
fn a_plain_search_joins_the_same_corners_14824() {
    let bits = |parts: Option<Vec<Vec<f32>>>| parts.map(|parts| parts.into_iter().map(|p| p.into_iter().map(f32::to_bits).collect()).collect::<Vec<Vec<_>>>());
    let (mut r, mut joined) = (Numbers(0x1234_5678_9abc_def1), 0);
    for n in 0..COUNT {
        let element = element(&mut r);
        let parts: Vec<_> = element.iter().map(|(positions, indices, origin)| ElementPart { positions, indices, origin: *origin }).collect();
        let fast = bits(join_rounding_gaps(&parts));
        joined += usize::from(fast.is_some());
        assert_eq!(fast, bits(plainly_joined(&parts)), "element {n}");
    }
    assert!(joined > COUNT / 5, "only {joined} joined");
}

/// Seen from another origin a target can be a step off, and meet the copy of a corner that
/// was closed. The edges there are then used twice, far from any that was open: the result
/// does not count. Only about one of 16,000 random elements is like this one.
#[test]
fn a_corner_that_lands_on_a_closed_one_counts_14824() {
    const B: [f32; 3] = [300.3, 0.0, -0.333_333_34];
    const C: [f32; 3] = [300.3, 0.0, -0.033_333_33];
    const D: [f32; 3] = [300.3, -0.3, -0.033_333_33];
    let corner = |y: f32| [300.3, y, B[2]];
    let first = [[corner(-0.3), D, C], [corner(-0.300_008), B, C], [corner(-0.3), C, D]];
    let second = [[[300.0, 0.0, 0.0], [300.5, 0.0, 0.0], [300.5, 4e-6, 0.5]], [[300.5, 0.0, 0.0], [300.5, 0.5, 0.5], [300.5, 0.0, 0.5]]];
    let (first, second) = (first.as_flattened().as_flattened(), second.as_flattened().as_flattened());
    let parts = [
        ElementPart { positions: first, indices: &[0, 1, 2, 3, 4, 5, 6, 7, 8], origin: [0.2, 0.3, 1.0 / 3.0] },
        ElementPart { positions: second, indices: &[0, 1, 2, 3, 4, 5], origin: [0.0; 3] },
    ];
    assert!(join_rounding_gaps(&parts).is_none());
    assert!(plainly_joined(&parts).is_none());
}
