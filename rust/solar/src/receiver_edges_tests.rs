// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14048: compile `receiver_edges.rs` against stand-ins for the few
//! `exposure_bvh` items it imports, so a test can drive `simplify` with a
//! hand-built boundary. The stand-ins copy those items rather than import
//! them so this module also builds against the pre-#14048 sources.

use crate::types::Face;
use std::collections::HashSet;

type Vec3 = [f64; 3];
type Edge = [[u32; 3]; 2];
type TriangleKey = [[u32; 3]; 3];

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    std::array::from_fn(|axis| a[axis] - b[axis])
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn vertex_key(vertex: Vec3) -> [u32; 3] {
    vertex.map(|coordinate| {
        let rounded = coordinate as f32;
        if rounded == 0. {
            0
        } else {
            rounded.to_bits()
        }
    })
}

fn world(face: &Face, u: f64, v: f64) -> Vec3 {
    std::array::from_fn(|axis| face.origin[axis] + u * face.u[axis] + v * face.v[axis])
}

// The second load is the point: it gives this test a seam into a private module.
#[allow(dead_code, clippy::duplicate_mod)]
#[path = "receiver_edges.rs"]
mod receiver_edges;

fn uv_face(triangles: &[[[f64; 2]; 3]]) -> Face {
    Face {
        key: "roof".to_owned(),
        id: 1,
        model: "ifc".to_owned(),
        guid: String::new(),
        name: String::new(),
        origin: [0.0; 3],
        u: [1.0, 0.0, 0.0],
        v: [0.0, 1.0, 0.0],
        normal: [0.0, 0.0, 1.0],
        width: 3.0,
        height: 5.0,
        cell_size: 1.0,
        nx: 3,
        ny: 5,
        areas: vec![1.0; 15],
        triangles: triangles.iter().flatten().flatten().copied().collect(),
    }
}

#[test]
fn simplify_removes_the_same_collinear_vertex_under_any_hash_seed_14048() {
    // m1 lies within 1 nm of the chord a-m2, and m2 within 1 nm of m1-b,
    // but neither lies within 1 nm of a-b. The straightness test is not
    // transitive, so the vertex visited first is the one removed.
    let [a, m1, m2, b, c] = [[0., 0.], [1., 1.5e-9], [2., 1.5e-9], [3., 0.], [0., 5.]];
    let face = uv_face(&[[a, m1, c], [m1, m2, c], [m2, b, c]]);
    let key = |[u, v]: [f64; 2]| vertex_key(world(&face, u, v));
    let edges = |points: &[[f64; 2]]| -> HashSet<Edge> {
        points.windows(2).map(|w| [key(w[0]), key(w[1])]).collect()
    };
    // Vertices are visited in key order, so m1 goes and m2 stays.
    let expected = edges(&[a, m2, b, c, a]);
    // Every std HashMap and HashSet draws fresh hash keys, so repeated
    // calls cover many iteration orders.
    for _ in 0..64 {
        let mut boundary = edges(&[a, m1, m2, b, c, a]);
        assert_eq!(receiver_edges::simplify(&mut boundary, &face), Some(()));
        assert_eq!(boundary, expected);
    }
}
