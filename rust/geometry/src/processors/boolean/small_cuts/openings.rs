// SPDX-License-Identifier: MPL-2.0
//! Whether a small cutter comes out of the part on another side than it goes in.
//!
//! The surface of the part that lies inside the cutter is what the cut opens. A recess, a
//! notch and a cope open it in one place: that surface is one piece without a hole in it. A
//! hole that goes through opens it in two places, and a cut right through a leg or a flange
//! takes a whole ring. One piece has the Euler number 1, a ring 0, two pieces 2. The number
//! is counted from the triangles, edges and corners inside the cutter, which is convex, so
//! each of them counts once. Cutters that meet are counted together: what two of them share
//! is convex as well, and is taken off again.
//!
//! The cutter is taken a little larger than it is, so that a surface flush with one of its
//! faces is inside. Two openings closer than that would be one, so they are counted again for
//! the cutter as it is stored, its own faces included. Whatever does not add up, such as an
//! edge that is not between two triangles, is a doubt, and the answer is no.
use super::convex::{dot, normal, triangle, Convex};
use super::{Bounds, V};
use crate::mesh_check::Key3;
use crate::{Mesh, UnionFind};
use rustc_hash::{FxHashMap, FxHashSet};

/// Cutters that meet more triangles of the part are not examined.
const MAX_REACHED: usize = 1024;
/// No more cutters than this are examined together.
const MAX_TOGETHER: usize = 4;
/// Surfaces whose outward normals have a smaller product than this face away from each
/// other: a cutter that meets both has gone from one side of the part to the other.
const FACING_AWAY: f64 = -0.5;

/// What cutters that meet each other open of one part.
pub(super) struct Reached<'a> {
    cutters: Vec<&'a Convex>,
    triangles: Vec<[V; 3]>,
    grow: f64,
}

impl<'a> Reached<'a> {
    /// `None` if they are too many, or meet too many triangles.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn of(host: &Mesh, cutters: &[(&'a Convex, &Bounds)], grow: f64) -> Option<Self> {
        if cutters.len() > MAX_TOGETHER {
            return None;
        }
        let triangles: Vec<_> = (0..host.triangle_count()).map(|t| triangle(host, t)).filter(|corners| {
            let side = |k: usize, pick: fn(f64, f64) -> f64| pick(pick(corners[0][k], corners[1][k]), corners[2][k]);
            cutters.iter().any(|(convex, (min, max))| {
                (0..3).all(|k| side(k, f64::min) <= f64::from(max[k]) + grow && side(k, f64::max) >= f64::from(min[k]) - grow)
                    && convex.reaches(*corners, grow)
            })
        }).take(MAX_REACHED + 1).collect();
        (triangles.len() <= MAX_REACHED)
            .then(|| Self { cutters: cutters.iter().map(|&(convex, _)| convex).collect(), triangles, grow })
    }

    /// Whether any two of the surfaces face away from each other.
    pub(super) fn faces_away(&self) -> bool {
        let normals: Vec<V> = self.triangles.iter().filter_map(|&corners| {
            let n = normal(corners);
            let length = dot(n, n).sqrt();
            (length > 0.0).then(|| n.map(|x| x / length))
        }).collect();
        normals.iter().enumerate().any(|(i, &n)| normals[..i].iter().any(|&m| dot(n, m) < FACING_AWAY))
    }

    /// Whether it is proven that they open the part in one place only, or not at all.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn one_opening(mut self) -> bool {
        self.opens_once() && {
            // Less than any distance between two stored corners, but what is flush is inside.
            self.grow = f64::MIN_POSITIVE;
            self.opens_once()
        }
    }

    fn opens_once(&self) -> bool {
        let count = self.cutters.len();
        let mut euler = 0;
        let mut joined = UnionFind::new(count);
        // One bit for each cutter, as in `set`.
        let mut opens = 0_usize;
        for set in 1_usize..1 << count {
            let first = set.trailing_zeros();
            let mut shared = self.cutters[first as usize].copy();
            for (i, other) in self.cutters.iter().enumerate().skip(first as usize + 1) {
                if set >> i & 1 == 1 {
                    shared = shared.with(other);
                }
            }
            let Some(surface) = self.surface(&shared) else { return false };
            match set.count_ones() {
                1 if surface.pieces > 1 => return false,
                1 if surface.pieces == 1 => opens |= set,
                2 if surface.pieces > 0 => {
                    joined.union(first, set.ilog2());
                }
                _ => {}
            }
            euler += if set.count_ones() % 2 == 1 { surface.euler } else { -surface.euler };
        }
        let mut open = (0..count as u32).filter(|i| opens >> i & 1 == 1).map(|i| joined.find(i));
        match open.next() {
            // Closed in on all sides, which takes no opening at all.
            None => true,
            Some(first) => open.all(|group| group == first) && euler == 1,
        }
    }

    /// The surface of the part inside `solid`. `None` if it does not add up.
    fn surface(&self, solid: &Convex) -> Option<Surface> {
        let mut pieces = UnionFind::new(self.triangles.len());
        // The first triangle at an edge, and how many there are. The map has the type of the one
        // in `EdgeLedger`, so that the browser engine needs no code for another.
        let mut edges: FxHashMap<(Key3, Key3), (u32, u32)> = FxHashMap::default();
        let mut corners: FxHashSet<Key3> = FxHashSet::default();
        let mut inside = 0;
        for triangle in &self.triangles {
            if !solid.reaches(*triangle, self.grow) {
                continue;
            }
            for i in 0..3 {
                let (p, q) = (triangle[i], triangle[(i + 1) % 3]);
                if solid.holds(p, self.grow) {
                    corners.insert(key(p));
                }
                if solid.reaches([p, q, q], self.grow) {
                    let (a, b) = (key(p), key(q));
                    let (first, uses) = edges.entry((a.min(b), a.max(b))).or_insert((inside, 0));
                    *uses += 1;
                    pieces.union(*first, inside);
                }
            }
            inside += 1;
        }
        let whole = edges.values().all(|&(_, uses)| uses == 2);
        whole.then(|| Surface {
            pieces: (0..inside).filter(|&at| pieces.find(at) == at).count(),
            euler: i64::from(inside) - edges.len() as i64 + corners.len() as i64,
        })
    }
}

struct Surface {
    pieces: usize,
    euler: i64,
}

/// Adding zero makes the two zeros one.
fn key(corner: V) -> Key3 {
    corner.map(|v| (v + 0.0).to_bits() as i64)
}

/// The numbers below `count` in groups of those that `meet`, directly or through others. Each
/// group is in ascending order.
pub(super) fn groups(count: usize, meet: impl Fn(usize, usize) -> bool) -> Vec<Vec<usize>> {
    let mut joined = UnionFind::new(count);
    for i in 0..count {
        for j in (0..i).filter(|&j| meet(i, j)) {
            joined.union(j as u32, i as u32);
        }
    }
    let mut groups = Vec::new();
    groups.resize_with(count, Vec::new);
    for i in 0..count {
        groups[joined.find(i as u32) as usize].push(i);
    }
    groups.retain(|group| !group.is_empty());
    groups
}
