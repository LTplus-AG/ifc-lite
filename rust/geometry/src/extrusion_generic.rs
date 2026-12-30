// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The extrusion mesher, generic over the scalar.
//!
//! `extrusion::extrude_profile` and `extrusion::apply_transform` are the `f64`
//! instantiations of the functions here, and are the only non-test
//! instantiations in the tree. Split out of `extrusion.rs` to keep both files
//! inside the module-size ratchet. Tests in `extrusion_byte_identity_tests`
//! compare emitted bits against the pre-generic implementations.

use crate::error::Result;
use crate::math::tol;
use crate::profile::TriangulationOf;
use crate::scalar::{magnitude_squared3, transform_point4, try_normalize3, GeomScalar, MeshSink};
use nalgebra::{Matrix4, Point2, Point3, Vector3};

/// The body of [`extrude_profile`], generic over the scalar and the mesh sink.
///
/// This is the production extrusion mesher; `extrude_profile` is the `f64`
/// instantiation of it and nothing else. The generic form exists so the
/// scalar-adjoint tests can run the *same* code with a forward-mode dual
/// number and obtain exact derivatives of every emitted vertex coordinate.
/// Every branch is taken on the primal value, so the `f64` monomorphisation is
/// bit-identical to the pre-generic code (asserted in `byte_identity_tests`).
#[inline]
pub(crate) fn extrude_rings_into<S: GeomScalar, M: MeshSink<S>>(
    outer: &[Point2<S>],
    holes: &[Vec<Point2<S>>],
    depth: S,
    transform: Option<Matrix4<S>>,
    mesh: &mut M,
) -> Result<()> {
    crate::extrusion::validate_extrusion(depth.value(), outer.iter().chain(holes.iter().flatten()))?;

    let indices = crate::profile_generic::cap_indices(outer, holes)?;
    let count = outer.len() + holes.iter().map(Vec::len).sum::<usize>();
    // Two cap vertices and at most one four-vertex wall quad per ring
    // point, including holes. Duplicate edges can leave spare capacity.
    mesh.reserve(count * 6, indices.len() * 2 + count * 6);

    let points = || outer.iter().chain(holes.iter().flatten());
    let up = |z: f64| Vector3::new(S::from_f64(0.0), S::from_f64(0.0), S::from_f64(z));
    emit_cap(points(), &indices, S::from_f64(0.0), up(-1.0), mesh);
    emit_cap(points(), &indices, depth, up(1.0), mesh);

    // Create side walls
    create_side_walls(outer, S::from_f64(0.0), depth, Ring::Outer, mesh);

    // Create side walls for holes
    for hole in holes {
        create_side_walls(hole, S::from_f64(0.0), depth, Ring::Hole, mesh);
    }

    // Apply transformation if provided
    if let Some(mat) = transform {
        apply_transform_generic(mesh, &mat);
    }

    Ok(())
}

/// Create a cap mesh (top or bottom) from triangulation
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn create_cap_mesh<S: GeomScalar, M: MeshSink<S>>(
    triangulation: &TriangulationOf<S>,
    z: S,
    normal: Vector3<S>,
    mesh: &mut M,
) {
    emit_cap(
        triangulation.points.iter(),
        &triangulation.indices,
        z,
        normal,
        mesh,
    );
}

#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn emit_cap<'a, S: GeomScalar, M: MeshSink<S>>(
    points: impl Iterator<Item = &'a Point2<S>>,
    indices: &[usize],
    z: S,
    normal: Vector3<S>,
    mesh: &mut M,
) {
    let base_index = mesh.vertex_count() as u32;
    for point in points {
        mesh.add_vertex(Point3::new(point.x, point.y, z), normal);
    }

    for &[a, b, c] in indices.as_chunks::<3>().0 {
        let i0 = base_index + a as u32;
        let i1 = base_index + b as u32;
        let i2 = base_index + c as u32;

        // Reverse winding for bottom cap
        if z.value() == 0.0 {
            mesh.add_triangle(i0, i2, i1);
        } else {
            mesh.add_triangle(i0, i1, i2);
        }
    }
}

/// Which side of a ring the solid lies on: inside an `Outer`, outside a `Hole`.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Ring { Outer, Hole }

/// THE orientation rule every side-wall builder shares: whether an edge's
/// right-hand perpendicular (and the unmirrored quad) faces out of the solid.
/// True for a CCW outer ring and a CW hole. Holes keyed off winding alone
/// faced into the solid and corrupted void cuts (#5410). The shoelace is
/// anchored at vertex 0: unanchored, a 0.1 m square at 1e8 m summed to -4.
pub(crate) fn outward_is_right_hand<S: GeomScalar>(ring_pts: &[nalgebra::Point2<S>], ring: Ring) -> bool {
    outward_for_area2(ring_signed_area2(ring_pts).value(), ring)
}
/// [`outward_is_right_hand`] for a ring with twice-signed-area `area2`.
pub(crate) fn outward_for_area2(area2: f64, ring: Ring) -> bool {
    (area2 >= 0.0) == (ring == Ring::Outer)
}
/// Twice a ring's signed area (CCW positive), anchored at vertex 0; zero if empty.
pub(crate) fn ring_signed_area2<S: GeomScalar>(ring_pts: &[nalgebra::Point2<S>]) -> S {
    let (n, Some(o)) = (ring_pts.len(), ring_pts.first()) else { return S::from_f64(0.0) };
    (0..n).map(|i| {
        let (a, b) = (&ring_pts[i], &ring_pts[(i + 1) % n]);
        (a.x - o.x) * (b.y - o.y) - (b.x - o.x) * (a.y - o.y)
    }).fold(S::from_f64(0.0), |acc, t| acc + t)
}

/// Side walls for a profile ring between `z0` and `z1`, wound and shaded
/// OUTWARD from the solid whatever the ring's authored winding: into the void
/// for a hole (#5410).
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn create_side_walls<S: GeomScalar, M: MeshSink<S>>(
    boundary: &[nalgebra::Point2<S>],
    z0: S,
    z1: S,
    ring: Ring,
    mesh: &mut M,
) {
    let n = boundary.len();
    if n < 2 {
        return;
    }

    // Compute centroid of profile for smooth radial normals
    let mut cx = S::from_f64(0.0);
    let mut cy = S::from_f64(0.0);
    for p in boundary.iter() {
        cx = cx + p.x;
        cy = cy + p.y;
    }
    cx = cx / S::from_f64(n as f64);
    cy = cy / S::from_f64(n as f64);

    // Smooth radial normals are correct for circular-ish profiles, but produce
    // incorrect shading on rectangular/polygonal extrusions.
    let use_smooth_radial_normals = is_approximately_circular_profile(boundary, cx, cy);
    let radial_sign = S::from_f64(if ring == Ring::Hole { -1.0 } else { 1.0 });
    let vertex_normals: Vec<Vector3<S>> = if use_smooth_radial_normals {
        boundary
            .iter()
            .map(|p| {
                try_normalize3(
                    &Vector3::new((p.x - cx) * radial_sign, (p.y - cy) * radial_sign, S::from_f64(0.0)),
                    tol::EDGE_CROSS_MIN_LEN,
                )
                .unwrap_or(Vector3::new(
                    S::from_f64(0.0),
                    S::from_f64(0.0),
                    S::from_f64(1.0),
                ))
            })
            .collect()
    } else {
        Vec::new()
    };

    // Normals and faces keyed off the shared outward rule, not the authored
    // winding (a CCW roof slab once shaded inside-out, #1006).
    let outward_is_right_hand = outward_is_right_hand(boundary, ring);
    let winding_sign = S::from_f64(if outward_is_right_hand { 1.0 } else { -1.0 });

    let base_index = mesh.vertex_count() as u32;
    let mut quad_count = 0u32;

    for i in 0..n {
        let j = (i + 1) % n;

        let p0 = &boundary[i];
        let p1 = &boundary[j];

        // Skip degenerate edges (duplicate consecutive points)
        let edge = Vector3::new(p1.x - p0.x, p1.y - p0.y, S::from_f64(0.0));
        if magnitude_squared3(&edge).value() < 1e-20 {
            continue;
        }

        // Right-hand perpendicular (edge.y, -edge.x) is outward for a CCW
        // outer loop (and a CW hole); `winding_sign` corrects the other two.
        let flat_normal = try_normalize3(
            &Vector3::new(edge.y, -edge.x, S::from_f64(0.0)),
            tol::EDGE_CROSS_MIN_LEN,
        )
        .map(|v| Vector3::new(v.x * winding_sign, v.y * winding_sign, v.z * winding_sign))
        .unwrap_or(Vector3::new(
            S::from_f64(0.0),
            S::from_f64(0.0),
            S::from_f64(1.0),
        ));
        let n0 = if use_smooth_radial_normals {
            vertex_normals[i]
        } else {
            flat_normal
        };
        let n1 = if use_smooth_radial_normals {
            vertex_normals[j]
        } else {
            flat_normal
        };

        // Bottom vertices
        let v0_bottom = Point3::new(p0.x, p0.y, z0);
        let v1_bottom = Point3::new(p1.x, p1.y, z0);

        // Top vertices
        let v0_top = Point3::new(p0.x, p0.y, z1);
        let v1_top = Point3::new(p1.x, p1.y, z1);

        // Add 4 vertices with smooth per-vertex normals
        let idx = base_index + (quad_count * 4);
        mesh.add_vertex(v0_bottom, n0);
        mesh.add_vertex(v1_bottom, n1);
        mesh.add_vertex(v1_top, n1);
        mesh.add_vertex(v0_top, n0);

        // Add 2 triangles for the quad, wound CONSISTENTLY with the caps.
        //
        // The caps are emitted assuming a CCW (positive-area) outer loop: the
        // top cap keeps the triangulation winding (+Z outward), the bottom is
        // reversed (−Z outward). The side-wall quad must close that surface with
        // the SAME outward orientation, or the cap↔wall shared edges run the same
        // direction instead of cancelling — a closed but winding-INCONSISTENT
        // solid whose exact-kernel boolean leaves open rim edges (the #1007
        // gable-wall residue: a CW-authored wall profile extruded along +Z).
        // `winding_sign` selects the matching face order: a CCW outer or CW
        // hole keeps it, the other two are mirrored.
        if winding_sign.value() > 0.0 {
            mesh.add_triangle(idx, idx + 1, idx + 2);
            mesh.add_triangle(idx, idx + 2, idx + 3);
        } else {
            mesh.add_triangle(idx, idx + 2, idx + 1);
            mesh.add_triangle(idx, idx + 3, idx + 2);
        }

        quad_count += 1;
    }
}


/// Heuristic for detecting circular-ish profiles from boundary points.
///
/// Circular profiles generated from IFC circles typically have many segments with
/// low radial variance relative to the centroid. Rectangles/most polygons do not.
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn is_approximately_circular_profile<S: GeomScalar>(
    boundary: &[Point2<S>],
    cx: S,
    cy: S,
) -> bool {
    if boundary.len() < 20 {
        return false;
    }

    let mut radii: Vec<S> = Vec::with_capacity(boundary.len());
    for p in boundary {
        let dx = p.x - cx;
        let dy = p.y - cy;
        let r = (dx * dx + dy * dy).sqrt();
        if !r.is_finite() || r.value() < 1e-9 {
            return false;
        }
        radii.push(r);
    }

    let mean = radii.iter().fold(S::from_f64(0.0), |acc, r| acc + *r)
        / S::from_f64(radii.len() as f64);
    if mean.value() < 1e-9 {
        return false;
    }

    let variance = radii
        .iter()
        .map(|r| {
            let d = *r - mean;
            d * d
        })
        .fold(S::from_f64(0.0), |acc, t| acc + t)
        / S::from_f64(radii.len() as f64);
    let std_dev = variance.sqrt();
    let coeff_var = std_dev / mean;

    coeff_var.value() < 0.15
}

/// The body of [`apply_transform`], generic over the scalar and the mesh sink.
///
/// Positions go through the shared [`transform_point4`] (bit-identical to
/// nalgebra's `Matrix4::transform_point`, asserted in `scalar::tests`); the
/// normal buffer is the sink's business because it needs a 4x4 inverse and
/// never enters the divergence-theorem volume.
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn apply_transform_generic<S: GeomScalar, M: MeshSink<S>>(
    mesh: &mut M,
    transform: &Matrix4<S>,
) {
    for i in 0..mesh.vertex_count() {
        let p = mesh.position(i);
        mesh.set_position(i, transform_point4(transform, &p));
    }
    mesh.transform_normals(transform);
}
