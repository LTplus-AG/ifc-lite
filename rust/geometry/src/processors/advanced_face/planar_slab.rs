// SPDX-License-Identifier: MPL-2.0
//! A planar face as a closed slab, for a structural surface member's
//! `Thickness` (#4206): the face offset half the thickness to either side,
//! joined by a wall along every bound. The face is taken as the member's
//! middle surface; an eccentric reference surface is not modelled.
use super::analytic_plan::PlanarPlan;
use crate::triangulation::triangulate_planar_face;
use crate::{Error, Mesh, Result};
use nalgebra::{Point3, Vector3};

impl PlanarPlan {
    pub(super) fn evaluate_slab(self, thickness: f64) -> Result<Mesh> {
        let Self { outer, hole_points, rtc } = self;
        let indices = triangulate_planar_face(&outer, &hole_points)
            .map_err(|error| Error::geometry(error.to_string()))?;
        let rtc = Vector3::new(rtc.0, rtc.1, rtc.2);
        let points: Vec<Point3<f64>> =
            outer.iter().chain(hole_points.iter().flatten()).map(|point| point - rtc).collect();
        // The triangles' summed area vector: the side the triangulation faces.
        let area = indices.chunks_exact(3).fold(Vector3::zeros(), |sum, triangle| {
            let [a, b, c] = [0, 1, 2].map(|corner| points[triangle[corner] as usize]);
            sum + (b - a).cross(&(c - a))
        });
        let Some(normal) = area.try_normalize(0.0) else {
            return Ok(Mesh::new());
        };
        let half = normal * (thickness / 2.0);

        let mut mesh = Mesh::with_capacity(points.len() * 6, indices.len() * 2 + points.len() * 6);
        for (offset, face_normal, reverse) in [(half, normal, false), (-half, -normal, true)] {
            let base = mesh.vertex_count() as u32;
            for point in &points {
                mesh.add_vertex(point + offset, face_normal);
            }
            for triangle in indices.chunks_exact(3) {
                let [a, b, c] = [triangle[0], triangle[1], triangle[2]].map(|index| base + index);
                if reverse { mesh.add_triangle(a, c, b) } else { mesh.add_triangle(a, b, c) }
            }
        }
        let mut start = 0;
        for (outer_bound, len) in
            std::iter::once((true, outer.len())).chain(hole_points.iter().map(|hole| (false, hole.len())))
        {
            add_wall(&mut mesh, &points[start..start + len], normal, half, outer_bound);
            start += len;
        }
        Ok(mesh)
    }
}

/// The wall along one bound, wound outward whatever way the bound is wound.
fn add_wall(mesh: &mut Mesh, ring: &[Point3<f64>], normal: Vector3<f64>, half: Vector3<f64>, outer_bound: bool) {
    let Some(&first) = ring.first() else { return };
    let winding: Vector3<f64> = (1..ring.len().saturating_sub(1))
        .map(|index| (ring[index] - first).cross(&(ring[index + 1] - first)))
        .sum();
    let turn = winding.dot(&normal);
    if turn == 0.0 {
        return;
    }
    // The material lies left of an outer bound wound counter-clockwise about
    // `normal`, and of a hole wound clockwise; then `(b - a) × normal` points
    // out of it. A bound wound the other way is walked backwards.
    let outward = (turn > 0.0) == outer_bound;
    for index in 0..ring.len() {
        let (mut a, mut b) = (ring[index], ring[(index + 1) % ring.len()]);
        if !outward {
            std::mem::swap(&mut a, &mut b);
        }
        let Some(side) = (b - a).cross(&normal).try_normalize(0.0) else {
            continue; // a repeated point
        };
        let base = mesh.vertex_count() as u32;
        for corner in [a - half, b - half, b + half, a + half] {
            mesh.add_vertex(corner, side);
        }
        mesh.add_triangle(base, base + 1, base + 2);
        mesh.add_triangle(base, base + 2, base + 3);
    }
}
