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
use super::{meets, Bounds, V};
use crate::Mesh;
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
        let mut joined = Groups::new(count);
        let mut opens = vec![false; count];
        for set in 1_usize..1 << count {
            let members: Vec<usize> = (0..count).filter(|i| set >> i & 1 == 1).collect();
            let shared = members[1..].iter().fold(self.cutters[members[0]].copy(), |solid, &i| solid.with(self.cutters[i]));
            let Some(surface) = self.surface(&shared) else { return false };
            match members[..] {
                [_] if surface.pieces > 1 => return false,
                [one] => opens[one] = surface.pieces == 1,
                [a, b] if surface.pieces > 0 => joined.join(a, b),
                _ => {}
            }
            euler += if members.len() % 2 == 1 { surface.euler } else { -surface.euler };
        }
        let mut open = (0..count).filter(|&i| opens[i]).map(|i| joined.of(i));
        match open.next() {
            // Closed in on all sides, which takes no opening at all.
            None => true,
            Some(first) => open.all(|group| group == first) && euler == 1,
        }
    }

    /// The surface of the part inside `solid`. `None` if it does not add up.
    fn surface(&self, solid: &Convex) -> Option<Surface> {
        let inside: Vec<&[V; 3]> = self.triangles.iter().filter(|&&corners| solid.reaches(corners, self.grow)).collect();
        let mut pieces = Groups::new(inside.len());
        let mut edges: FxHashMap<[Key; 2], (usize, u32)> = FxHashMap::default();
        let mut corners: FxHashSet<Key> = FxHashSet::default();
        for (at, triangle) in inside.iter().enumerate() {
            for i in 0..3 {
                let (p, q) = (triangle[i], triangle[(i + 1) % 3]);
                if solid.holds(p, self.grow) {
                    corners.insert(key(p));
                }
                if solid.reaches([p, q, q], self.grow) {
                    let mut edge = [key(p), key(q)];
                    edge.sort_unstable();
                    let (first, uses) = edges.entry(edge).or_insert((at, 0));
                    *uses += 1;
                    pieces.join(at, *first);
                }
            }
        }
        let whole = edges.values().all(|&(_, uses)| uses == 2);
        whole.then(|| Surface {
            pieces: (0..inside.len()).filter(|&at| pieces.of(at) == at).count(),
            euler: inside.len() as i64 - edges.len() as i64 + corners.len() as i64,
        })
    }
}

struct Surface {
    pieces: usize,
    euler: i64,
}

type Key = [u64; 3];

/// Adding zero makes the two zeros one.
fn key(corner: V) -> Key {
    corner.map(|v| (v + 0.0).to_bits())
}

/// The boxes that meet, directly or through others, in groups.
pub(super) fn groups(boxes: &[&Bounds], gap: f64) -> Vec<Vec<usize>> {
    let mut joined = Groups::new(boxes.len());
    for (i, a) in boxes.iter().enumerate() {
        for j in (0..i).filter(|&j| meets(a, boxes[j], gap)) {
            joined.join(i, j);
        }
    }
    let mut groups: FxHashMap<usize, Vec<usize>> = FxHashMap::default();
    for i in 0..boxes.len() {
        groups.entry(joined.of(i)).or_default().push(i);
    }
    groups.into_values().collect()
}

/// Numbered things that are joined into groups, each named by its lowest number.
struct Groups(Vec<usize>);

impl Groups {
    fn new(count: usize) -> Self {
        Self((0..count).collect())
    }

    fn of(&self, mut at: usize) -> usize {
        while self.0[at] != at {
            at = self.0[at];
        }
        at
    }

    fn join(&mut self, a: usize, b: usize) {
        let (a, b) = (self.of(a), self.of(b));
        self.0[a.max(b)] = a.min(b);
    }
}
