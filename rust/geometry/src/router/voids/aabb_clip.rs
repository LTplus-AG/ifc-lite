// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Legacy SAT + Sutherland-Hodgman AABB box clip (issue #635 fallback only).

use crate::csg::{tri_is_needle, ClippingProcessor, Plane, Triangle, TriangleVec};
use crate::program::openings::execute::Execution;
use crate::{Mesh, Point3, Vector3};

mod sat;

impl Execution {
    /// Cut a rectangular opening from a mesh using AABB clipping — the LEGACY
    /// Sutherland-Hodgman box clip, now retained ONLY as the issue-#635
    /// no-op fallback (a genuinely round/curved opening, or a grazing/coplanar
    /// engulfing cutter, that the exact kernel returns un-cut). The PRIMARY path
    /// for every opening — axis-aligned rectangular included — is the exact mesh
    /// subtract in `apply_void_context` (PART B); this clip is no longer on it.
    pub(in crate::router) fn cut_rectangular_opening(
        &self,
        mesh: &Mesh,
        open_min: Point3<f64>,
        open_max: Point3<f64>,
    ) -> Mesh {
        self.cut_rectangular_opening_no_faces(mesh, open_min, open_max)
    }

    /// Cut a rectangular opening using AABB clipping WITHOUT generating internal faces.
    /// Used for diagonal openings where internal face generation causes rotation artifacts.
    pub(super) fn cut_rectangular_opening_no_faces(
        &self,
        mesh: &Mesh,
        open_min: Point3<f64>,
        open_max: Point3<f64>,
    ) -> Mesh {
        const EPSILON: f64 = 1e-6;

        let mut result = Mesh::with_capacity(mesh.positions.len() / 3, mesh.indices.len() / 3);

        let mut clip_buffers = ClipBuffers::default();

        let num_vertices = mesh.positions.len() / 3;
        for chunk in mesh.indices.chunks_exact(3) {
            let i0 = chunk[0] as usize;
            let i1 = chunk[1] as usize;
            let i2 = chunk[2] as usize;

            // Bounds check: skip triangles with out-of-range vertex indices
            if i0 >= num_vertices || i1 >= num_vertices || i2 >= num_vertices {
                continue;
            }

            let v0 = Point3::new(
                mesh.positions[i0 * 3] as f64,
                mesh.positions[i0 * 3 + 1] as f64,
                mesh.positions[i0 * 3 + 2] as f64,
            );
            let v1 = Point3::new(
                mesh.positions[i1 * 3] as f64,
                mesh.positions[i1 * 3 + 1] as f64,
                mesh.positions[i1 * 3 + 2] as f64,
            );
            let v2 = Point3::new(
                mesh.positions[i2 * 3] as f64,
                mesh.positions[i2 * 3 + 1] as f64,
                mesh.positions[i2 * 3 + 2] as f64,
            );

            let n0 = if mesh.normals.len() >= mesh.positions.len() {
                Vector3::new(
                    mesh.normals[i0 * 3] as f64,
                    mesh.normals[i0 * 3 + 1] as f64,
                    mesh.normals[i0 * 3 + 2] as f64,
                )
            } else {
                let edge1 = v1 - v0;
                let edge2 = v2 - v0;
                edge1
                    .cross(&edge2)
                    .try_normalize(1e-10)
                    .unwrap_or(Vector3::new(0.0, 0.0, 1.0))
            };

            let tri = Triangle::new(v0, v1, v2);
            // `f64::min`/`max` skip NaN, so the bounds tests below could
            // delete a non-finite triangle that `clip` keeps. Keep it here too.
            if !finite(&v0) || !finite(&v1) || !finite(&v2) {
                append(&mut result, &tri, n0);
                continue;
            }
            let tri_min_x = v0.x.min(v1.x).min(v2.x);
            let tri_max_x = v0.x.max(v1.x).max(v2.x);
            let tri_min_y = v0.y.min(v1.y).min(v2.y);
            let tri_max_y = v0.y.max(v1.y).max(v2.y);
            let tri_min_z = v0.z.min(v1.z).min(v2.z);
            let tri_max_z = v0.z.max(v1.z).max(v2.z);

            // Per-axis "completely outside" slack, scaled by the box-plane
            // coordinate magnitude. The host mesh is stored f32 and promoted to
            // f64 here, while the opening box bounds are pure f64; at
            // building-scale world coordinates (tens of metres) the f32 quantum
            // (|coord| * 2^-23 ≈ 1.2e-7 * |coord|, ~4e-6 m at 33 m) exceeds a
            // fixed 1e-6 m EPSILON. A wall face authored exactly flush with the
            // opening's near plane (door extruded from the back surface —
            // ISSUE_126 #77438 / #83694) then rounds ~1.4e-6 m *outside* the
            // box, so a fixed-epsilon test mis-classifies it as "completely
            // outside", the back face survives un-cut, and the opening is sealed
            // (non-manifold). Track the f32 round-trip error per axis.
            let eps_x = EPSILON.max(open_min.x.abs().max(open_max.x.abs()) * 1e-6);
            let eps_y = EPSILON.max(open_min.y.abs().max(open_max.y.abs()) * 1e-6);
            let eps_z = EPSILON.max(open_min.z.abs().max(open_max.z.abs()) * 1e-6);

            // If triangle is completely outside opening, keep it as-is
            if tri_max_x <= open_min.x - eps_x
                || tri_min_x >= open_max.x + eps_x
                || tri_max_y <= open_min.y - eps_y
                || tri_min_y >= open_max.y + eps_y
                || tri_max_z <= open_min.z - eps_z
                || tri_min_z >= open_max.z + eps_z
            {
                append(&mut result, &tri, n0);
                continue;
            }

            // Check if triangle is completely inside opening (remove it)
            if tri_min_x >= open_min.x + EPSILON
                && tri_max_x <= open_max.x - EPSILON
                && tri_min_y >= open_min.y + EPSILON
                && tri_max_y <= open_max.y - EPSILON
                && tri_min_z >= open_min.z + EPSILON
                && tri_max_z <= open_max.z - EPSILON
            {
                continue;
            }

            if sat::intersects(&tri, &open_min, &open_max) {
                clip_buffers.clip(&mut result, tri, n0, open_min, open_max);
            } else {
                append(&mut result, &tri, n0);
            }
        }

        // The #635 fallback leaves the rim open.
        result
    }
}

/// Scratch storage retained across the host's triangles. At each plane
/// the outside pieces are final. Only the inside pieces advance to the next
/// plane, so a fragment touching two faces is never emitted twice.
#[derive(Default)]
struct ClipBuffers {
    outside: TriangleVec,
    remaining: TriangleVec,
    next: TriangleVec,
}

fn append(mesh: &mut Mesh, tri: &Triangle, normal: Vector3<f64>) {
    let base = mesh.vertex_count() as u32;
    mesh.add_vertex(tri.v0, normal);
    mesh.add_vertex(tri.v1, normal);
    mesh.add_vertex(tri.v2, normal);
    mesh.add_triangle(base, base + 1, base + 2);
}

/// The order of the six inward planes determines fragment and vertex order.
fn inward_planes(min: Point3<f64>, max: Point3<f64>) -> [Plane; 6] {
    [
        Plane::new(Point3::new(min.x, 0., 0.), Vector3::new(1., 0., 0.)),
        Plane::new(Point3::new(max.x, 0., 0.), Vector3::new(-1., 0., 0.)),
        Plane::new(Point3::new(0., min.y, 0.), Vector3::new(0., 1., 0.)),
        Plane::new(Point3::new(0., max.y, 0.), Vector3::new(0., -1., 0.)),
        Plane::new(Point3::new(0., 0., min.z), Vector3::new(0., 0., 1.)),
        Plane::new(Point3::new(0., 0., max.z), Vector3::new(0., 0., -1.)),
    ]
}

impl ClipBuffers {
    fn clip(
        &mut self,
        result: &mut Mesh,
        tri: Triangle,
        normal: Vector3<f64>,
        min: Point3<f64>,
        max: Point3<f64>,
    ) {
        // The host was stored as f32, while the opening is f64. Scale plane
        // classification by the largest coordinate to keep a flush wall on
        // the inside even when its rounding error exceeds 1e-6 (ISSUE_126).
        let coord_mag = min
            .x
            .abs()
            .max(max.x.abs())
            .max(min.y.abs())
            .max(max.y.abs())
            .max(min.z.abs())
            .max(max.z.abs());
        let epsilon = ClippingProcessor::new().epsilon.max(coord_mag * 1e-6);
        self.outside.clear();
        self.remaining.clear();
        let planes = inward_planes(min, max);

        self.remaining.push(tri);
        for plane in &planes {
            self.next.clear();
            for piece in &self.remaining {
                split(piece, plane, epsilon, &mut self.next, &mut self.outside);
            }
            std::mem::swap(&mut self.remaining, &mut self.next);
        }

        // Discard fragments inside every plane. Remove only the hairline
        // slivers of near-tangent cuts, using the kernel's needle test.
        for piece in &self.outside {
            if !tri_is_needle(&[piece.v0, piece.v1, piece.v2]) {
                append(result, piece, normal);
            }
        }
    }
}

fn finite(p: &Point3<f64>) -> bool {
    p.x.is_finite() && p.y.is_finite() && p.z.is_finite()
}

/// A corner paired with its signed distance from the current plane.
#[derive(Clone, Copy)]
struct Corner {
    point: Point3<f64>,
    distance: f64,
}

/// Interpolate from front to back on both cut edges. On a numerically
/// indeterminate split the caller keeps the original triangle whole.
fn crossings(f1: Corner, b1: Corner, f2: Corner, b2: Corner) -> Option<[Point3<f64>; 2]> {
    let denom1 = f1.distance - b1.distance;
    let denom2 = f2.distance - b2.distance;
    if denom1.abs() < 1e-12 || denom2.abs() < 1e-12 {
        return None;
    }
    let t1 = (f1.distance / denom1).clamp(0.0, 1.0);
    let t2 = (f2.distance / denom2).clamp(0.0, 1.0);
    let p1 = f1.point + (b1.point - f1.point) * t1;
    let p2 = f2.point + (b2.point - f2.point) * t2;
    (finite(&p1) && finite(&p2)).then_some([p1, p2])
}

/// Classify once. A point in the epsilon band would be in front of both
/// the original and the flipped plane, so clipping twice can duplicate a
/// whole triangle. Rotate the vertices cyclically to preserve winding.
fn split(
    tri: &Triangle,
    plane: &Plane,
    epsilon: f64,
    inside: &mut TriangleVec,
    outside: &mut TriangleVec,
) {
    let [a, b, c] = [tri.v0, tri.v1, tri.v2].map(|point| Corner {
        point,
        distance: plane.signed_distance(&point),
    });
    if !a.distance.is_finite() || !b.distance.is_finite() || !c.distance.is_finite() {
        outside.push(tri.clone());
        return;
    }

    let front = [
        a.distance >= -epsilon,
        b.distance >= -epsilon,
        c.distance >= -epsilon,
    ];
    let (first, second, third, one_inside) = match front {
        [true, true, true] => return inside.push(tri.clone()),
        [false, false, false] => return outside.push(tri.clone()),
        [true, false, false] => (a, b, c, true),
        [false, true, false] => (b, c, a, true),
        [false, false, true] => (c, a, b, true),
        [false, true, true] => (b, c, a, false),
        [true, false, true] => (c, a, b, false),
        [true, true, false] => (a, b, c, false),
    };
    if one_inside {
        // An indeterminate split here means the lone front corner sits within
        // 1e-12 of the band edge, so every corner is behind the plane itself:
        // the triangle is outside. Carrying it inside deleted it.
        let Some([p1, p2]) = crossings(first, second, first, third) else {
            return outside.push(tri.clone());
        };
        inside.push(Triangle::new(first.point, p1, p2));
        outside.push(Triangle::new(p1, second.point, third.point));
        outside.push(Triangle::new(p1, third.point, p2));
    } else {
        let Some([p1, p2]) = crossings(first, third, second, third) else {
            return inside.push(tri.clone());
        };
        inside.push(Triangle::new(first.point, second.point, p1));
        inside.push(Triangle::new(second.point, p2, p1));
        outside.push(Triangle::new(p1, p2, third.point));
    }
}

#[cfg(test)]
#[path = "aabb_clip_tests.rs"]
mod tests;
