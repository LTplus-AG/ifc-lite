// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::calculate_normals;
use crate::mesh::Mesh;

fn mesh(positions: &[[f32; 3]], indices: &[u32]) -> Mesh {
    let mut mesh = Mesh::new();
    mesh.positions = positions.iter().flatten().copied().collect();
    mesh.indices = indices.to_vec();
    mesh
}

fn normal(mesh: &Mesh, vertex: usize) -> [f32; 3] {
    [mesh.normals[vertex * 3], mesh.normals[vertex * 3 + 1], mesh.normals[vertex * 3 + 2]]
}

/// Control: a healthy triangle's vertices get its own normal.
#[test]
fn a_triangle_gets_its_own_normal() {
    let mut m = mesh(&[[0.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], &[0, 1, 2]);
    calculate_normals(&mut m);
    for v in 0..3 {
        assert_eq!(normal(&m, v), [1.0, 0.0, 0.0], "vertex {v}");
    }
}

/// An infinite position gives a triangle an infinite or NaN cross product.
/// It is skipped: no NaN reaches the normals, and the healthy triangle that
/// shares its vertices keeps its own normal there.
#[test]
fn a_non_finite_triangle_does_not_poison_its_neighbours() {
    for bad in [f32::INFINITY, f32::NAN] {
        let mut m = mesh(
            &[[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [bad, 1.0, 1.0]],
            &[0, 1, 2, 0, 1, 3],
        );
        calculate_normals(&mut m);
        assert!(m.normals.iter().all(|n| n.is_finite()), "{bad}: {:?}", m.normals);
        for v in 0..3 {
            assert_eq!(normal(&m, v), [0.0, 0.0, 1.0], "{bad}, vertex {v}");
        }
    }
}

/// Two opposite faces on the same vertices cancel exactly: no direction
/// survives, so the vertices fall back to `+Z` as before.
#[test]
fn a_cancelling_vertex_falls_back_to_up() {
    let mut m = mesh(&[[0.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], &[0, 1, 2, 0, 2, 1]);
    calculate_normals(&mut m);
    for v in 0..3 {
        assert_eq!(normal(&m, v), [0.0, 0.0, 1.0], "vertex {v}");
    }
}
