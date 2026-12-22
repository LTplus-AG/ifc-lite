// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Clustering unit tests: non-finite vertices and ratios.

use super::*;

/// A NaN vertex earlier in the buffer used to quantize to cell `[0, 0, 0]`
/// and, first-vertex-wins, become the representative of every real vertex
/// in that cell, writing NaN into surviving triangles.
#[test]
fn nan_vertex_never_represents_a_finite_cell() {
    let nan = f32::NAN;
    let mut mesh = Mesh::new();
    mesh.positions = vec![nan, nan, nan, 0.25, 0.25, 0.0, 5.0, 0.0, 0.0, 0.0, 5.0, 0.0];
    mesh.indices = vec![1, 2, 3];

    let out = cluster_decimate(&mesh, 1.0);

    assert_eq!(out.indices.len(), 3, "the finite triangle survives");
    assert!(out.positions.iter().all(|v| v.is_finite()), "{:?}", out.positions);
    assert_eq!(&out.positions[..3], &[0.25, 0.25, 0.0]);
}

/// Fine 20 × 20 quad grid (800 triangles) over the unit square.
fn grid_mesh() -> Mesh {
    let mut mesh = Mesh::new();
    let n = 21u32;
    for j in 0..n {
        for i in 0..n {
            mesh.positions.extend_from_slice(&[i as f32 * 0.05, j as f32 * 0.05, 0.0]);
        }
    }
    for j in 0..n - 1 {
        for i in 0..n - 1 {
            let a = j * n + i;
            mesh.indices.extend_from_slice(&[a, a + 1, a + n + 1, a, a + n + 1, a + n]);
        }
    }
    mesh
}

/// `NaN as usize` is `0`, so a NaN ratio used to fall to the floor and
/// decimate as hard as the schedule allows.
#[test]
fn nan_ratio_leaves_the_mesh_untouched() {
    let mesh = grid_mesh();
    let (decimated, iterations) = cluster_to_ratio(&mesh, 0.03, 1);
    assert!(iterations > 0 && decimated.indices.len() < mesh.indices.len(), "control: a real ratio decimates");

    let (out, iterations) = cluster_to_ratio(&mesh, f32::NAN, 1);
    assert_eq!(iterations, 0);
    assert_eq!(out.indices, mesh.indices);
    assert_eq!(out.positions, mesh.positions);
}
