// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Tidying the faces one cut has touched.
//!
//! A flush contact is cut as if the cutter reached an infinitesimal step
//! further, so its result has steps of no size: edges between points that are
//! one point, and two faces in one plane. Taking both out keeps the solid
//! closed: joining two points renames them in every face that uses them, and
//! joining two faces drops the edge they shared.

use super::cut::{Change, Redrawn};
use super::gate::{touching, Band};
use super::{Edge, Refuse, Solid};
use crate::math::aabb::Aabb3;
use crate::math::v3::{dot, sub, V3};
use rustc_hash::FxHashMap;

fn find(parent: &FxHashMap<u32, u32>, mut v: u32) -> u32 {
    while let Some(&up) = parent.get(&v) {
        v = up;
    }
    v
}

/// Opposite uses of one edge inside one face are no boundary. A leftover that
/// is used twice the same way is no outline either.
fn cancel(edges: &mut Vec<Edge>) -> Result<(), Refuse> {
    let mut net: FxHashMap<Edge, i32> = FxHashMap::default();
    for &(a, b) in edges.iter() {
        *net.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
    }
    if net.values().any(|n| n.abs() > 1) {
        return Err(Refuse::Chain);
    }
    edges.retain(|&(a, b)| {
        let left = net.get_mut(&(a.min(b), a.max(b)));
        left.is_some_and(|n| *n == if a < b { 1 } else { -1 } && std::mem::take(n) != 0)
    });
    Ok(())
}

impl Change {
    pub(super) fn tidy(&mut self, host: &Solid) -> Result<(), Refuse> {
        let base = host.pts.len() as u32;
        let own = &self.pts;
        let at = |v: u32| -> V3 {
            if v < base { host.pts[v as usize] } else { own[(v - base) as usize] }
        };
        let mut parent: FxHashMap<u32, u32> = FxHashMap::default();
        for &(a, b) in self.faces.iter().flat_map(|r| &r.face.edges) {
            // Authored points keep their places and their short edges.
            if a.max(b) < base || !touching(at(a), at(b)) {
                continue;
            }
            let (a, b) = (find(&parent, a), find(&parent, b));
            if a != b && a.max(b) >= base {
                parent.insert(a.max(b), a.min(b));
            }
        }
        for Redrawn { face, .. } in &mut self.faces {
            for e in &mut face.edges {
                *e = (find(&parent, e.0), find(&parent, e.1));
            }
            face.edges.retain(|e| e.0 != e.1);
            cancel(&mut face.edges)?;
        }
        join_coplanar(&mut self.faces, &at)?;
        for Redrawn { place, face, .. } in &mut self.faces {
            // A host face only loses ground; its old box still holds it.
            let mut bounds = if place.is_some() { face.bounds } else { Aabb3::EMPTY };
            face.edges.iter().for_each(|e| bounds.extend(at(e.0)));
            face.bounds = bounds;
        }
        Ok(())
    }

    /// Whether the faces of `host` keep the outlines they had: the cutter only
    /// touches it.
    pub(super) fn keeps(&self, host: &Solid) -> bool {
        self.faces.iter().all(|r| r.place.is_some() || r.face.edges.is_empty())
            && self.faces.iter().filter_map(|r| Some((r, r.place?))).all(|(r, f)| {
                let mut now: Vec<Edge> = r.face.edges.iter().chain(&r.far).copied().collect();
                let mut before = host.faces[f as usize].edges.clone();
                now.sort_unstable();
                before.sort_unstable();
                now == before
            })
    }
}

/// Two touched faces in one plane with a common edge are one face.
fn join_coplanar(all: &mut [Redrawn], at: &impl Fn(u32) -> V3) -> Result<(), Refuse> {
    let mut owner: FxHashMap<Edge, u32> = FxHashMap::default();
    for (i, drawn) in all.iter().enumerate() {
        for &e in &drawn.face.edges {
            // One directed edge in two faces: bodies meeting along an edge.
            if owner.insert(e, i as u32).is_some() {
                return Err(Refuse::Chain);
            }
        }
    }
    let mut into: FxHashMap<u32, u32> = FxHashMap::default();
    for i in 0..all.len() as u32 {
        for &(a, b) in &all[i as usize].face.edges {
            let Some(&j) = owner.get(&(b, a)) else { continue };
            let (i, j) = (find(&into, i), find(&into, j));
            let (i, j) = (i.min(j), i.max(j));
            if i == j {
                continue;
            }
            let (first, second) = (&all[i as usize].face, &all[j as usize]);
            if dot(first.n, second.face.n) <= 1.0 - 1.0e-8 {
                continue;
            }
            let mut edges = second.face.edges.iter().chain(&second.far);
            let on = |p: V3| (dot(first.n, p) - first.d).abs() <= 2.0 * Band::at(p).along(first.n);
            if edges.all(|e| on(at(e.0))) {
                into.insert(j, i);
            }
        }
    }
    let mut joined = Vec::new();
    for j in 0..all.len() as u32 {
        let i = find(&into, j) as usize;
        if i != j as usize {
            let edges = std::mem::take(&mut all[j as usize].face.edges);
            let far = std::mem::take(&mut all[j as usize].far);
            let bounds = all[j as usize].face.bounds;
            all[i].face.edges.extend(edges);
            all[i].far.extend(far);
            all[i].face.bounds = all[i].face.bounds.union(&bounds);
            joined.push(i);
        }
    }
    joined.sort_unstable();
    joined.dedup();
    joined.into_iter().try_for_each(|i| cancel(&mut all[i].face.edges))
}

/// Whether `v` lies on the straight line between its neighbours.
pub(super) fn straight(prev: V3, v: V3, next: V3, slack: f64) -> bool {
    let (along, off) = (sub(next, prev), sub(v, prev));
    let len2 = dot(along, along);
    let t = dot(off, along) / len2;
    if !(t > 0.0 && t < 1.0) {
        return false;
    }
    let gap: V3 = std::array::from_fn(|k| off[k] - t * along[k]);
    dot(gap, gap) <= slack * slack
}
