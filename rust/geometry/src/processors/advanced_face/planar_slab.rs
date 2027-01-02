// SPDX-License-Identifier: MPL-2.0
//! A planar face as a closed slab, for a structural surface member's
//! `Thickness` (#4206): the face offset half the thickness to either side,
//! joined by a wall along the caps' boundary. The face is taken as the
//! member's middle surface; an eccentric reference surface is not modelled.
use super::analytic_plan::PlanarPlan;
use crate::triangulation::triangulate_planar_face;
use crate::{Error, Mesh, Result};
use nalgebra::{Point3, Vector3};

impl PlanarPlan {
    pub(super) fn evaluate_slab(self, thickness: f64) -> Result<Mesh> {
        let Self { outer, hole_points, rtc, .. } = self;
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
        // Wall the caps' own boundary (each directed edge whose reverse is not
        // in the caps), not the authored bounds, so a bound the triangulation
        // dropped gets no wall.
        // Caps wind about `normal`: `(b - a) x normal` points out of an edge.
        let directed = |t: &[u32]| [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])];
        let mut edges = rustc_hash::FxHashSet::with_capacity_and_hasher(indices.len(), Default::default());
        edges.extend(indices.chunks_exact(3).flat_map(directed));
        for triangle in indices.chunks_exact(3) {
            for (a, b) in directed(triangle) {
                if edges.contains(&(b, a)) {
                    continue;
                }
                let (a, b) = (points[a as usize], points[b as usize]);
                let Some(side) = (b - a).cross(&normal).try_normalize(0.0) else {
                    continue; // a zero-length edge
                };
                let base = mesh.vertex_count() as u32;
                for corner in [a - half, b - half, b + half, a + half] {
                    mesh.add_vertex(corner, side);
                }
                mesh.add_triangle(base, base + 1, base + 2);
                mesh.add_triangle(base, base + 2, base + 3);
            }
        }
        Ok(mesh)
    }
}
