// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cutting a closed mesh in two along a plane: which half keeps what only touches it.

use super::{ClippingProcessor, Plane, Triangle};
use crate::error::Result;
use crate::mesh::Mesh;
use nalgebra::Point3;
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
/// group is part of its surface. Otherwise each sliver goes to the side most of it
/// is on. Mostly the cut runs through there and both halves are open at it anyway.
/// But two bodies that touch at the plane can share a group too, and then a closed
/// one can lose slivers to the other. [`Plane::reversed`] turns every answer round,
/// so exactly one half gets each sliver.
fn standing_in_front(mesh: &Mesh, triangles: &[([u32; 3], Side)], plane: &Plane) -> Vec<bool> {
    let standing: Vec<([u32; 3], f64)> = triangles
        .iter()
        .filter_map(|(t, side)| if let Side::Standing(sum) = side { Some((*t, *sum)) } else { None })
        .collect();
    if standing.is_empty() {
        return Vec::new();
    }
    let key = |i: u32| [0, 1, 2].map(|k| (mesh.positions[i as usize * 3 + k] + 0.0).to_bits());
    let edges = |t: &[u32; 3]| {
        let k = t.map(key);
        [(k[0], k[1]), (k[1], k[2]), (k[2], k[0])].map(|(a, b)| if a <= b { (a, b) } else { (b, a) })
    };

    let mut group: Vec<usize> = (0..standing.len()).collect();
    let mut at_edge = FxHashMap::default();
    for (n, (t, _)) in standing.iter().enumerate() {
        for edge in edges(t) {
            let other = root(&mut group, *at_edge.entry(edge).or_insert(n));
            let own = root(&mut group, n);
            group[own] = other;
        }
    }
    // Whether a group has a neighbour in front, and one behind.
    let mut beside = vec![[false; 2]; standing.len()];
    for (t, side) in triangles {
        let found = match side {
            Side::Front => [true, false],
            Side::Behind => [false, true],
            Side::Both => [true, true],
            Side::Standing(_) => continue,
        };
        for edge in edges(t) {
            if let Some(&n) = at_edge.get(&edge) {
                let n = root(&mut group, n);
                beside[n] = [beside[n][0] | found[0], beside[n][1] | found[1]];
            }
        }
    }
    let plane_faces_up = plane.normal.iter().find(|c| **c != 0.0).is_some_and(|c| *c > 0.0);
    (0..standing.len())
        .map(|n| match beside[root(&mut group, n)] {
            [true, false] => true,
            [false, true] => false,
            _ if standing[n].1 == 0.0 => plane_faces_up,
            _ => standing[n].1 > 0.0,
        })
        .collect()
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
