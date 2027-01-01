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
use rustc_hash::{FxHashMap, FxHashSet};

/// Pairs of corners that may be compared in one element; past this it stays as it is.
const MAX_PAIRS: usize = 2_000_000;

/// One mesh of a finished element.
#[derive(Clone, Copy)]
pub struct ElementPart<'a> {
    pub positions: &'a [f32],
    pub indices: &'a [u32],
    pub origin: [f64; 3],
}

/// A corner relative to the element's first origin, by its bits.
type Key = [u64; 3];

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

    /// The positions of this part with the corners in `to` moved.
    fn moved(&self, base: &[f64; 3], to: &FxHashMap<Key, [f64; 3]>) -> Vec<f32> {
        let mut positions = self.positions.to_vec();
        for (i, p) in positions.chunks_exact_mut(3).enumerate() {
            if let Some(target) = to.get(&key(self.at(i as u32, base))) {
                for k in 0..3 {
                    p[k] = (target[k] - (self.origin[k] - base[k])) as f32;
                }
            }
        }
        positions
    }
}

/// New positions for the `parts` of one element, with corners joined, if that closes gaps.
/// The vertices keep their order, and the triangles stay as they are. Every element is
/// asked, so a closed one must be cheap: see [`closed`].
pub fn join_rounding_gaps(parts: &[ElementPart]) -> Option<Vec<Vec<f32>>> {
    if closed(parts) {
        return None;
    }
    join_open(parts)
}

#[cold]
#[inline(never)]
fn join_open(parts: &[ElementPart]) -> Option<Vec<Vec<f32>>> {
    let base = parts.first()?.origin;
    let mut edges = Edges::of(parts);
    let mut best: Option<Vec<Vec<f32>>> = None;
    // The nearest first: a wider reach can take a corner that belongs elsewhere.
    for reach in [ROUNDED_APART_M, GRID_APART_M] {
        let to = edges.targets(reach);
        if to.is_empty() {
            continue;
        }
        let next: Vec<_> = view(best.as_deref(), parts).iter().map(|p| p.moved(&base, &to)).collect();
        let then = view(Some(&next), parts);
        let joined = Edges::of(&then);
        // Against the element as it came, so that two steps do not add up.
        if joined.better_than(&edges)
            && is_as_large(parts, &then, &base)
            // A part alone is the whole element, which has just been compared.
            && parts.iter().zip(&then).all(|(a, b)| if parts.len() == 1 { is_near(a, b, &base, reach) } else { is_kept(a, b, &base, reach) })
        {
            (edges, best) = (joined, Some(next));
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

/// Whether part `b` is no more open than `a` was, as large, and near it.
fn is_kept(a: &ElementPart, b: &ElementPart, base: &[f64; 3], reach: f64) -> bool {
    is_near(a, b, base, reach)
        && Edges::of(&[*b]).no_worse_than(&Edges::of(&[*a]))
        && is_as_large(&[*a], &[*b], base)
}

/// Whether no corner of `b` is farther from where `a` has it than it may go.
fn is_near(a: &ElementPart, b: &ElementPart, base: &[f64; 3], reach: f64) -> bool {
    a.indices.iter().map(|&i| (a.at(i, base), b.at(i, base))).all(|(a, b)| key(a) == key(b) || apart(&a, &b) <= farthest(&a, reach))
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

/// Whether each edge is met by one that runs back, without a table: every directed edge
/// adds a value of its two ends that is the negative one the other way round, so a closed
/// element sums to 0. Each vertex is hashed once.
fn closed(parts: &[ElementPart]) -> bool {
    let Some(base) = parts.first().map(|p| p.origin) else { return true };
    let hash = |p: [f64; 3]| {
        p.iter().fold(0x51_7c_c1_b7_u64, |h, x| {
            let h = (h ^ x.to_bits()).wrapping_mul(0x9e37_79b9_7f4a_7c15);
            h ^ (h >> 32)
        })
    };
    let (mut sum, mut hashes) = (0_u64, Vec::new());
    for part in parts {
        hashes.clear();
        let by = [0, 1, 2].map(|k| part.origin[k] - base[k]);
        hashes.extend(part.positions.chunks_exact(3).map(|p| hash([0, 1, 2].map(|k| f64::from(p[k]) + by[k] + 0.0))));
        let of = |i: u32| hashes.get(i as usize).copied().unwrap_or(1);
        for t in part.indices.chunks_exact(3) {
            let [a, b, c] = [of(t[0]), of(t[1]), of(t[2])];
            for (a, b) in [(a, b), (b, c), (c, a)] {
                sum = sum.wrapping_add(a.wrapping_mul(b.rotate_left(32))).wrapping_sub(b.wrapping_mul(a.rotate_left(32)));
            }
        }
    }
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
    /// The ends of every edge, open or not.
    all: Vec<(u32, u32)>,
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
        let all = ways.keys().copied().collect();
        let mut open: Vec<_> = ways.into_iter().filter(|(_, [there, back])| there != back).map(|(edge, _)| edge).collect();
        // The order of the table is not the same on every target.
        open.sort_unstable();
        Self { corners, uses, open, all, doubled }
    }

    fn no_worse_than(&self, other: &Self) -> bool {
        self.open.len() <= other.open.len() && self.doubled <= other.doubled
    }

    fn better_than(&self, other: &Self) -> bool {
        self.open.len() < other.open.len() && self.doubled <= other.doubled
    }

    /// Where the ends of open edges go so that those within `reach` of each other are one:
    /// to the one most triangles use, of equals to the first. None goes farther than
    /// [`farthest`], however long a row of them is. Two ends of one edge are two corners, however
    /// short it is: a small part that was never cut can be finer than the kernel's grid.
    fn targets(&self, reach: f64) -> FxHashMap<Key, [f64; 3]> {
        let mut ends: Vec<u32> = self.open.iter().flat_map(|&(a, b)| [a, b]).collect();
        ends.sort_unstable();
        ends.dedup();
        ends.retain(|&id| self.corners[id as usize].iter().all(|x| x.is_finite()));
        let at = |id: u32| &self.corners[id as usize];
        let widest = ends.iter().fold(reach, |m, &id| m.max(reach_at(at(id), reach)));

        let mut one = UnionFind::new(self.corners.len());
        let mut cells: FxHashMap<[i64; 3], Vec<u32>> = FxHashMap::default();
        let mut pairs = 0;
        // Cells four reaches wide, so that few corners have to look into the next one.
        let cell = |p: &[f64; 3], by: [f64; 3]| [0, 1, 2].map(|i| ((p[i] + by[i]) / (4.0 * widest)).floor() as i64);
        for &id in &ends {
            let p = at(id);
            let (low, high) = (cell(p, [-widest; 3]), cell(p, [widest; 3]));
            for x in low[0]..=high[0] {
                for y in low[1]..=high[1] {
                    for z in low[2]..=high[2] {
                        for &other in cells.get(&[x, y, z]).into_iter().flatten() {
                            pairs += 1;
                            if pairs > MAX_PAIRS {
                                return FxHashMap::default();
                            }
                            if apart(p, at(other)) <= reach_at(p, reach) {
                                one.union(id, other);
                            }
                        }
                    }
                }
            }
            cells.entry(cell(p, [0.0; 3])).or_default().push(id);
        }

        let real: FxHashSet<u32> =
            self.all.iter().filter_map(|&(a, b)| Some(one.find(a)).filter(|root| *root == one.find(b))).collect();

        let mut most: FxHashMap<u32, u32> = FxHashMap::default();
        for &id in &ends {
            let best = most.entry(one.find(id)).or_insert(id);
            if self.uses[id as usize] > self.uses[*best as usize] {
                *best = id;
            }
        }
        let mut to = FxHashMap::default();
        for &id in &ends {
            let root = one.find(id);
            let target = most[&root];
            if target != id && !real.contains(&root) && apart(at(id), at(target)) <= farthest(at(id), reach) {
                to.insert(key(self.corners[id as usize]), self.corners[target as usize]);
            }
        }
        to
    }
}

#[cfg(test)]
#[path = "rounding_gaps_tests.rs"]
mod tests;
