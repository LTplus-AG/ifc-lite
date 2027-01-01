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

use crate::math::tol::{F32_ULP_SCALE, GRID_APART_M, JOINED_MOVE_M, ROUNDED_APART_M, SAME_VOLUME_M3, SAME_VOLUME_REL};
use crate::{Point3, UnionFind};

mod close_pairs;
use close_pairs::{close_pairs, open_ends, Chains};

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
/// where it is so far out that those are longer. Past 512 m it grows no more (0.12 mm):
/// coarse coordinates must not turn real holes into gaps.
fn reach_at(p: &[f64; 3], reach: f64) -> f64 {
    reach.max(p.iter().fold(0.0_f64, |m, x| m.max(x.abs())).min(512.0) * F32_ULP_SCALE)
}

/// How far a corner at `p` may go: see [`JOINED_MOVE_M`].
fn farthest(p: &[f64; 3], reach: f64) -> f64 {
    (2.0 * reach_at(p, reach)).min(JOINED_MOVE_M)
}

fn apart(a: &[f64; 3], b: &[f64; 3]) -> f64 {
    (Point3::from(*a) - Point3::from(*b)).norm()
}

/// Only identical corners are one.
fn same(a: &[f64; 3], b: &[f64; 3]) -> bool {
    a.map(f64::to_bits) == b.map(f64::to_bits)
}

fn mixed(p: [u64; 3]) -> u64 {
    p.iter().fold(0x51_7c_c1_b7, |h, x| {
        let h = (h ^ x).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        h ^ (h >> 32)
    })
}

impl ElementPart<'_> {
    /// A stored corner relative to `base`. `+ 0.0` makes the two zeros one.
    #[inline]
    fn corner(&self, p: &[f32], base: &[f64; 3]) -> [f64; 3] {
        [0, 1, 2].map(|k| f64::from(p[k]) + (self.origin[k] - base[k]) + 0.0)
    }

    fn corners<'s>(&'s self, base: &'s [f64; 3]) -> impl Iterator<Item = [f64; 3]> + 's {
        self.positions.chunks_exact(3).map(|p| self.corner(p, base))
    }

    fn triangles<'s>(&'s self, base: &'s [f64; 3]) -> impl Iterator<Item = [[f64; 3]; 3]> + 's {
        self.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]].map(|i| self.corner(&self.positions[3 * i as usize..][..3], base)))
    }
}

/// New positions for the `parts` of one element, with corners joined, if that closes gaps.
/// The vertices keep their order, and the triangles stay as they are. Every element is
/// asked, so a closed one must be cheap: see [`balance`].
pub fn join_rounding_gaps(parts: &[ElementPart]) -> Option<Vec<Vec<f32>>> {
    let stored = balance(parts)?;
    if closed(&stored) {
        return None;
    }
    join_open(parts, stored)
}

#[cold]
#[inline(never)]
fn join_open(parts: &[ElementPart], stored: Vec<[u64; 2]>) -> Option<Vec<Vec<f32>>> {
    let base = parts.first()?.origin;
    let mut gaps = Gaps::of(parts, stored)?;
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
            let again = if reach < GRID_APART_M { balance(&then).and_then(|stored| Gaps::of(&then, stored)) } else { None };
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
    let (va, vb) = (volume(a, base), volume(b, base));
    let most = SAME_VOLUME_M3.min(va.abs() * SAME_VOLUME_REL);
    (va - vb).abs() <= most && swept(a, b, base).abs() <= most
}

/// The volume between the faces of `a` and the same faces of `b`.
fn swept(a: &[ElementPart], b: &[ElementPart], base: &[f64; 3]) -> f64 {
    let triangles = |parts| <[ElementPart]>::iter(parts).flat_map(|p| p.triangles(base)).map(|t| t.map(Point3::from));
    (triangles(a).zip(triangles(b)).filter(|(a, b)| a != b))
        .map(|(a, b)| {
            let area = |t: [Point3<f64>; 3]| (t[1] - t[0]).cross(&(t[2] - t[0])) / 2.0;
            let shift = (b[0] - a[0]) + (b[1] - a[1]) + (b[2] - a[2]);
            shift.dot(&(area(a) + area(b))) / 6.0
        })
        .sum()
}

/// Enclosed volume, seen from the first corner. The gaps of a rounding step do not count.
fn volume(parts: &[ElementPart], base: &[f64; 3]) -> f64 {
    let mut triangles = parts.iter().flat_map(|p| p.triangles(base)).peekable();
    let Some(from) = triangles.peek().map(|t| Point3::from(t[0])) else { return 0.0 };
    triangles
        .map(|t| {
            let [a, b, c] = t.map(|p| Point3::from(p) - from);
            a.dot(&b.cross(&c)) / 6.0
        })
        .sum()
}

/// For each stored corner a hash of its place, and what its edges leave there: each adds the
/// hash of its other end, or takes it away, by the way it runs. Where every edge is met by
/// one that runs back, the copies of a corner together have 0. `None` if an index is wrong.
fn balance(parts: &[ElementPart]) -> Option<Vec<[u64; 2]>> {
    let base = parts.first()?.origin;
    let mut stored = Vec::with_capacity(parts.iter().map(|p| p.positions.len() / 3).sum());
    for part in parts {
        let first = stored.len();
        stored.extend(part.corners(&base).map(|p| [mixed(p.map(f64::to_bits)), 0]));
        let own = &mut stored[first..];
        for t in part.indices.chunks_exact(3) {
            let [a, b, c] = [t[0] as usize, t[1] as usize, t[2] as usize];
            if a.max(b).max(c) >= own.len() {
                return None;
            }
            let [x, y, z] = [own[a][0], own[b][0], own[c][0]];
            own[a][1] = own[a][1].wrapping_add(y.wrapping_sub(z));
            own[b][1] = own[b][1].wrapping_add(z.wrapping_sub(x));
            own[c][1] = own[c][1].wrapping_add(x.wrapping_sub(y));
        }
    }
    Some(stored)
}

/// What is left at a corner, in a form that adds up. The two copies of one corner leave
/// exactly opposite values, so each counts by its own hash.
fn weighed(hash: u64, left: u64) -> u64 {
    left.wrapping_mul(hash.rotate_left(32))
}

/// Whether each edge is met by one that runs back, without looking for the copies of a corner.
fn closed(balance: &[[u64; 2]]) -> bool {
    balance.iter().fold(0_u64, |sum, &[hash, left]| sum.wrapping_add(weighed(hash, left))) == 0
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
    fn of(parts: &[ElementPart], mut stored: Vec<[u64; 2]>) -> Option<Self> {
        let base = parts.first()?.origin;
        let ends = open_ends(parts, &base, &mut stored);
        let mut pairs = close_pairs(&ends)?;

        // Only the corners in pairs count from here on, in the order of the triangles.
        let mut place = vec![NONE; ends.len()];
        for end in pairs.iter().flat_map(|&(a, b)| [a, b]) {
            place[end as usize] = ends.len() as u32;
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
                    if *place as usize == ends.len() {
                        *place = corners.len() as u32;
                        corners.push((ends[end as usize], 0));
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
        let moved = |part: &ElementPart, p: [f64; 3]| {
            [0, 1, 2].map(|k| (p[k] - (part.origin[k] - base[k])) as f32)
        };
        let hash = |p: [f64; 3]| mixed(p.map(f64::to_bits));
        let after = |n: u32, (was, corner): (u64, u32)| {
            let Some(p) = target(corner) else { return was };
            let part = &parts[n as usize];
            hash(part.corner(&moved(part, p), &base))
        };
        // Seen from another origin a target can be a step off. The corner is then one of its
        // own, or the copy of a closed one: only then do edges away from `corners` change.
        let (mut off, mut beside) = (Chains::new(2 * self.edges.len()), Vec::new());
        for &(n, ends) in &self.edges {
            for end in ends {
                if let Some(p) = target(end.1) {
                    let is = after(n, end);
                    if is != hash(p) {
                        off.push(is);
                        beside.push(is);
                    }
                }
            }
        }
        let lands = |&[hash, corner]: &[u64; 2]| corner == u64::from(NONE) && off.at(hash).any(|i| beside[i as usize] == hash);
        let edges = if !beside.is_empty() && self.stored.iter().any(lands) { &self.every_edge(parts) } else { &self.edges };
        let was = edges.iter().map(|&(n, [a, b])| (n, a.0, b.0));
        let is = edges.iter().map(|&(n, [a, b])| (n, after(n, a), after(n, b)));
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
            let mut positions = part.positions.to_vec();
            for (p, &[_, corner]) in positions.chunks_exact_mut(3).zip(&mut stored) {
                if let Some(target) = target(corner as u32) {
                    p.copy_from_slice(&moved(part, target));
                }
            }
            positions
        });
        Some((next.collect(), change))
    }
}

/// Adds `times` the open and the doubled ones of these edges to the sum each belongs to. An
/// edge is the number of its sum and the hashes of its ends.
fn tally(edges: impl ExactSizeIterator<Item = (u32, u64, u64)>, times: i32, sums: &mut [[i32; 2]]) {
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

#[cfg(test)]
#[path = "rounding_gaps_tests.rs"]
mod tests;
