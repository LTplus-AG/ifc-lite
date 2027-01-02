// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What the tunnel cut reads: the flat faces of the host across the openings'
//! direction, and an opening as one outline swept along it.
//!
//! The functions are plain loops over welded points, and are not inlined in
//! WASM: this is a small part of the engine, and its download must stay small.

use super::super::kit::{add, cross, dot, norm, scale, sub, V2, V3};
use super::super::opening_prism::weld_points;
use super::super::ptri::PTri;
use crate::csg::boundary_rings;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::aabb::Aabb3;
use crate::math::tol::MIN_SIN_THETA;
use crate::math::v2::polygon_area;

/// Distinct flat faces across the openings. More belong to the prism cut.
const MAX_FACES: usize = 64;
/// How far a face may lean against the openings: a tilt of 60 degrees.
const MIN_FACING: f64 = 0.5;

pub(super) type Ring = Vec<V3>;

/// Triangles over points that are one where they have the same coordinates.
pub(super) struct Solid {
    pub(super) points: Vec<V3>,
    faces: Vec<[usize; 3]>,
}

impl Solid {
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn new(tris: &[PTri], shift: V3) -> Self {
        let mut raw = Vec::with_capacity(3 * tris.len());
        for t in tris {
            for p in t.p {
                // `+ 0.0` turns a negative zero into the positive one.
                raw.push(add(add(p, shift), [0.0; 3]));
            }
        }
        let (points, ids) = weld_points(&raw, |c| c.to_bits() as i64);
        let faces = ids.chunks_exact(3).map(|t| [t[0], t[1], t[2]]).collect();
        Self { points, faces }
    }

    pub(super) fn corners(&self, face: usize) -> [V3; 3] {
        self.faces[face].map(|i| self.points[i])
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn normal(&self, face: usize) -> V3 {
        let [a, b, c] = self.corners(face);
        cross(sub(b, a), sub(c, a))
    }

    /// Whether all corners of a triangle lie at one height along `axis`.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn lies_at(&self, face: usize, axis: V3, height: f64) -> bool {
        self.corners(face).iter().all(|&p| (dot(p, axis) - height).abs() <= SNAP_GRID)
    }

    /// The boundary of a patch of triangles. `None` where two rings share a
    /// point or an edge is used twice.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn rings(&self, patch: &[usize]) -> Option<Vec<Ring>> {
        Some(self.at(boundary_rings(&self.faces, patch)?))
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn at(&self, rings: Vec<Vec<usize>>) -> Vec<Ring> {
        let mut at = Vec::with_capacity(rings.len());
        for ids in rings {
            let mut ring = Ring::with_capacity(ids.len());
            for i in ids {
                ring.push(self.points[i]);
            }
            at.push(ring);
        }
        at
    }
}

/// The openings' direction `d` and the normal `n` of the faces they cross, on
/// one side. `k` is the largest component of `n`.
pub(super) struct View {
    d: V3,
    pub(super) n: V3,
    /// `d` over its height along `n`.
    step: V3,
    pub(super) k: usize,
}

impl View {
    /// The faces are those of the largest host triangle square to `dir`, or
    /// else of the largest one that `dir` does not graze.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn new(host: &Solid, dir: V3) -> Option<Self> {
        let mut best = [(0.0, [0.0; 3]); 2];
        for face in 0..host.faces.len() {
            let n = host.normal(face);
            let len = norm(n);
            let leans = norm(cross(n, dir)) >= MIN_SIN_THETA * len;
            let best = &mut best[usize::from(leans)];
            if len > best.0 && dot(n, dir).abs() >= MIN_FACING * len {
                *best = (len, n);
            }
        }
        let leans = best[0].0 == 0.0;
        let (len, n) = best[usize::from(leans)];
        if len == 0.0 {
            return None;
        }
        let n = scale(n, dot(n, dir).signum() / len);
        let d = if leans { dir } else { n };
        let mut k = 0;
        for i in 1..3 {
            if n[i].abs() > n[k].abs() {
                k = i;
            }
        }
        Some(Self { d, n, step: scale(d, 1.0 / dot(d, n)), k })
    }

    /// A point of one face plane. Leaving out a coordinate keeps the stored
    /// ones exact.
    fn flat(&self, p: V3) -> V2 {
        [p[(self.k + 1) % 3], p[(self.k + 2) % 3]]
    }

    /// Whether a ring that turns left in [`Self::flat`] turns left about `n`.
    pub(super) fn turns_along(&self) -> bool {
        self.n[self.k] > 0.0
    }

    /// `p` moved along the openings to the height `at` above the faces' plane
    /// through the origin.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn moved(&self, p: V3, at: f64) -> V3 {
        add(p, scale(self.step, at - dot(p, self.n)))
    }

    /// `rings` moved to the height `at`, as the mesh stores them.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn onto(&self, rings: &[Ring], at: f64) -> Vec<Ring> {
        let mut moved = rings.to_vec();
        for p in moved.iter_mut().flatten() {
            *p = self.moved(*p, at).map(|c| f64::from(c as f32));
        }
        moved
    }

    /// A ring as seen along the openings, where points of different height can
    /// be compared.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn seen(&self, ring: &[V3]) -> Vec<V2> {
        let mut seen = Vec::with_capacity(ring.len());
        for &p in ring {
            seen.push(self.flat(self.moved(p, 0.0)));
        }
        seen
    }

    /// The box around `points`, as seen along the openings and in height.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn shadow(&self, points: &[V3]) -> Aabb3 {
        let mut shadow = Aabb3::EMPTY;
        for (&p, [x, y]) in points.iter().zip(self.seen(points)) {
            shadow.extend([x, y, dot(p, self.n)]);
        }
        shadow
    }

    /// What `rings` enclose in the plane of the faces, positive if they turn
    /// left about `n`.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn area(&self, rings: &[Ring]) -> f64 {
        rings.iter().map(|ring| polygon_area(&self.seen(ring))).sum::<f64>() / self.n[self.k]
    }
}

/// Host triangles in one plane across the openings, all facing the same way.
/// `at` is its height, and `along` whether it faces along the openings.
pub(super) struct Face {
    pub(super) at: f64,
    pub(super) along: bool,
    pub(super) tris: Vec<usize>,
    /// Its boundary. Empty if it is not made of simple rings.
    pub(super) rings: Vec<Ring>,
    pub(super) holes: Vec<Ring>,
}

impl Face {
    pub(super) fn new(at: f64, along: bool, rings: Vec<Ring>) -> Self {
        Self { at, along, tris: Vec::new(), rings, holes: Vec::new() }
    }
}

/// The flat faces across the direction. `None` for a host with too many.
///
/// A triangle whose corners lie in one plane is a part of that plane, and no
/// side less than a grid step high. A finer angle would say nothing: the normal
/// of a sliver is as coarse as its stored corners.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn faces(view: &View, host: &Solid) -> Option<Vec<Face>> {
    let mut faces: Vec<Face> = Vec::new();
    for i in 0..host.faces.len() {
        let n = host.normal(i);
        let height = dot(host.corners(i)[0], view.n);
        let facing = dot(n, view.n);
        if !host.lies_at(i, view.n, height) || facing.abs() <= MIN_FACING * norm(n) {
            continue;
        }
        let along = facing > 0.0;
        let known = faces.iter().position(|f| f.along == along && host.lies_at(i, view.n, f.at));
        let f = known.unwrap_or(faces.len());
        if f == MAX_FACES {
            return None;
        }
        if known.is_none() {
            faces.push(Face::new(height, along, Vec::new()));
        }
        faces[f].tris.push(i);
    }
    for face in &mut faces {
        face.rings = host.rings(&face.tris).unwrap_or_default();
    }
    Some(faces)
}

/// A straight sweep along the openings: its outline, counter-clockwise about
/// the direction and any holes the other way, and the least and the greatest
/// height of each end.
pub(super) struct Tunnel {
    pub(super) rings: Vec<Ring>,
    pub(super) lo: [f64; 2],
    pub(super) hi: [f64; 2],
}

impl Tunnel {
    /// Whether it runs from one height to another, or ends on them.
    pub(super) fn crosses(&self, from: f64, to: f64) -> bool {
        self.lo[1] <= from + SNAP_GRID && self.hi[0] >= to - SNAP_GRID
    }

    /// `solid` as a straight sweep along the openings. Its ends are square to
    /// the direction, or lie as the faces do.
    pub(super) fn new(view: &View, solid: &Solid) -> Option<Self> {
        sweep_between(view, solid, view.n).or_else(|| sweep_between(view, solid, view.d))
    }
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn sweep_between(view: &View, solid: &Solid, ends: V3) -> Option<Tunnel> {
    let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
    for &p in &solid.points {
        lo = lo.min(dot(p, ends));
        hi = hi.max(dot(p, ends));
    }
    let mut caps = [Vec::new(), Vec::new()];
    let mut on_side = vec![false; solid.points.len()];
    // The halves of a split opening have a seam between them, a cap from each.
    let mut seam = [Vec::new(), Vec::new()];
    for i in 0..solid.faces.len() {
        // Where a triangle lies says which it is. The normal of a needle does
        // not, and one that is turned over leaves no simple outline.
        let n = solid.normal(i);
        if let Some(end) = [lo, hi].iter().position(|&end| solid.lies_at(i, ends, end)) {
            caps[end].push(i);
        } else if dot(n, view.d).abs() <= MIN_SIN_THETA * norm(n) {
            solid.faces[i].iter().for_each(|&p| on_side[p] = true);
        } else if solid.lies_at(i, ends, dot(solid.corners(i)[0], ends)) {
            seam[usize::from(dot(n, ends) > 0.0)].push(i);
        } else {
            return None;
        }
    }
    let mut outline = |cap: &[usize]| {
        let ids = boundary_rings(&solid.faces, cap)?;
        // Once both match, their own corners need no look at the outline.
        ids.iter().flatten().for_each(|&p| on_side[p] = false);
        Some(solid.at(ids))
    };
    let (far, rings) = (outline(&caps[0])?, outline(&caps[1])?);
    // A turned sweep has the same outline at both ends, but not in one place.
    let same = |a: V3, b: V3| {
        let gap = sub(a, b);
        norm(sub(gap, scale(view.d, dot(gap, view.d)))) <= SNAP_GRID
    };
    let mut matched = matching(&far, &rings, &same);
    if seam.iter().any(|side| !side.is_empty()) {
        // It bounds nothing if both caps have one outline in one place.
        let (down, up) = (solid.rings(&seam[0])?, solid.rings(&seam[1])?);
        matched &= matching(&down, &up, &|a, b| norm(sub(a, b)) <= SNAP_GRID);
    }
    // Between the ends, a side may only have corners on the outline.
    let on_outline = |p: V3| rings.iter().any(|ring| ring.iter().any(|&q| same(p, q)));
    if !matched || !solid.points.iter().zip(on_side).all(|(&p, side)| !side || on_outline(p)) {
        return None;
    }
    let height = |rings: &[Ring]| {
        let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
        for &p in rings.iter().flatten() {
            lo = lo.min(dot(p, view.n));
            hi = hi.max(dot(p, view.n));
        }
        [lo, hi]
    };
    Some(Tunnel { lo: height(&far), hi: height(&rings), rings })
}

/// Whether each of `rings` is one of `far` walked backwards, each another one.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn matching(far: &[Ring], rings: &[Ring], same: &dyn Fn(V3, V3) -> bool) -> bool {
    let backwards = |far: &Ring, ring: &Ring| {
        let len = ring.len();
        far.len() == len
            && far.iter().position(|&p| same(p, ring[0]))
                .is_some_and(|first| (0..len).all(|i| same(far[(first + len - i) % len], ring[i])))
    };
    let mut free: Vec<&Ring> = far.iter().collect();
    for ring in rings {
        let Some(found) = free.iter().position(|far| backwards(far, ring)) else { return false };
        free.swap_remove(found);
    }
    free.is_empty()
}
