// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which sub-grid corners of authored surfaces source cleanup keeps (#14343,
//! #14344).

use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v3;
use crate::source_origin::RangeCursor;
use crate::Mesh;
use rustc_hash::{FxHashMap, FxHashSet};
use std::ops::Range;
use std::sync::atomic::{AtomicU64, Ordering};

mod settle;

type Key = [u32; 3];
type Corners = [[f64; 3]; 3];

static FALLBACKS: AtomicU64 = AtomicU64::new(0);

/// Read + reset: parts that got the grid-based cleanup since the last call,
/// because it closes a surface that their sub-grid corners would leave open.
#[doc(hidden)]
pub fn take_source_corner_fallbacks() -> u64 {
    FALLBACKS.swap(0, Ordering::Relaxed)
}

/// The sub-grid corners to keep among the triangles outside `cut`, decided when
/// the first one is asked for.
#[derive(Default)]
pub(crate) struct AuthoredCorners<'a> {
    cut: &'a [Range<usize>],
    in_cut: RangeCursor<'a>,
    kept: Option<FxHashSet<usize>>,
    /// The index position each output triangle came from, when asked for.
    pub(crate) from: Option<Vec<usize>>,
}

impl<'a> AuthoredCorners<'a> {
    pub(crate) fn new(cut: &'a [Range<usize>]) -> Self {
        Self { cut, in_cut: RangeCursor(cut), ..Self::default() }
    }

    /// Whether the sub-grid triangle at index `at` stays; asked at ascending
    /// positions. A boolean item's never does.
    pub(crate) fn keep(&mut self, mesh: &Mesh, at: usize, points: Corners, height: f64) -> bool {
        !self.in_cut.contains(at)
            && resolved_corner(points, height)
            && self.kept.get_or_insert_with(|| {
                let (kept, fallbacks) = decide(mesh, self.cut);
                FALLBACKS.fetch_add(fallbacks, Ordering::Relaxed);
                kept
            }).contains(&at)
    }
}

/// At the longest edge the altitude divided by the shorter incident
/// edge is the sine of the larger base angle. A flat ear has two shallow
/// base angles. A small but well-shaped triangle, or a right corner on a
/// very short edge, does not (#14343, #14344). Require a base angle of
/// at least 30 degrees (sin = 1/2), so that a sub-grid triangle must be
/// at least half as tall as its shortest edge. Use this only below the
/// snap grid on source surfaces, never to admit boolean operands.
fn resolved_corner(points: Corners, height: f64) -> bool {
    let [shortest, _] = sides(points);
    shortest > 0.0 && height >= 0.5 * shortest && !exact_collinear(points)
}

/// The shortest and the longest side.
fn sides([a, b, c]: Corners) -> [f64; 2] {
    let [x, y, z] = [v3::dist(a, b), v3::dist(b, c), v3::dist(c, a)];
    [x.min(y).min(z), x.max(y).max(z)]
}

pub(crate) fn exact_collinear(points: Corners) -> bool {
    points.iter().flatten().all(|v| v.is_finite())
        && [(0, 1), (1, 2), (2, 0)].into_iter().all(|(x, y)| {
            let p = points.map(|p| [p[x], p[y]]);
            crate::math::geom2d::orientation(p[0], p[1], p[2]) == 0
        })
}

pub(crate) fn pos_of(mesh: &Mesh, i: u32) -> [f64; 3] {
    let b = i as usize * 3;
    [mesh.positions[b] as f64, mesh.positions[b + 1] as f64, mesh.positions[b + 2] as f64]
}

/// Height of triangle (a, b, c) over its longest edge (= 2·area / longest),
/// the measure a sliver is judged by. `None` when all three points coincide.
pub(crate) fn height(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> Option<f64> {
    let longest = v3::dist(a, b).max(v3::dist(b, c)).max(v3::dist(c, a));
    if longest <= 0.0 {
        return None;
    }
    Some(v3::norm(v3::tri_normal(a, b, c)) / longest)
}

/// A point, with both signed zeros as one.
fn key(mesh: &Mesh, i: u32) -> Key {
    let b = i as usize * 3;
    [0, 1, 2].map(|k| (mesh.positions[b + k] + 0.0).to_bits())
}

fn points(mesh: &Mesh, t: &[u32]) -> Corners {
    [t[0], t[1], t[2]].map(|i| pos_of(mesh, i))
}

/// The triangles of `mesh` whose vertices exist, by number.
fn triangles(mesh: &Mesh) -> impl Iterator<Item = (usize, &[u32])> {
    let count = mesh.positions.len() / 3;
    mesh.indices.chunks_exact(3).enumerate().filter(move |(_, t)| t.iter().all(|&i| (i as usize) < count))
}

/// The directed edges of a triangle that have a length.
fn edges(mesh: &Mesh, t: &[u32]) -> impl Iterator<Item = (Key, Key)> {
    let k = [t[0], t[1], t[2]].map(|i| key(mesh, i));
    [(k[0], k[1]), (k[1], k[2]), (k[2], k[0])].into_iter().filter(|(a, b)| a != b)
}

/// The triangles that share edges, transitively. Cleanup of one part never
/// reaches another.
#[derive(Default)]
struct Part {
    /// Index positions of its triangles, ascending.
    at: Vec<usize>,
    corners: Vec<usize>,
}

/// The index positions of the corners to keep in `mesh`, none of them in `cut`,
/// and how many parts keep none because of the last rule.
///
/// Even a sharp corner can be a collapse remnant on an open surface, so extreme
/// needles need a closed surface. Distinct collinear edges count there: their
/// ear is still awaiting repair. A corner that no remaining triangle borders goes
/// too: it alone would only add open edges. And a part keeps none if the
/// grid-based cleanup closes a surface that its corners would leave open, or
/// puts fewer triangles on an edge.
///
/// The per-element backstop drops needles of a kept corner's shape unless the
/// whole mesh is exactly closed, each edge once in each direction. It splits no
/// side, so it would open the surface: those corners stay only in such a mesh.
fn decide(mesh: &Mesh, cut: &[Range<usize>]) -> (FxHashSet<usize>, u64) {
    let (kept, fallbacks) = choose(mesh, cut, true);
    if !kept.iter().any(|&at| needle(mesh, &mesh.indices[at..at + 3])) {
        return (kept, fallbacks);
    }
    let mut whole = mesh.clone();
    whole.clean_with_corners(&mut AuthoredCorners { kept: Some(kept.clone()), ..AuthoredCorners::default() });
    if crate::exact_topology::strict_closed_mesh(&whole) {
        return (kept, fallbacks);
    }
    choose(mesh, cut, false)
}

fn needle(mesh: &Mesh, t: &[u32]) -> bool {
    mesh.is_degenerate_triangle([t[0], t[1], t[2]])
}

/// [`decide`] without its last rule, with or without `needles`.
fn choose(mesh: &Mesh, cut: &[Range<usize>], needles: bool) -> (FxHashSet<usize>, u64) {
    let (mut kept, mut fallbacks) = (FxHashSet::default(), 0);
    let sides_of = Edges::new(mesh);
    let closed = sides_of.closed(mesh);
    for mut part in sides_of.parts(mesh) {
        let mut in_cut = RangeCursor(cut);
        let mut stays: FxHashSet<(Key, Key)> = FxHashSet::default();
        for &at in &part.at {
            let t = &mesh.indices[at..at + 3];
            let p = points(mesh, t);
            let Some(height) = height(p[0], p[1], p[2]) else { continue };
            if height < SNAP_GRID {
                let extreme = height <= crate::triangulation::straight_corners::SLIVER_TOLERANCE * sides(p)[1];
                if in_cut.contains(at) || !resolved_corner(p, height) || (extreme && !closed[at / 3])
                    || (!needles && needle(mesh, t))
                {
                    continue;
                }
                part.corners.push(at);
            }
            stays.extend(edges(mesh, t));
        }
        // One pass will do: dropping a corner that nothing borders takes no
        // neighbour from another.
        part.corners.retain(|&at| edges(mesh, &mesh.indices[at..at + 3]).any(|(a, b)| stays.contains(&(b, a))));
        if part.corners.is_empty() {
            continue;
        }
        if opens(mesh, &part) {
            fallbacks += 1;
        } else {
            kept.extend(part.corners);
        }
    }
    (kept, fallbacks)
}

/// Disjoint sets of triangles; the lowest number names each.
struct Sets(Vec<usize>);

impl Sets {
    fn root(&mut self, mut i: usize) -> usize {
        while self.0[i] != i {
            self.0[i] = self.0[self.0[i]];
            i = self.0[i];
        }
        i
    }

    fn join(&mut self, i: usize, j: usize) {
        let (i, j) = (self.root(i), self.root(j));
        self.0[i.max(j)] = i.min(j);
    }
}

fn undirected((a, b): (Key, Key)) -> (Key, Key) {
    if a < b { (a, b) } else { (b, a) }
}

/// How many triangles use each edge of a mesh, and the first of them.
struct Edges(FxHashMap<(Key, Key), (u32, usize)>);

impl Edges {
    fn new(mesh: &Mesh) -> Self {
        let mut uses: FxHashMap<(Key, Key), (u32, usize)> = FxHashMap::default();
        for (n, t) in triangles(mesh) {
            for side in edges(mesh, t).map(undirected) {
                uses.entry(side).or_insert((0, n)).0 += 1;
            }
        }
        Self(uses)
    }

    /// Join the triangles of every edge whose number of uses passes `over`.
    fn joined(&self, mesh: &Mesh, over: impl Fn(u32) -> bool) -> Sets {
        let mut sets = Sets((0..mesh.indices.len() / 3).collect());
        for (n, t) in triangles(mesh) {
            for side in edges(mesh, t).map(undirected) {
                let (uses, first) = self.0[&side];
                if over(uses) {
                    sets.join(first, n);
                }
            }
        }
        sets
    }

    /// Whether each triangle lies in a closed surface: one connected over edges
    /// of two triangles, that uses every edge an even number of times. Solids
    /// that only touch along an edge are closed each for itself, and so is one
    /// with a loose face on its edge.
    fn closed(&self, mesh: &Mesh) -> Vec<bool> {
        let mut sets = self.joined(mesh, |uses| uses == 2);
        let mut odd: FxHashSet<(usize, (Key, Key))> = FxHashSet::default();
        for (n, t) in triangles(mesh) {
            for side in edges(mesh, t).map(undirected).filter(|side| self.0[side].0 != 2) {
                let use_of = (sets.root(n), side);
                if !odd.remove(&use_of) {
                    odd.insert(use_of);
                }
            }
        }
        let open: FxHashSet<usize> = odd.into_iter().map(|(set, _)| set).collect();
        (0..mesh.indices.len() / 3).map(|n| !open.contains(&sets.root(n))).collect()
    }

    /// The parts of `mesh`, in the order of their first triangle.
    fn parts(&self, mesh: &Mesh) -> Vec<Part> {
        let mut sets = self.joined(mesh, |_| true);
        let mut slot: FxHashMap<usize, usize> = FxHashMap::default();
        let mut parts: Vec<Part> = Vec::new();
        for (n, _) in triangles(mesh) {
            let i = *slot.entry(sets.root(n)).or_insert(parts.len());
            if i == parts.len() {
                parts.push(Part::default());
            }
            parts[i].at.push(3 * n);
        }
        parts
    }
}

/// One part after a cleanup.
struct Cleaned {
    /// The input triangle of each output triangle.
    from: Vec<usize>,
    uses: Edges,
    closed: Vec<bool>,
}

impl Cleaned {
    fn new(mut mesh: Mesh, corners: FxHashSet<usize>) -> Self {
        let mut corners = AuthoredCorners { kept: Some(corners), from: Some(Vec::new()), ..AuthoredCorners::default() };
        mesh.clean_with_corners(&mut corners);
        let uses = Edges::new(&mesh);
        let closed = uses.closed(&mesh);
        Self { from: corners.from.unwrap_or_default(), uses, closed }
    }
}

/// Whether a surface that the grid-based cleanup of `part` closes is open once
/// its corners stay, or any edge has more triangles than there. The latter
/// happens when two faces cut the same corner off, as one triangle seen from
/// both sides: the grid-based cleanup drops both (#14343). It counts on open
/// surfaces too, since those can still close at the weld grid.
fn opens(mesh: &Mesh, part: &Part) -> bool {
    let mut alone = Mesh::new();
    let mut corners = FxHashSet::default();
    for &at in &part.at {
        if part.corners.binary_search(&at).is_ok() {
            corners.insert(alone.indices.len());
        }
        for &i in &mesh.indices[at..at + 3] {
            alone.indices.push(alone.indices.len() as u32);
            alone.positions.extend_from_slice(&mesh.positions[3 * i as usize..][..3]);
        }
    }
    let grid = Cleaned::new(alone.clone(), FxHashSet::default());
    let with = Cleaned::new(alone, corners);
    let most = |side| grid.uses.0.get(&side).map_or(2, |(uses, _)| (*uses).max(2));
    if with.uses.0.iter().any(|(&side, &(uses, _))| uses > most(side)) {
        return true;
    }
    let closed: FxHashSet<usize> =
        grid.from.iter().zip(&grid.closed).filter(|(_, closed)| **closed).map(|(at, _)| *at).collect();
    with.from.iter().zip(&with.closed).any(|(at, still)| !still && closed.contains(at))
}

#[cfg(test)]
#[path = "source_corners_tests.rs"]
mod tests;
