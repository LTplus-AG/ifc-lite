// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use nalgebra::Vector3;

/// A unit square in the XY plane with corner 2 lifted by `lift`.
fn lifted(lift: f64) -> [Point3<f64>; 4] {
    [
        Point3::new(0.0, 0.0, 0.0),
        Point3::new(1.0, 0.0, 0.0),
        Point3::new(1.0, 1.0, lift),
        Point3::new(0.0, 1.0, 0.0),
    ]
}

fn is_twisted(quad: &[Point3<f64>; 4]) -> bool {
    let mut mesh = Mesh::new();
    let twisted = add_twisted_quad(&mut mesh, quad, false);
    assert_eq!(mesh.is_empty(), !twisted, "a planar quad must leave the mesh alone");
    twisted
}

#[test]
fn four_triangles_meet_on_the_ruled_surface_and_face_one_way() {
    let quad = lifted(0.5);
    for reverse in [false, true] {
        let mut mesh = Mesh::new();
        // Something is there already: the indices must be offset.
        mesh.add_vertex(Point3::new(9.0, 9.0, 9.0), Vector3::z());
        assert!(add_twisted_quad(&mut mesh, &quad, reverse));
        assert_eq!((mesh.vertex_count(), mesh.indices.len() / 3), (6, 4));

        let at = |i: u32| {
            let p = &mesh.positions[i as usize * 3..][..3];
            Vector3::new(p[0], p[1], p[2])
        };
        // The bilinear surface z = x * y / 2 at its centre.
        assert_eq!(at(5), Vector3::new(0.5, 0.5, 0.125));
        let up = if reverse { -1.0 } else { 1.0 };
        for t in mesh.indices.chunks_exact(3) {
            let facing = (at(t[1]) - at(t[0])).cross(&(at(t[2]) - at(t[0])));
            assert!(facing.z * up > 0.0, "triangle {t:?} faces {facing:?}");
        }
        assert!(mesh.normals[3..].chunks_exact(3).all(|n| n[2] * up > 0.0));
        // Each edge of the quad once, unsplit.
        for i in 0..4u32 {
            let (a, b) = (1 + i, 1 + (i + 1) % 4);
            let (a, b) = if reverse { (b, a) } else { (a, b) };
            let uses = mesh.indices.chunks_exact(3).filter(|t| t[0] == a && t[1] == b).count();
            assert_eq!(uses, 1, "edge {a}-{b}");
        }
    }
}

#[test]
fn planar_is_judged_against_the_size_of_the_quad() {
    // Lifting one corner of a unit square by h parts its diagonals by about
    // h / 2, and they are 2^0.5 long: the limit is at h = 2^1.5 * F32_ULP_8.
    let limit = 8f64.sqrt() * tol::F32_ULP_8;
    for scale in [1e-3, 1.0, 1e3] {
        for lift in [0.99, -0.99] {
            assert!(!is_twisted(&lifted(lift * limit).map(|p| p * scale)), "{lift} at scale {scale}");
        }
        for lift in [1.01, -1.01] {
            assert!(is_twisted(&lifted(lift * limit).map(|p| p * scale)), "{lift} at scale {scale}");
        }
    }
}

#[test]
fn a_planar_quad_stays_planar_far_from_the_origin() {
    // A sloped trapezoid at map coordinates in millimetres, where f64 itself
    // is only good to about 1e-6.
    let origin = Vector3::new(2.6e9, 1.2e9, 4.1e5);
    let along = Vector3::new(0.6, 0.64, 0.48);
    let up = Vector3::new(-0.8, 0.48, 0.36);
    let corner = |a: f64, b: f64| Point3::from(origin + along * a + up * b);
    assert!(!is_twisted(&[corner(0.0, 0.0), corner(900.0, 0.0), corner(700.0, 300.0), corner(100.0, 300.0)]));
}

#[test]
fn collapsed_and_non_finite_quads_are_left_to_the_caller() {
    let [a, b, c, d] = lifted(0.5);
    for quad in [[a, a, c, d], [a, b, c, c], [a, b, b, a], [a, a, a, a]] {
        assert!(!is_twisted(&quad), "{quad:?}");
    }
    assert!(!is_twisted(&lifted(f64::NAN)));
    assert!(!is_twisted(&lifted(f64::INFINITY)));
}
