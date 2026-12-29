// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which sub-grid corners of authored surfaces source cleanup keeps (#14343,
//! #14344).

use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v3;
use crate::source_origin::RangeCursor;
use crate::Mesh;
use incidence::Edges;
use rustc_hash::{FxHashMap, FxHashSet};
use std::ops::Range;
use std::sync::atomic::{AtomicU64, Ordering};

mod incidence;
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
    kept: Option<Vec<bool>>,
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
            && self.is_kept_cold(mesh, at)
    }

    #[cold]
    #[inline(never)]
    fn is_kept_cold(&mut self, mesh: &Mesh, at: usize) -> bool {
        let kept = self.kept.get_or_insert_with(|| {
            let (kept, fallbacks) = decide_mask(mesh, self.cut);
            FALLBACKS.fetch_add(fallbacks, Ordering::Relaxed);
            kept
        });
        kept.get(at / 3).copied().unwrap_or(false)
    }
}

/// At the longest edge the altitude divided by the shorter incident
/// edge is the sine of the larger base angle. A flat ear has two shallow
/// base angles. A small but well-shaped triangle, or a right corner on a
/// very short edge, does not (#14343, #14344). Require a base angle of
/// at least 30 degrees (sin = 1/2), so that a sub-grid triangle must be
/// at least half as tall as its shortest edge. Use this only below the
/// snap grid on source surfaces, never to admit boolean operands.
#[cold]
#[inline(never)]
fn resolved_corner(points: Corners, height: f64) -> bool {
    let [shortest, _] = sides(points);
    shortest > 0.0 && height >= 0.5 * shortest && !exact_collinear(points)
}

/// The shortest and the longest side.
fn sides([a, b, c]: Corners) -> [f64; 2] {
    let [x, y, z] = [v3::dist(a, b), v3::dist(b, c), v3::dist(c, a)];
    [x.min(y).min(z), x.max(y).max(z)]
}

#[inline(never)]
pub(crate) fn exact_collinear(points: Corners) -> bool {
    for p in points {
        if !p[0].is_finite() || !p[1].is_finite() || !p[2].is_finite() {
            return false;
        }
    }
    for (x, y) in [(0, 1), (1, 2), (2, 0)] {
        let p0 = [points[0][x], points[0][y]];
        let p1 = [points[1][x], points[1][y]];
        let p2 = [points[2][x], points[2][y]];
        if crate::math::geom2d::orientation(p0, p1, p2) != 0 {
            return false;
        }
    }
    true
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
    [
        (mesh.positions[b] + 0.0).to_bits(),
        (mesh.positions[b + 1] + 0.0).to_bits(),
        (mesh.positions[b + 2] + 0.0).to_bits(),
    ]
}

fn points(mesh: &Mesh, t: &[u32]) -> Corners {
    [pos_of(mesh, t[0]), pos_of(mesh, t[1]), pos_of(mesh, t[2])]
}

fn valid_tri(t: &[u32], count: usize) -> bool {
    (t[0] as usize) < count && (t[1] as usize) < count && (t[2] as usize) < count
}

fn tri_edges(vid: &[u32], t: &[u32]) -> [(u32, u32); 3] {
    let (a, b, c) = (vid[t[0] as usize], vid[t[1] as usize], vid[t[2] as usize]);
    [(a, b), (b, c), (c, a)]
}

fn canon_pair(a: u32, b: u32) -> (u32, u32) {
    if a < b { (a, b) } else { (b, a) }
}

fn dir_key(a: u32, b: u32) -> u64 {
    (u64::from(a) << 32) | u64::from(b)
}

#[cfg(test)]
fn triangles(mesh: &Mesh) -> impl Iterator<Item = (usize, &[u32])> {
    let count = mesh.positions.len() / 3;
    mesh.indices.chunks_exact(3).enumerate().filter(move |(_, t)| valid_tri(t, count))
}

#[cfg(test)]
fn edges(mesh: &Mesh, t: &[u32]) -> impl Iterator<Item = (Key, Key)> {
    let k = [key(mesh, t[0]), key(mesh, t[1]), key(mesh, t[2])];
    [(k[0], k[1]), (k[1], k[2]), (k[2], k[0])].into_iter().filter(|(a, b)| a != b)
}

#[cfg(test)]
fn undirected((a, b): (Key, Key)) -> (Key, Key) {
    if a < b { (a, b) } else { (b, a) }
}

/// The triangles that share edges, transitively. Cleanup of one part never
/// reaches another.
#[derive(Default)]
struct Part {
    /// Index positions of its triangles, ascending.
    at: Vec<usize>,
    corners: Vec<usize>,
}

/// The per-triangle mask of corners to keep in `mesh`, none of them in `cut`,
/// and how many parts keep none because of the last rule.
#[cold]
#[inline(never)]
fn decide_mask(mesh: &Mesh, cut: &[Range<usize>]) -> (Vec<bool>, u64) {
    let (kept, fallbacks) = choose(mesh, cut, true);
    let has_needle = kept
        .iter()
        .enumerate()
        .any(|(n, &k)| k && needle(mesh, &mesh.indices[3 * n..3 * n + 3]));
    if !has_needle {
        return (kept, fallbacks);
    }
    let mut whole = mesh.clone();
    whole.clean_with_corners(&mut AuthoredCorners {
        kept: Some(kept.clone()),
        ..AuthoredCorners::default()
    });
    if crate::exact_topology::strict_closed_mesh(&whole) {
        return (kept, fallbacks);
    }
    choose(mesh, cut, false)
}

#[cfg(test)]
fn decide(mesh: &Mesh, cut: &[Range<usize>]) -> (FxHashSet<usize>, u64) {
    let (mask, fallbacks) = decide_mask(mesh, cut);
    let kept = mask.into_iter().enumerate().filter_map(|(n, k)| k.then_some(3 * n)).collect();
    (kept, fallbacks)
}

fn needle(mesh: &Mesh, t: &[u32]) -> bool {
    mesh.is_degenerate_triangle([t[0], t[1], t[2]])
}

/// [`decide_mask`] without its last rule, with or without `needles`.
#[cold]
#[inline(never)]
fn choose(mesh: &Mesh, cut: &[Range<usize>], needles: bool) -> (Vec<bool>, u64) {
    let mut kept: Vec<bool> = Vec::new();
    let mut fallbacks = 0;
    let mut intern: FxHashMap<Key, u32> = FxHashMap::default();
    let sides_of = Edges::new_with_interner(mesh, &mut intern);
    let closed = sides_of.closed(mesh);
    let ntri = mesh.indices.len() / 3;
    for mut part in sides_of.parts(mesh) {
        let mut in_cut = RangeCursor(cut);
        let mut stays: FxHashSet<u64> = FxHashSet::default();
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
            for (a, b) in tri_edges(&sides_of.vid, t) {
                if a != b {
                    stays.insert(dir_key(a, b));
                }
            }
        }
        // One pass will do: dropping a corner that nothing borders takes no
        // neighbour from another.
        part.corners.retain(|&at| {
            tri_edges(&sides_of.vid, &mesh.indices[at..at + 3])
                .into_iter()
                .any(|(a, b)| a != b && stays.contains(&dir_key(b, a)))
        });
        if part.corners.is_empty() {
            continue;
        }
        if opens(mesh, &part) {
            fallbacks += 1;
        } else {
            if kept.is_empty() {
                kept.resize(ntri, false);
            }
            for at in part.corners {
                kept[at / 3] = true;
            }
        }
    }
    (kept, fallbacks)
}

/// One part after a cleanup.
struct Cleaned {
    from: Vec<usize>,
    uses: Edges,
    closed: Vec<bool>,
}

impl Cleaned {
    #[cold]
    #[inline(never)]
    fn new(mut mesh: Mesh, corners: Vec<bool>, intern: &mut FxHashMap<Key, u32>) -> Self {
        let mut corners = AuthoredCorners {
            kept: Some(corners),
            from: Some(Vec::new()),
            ..AuthoredCorners::default()
        };
        mesh.clean_with_corners(&mut corners);
        let uses = Edges::new_with_interner(&mesh, intern);
        let closed = uses.closed(&mesh);
        Self { from: corners.from.unwrap_or_default(), uses, closed }
    }
}

/// Whether a surface that the grid-based cleanup of `part` closes is open once
/// its corners stay, or any edge has more triangles than there (#14343).
#[cold]
#[inline(never)]
fn opens(mesh: &Mesh, part: &Part) -> bool {
    let alone_ntri = part.at.len();
    let mut alone = Mesh::new();
    let mut corners = vec![false; alone_ntri];
    let mut ci = 0usize;
    for (tri_idx, &at) in part.at.iter().enumerate() {
        if part.corners.get(ci) == Some(&at) {
            corners[tri_idx] = true;
            ci += 1;
        }
        for &i in &mesh.indices[at..at + 3] {
            alone.indices.push(alone.indices.len() as u32);
            alone.positions.extend_from_slice(&mesh.positions[3 * i as usize..][..3]);
        }
    }
    let mut intern: FxHashMap<Key, u32> = FxHashMap::default();
    let grid = Cleaned::new(alone.clone(), Vec::new(), &mut intern);
    let with = Cleaned::new(alone, corners, &mut intern);
    for (&edge, &id) in &with.uses.edge_id {
        let uses = with.uses.uses[id as usize].0;
        let most = grid.uses.edge_id.get(&edge).map_or(2, |&gid| grid.uses.uses[gid as usize].0.max(2));
        if uses > most {
            return true;
        }
    }
    let mut closed = vec![false; alone_ntri];
    for (&at, &is_closed) in grid.from.iter().zip(&grid.closed) {
        if is_closed {
            closed[at / 3] = true;
        }
    }
    with.from.iter().zip(&with.closed).any(|(&at, &still)| !still && closed[at / 3])
}

#[cfg(test)]
#[path = "source_corners_tests.rs"]
mod tests;
