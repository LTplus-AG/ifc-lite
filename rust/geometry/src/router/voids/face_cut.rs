// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A closed flat-sided solid as planar faces instead of triangles.
//!
//! A face is a plane and the directed boundary edges on it, material on the
//! left seen from outside. Holes and separate outlines need no bookkeeping:
//! they are edges like any other, and loops are only chained when a face is
//! triangulated. A cut ([`cut`]) rewrites the faces the cutter's surface
//! crosses; every other face still knows the source triangles it came from and
//! is emitted from them unchanged ([`emit`]).
//!
//! The one invariant: across a solid, every directed edge `a -> b` has exactly
//! one partner `b -> a`. It is demanded of the input and kept by every step.

use crate::math::aabb::Aabb3;
use crate::math::v3::{cross, dot, norm, scale, sub, V3};
use rustc_hash::FxHashMap;
use std::cell::Cell;

pub(super) use gate::NEAR;

mod clear;
mod cut;
mod emit;
mod gate;
mod intake;
mod intervals;
mod polygon;
pub(super) mod run;
mod stitch;
mod ties;
#[cfg(test)]
#[path = "face_cut/cavity_tests.rs"]
mod cavity_tests;
#[cfg(test)]
#[path = "face_cut/limit_tests.rs"]
mod limit_tests;
#[cfg(test)]
#[path = "face_cut/tests.rs"]
mod tests;

/// A directed edge between two entries of [`Solid::pts`].
pub(super) type Edge = (u32, u32);

/// Why a cut is left to the exact kernel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Refuse {
    /// A flush contact the inflation rule cannot decide.
    Tie,
    /// Crossings that do not pair up into closed outlines.
    Chain,
    /// A face with corners further off its plane than storing them explains.
    Bent,
    /// Too near to be apart for certain, too far to be a contact for certain.
    Unsure,
    /// No crossing, and no proof that the opening is clear of the host.
    Unproven,
    /// More comparisons than one host is worth here.
    Work,
}

/// The comparisons left for one host. Each of them is a few float operations.
pub(super) struct Budget(Cell<usize>);

impl Budget {
    pub fn new(comparisons: usize) -> Self {
        Self(Cell::new(comparisons))
    }

    /// Take `a * b` comparisons before making them.
    pub fn spend(&self, a: usize, b: usize) -> Result<(), Refuse> {
        let left = a.checked_mul(b).and_then(|n| self.0.get().checked_sub(n)).ok_or(Refuse::Work)?;
        self.0.set(left);
        Ok(())
    }
}

#[derive(Clone, Debug)]
pub(super) struct Face {
    /// Outward unit normal and offset: the face lies on `n . x = d`.
    pub n: V3,
    pub d: f64,
    pub edges: Vec<Edge>,
    /// Triangle numbers in the source mesh; meaningless once `changed`.
    pub tris: Vec<u32>,
    pub changed: bool,
    /// Over every corner of its triangles, also one inside the outline.
    pub bounds: Aabb3,
    /// How far the furthest of those corners is off the plane.
    pub stray: f64,
}

#[derive(Clone, Debug)]
pub(super) struct Solid {
    pub pts: Vec<V3>,
    /// Points below this index came with the mesh; later ones are from cuts.
    pub authored: usize,
    /// The triangles of the mesh this body came as.
    pub source: Vec<u32>,
    pub faces: Vec<Face>,
    pub bounds: Aabb3,
    pub volume: f64,
}

/// How far f32 storage lets the corners of one authored plane with the unit
/// normal `n` stray from it: half a step for each corner of the triangle the
/// plane is read from and for the corner asked about, each axis by its share.
/// A wall far out in x says nothing about heights in z.
fn planar_tolerance(bounds: &Aabb3, n: V3) -> f64 {
    let far = |k: usize| bounds.min[k].abs().max(bounds.max[k].abs());
    4.0e-6 + (0..3).map(|k| n[k].abs() * far(k)).sum::<f64>() * 2.0 * f64::from(f32::EPSILON)
}

/// The largest absolute coordinate in `bounds`.
pub(super) fn magnitude(bounds: &Aabb3) -> f64 {
    (0..3).map(|k| bounds.min[k].abs().max(bounds.max[k].abs())).fold(0.0, f64::max)
}

pub(super) fn edge_bounds(pts: &[V3], edges: &[Edge]) -> Aabb3 {
    let mut bounds = Aabb3::EMPTY;
    for &(a, _) in edges {
        bounds.extend(pts[a as usize]);
    }
    bounds
}

/// Whether two boxes come within `pad` of each other on every axis.
pub(super) fn near(a: &Aabb3, b: &Aabb3, pad: f64) -> bool {
    (0..3).all(|k| a.min[k] <= b.max[k] + pad && b.min[k] <= a.max[k] + pad)
}

/// The connected closed solids in a welded triangle list. `None` unless every
/// directed edge has exactly one partner and every triangle finds a plane.
/// `first` is the number of `tris[0]` in the source mesh.
pub(super) fn solids(pts: &[V3], tris: &[[u32; 3]], first: u32) -> Option<Vec<Solid>> {
    let mut owner: FxHashMap<Edge, u32> = FxHashMap::default();
    owner.reserve(tris.len() * 3);
    for (t, tri) in tris.iter().enumerate() {
        for e in sides(tri) {
            if e.0 == e.1 || owner.insert(e, t as u32).is_some() {
                return None;
            }
        }
    }
    let mut shell_of = vec![u32::MAX; tris.len()];
    let mut out = Vec::new();
    for seed in 0..tris.len() {
        if shell_of[seed] != u32::MAX {
            continue;
        }
        let shell = out.len() as u32;
        shell_of[seed] = shell;
        let mut members = vec![seed as u32];
        let mut at = 0;
        while at < members.len() {
            for (a, b) in sides(&tris[members[at] as usize]) {
                let next = *owner.get(&(b, a))?;
                if shell_of[next as usize] == u32::MAX {
                    shell_of[next as usize] = shell;
                    members.push(next);
                }
            }
            at += 1;
        }
        members.sort_unstable();
        out.push(build(pts, tris, &members, &owner, first)?);
    }
    Some(out)
}

fn sides(t: &[u32; 3]) -> [Edge; 3] {
    [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])]
}

/// One closed shell: number its points from zero and grow its planar faces.
fn build(
    pts: &[V3],
    tris: &[[u32; 3]],
    members: &[u32],
    owner: &FxHashMap<Edge, u32>,
    first: u32,
) -> Option<Solid> {
    let mut local: FxHashMap<u32, u32> = FxHashMap::default();
    let mut own: Vec<V3> = Vec::new();
    for &t in members {
        for &v in &tris[t as usize] {
            local.entry(v).or_insert_with(|| {
                own.push(pts[v as usize]);
                own.len() as u32 - 1
            });
        }
    }
    let bounds = Aabb3::from_points(own.iter().copied());
    let volume = members
        .iter()
        .map(|&t| {
            let [a, b, c] = tris[t as usize].map(|v| pts[v as usize]);
            crate::kernel::signed_volume::tetra_volume6(&a, &b, &c, &own[0])
        })
        .sum::<f64>()
        / 6.0;
    let raw = |t: u32| {
        let [a, b, c] = tris[t as usize].map(|v| pts[v as usize]);
        cross(sub(b, a), sub(c, a))
    };
    // The largest triangle of a face gives the steadiest plane.
    let mut order: Vec<(f64, u32)> = members.iter().map(|&t| (norm(raw(t)), t)).collect();
    order.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
    let mut face_of: FxHashMap<u32, u32> = FxHashMap::default();
    face_of.reserve(members.len());
    let mut faces: Vec<Face> = Vec::new();
    for &(size, seed) in &order {
        if face_of.contains_key(&seed) {
            continue;
        }
        if !(size > 0.0) {
            return None;
        }
        let n = scale(raw(seed), 1.0 / size);
        let d = dot(n, pts[tris[seed as usize][0] as usize]);
        let tol = planar_tolerance(&bounds, n);
        let id = faces.len() as u32;
        face_of.insert(seed, id);
        let mut region = vec![seed];
        let mut at = 0;
        while at < region.len() {
            for (a, b) in sides(&tris[region[at] as usize]) {
                let next = owner[&(b, a)];
                if !face_of.contains_key(&next) && lies_on(&tris[next as usize], pts, n, d, tol) {
                    face_of.insert(next, id);
                    region.push(next);
                }
            }
            at += 1;
        }
        region.sort_unstable();
        let edges: Vec<Edge> = region
            .iter()
            .flat_map(|&t| sides(&tris[t as usize]))
            .filter(|&(a, b)| face_of.get(&owner[&(b, a)]) != Some(&id))
            .map(|(a, b)| (local[&a], local[&b]))
            .collect();
        let (mut bounds, mut stray) = (Aabb3::EMPTY, 0.0_f64);
        for p in region.iter().flat_map(|&t| tris[t as usize]).map(|v| pts[v as usize]) {
            bounds.extend(p);
            stray = stray.max((dot(n, p) - d).abs());
        }
        let tris = region.iter().map(|t| t + first).collect();
        faces.push(Face { n, d, edges, tris, changed: false, bounds, stray });
    }
    let source = members.iter().map(|t| t + first).collect();
    Some(Solid { authored: own.len(), source, pts: own, faces, bounds, volume })
}

/// Whether a triangle belongs to the plane: its corners are on it, and it faces
/// the same way unless it is too thin for its own normal to mean anything.
fn lies_on(tri: &[u32; 3], pts: &[V3], n: V3, d: f64, tol: f64) -> bool {
    let p = tri.map(|v| pts[v as usize]);
    if p.iter().any(|&p| (dot(n, p) - d).abs() > tol) {
        return false;
    }
    let raw = cross(sub(p[1], p[0]), sub(p[2], p[0]));
    let longest = norm(sub(p[1], p[0])).max(norm(sub(p[2], p[1]))).max(norm(sub(p[0], p[2])));
    dot(raw, n) > 0.0 || norm(raw) <= 4.0 * tol * longest
}

/// One undirected edge of a solid and the faces on its two sides.
#[derive(Clone, Copy, Debug)]
pub(super) struct Seam {
    /// `ends.0 < ends.1`.
    pub ends: Edge,
    /// The face running `ends.0 -> ends.1`.
    pub left: u32,
    /// The face running `ends.1 -> ends.0`.
    pub right: u32,
}

/// The edges of a few faces that a cut can reach.
pub(super) struct Reached {
    pub seams: Vec<Seam>,
    /// Low and high end to the entry in `seams`.
    pub index: FxHashMap<Edge, u32>,
    /// For each face asked about, which of its edges these are, in order.
    pub places: Vec<Vec<u32>>,
}

/// Every edge of `faces` that comes within `pad` of `reach`, in face order.
/// `None` when such an edge lacks one of its two faces.
pub(super) fn reached(solid: &Solid, faces: &[u32], reach: &Aabb3, pad: f64) -> Option<Reached> {
    let mut places: Vec<Vec<u32>> = vec![Vec::new(); faces.len()];
    let mut list: Vec<Seam> = Vec::new();
    let mut index: FxHashMap<Edge, u32> = FxHashMap::default();
    for (&f, places) in faces.iter().zip(&mut places) {
        for (place, &(a, b)) in solid.faces[f as usize].edges.iter().enumerate() {
            if !near(&edge_bounds(&solid.pts, &[(a, b), (b, a)]), reach, pad) {
                continue;
            }
            places.push(place as u32);
            let key = (a.min(b), a.max(b));
            let at = match index.get(&key) {
                Some(&at) => at as usize,
                None => {
                    index.insert(key, list.len() as u32);
                    list.push(Seam { ends: key, left: u32::MAX, right: u32::MAX });
                    list.len() - 1
                }
            };
            let side = if a < b { &mut list[at].left } else { &mut list[at].right };
            if *side != u32::MAX {
                return None;
            }
            *side = f;
        }
    }
    let paired = list.iter().all(|s| s.left != u32::MAX && s.right != u32::MAX);
    paired.then_some(Reached { seams: list, index, places })
}
