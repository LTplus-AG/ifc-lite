// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cutting a closed mesh in two along a plane: which half keeps what only touches it.

use super::{ClippingProcessor, Plane, Triangle};
use crate::error::Result;
use crate::mesh::Mesh;
use nalgebra::{Point3, Vector3};
use rustc_hash::FxHashMap;

impl ClippingProcessor {
    /// One half of a closed mesh that is cut in two along `plane`: like
    /// [`Self::clip_mesh`], except for what only touches the plane. A face lying
    /// ON it stays only with the half whose material it bounds, read from its
    /// winding: `mesh` has to be wound outward. A sliver on the plane that stands
    /// at a right angle to it, or has no area, bounds neither half; it goes where
    /// its neighbours are ([`standing_in_front`], #14768). A triangle that reaches
    /// the plane from the other half gives this one nothing. `clip_mesh` keeps the
    /// face and the sliver in both halves and a sliver without area of the
    /// triangle, because each half counts the plane as its own.
    pub(crate) fn clip_half(&self, mesh: &Mesh, plane: &Plane) -> Result<Mesh> {
        let eps = self.clip_eps(mesh, plane);
        let triangles: Vec<([u32; 3], Side)> = mesh
            .indices
            .chunks_exact(3)
            .filter_map(|t| {
                let corners = [corner(mesh, t[0])?, corner(mesh, t[1])?, corner(mesh, t[2])?];
                Some(([t[0], t[1], t[2]], side_of(corners, plane, eps)))
            })
            .collect();
        let mut in_front = standing_in_front(mesh, &triangles, plane).into_iter();
        let mut indices = Vec::with_capacity(mesh.indices.len());
        for (triangle, side) in &triangles {
            let kept = match side {
                Side::Front | Side::Both => true,
                Side::Behind => false,
                Side::Standing(_) => in_front.next().unwrap_or(true),
            };
            if kept {
                indices.extend(triangle);
            }
        }
        Ok(self.clip_triangles(mesh, &indices, plane, eps))
    }
}

/// Which half a triangle belongs to.
#[derive(Clone, Copy)]
enum Side {
    Front,
    Behind,
    Both,
    /// On the plane, but its winding names neither half. With the sum of its
    /// corners' signed distances.
    Standing(f64),
}

fn corner(mesh: &Mesh, index: u32) -> Option<Point3<f64>> {
    let at = index as usize * 3;
    let p = mesh.positions.get(at..at + 3)?;
    Some(Point3::new(f64::from(p[0]), f64::from(p[1]), f64::from(p[2])))
}

fn side_of([a, b, c]: [Point3<f64>; 3], plane: &Plane, eps: f64) -> Side {
    let distances = [a, b, c].map(|p| plane.signed_distance(&p));
    match (distances.iter().any(|d| *d > eps), distances.iter().any(|d| *d < -eps)) {
        (true, true) => Side::Both,
        (true, false) => Side::Front,
        (false, true) => Side::Behind,
        // Faces point away from their material.
        (false, false) => match Triangle::new(a, b, c).cross_product().dot(&plane.normal) {
            facing if facing < 0.0 => Side::Front,
            facing if facing > 0.0 => Side::Behind,
            _ => Side::Standing(distances.iter().sum()),
        },
    }
}

/// For each standing triangle, in order, whether it goes to the half in front.
///
/// Slivers that share edges with each other form a group. If all triangles around
/// the group are in one half, it goes there: that half may be closed, and the
/// group is part of its surface. Otherwise the cut runs through here, both halves
/// are open at it anyway, and each sliver goes to the side most of it is on.
/// [`Plane::reversed`] turns every answer round, so exactly one half gets it.
fn standing_in_front(mesh: &Mesh, triangles: &[([u32; 3], Side)], plane: &Plane) -> Vec<bool> {
    let is_standing = |n: usize| matches!(triangles[n].1, Side::Standing(_));
    let standing: Vec<usize> = (0..triangles.len()).filter(|&n| is_standing(n)).collect();
    let mut at_edge: FxHashMap<_, Vec<Use>> = FxHashMap::default();
    for &n in &standing {
        for (edge, _) in edges(mesh, n, &triangles[n].0) {
            at_edge.insert(edge, Vec::new());
        }
    }
    if at_edge.is_empty() {
        return Vec::new();
    }
    for (n, (t, _)) in triangles.iter().enumerate() {
        for (edge, one) in edges(mesh, n, t) {
            if let Some(uses) = at_edge.get_mut(&edge) {
                uses.push(one);
            }
        }
    }

    let neighbours: Vec<[usize; 2]> = at_edge.values().flat_map(|uses| neighbours(mesh, uses)).collect();
    let mut group: Vec<usize> = (0..triangles.len()).collect();
    for &[a, b] in neighbours.iter().filter(|pair| pair.iter().all(|&n| is_standing(n))) {
        let (a, b) = (root(&mut group, a), root(&mut group, b));
        group[a] = b;
    }
    // Whether a group has a neighbour in front, and one behind.
    let mut beside = vec![[false; 2]; triangles.len()];
    for (sliver, other) in neighbours.iter().flat_map(|&[a, b]| [(a, b), (b, a)]) {
        let found = match triangles[other].1 {
            Side::Front => [true, false],
            Side::Behind => [false, true],
            Side::Both => [true, true],
            Side::Standing(_) => continue,
        };
        let n = root(&mut group, sliver);
        beside[n] = [beside[n][0] | found[0], beside[n][1] | found[1]];
    }
    let plane_faces_up = plane.normal.iter().find(|c| **c != 0.0).is_some_and(|c| *c > 0.0);
    standing
        .into_iter()
        .map(|n| match (beside[root(&mut group, n)], triangles[n].1) {
            ([true, false], _) => true,
            ([false, true], _) => false,
            (_, Side::Standing(sum)) if sum != 0.0 => sum > 0.0,
            _ => plane_faces_up,
        })
        .collect()
}

/// A triangle at an edge: its number, its corners from the start of the edge on,
/// and whether it runs along the edge from the lower end to the higher one.
#[derive(Clone, Copy)]
struct Use {
    triangle: usize,
    corners: [u32; 3],
    upwards: bool,
}

type Key = [u32; 3];

/// The edges of triangle `n`, by exact position.
fn edges(mesh: &Mesh, n: usize, t: &[u32; 3]) -> [((Key, Key), Use); 3] {
    let key = |i: u32| [0, 1, 2].map(|k| (mesh.positions[i as usize * 3 + k] + 0.0).to_bits());
    [[t[0], t[1], t[2]], [t[1], t[2], t[0]], [t[2], t[0], t[1]]].map(|corners| {
        let (a, b) = (key(corners[0]), key(corners[1]));
        let upwards = a <= b;
        (if upwards { (a, b) } else { (b, a) }, Use { triangle: n, corners, upwards })
    })
}

/// Which triangles at an edge follow each other on the surface of one body.
///
/// Where bodies touch, more than two meet at an edge. Faces point away from their
/// material, so from each face the next one of its body is the first that comes
/// when turning round the edge through the material. A triangle without area has
/// no direction to turn from and gets no neighbour at such an edge.
fn neighbours(mesh: &Mesh, uses: &[Use]) -> Vec<[usize; 2]> {
    if let [a, b] = uses {
        return vec![[a.triangle, b.triangle]];
    }
    // The direction in which each triangle leaves the edge, and the edge upwards.
    let leaves = |one: &Use| {
        let [a, b, c] = one.corners.map(|i| corner(mesh, i));
        let (a, b, c) = (a?, b?, c?);
        let along = (b - a) * if one.upwards { 1.0 } else { -1.0 };
        let out = (c - a) - along * ((c - a).dot(&along) / along.norm_squared());
        (out.norm_squared() > 0.0).then(|| (out, along.normalize()))
    };
    let around: Vec<(Use, _)> = uses.iter().filter_map(|one| Some((*one, leaves(one)?))).collect();
    let mut pairs = Vec::new();
    for (up, (from, along)) in around.iter().filter(|(one, _)| one.upwards) {
        // Seen along the edge, the material of an upward triangle lies clockwise.
        let turn = |(_, (to, _)): &&(Use, (Vector3<f64>, Vector3<f64>))| {
            let angle = to.cross(from).dot(along).atan2(to.dot(from));
            // Two faces on each other belong to two bodies: a full turn apart.
            if angle < 1e-6 { angle + std::f64::consts::TAU } else { angle }
        };
        let next = around.iter().filter(|(one, _)| !one.upwards).min_by(|a, b| turn(a).total_cmp(&turn(b)));
        pairs.extend(next.map(|(down, _)| [up.triangle, down.triangle]));
    }
    pairs
}

fn root(group: &mut [usize], mut n: usize) -> usize {
    while group[n] != n {
        group[n] = group[group[n]];
        n = group[n];
    }
    n
}

#[cfg(test)]
#[path = "half_tests.rs"]
mod tests;
