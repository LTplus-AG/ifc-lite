// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The seam closer's own tests.

use super::*;
use nalgebra::{Point3, Vector3};

/// A tetrahedron whose face A-B-D is split at M, the midpoint of A-B, while
/// the face across A-B is not: one T-junction, 2 open directed edges.
fn t_junction_tetrahedron(far: f64) -> Mesh {
    let mut mesh = Mesh::new();
    let (a, b, c, d) = ([far, 0.0, 0.0], [far + 1.0, 0.0, 0.0], [far, 1.0, 0.0], [far, 0.0, 1.0]);
    let m = [far + 0.5, 0.0, 0.0];
    for p in [a, b, c, d, m] {
        mesh.add_vertex(Point3::new(p[0], p[1], p[2]), Vector3::zeros());
    }
    let (a, b, c, d, m) = (0, 1, 2, 3, 4);
    for t in [[a, c, b], [a, m, d], [m, b, d], [b, c, d], [a, d, c]] {
        mesh.add_triangle(t[0], t[1], t[2]);
    }
    mesh
}

#[test]
fn t_junction_is_split_and_the_cut_closes_5739() {
    let cut = t_junction_tetrahedron(0.0);
    assert!(!closed_and_consistently_wound(&cut), "premise: the T-junction leaves it open");
    let closed = close_welded_seams(&cut, &cut).expect("the seam closes");
    assert!(closed_and_consistently_wound(&closed));
    assert_eq!(closed.positions, cut.positions, "no vertex moves or is added");
    assert_eq!(closed.triangle_count(), cut.triangle_count() + 1);
}

#[test]
fn a_missing_face_is_not_papered_over_5739() {
    let mut cut = t_junction_tetrahedron(0.0);
    cut.indices.truncate(cut.indices.len() - 3);
    assert!(close_welded_seams(&cut, &cut).is_none(), "a hole is not a seam");
    assert!(close_split_seams(&cut, &cut).is_none(), "a hole is not a seam");
}

#[test]
fn a_split_edge_of_a_single_body_in_world_coordinates_is_closed_14552() {
    let cut = t_junction_tetrahedron(3.0);
    assert!(close_material_seams(&cut, &cut).is_none(), "premise: not a seam between two bodies");
    let closed = close_seams(&cut, &cut).expect("the split edge closes");
    assert!(closed_and_consistently_wound(&closed));
    assert_eq!(closed.positions[..cut.positions.len()], cut.positions, "no vertex moves");
    assert_eq!(closed.triangle_count(), cut.triangle_count() + 1);
}

#[test]
fn a_split_edge_beside_a_doubled_face_is_left_alone_14552() {
    let mut cut = t_junction_tetrahedron(0.0);
    cut.indices.extend_from_within(9..12);
    assert!(close_split_seams(&cut, &cut).is_none(), "a doubled face is not a split seam");
}

/// One closed shell, an `n`-sided prism, whose side faces split each top edge at its
/// midpoint while the top does not: `n` split seams.
fn prism_with_split_rim(n: u32) -> Mesh {
    let mut mesh = Mesh::new();
    let at = |i: f64| (i * std::f64::consts::TAU / f64::from(n)).sin_cos();
    let mut add = |x: f64, y: f64, z: f64| mesh.add_vertex(Point3::new(x, y, z), Vector3::zeros());
    for i in 0..n {
        let ((s, c), (sn, cn)) = (at(f64::from(i)), at(f64::from(i + 1)));
        add(20.0 * c, 20.0 * s, 0.0);
        add(20.0 * c, 20.0 * s, 1.0);
        add(10.0 * (c + cn), 10.0 * (s + sn), 1.0);
    }
    add(0.0, 0.0, 0.0);
    add(0.0, 0.0, 1.0);
    let (low, high) = (3 * n, 3 * n + 1);
    for i in 0..n {
        let (a, b) = (3 * i, 3 * ((i + 1) % n));
        for t in [[a, b, b + 1], [a, b + 1, a + 2], [a, a + 2, a + 1], [high, a + 1, b + 1], [low, b, a]] {
            mesh.add_triangle(t[0], t[1], t[2]);
        }
    }
    mesh
}

#[test]
fn a_cut_with_very_many_split_seams_is_left_alone_14552() {
    let few = prism_with_split_rim(64);
    assert!(!closed_and_consistently_wound(&few), "premise: the rim is split on one side only");
    let closed = close_seams(&few, &few).expect("64 seams close");
    assert!(closed_and_consistently_wound(&closed));
    assert_eq!(closed.triangle_count(), few.triangle_count() + 64);
    // 3 open edges and 2 points per side: above the limit from 419 sides.
    assert!(close_split_seams(&prism_with_split_rim(418), &few).is_some());
    assert!(close_split_seams(&prism_with_split_rim(419), &few).is_none());
}

#[test]
fn t_junction_split_remaps_restored_needles() {
    let mut cut = t_junction_tetrahedron(0.0);
    cut.restored_needles = vec![4];
    let closed = close_welded_seams(&cut, &cut).expect("the seam closes");
    assert_eq!(closed.restored_needles, vec![5], "splitting face 0 shifts face 4 to 5");

    let mut cut_split = t_junction_tetrahedron(0.0);
    cut_split.restored_needles = vec![0, 4];
    let closed_split = close_welded_seams(&cut_split, &cut_split).expect("the seam closes");
    assert_eq!(closed_split.restored_needles, vec![0, 1, 5], "split face fans to [0, 1] and shifts 4 -> 5");
}

/// A closed tetrahedron with a point 5 µm before one corner: the two slivers on that
/// short edge go, and the numbers of the restored needles follow (#14623).
#[test]
fn collapsing_a_short_edge_remaps_restored_needles_14552() {
    let mut mesh = Mesh::new();
    let corners = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    for p in corners {
        mesh.add_vertex(Point3::new(p[0], p[1], p[2]), Vector3::zeros());
    }
    let host = mesh.clone();
    mesh.add_vertex(Point3::new(1.0 - 5.0e-6, 0.0, 0.0), Vector3::zeros());
    for t in [[0, 2, 4], [4, 2, 1], [0, 4, 3], [4, 1, 3], [1, 2, 3], [0, 3, 2]] {
        mesh.add_triangle(t[0], t[1], t[2]);
    }
    assert!(closed_and_consistently_wound(&mesh), "premise: closed before");
    mesh.restored_needles = vec![0, 3, 4];
    let out = super::super::stored_seam::collapse_short_edge(mesh, &host).expect("the short edge collapses");
    assert!(closed_and_consistently_wound(&out));
    assert_eq!(out.triangle_count(), 4);
    assert_eq!(out.restored_needles, vec![0, 2], "marker 3 goes with its sliver, 4 becomes 2");
}
