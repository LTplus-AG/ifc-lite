// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Close the gaps of a finished element whose faces store one corner twice (#14824).
//!
//! Each face works out its corners from its own plane, so two faces that meet can store
//! their shared corner a rounding step apart, or up to half a step of the kernel's grid on
//! a slope. Here the two become one again, at the position most triangles use. Only ends
//! of open edges are joined, and the result counts only if it has fewer open edges, no
//! part has more, and the volume stays. Every other element keeps its bits.
//!
//! This is decided on the finished element: a cut in between may be open and close again
//! when it is scaled or placed.
//!
//! Not covered: a gap where a triangle is missing or a face ends inside its neighbour's
//! edge. Joining corners closes neither. One such case is a narrow face beside a cut whose
//! neighbour drops a corner it keeps, 25 to 70 um from the next one: see
//! `csg::consolidate::conform::needle_gaps` for when its thin triangle stays out.

use crate::math::tol::{F32_ULP_SCALE, GRID_APART_M, ROUNDED_APART_M, SAME_VOLUME_M3, SAME_VOLUME_REL};
use crate::{Point3, UnionFind};
use rustc_hash::FxHashMap;

/// Pairs of corners that may be compared in one element; past this it stays as it is.
const MAX_PAIRS: usize = 2_000_000;

/// One mesh of a finished element.
#[derive(Clone, Copy)]
pub struct ElementPart<'a> {
    pub positions: &'a [f32],
    pub indices: &'a [u32],
    pub origin: [f64; 3],
}

/// New positions and indices of one part. Its vertices keep their number and order.
pub type JoinedPart = (Vec<f32>, Vec<u32>);

/// A corner relative to the element's first origin, by its bits.
type Key = [u64; 3];

fn key(p: [f64; 3]) -> Key {
    p.map(f64::to_bits)
}

impl ElementPart<'_> {
    /// Corner `i` relative to `base`.
    fn at(&self, i: u32, base: &[f64; 3]) -> [f64; 3] {
        let p = self.positions.get(3 * i as usize..).and_then(|p| p.first_chunk::<3>()).copied().unwrap_or([f32::NAN; 3]);
        // `+ 0.0` makes the two zeros one.
        [0, 1, 2].map(|k| f64::from(p[k]) + (self.origin[k] - base[k]) + 0.0)
    }

    fn triangles<'s>(&'s self, base: &'s [f64; 3]) -> impl Iterator<Item = [[f64; 3]; 3]> + 's {
        self.indices.chunks_exact(3).map(move |t| [t[0], t[1], t[2]].map(|i| self.at(i, base)))
    }

    /// Enclosed volume, seen from the first corner. The gaps of a rounding step do not count.
    fn volume(&self, base: &[f64; 3]) -> f64 {
        let Some(from) = self.triangles(base).next().map(|t| Point3::from(t[0])) else { return 0.0 };
        self.triangles(base)
            .map(|t| {
                let [a, b, c] = t.map(|p| Point3::from(p) - from);
                a.dot(&b.cross(&c)) / 6.0
            })
            .sum()
    }

    /// This part with the corners in `to` moved, without the triangles that collapse.
    fn moved(&self, base: &[f64; 3], to: &FxHashMap<Key, [f64; 3]>) -> JoinedPart {
        let mut positions = self.positions.to_vec();
        for (i, p) in positions.chunks_exact_mut(3).enumerate() {
            if let Some(target) = to.get(&key(self.at(i as u32, base))) {
                for k in 0..3 {
                    p[k] = (target[k] - (self.origin[k] - base[k])) as f32;
                }
            }
        }
        let joined = ElementPart { positions: &positions, ..*self };
        let mut indices = Vec::with_capacity(self.indices.len());
        for t in self.indices.chunks_exact(3) {
            let flat = |part: &ElementPart| {
                let [a, b, c] = [t[0], t[1], t[2]].map(|i| key(part.at(i, base)));
                a == b || b == c || c == a
            };
            if flat(self) || !flat(&joined) {
                indices.extend_from_slice(t);
            }
        }
        (positions, indices)
    }
}

/// The `parts` of one element with corners joined, if that closes gaps. Every element is
/// asked, so a closed one must be cheap: see [`closed`].
pub fn join_rounding_gaps(parts: &[ElementPart]) -> Option<Vec<JoinedPart>> {
    if closed(parts) {
        return None;
    }
    join_open(parts)
}

#[cold]
#[inline(never)]
fn join_open(parts: &[ElementPart]) -> Option<Vec<JoinedPart>> {
    let base = parts.first()?.origin;
    let largest = parts.iter().flat_map(|p| p.positions).fold(0.0_f32, |m, x| m.max(x.abs()));
    let step = f64::from(largest) * F32_ULP_SCALE;
    let mut edges = Edges::of(parts);
    let mut best: Option<Vec<JoinedPart>> = None;
    // The nearest first: a wider reach can take a corner that belongs elsewhere.
    for reach in [ROUNDED_APART_M, GRID_APART_M] {
        let to = edges.targets(reach.max(step));
        if to.is_empty() {
            continue;
        }
        let now = view(best.as_deref(), parts);
        let next: Vec<JoinedPart> = now.iter().map(|p| p.moved(&base, &to)).collect();
        let then = view(Some(&next), parts);
        let joined = Edges::of(&then);
        if joined.better_than(&edges) && now.iter().zip(&then).all(|(a, b)| is_kept(a, b, &base)) {
            (edges, best) = (joined, Some(next));
        }
    }
    best
}

fn view<'a>(joined: Option<&'a [JoinedPart]>, parts: &[ElementPart<'a>]) -> Vec<ElementPart<'a>> {
    match joined {
        Some(joined) => joined
            .iter()
            .zip(parts)
            .map(|((positions, indices), part)| ElementPart { positions, indices, origin: part.origin })
            .collect(),
        None => parts.to_vec(),
    }
}

/// Whether part `b` is no more open than `a` was, and as large: see [`SAME_VOLUME_M3`]
/// and [`SAME_VOLUME_REL`].
fn is_kept(a: &ElementPart, b: &ElementPart, base: &[f64; 3]) -> bool {
    let (va, vb) = (a.volume(base), b.volume(base));
    Edges::of(&[*b]).no_worse_than(&Edges::of(&[*a]))
        && (va - vb).abs() <= SAME_VOLUME_M3.min(va.abs() * SAME_VOLUME_REL)
}

/// Whether each edge is met by one that runs back, without a table: every directed edge
/// adds a hash of its ends, taken negative one way round, so a closed element sums to 0.
fn closed(parts: &[ElementPart]) -> bool {
    let Some(base) = parts.first().map(|p| p.origin) else { return true };
    let mix = |h: u64, x: u64| {
        let h = (h ^ x).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        h ^ (h >> 32)
    };
    let sum = parts.iter().flat_map(|p| p.triangles(&base)).fold(0_u64, |sum, t| {
        let [a, b, c] = t.map(|p| p.iter().fold(0x51_7c_c1_b7, |h, x| mix(h, x.to_bits())));
        [(a, b), (b, c), (c, a)].into_iter().fold(sum, |sum, (a, b)| match a.cmp(&b) {
            std::cmp::Ordering::Less => sum.wrapping_add(mix(mix(a, b), a)),
            std::cmp::Ordering::Equal => sum,
            std::cmp::Ordering::Greater => sum.wrapping_sub(mix(mix(b, a), b)),
        })
    });
    sum == 0
}

/// The edges of some parts together that are not met once each way. Only identical
/// corners are one.
struct Edges {
    corners: Vec<[f64; 3]>,
    /// How many triangle corners each of them is.
    uses: Vec<u32>,
    /// Both ends, as corner numbers.
    open: Vec<(u32, u32)>,
    /// Used more than once the same way: a doubled face cancels itself out above.
    doubled: usize,
}

impl Edges {
    fn of(parts: &[ElementPart]) -> Self {
        let base = parts.first().map_or([0.0; 3], |p| p.origin);
        let (mut corners, mut uses) = (Vec::new(), Vec::new());
        let mut ids: FxHashMap<Key, u32> = FxHashMap::default();
        let mut ways: FxHashMap<(u32, u32), [u32; 2]> = FxHashMap::default();
        for t in parts.iter().flat_map(|p| p.triangles(&base)) {
            let [a, b, c] = t.map(|p| {
                let id = *ids.entry(key(p)).or_insert_with(|| {
                    corners.push(p);
                    uses.push(0);
                    corners.len() as u32 - 1
                });
                uses[id as usize] += 1;
                id
            });
            for (a, b) in [(a, b), (b, c), (c, a)] {
                if a != b {
                    ways.entry((a.min(b), a.max(b))).or_default()[usize::from(a > b)] += 1;
                }
            }
        }
        let doubled = ways.values().filter(|[there, back]| *there > 1 || *back > 1).count();
        let mut open: Vec<_> = ways.into_iter().filter(|(_, [there, back])| there != back).map(|(edge, _)| edge).collect();
        // The order of the table is not the same on every target.
        open.sort_unstable();
        Self { corners, uses, open, doubled }
    }

    fn no_worse_than(&self, other: &Self) -> bool {
        self.open.len() <= other.open.len() && self.doubled <= other.doubled
    }

    fn better_than(&self, other: &Self) -> bool {
        self.open.len() < other.open.len() && self.doubled <= other.doubled
    }

    /// Where the ends of open edges go so that those within `reach` of each other are one:
    /// to the one most triangles use, of equals to the first. None goes farther than twice
    /// `reach`, however long a row of them is.
    fn targets(&self, reach: f64) -> FxHashMap<Key, [f64; 3]> {
        let mut ends: Vec<u32> = self.open.iter().flat_map(|&(a, b)| [a, b]).collect();
        ends.sort_unstable();
        ends.dedup();
        ends.retain(|&id| self.corners[id as usize].iter().all(|x| x.is_finite()));
        let apart = |a: u32, b: u32| {
            (Point3::from(self.corners[a as usize]) - Point3::from(self.corners[b as usize])).norm()
        };

        let mut one = UnionFind::new(self.corners.len());
        let mut cells: FxHashMap<[i64; 3], Vec<u32>> = FxHashMap::default();
        let mut pairs = 0;
        for &id in &ends {
            let cell = self.corners[id as usize].map(|x| (x / reach).floor() as i64);
            for k in 0..27 {
                let step = [k % 3 - 1, k / 3 % 3 - 1, k / 9 - 1];
                let beside = [0, 1, 2].map(|i| cell[i].saturating_add(step[i]));
                for &other in cells.get(&beside).into_iter().flatten() {
                    pairs += 1;
                    if pairs > MAX_PAIRS {
                        return FxHashMap::default();
                    }
                    if apart(id, other) <= reach {
                        one.union(id, other);
                    }
                }
            }
            cells.entry(cell).or_default().push(id);
        }

        let mut most: FxHashMap<u32, u32> = FxHashMap::default();
        for &id in &ends {
            let best = most.entry(one.find(id)).or_insert(id);
            if self.uses[id as usize] > self.uses[*best as usize] {
                *best = id;
            }
        }
        let mut to = FxHashMap::default();
        for &id in &ends {
            let target = most[&one.find(id)];
            if target != id && apart(id, target) <= 2.0 * reach {
                to.insert(key(self.corners[id as usize]), self.corners[target as usize]);
            }
        }
        to
    }
}

#[cfg(test)]
#[path = "rounding_gaps_tests.rs"]
mod tests;
