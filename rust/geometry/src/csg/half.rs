// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cutting a closed mesh in two along a plane: which half keeps what only touches it.

use super::{add_triangle_to_mesh, record_csg_op, ClippingProcessor, Plane, Triangle, TriangleVec};
use crate::error::Result;
use crate::kernel::{mesh_bridge::SNAP_GRID, predicates::orient3d_explicit, Sign};
use crate::mesh::Mesh;
use nalgebra::Point3;
use rustc_hash::FxHashMap;
use std::cmp::Ordering;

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
    ///
    /// The cut runs through every corner within [`Self::half_eps`] of the plane, and
    /// both halves get the same bits for every other point on it. So the two halves
    /// of a closed mesh share every corner of the cut.
    pub(crate) fn clip_half(&self, mesh: &Mesh, plane: &Plane) -> Result<Mesh> {
        let eps = self.half_eps(mesh, plane);
        let triangles: Vec<([u32; 3], Side)> = mesh
            .indices
            .chunks_exact(3)
            .filter_map(|t| {
                let corners = [corner(mesh, t[0])?, corner(mesh, t[1])?, corner(mesh, t[2])?];
                Some(([t[0], t[1], t[2]], side_of(corners, plane, eps)))
            })
            .collect();
        let mut in_front = standing_in_front(mesh, &triangles, plane).into_iter();
        record_csg_op(3, mesh.triangle_count(), 0);
        let mut half = Mesh::new();
        for (triangle, side) in &triangles {
            let [Some(a), Some(b), Some(c)] = triangle.map(|i| corner(mesh, i)) else { continue };
            let whole = match side {
                Side::Front => true,
                Side::Behind => false,
                Side::Standing(_) => in_front.next().unwrap_or(true),
                Side::Both => {
                    for part in part_in_front([a, b, c], plane, eps) {
                        add_triangle_to_mesh(&mut half, &part);
                    }
                    false
                }
            };
            if whole {
                add_triangle_to_mesh(&mut half, &Triangle::new(a, b, c));
            }
        }
        Ok(half)
    }

    /// How far from `plane` a corner of `mesh`, in metres, still counts as lying on
    /// it. At least one step of the grid a cut puts its corners on: the floor of a
    /// recess that ends at a layer boundary is rounded to that grid and the boundary
    /// is not. Cut between the two, one layer would get a strip of a few micrometres.
    pub(crate) fn half_eps(&self, mesh: &Mesh, plane: &Plane) -> f64 {
        self.clip_eps(mesh, plane).max(SNAP_GRID)
    }
}

/// The part in front of `plane` of a triangle that reaches past it on both sides.
fn part_in_front(corners: [Point3<f64>; 3], plane: &Plane, eps: f64) -> TriangleVec {
    let distances = corners.map(|p| plane.signed_distance(&p));
    // Start after the one corner that is behind and followed by one that is not.
    let first = (0..3).find(|&n| distances[(n + 2) % 3] < -eps && distances[n] >= -eps).unwrap_or(0);
    let mut outline: smallvec::SmallVec<[Point3<f64>; 4]> = smallvec::SmallVec::new();
    for n in [first, (first + 1) % 3, (first + 2) % 3] {
        let next = (n + 1) % 3;
        if distances[n] >= -eps {
            outline.push(corners[n]);
        }
        if distances[n].abs() > eps && distances[next].abs() > eps && (distances[n] > 0.0) != (distances[next] > 0.0) {
            outline.push(crossing([corners[n], corners[next]], [distances[n], distances[next]]));
        }
    }
    match outline[..] {
        [a, b, c] => smallvec::smallvec![Triangle::new(a, b, c)],
        [a, b, c, d] => smallvec::smallvec![Triangle::new(a, b, d), Triangle::new(b, c, d)],
        _ => TriangleVec::new(),
    }
}

/// Where an edge crosses the plane its ends have these distances from. Measured from
/// the lower end, so that both triangles at the edge get the same point in both halves.
fn crossing([mut from, mut to]: [Point3<f64>; 2], [mut near, mut far]: [f64; 2]) -> Point3<f64> {
    if [from.x, from.y, from.z] > [to.x, to.y, to.z] {
        (from, to, near, far) = (to, from, far, near);
    }
    from + (to - from) * (near / (near - far))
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
///
/// Limit: where bodies overlap with the same faces and lie on both sides of the
/// plane there, a sliver can go to the side its own body is not on.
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

    // Whether a triangle is in front, and whether it is behind.
    let sides = |n: usize| match triangles[n].1 {
        Side::Front => [true, false],
        Side::Behind => [false, true],
        Side::Both => [true, true],
        Side::Standing(_) => [false, false],
    };
    let either = |a: [bool; 2], b: [bool; 2]| [a[0] | b[0], a[1] | b[1]];
    let mut group: Vec<usize> = (0..triangles.len()).collect();
    let mut found = Vec::new();
    for (edge, uses) in &at_edge {
        let pairs = neighbours(edge, uses);
        if pairs.is_empty() {
            // Bodies overlap here, or a face is missing. What is all on one side still counts.
            let all = uses.iter().fold([false; 2], |all, one| either(all, sides(one.triangle)));
            if all != [true, true] {
                found.extend(uses.iter().map(|one| (one.triangle, all)));
            }
        }
        for [a, b] in pairs {
            found.extend([(a, sides(b)), (b, sides(a))]);
            if is_standing(a) && is_standing(b) {
                let (a, b) = (root(&mut group, a), root(&mut group, b));
                group[a] = b;
            }
        }
    }
    // The same for what is around a group.
    let mut beside = vec![[false; 2]; triangles.len()];
    for (n, sides) in found {
        let n = root(&mut group, n);
        beside[n] = either(beside[n], sides);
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

/// A triangle at an edge: its number, its corner off the edge, and whether it
/// runs along the edge from the lower end to the higher one.
#[derive(Clone, Copy)]
struct Use {
    triangle: usize,
    apex: Key,
    upwards: bool,
}

/// A position, by the bits of its coordinates.
type Key = [u32; 3];

/// The edges of triangle `n`, by exact position and from the lower end on.
fn edges(mesh: &Mesh, n: usize, t: &[u32; 3]) -> [([Key; 2], Use); 3] {
    let k = t.map(|i| [0, 1, 2].map(|k| (mesh.positions[i as usize * 3 + k] + 0.0).to_bits()));
    [[k[0], k[1], k[2]], [k[1], k[2], k[0]], [k[2], k[0], k[1]]].map(|[a, b, apex]| {
        let upwards = a <= b;
        (if upwards { [a, b] } else { [b, a] }, Use { triangle: n, apex, upwards })
    })
}

/// Which triangles at an edge follow each other on the surface of one body.
///
/// Where bodies touch, more than two meet at an edge. Faces point away from their
/// material, so round the edge the material of a body starts at a triangle that
/// runs upwards and ends at the next one, which runs downwards. Where two starts or
/// two ends follow each other, a face is missing or bodies overlap; what is beside
/// that gets no neighbour here, and neither does a triangle without area.
fn neighbours(edge: &[Key; 2], uses: &[Use]) -> Vec<[usize; 2]> {
    if let [a, b] = uses {
        return if a.upwards == b.upwards { Vec::new() } else { vec![[a.triangle, b.triangle]] };
    }
    let [low, high] = edge.map(point);
    let side = |a: &Use, d| orient3d_explicit(low, high, point(a.apex), d);
    // On which side of a triangle four points lie that share no plane. All on none:
    // it has no area. Two triangles in one plane: the same if they leave the edge
    // in the same direction, and otherwise the opposite.
    let sides = |one: &Use| [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [0., 0., 1.]].map(|d| side(one, d));
    let mut around: Vec<(Use, [Sign; 4])> =
        uses.iter().map(|one| (*one, sides(one))).filter(|(_, sides)| *sides != [Sign::Zero; 4]).collect();
    let Some(&(first, first_sides)) = around.first() else {
        return Vec::new();
    };
    // Seen along the edge, clockwise from the first triangle. The signs are exact, so
    // a wedge as thin as it may be is not taken for two faces lying on each other.
    let part = |(one, sides): &(Use, [Sign; 4])| match side(&first, point(one.apex)) {
        Sign::Zero if *sides == first_sides => 0,
        Sign::Positive => 1,
        Sign::Zero => 2,
        Sign::Negative => 3,
    };
    crate::math::stable_sort_by(&mut around, |a, b| {
        part(a).cmp(&part(b)).then_with(|| match side(&a.0, point(b.0.apex)) {
            Sign::Positive => Ordering::Less,
            Sign::Negative => Ordering::Greater,
            // Faces on each other belong to two bodies: one ends, then one starts.
            Sign::Zero => a.0.upwards.cmp(&b.0.upwards),
        })
    });
    let at = |n: usize| around[n % around.len()].0;
    (0..around.len())
        .map(|n| [at(n), at(n + 1), at(n + 2), at(n + 3)])
        .filter(|four| four.map(|one| one.upwards) == [false, true, false, true])
        .map(|[_, start, end, _]| [start.triangle, end.triangle])
        .collect()
}

fn point(key: Key) -> [f64; 3] {
    key.map(|bits| f64::from(f32::from_bits(bits)))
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
