// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Close the gaps of a finished element whose faces store one corner twice (#14824).
//!
//! Each face works out its corners from its own plane, so two faces that meet can store
//! their shared corner a rounding step apart, or up to half a step of the kernel's grid on
//! a slope. Here the two become one again, at the position most triangles use. Only ends
//! of open edges are joined, never the two ends of one edge, so every triangle stays. The
//! result counts only if it has fewer open edges, no part has more, and the volume stays.
//! Every other element keeps its bits.
//!
//! This is decided on the finished element: a cut in between may be open and close again
//! when it is scaled or placed.
//!
//! Not covered: a gap where a triangle is missing or a face ends inside its neighbour's
//! edge. Joining corners closes neither. One such case is a narrow face beside a cut whose
//! neighbour drops a corner it keeps, 25 to 70 um from the next one: see
//! `csg::consolidate::conform::needle_gaps` for when its thin triangle stays out.

use crate::math::tol::{
    APART_GROWS_UNTIL_M, F32_ULP_SCALE, GRID_APART_M, JOINED_MOVE_M, JOINED_MOVE_REACHES, ROUNDED_APART_M,
    SAME_VOLUME_M3, SAME_VOLUME_REL,
};
use crate::{Point3, UnionFind};

mod close_pairs;
mod edges;
use close_pairs::{close_pairs, open_ends};
use edges::{balance, mixed, open_hashes, tally, Chains};

/// No corner, or no place.
const NONE: u32 = u32::MAX;

/// One mesh of a finished element.
#[derive(Clone, Copy)]
pub struct ElementPart<'a> {
    pub positions: &'a [f32],
    pub indices: &'a [u32],
    pub origin: [f64; 3],
}

/// How far a corner at `p` may lie from its other copies: `reach`, or a few `f32` steps
/// where it is so far out that those are longer, up to [`APART_GROWS_UNTIL_M`].
fn reach_at(p: &[f64; 3], reach: f64) -> f64 {
    reach.max(p.iter().fold(0.0_f64, |m, x| m.max(x.abs())).min(APART_GROWS_UNTIL_M) * F32_ULP_SCALE)
}

/// How far a corner at `p` may go: see [`JOINED_MOVE_M`].
fn farthest(p: &[f64; 3], reach: f64) -> f64 {
    (JOINED_MOVE_REACHES * reach_at(p, reach)).min(JOINED_MOVE_M)
}

fn apart(a: &[f64; 3], b: &[f64; 3]) -> f64 {
    (Point3::from(*a) - Point3::from(*b)).norm()
}

/// Only identical corners are one.
fn same(a: &[f64; 3], b: &[f64; 3]) -> bool {
    a.map(f64::to_bits) == b.map(f64::to_bits)
}

/// A stored corner of a part that lies `by` from the base: see [`ElementPart::by`].
#[inline]
fn placed(p: &[f32], by: &[f64; 3]) -> [f64; 3] {
    [0, 1, 2].map(|k| f64::from(p[k]) + by[k])
}

impl ElementPart<'_> {
    /// Where this part's origin lies from `base`. `+ 0.0` makes the two zeros one.
    fn by(&self, base: &[f64; 3]) -> [f64; 3] {
        [0, 1, 2].map(|k| self.origin[k] - base[k] + 0.0)
    }

    fn corners(&self, base: &[f64; 3]) -> impl Iterator<Item = [f64; 3]> + '_ {
        let by = self.by(base);
        self.positions.chunks_exact(3).map(move |p| placed(p, &by))
    }

    fn triangles(&self, base: &[f64; 3]) -> impl Iterator<Item = [[f64; 3]; 3]> + '_ {
        let by = self.by(base);
        self.indices.chunks_exact(3).map(move |t| [t[0], t[1], t[2]].map(|i| placed(&self.positions[3 * i as usize..][..3], &by)))
    }
}

/// Whether an edge of the element is not met by one that runs back, bit for bit. Only then
/// can [`join_rounding_gaps`] change it, here or wherever all its corners are placed alike.
pub fn has_open_edges(parts: &[ElementPart]) -> bool {
    open_hashes(parts).is_some()
}

/// New positions for the `parts` of one element, with corners joined, if that closes gaps.
/// The vertices keep their order, and the triangles stay as they are. Every element is
/// asked, so a closed one must be cheap: see [`open_hashes`].
pub fn join_rounding_gaps(parts: &[ElementPart]) -> Option<Vec<Vec<f32>>> {
    join_open(parts, open_hashes(parts)?)
}

#[cold]
#[inline(never)]
fn join_open(parts: &[ElementPart], hashes: Vec<u64>) -> Option<Vec<Vec<f32>>> {
    let base = parts.first()?.origin;
    let mut gaps = Gaps::of(parts, &hashes)?;
    let mut best: Option<Vec<Vec<f32>>> = None;
    // Per part, against the element as it came, so that two steps do not add up.
    let mut change = vec![[0; 2]; parts.len()];
    // The nearest first: a wider reach can take a corner that belongs elsewhere.
    for reach in [ROUNDED_APART_M, GRID_APART_M] {
        let now = view(best.as_deref(), parts);
        let Some((next, changed)) = gaps.joined(&now, reach, &change) else { continue };
        let then = view(Some(&next), parts);
        if is_as_large(parts, &then, &base)
            && parts.iter().zip(&then).all(|(a, b)| is_near(a, b, &base, reach) && (parts.len() == 1 || is_as_large(&[*a], &[*b], &base)))
        {
            let again = if reach < GRID_APART_M { open_hashes(&then).and_then(|hashes| Gaps::of(&then, &hashes)) } else { None };
            (best, change) = (Some(next), changed);
            let Some(again) = again else { break };
            gaps = again;
        }
    }
    best
}

fn view<'a>(joined: Option<&'a [Vec<f32>]>, parts: &[ElementPart<'a>]) -> Vec<ElementPart<'a>> {
    match joined {
        Some(joined) => joined.iter().zip(parts).map(|(positions, part)| ElementPart { positions, ..*part }).collect(),
        None => parts.to_vec(),
    }
}

/// Whether no corner of `b` is farther from where `a` has it than it may go.
fn is_near(a: &ElementPart, b: &ElementPart, base: &[f64; 3], reach: f64) -> bool {
    a.corners(base).zip(b.corners(base)).all(|(a, b)| same(&a, &b) || apart(&a, &b) <= farthest(&a, reach))
}

/// See [`SAME_VOLUME_M3`] and [`SAME_VOLUME_REL`]. Asked of all parts together as well: two
/// sheets that face each other have no volume alone, but one between them. The volume of an
/// open element depends on where it is seen from, what its faces sweep does not: both count.
fn is_as_large(a: &[ElementPart], b: &[ElementPart], base: &[f64; 3]) -> bool {
    let triangles = |parts| <[ElementPart]>::iter(parts).flat_map(|p| p.triangles(base)).map(|t| t.map(Point3::from));
    let mut both = triangles(a).zip(triangles(b)).peekable();
    let Some((from_a, from_b)) = both.peek().map(|(a, b)| (a[0], b[0])) else { return true };
    // Enclosed volume, seen from the first corner. The gaps of a rounding step do not count.
    let volume = |t: &[Point3<f64>; 3], from: Point3<f64>| (t[0] - from).dot(&(t[1] - from).cross(&(t[2] - from))) / 6.0;
    let (mut va, mut vb, mut sum, mut at_most) = (0.0, 0.0, 0.0, 0.0);
    for (a, b) in both {
        va += volume(&a, from_a);
        vb += volume(&b, from_b);
        if a != b {
            let (swept, limit) = swept(&a, &b);
            sum += swept;
            at_most += limit;
            if at_most >= SAME_VOLUME_M3 {
                return false;
            }
        }
    }
    [va - vb, sum].iter().all(|change| change.abs() < SAME_VOLUME_M3 && change.abs() <= va.abs() * SAME_VOLUME_REL)
}

/// The volume between a face and where it goes, and a limit that holds however the element
/// is open: its area times the farthest any of its corners leaves its plane. Added up over
/// all faces, nothing in the limit cancels out.
fn swept(a: &[Point3<f64>; 3], b: &[Point3<f64>; 3]) -> (f64, f64) {
    let area = |t: &[Point3<f64>; 3]| (t[1] - t[0]).cross(&(t[2] - t[0])) / 2.0;
    let area = (area(a) + area(b)) / 2.0;
    let by = [0, 1, 2].map(|k| (b[k] - a[k]).dot(&area));
    ((by[0] + by[1] + by[2]) / 3.0, by.iter().fold(0.0, |most, by| by.abs().max(most)))
}

/// The corners of an element that may be copies of one: ends of open edges close together.
struct Gaps {
    /// For each stored corner its hash and its place in `corners`, or [`NONE`].
    stored: Vec<[u64; 2]>,
    /// In the order of the triangles, and how many triangles use them.
    corners: Vec<([f64; 3], u32)>,
    /// Two that are close. The second comes first in the triangles.
    pairs: Vec<(u32, u32)>,
    /// The edges that end there: the part, and both ends as in `stored`.
    edges: Vec<(u32, [(u64, u32); 2])>,
}

impl Gaps {
    fn of(parts: &[ElementPart], hashes: &[u64]) -> Option<Self> {
        let base = parts.first()?.origin;
        let mut stored = balance(parts, hashes);
        let (at, ends) = open_ends(parts, &base, &mut stored);
        let mut pairs = close_pairs(&at, &ends)?;

        // Only the corners in pairs count from here on, in the order of the triangles.
        let mut place = vec![NONE; at.len()];
        for end in pairs.iter().flat_map(|&(a, b)| [a, b]) {
            place[end as usize] = at.len() as u32;
        }
        let (mut corners, mut edges, mut first) = (Vec::new(), Vec::new(), 0);
        for (n, part) in parts.iter().enumerate() {
            let own = &stored[first..];
            first += part.positions.len() / 3;
            for t in part.indices.chunks_exact(3) {
                let t = [t[0], t[1], t[2]].map(|i| own[i as usize]);
                if t.iter().all(|end| end[1] == u64::from(NONE)) {
                    continue;
                }
                let t = t.map(|[hash, end]| {
                    let Some(place) = place.get_mut(end as usize).filter(|place| **place != NONE) else { return (hash, NONE) };
                    if *place as usize == at.len() {
                        *place = corners.len() as u32;
                        corners.push((at[end as usize], 0));
                    }
                    corners[*place as usize].1 += 1;
                    (hash, *place)
                });
                for [a, b] in [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]] {
                    if a.0 != b.0 && a.1.min(b.1) != NONE {
                        edges.push((n as u32, [a, b]));
                    }
                }
            }
        }
        for [_, end] in &mut stored {
            *end = place.get(*end as usize).copied().unwrap_or(NONE).into();
        }
        for (a, b) in &mut pairs {
            let [x, y] = [*a, *b].map(|end| place[end as usize]);
            (*a, *b) = (x.max(y), x.min(y));
        }
        Some(Self { stored, corners, pairs, edges })
    }

    /// Where the corners go so that those within `reach` of each other are one: to the one
    /// most triangles use, of equals to the first. None goes farther than [`farthest`],
    /// however long a row of them is. Two ends of one edge are two corners, however short it
    /// is: a small part that was never cut can be finer than the kernel's grid.
    fn targets(&self, reach: f64) -> Vec<Option<[f64; 3]>> {
        let mut one = UnionFind::new(self.corners.len());
        for &(a, b) in &self.pairs {
            let [p, q] = [a, b].map(|c| self.corners[c as usize].0);
            if apart(&p, &q) <= reach_at(&p, reach) {
                one.union(a, b);
            }
        }
        let root: Vec<u32> = (0..self.corners.len() as u32).map(|c| one.find(c)).collect();
        // The best of each set.
        let mut best = vec![None; root.len()];
        for (&root, corner) in root.iter().zip(&self.corners) {
            let best: &mut Option<([f64; 3], u32)> = &mut best[root as usize];
            if best.is_none_or(|best| corner.1 > best.1) {
                *best = Some(*corner);
            }
        }
        for (_, [(_, a), (_, b)]) in &self.edges {
            if let (Some(a), Some(b)) = (root.get(*a as usize), root.get(*b as usize)) {
                if a == b {
                    best[*a as usize] = None;
                }
            }
        }
        let to = |(&root, (p, _)): (&u32, &([f64; 3], u32))| {
            best[root as usize].map(|best| best.0).filter(|to| !same(to, p) && apart(p, to) <= farthest(p, reach))
        };
        root.iter().zip(&self.corners).map(to).collect()
    }

    fn every_edge(&self, parts: &[ElementPart]) -> Vec<(u32, [(u64, u32); 2])> {
        let (mut edges, mut first) = (Vec::new(), 0);
        for (n, part) in parts.iter().enumerate() {
            for t in part.indices.chunks_exact(3) {
                let [a, b, c] = [t[0], t[1], t[2]].map(|i| self.stored[first + i as usize]).map(|[hash, corner]| (hash, corner as u32));
                edges.extend([[a, b], [b, c], [c, a]].map(|ends| (n as u32, ends)));
            }
            first += part.positions.len() / 3;
        }
        edges
    }

    /// The positions with the corners within `reach` joined, and how many open and doubled
    /// edges each part has more than at first, `before` included. Only if the element has
    /// fewer open edges, no more that are used twice the same way (a doubled face cancels
    /// itself out), and no part has more of either.
    fn joined(&self, parts: &[ElementPart], reach: f64, before: &[[i32; 2]]) -> Option<(Vec<Vec<f32>>, Vec<[i32; 2]>)> {
        let to = self.targets(reach);
        if to.iter().all(Option::is_none) {
            return None;
        }
        let base = parts.first()?.origin;
        let target = |corner: u32| to.get(corner as usize).copied().flatten();
        let moved = |by: &[f64; 3], p: [f64; 3]| [0, 1, 2].map(|k| (p[k] - by[k]) as f32);
        let hash = |p: [f64; 3]| mixed(p.map(f64::to_bits));
        let after = |n: u32, (was, corner): (u64, u32)| {
            let Some(p) = target(corner) else { return was };
            let by = parts[n as usize].by(&base);
            hash(placed(&moved(&by, p), &by))
        };
        // Seen from another origin a target can be a step off. The corner is then one of its
        // own, or the copy of a closed one: only then do edges away from `corners` change.
        let mut is: Vec<_> = self.edges.iter().map(|&(n, [a, b])| (n, after(n, a), after(n, b))).collect();
        let (mut off, mut beside) = (Chains::new(2 * is.len()), Vec::new());
        for (&(_, ends), to) in self.edges.iter().zip(&is) {
            for (end, to) in ends.iter().zip([to.1, to.2]) {
                if to != end.0 && target(end.1).is_some_and(|p| to != hash(p)) {
                    off.push(to);
                    beside.push(to);
                }
            }
        }
        let lands = |&[hash, corner]: &[u64; 2]| corner == u64::from(NONE) && off.at(hash).any(|i| beside[i as usize] == hash);
        let mut edges = &self.edges;
        let every;
        if !beside.is_empty() && self.stored.iter().any(lands) {
            every = self.every_edge(parts);
            edges = &every;
            is = every.iter().map(|&(n, [a, b])| (n, after(n, a), after(n, b))).collect();
        }
        let was = edges.iter().map(|&(n, [a, b])| (n, a.0, b.0));
        let is = is.iter().copied();
        let mut all = [[0; 2]];
        tally(was.clone().map(|e| (0, e.1, e.2)), -1, &mut all);
        tally(is.clone().map(|e| (0, e.1, e.2)), 1, &mut all);
        if all[0][0] >= 0 || all[0][1] > 0 {
            return None;
        }
        let mut change = before.to_vec();
        tally(was, -1, &mut change);
        tally(is, 1, &mut change);
        if change.iter().flatten().any(|more| *more > 0) {
            return None;
        }
        let mut stored = self.stored.iter();
        let next = parts.iter().map(|part| {
            let (mut positions, by) = (part.positions.to_vec(), part.by(&base));
            for (p, &[_, corner]) in positions.chunks_exact_mut(3).zip(&mut stored) {
                if let Some(target) = target(corner as u32) {
                    p.copy_from_slice(&moved(&by, target));
                }
            }
            positions
        });
        Some((next.collect(), change))
    }
}

#[cfg(test)]
#[path = "rounding_gaps_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "rounding_gaps/plain_search_tests.rs"]
mod plain_search_tests;

#[cfg(test)]
#[path = "rounding_gaps/volume_limit_tests.rs"]
mod volume_limit_tests;
