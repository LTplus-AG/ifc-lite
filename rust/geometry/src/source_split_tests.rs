// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Source cleanup splits a side only as the grid-based cleanup does (#14343).
//! Each case has a corner exactly on a side, closer to its end than the grid
//! allows or giving a piece below the grid. A split there moves nothing, but
//! it is decided face by face, so it can open or double a surface.

use super::tests::origin;
use crate::Mesh;

fn mesh(positions: &[[f32; 3]], triangles: &[[u32; 3]]) -> Mesh {
    let mut mesh = Mesh::new();
    mesh.positions = positions.concat();
    mesh.indices = triangles.concat();
    mesh
}

fn cleaned(mesh: &Mesh, parts: &[(usize, bool)]) -> Vec<[u32; 3]> {
    let mut mesh = mesh.clone();
    origin(parts).clean(&mut mesh);
    mesh.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]]).collect()
}

fn directed_uses(triangles: &[[u32; 3]], edge: (u32, u32)) -> usize {
    triangles.iter().flat_map(|t| [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])]).filter(|e| *e == edge).count()
}

#[test]
fn a_touching_box_does_not_open_a_clean_one() {
    // Two boxes share the edge x = 0, y = 45 mm. Only the second has a corner
    // on it, 12 µm below the top. Every triangulation of the clean box's two
    // faces at that edge must stay as authored.
    const QUADS: [[u32; 4]; 6] =
        [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    let corners = |y: f32| (0..8u8).map(move |c| {
        [if c & 1 > 0 { 3.8 } else { 0. }, if c & 2 > 0 { y + 0.045 } else { y }, if c & 4 > 0 { 0.1 } else { 0. }]
    });
    let mut points: Vec<[f32; 3]> = corners(0.).chain(corners(0.045)).collect();
    points.push([0., 0.045, 0.1 - 1.2e-5]);
    let halves = |[a, b, c, d]: [u32; 4], other: bool| if other { [[b, c, d], [b, d, a]] } else { [[a, b, c], [a, c, d]] };
    let mut second: Vec<[u32; 3]> =
        [0, 1, 3, 5].iter().flat_map(|&q| halves(QUADS[q].map(|i: u32| i + 8), false)).collect();
    for ring in [[8, 9, 13, 12, 16], [16, 12, 14, 10, 8]] {
        second.extend((1..4).map(|i| [ring[0], ring[i], ring[i + 1]]));
    }
    for (y_face, x_face) in [(false, false), (false, true), (true, false), (true, true)] {
        let first: Vec<[u32; 3]> = QUADS.iter().enumerate()
            .flat_map(|(q, &ring)| halves(ring, q == 3 && y_face || q == 4 && x_face)).collect();
        let both = mesh(&points, &[first.clone(), second.clone()].concat());
        let result = cleaned(&both, &[(both.indices.len(), true)]);
        assert_eq!(result[..12], first, "diagonals {y_face} {x_face}");
    }
}

#[test]
fn a_kept_corner_still_refuses_the_split_it_refused_before() {
    // A box and a wedge share the side A(6)-C(2). The wedge has two corners on
    // it: M1 (8) is kept, M2 (9) dropped. With both, a piece of the box's end
    // face would be below the grid, so the side stays whole. M2 alone must not
    // split the box's other face there.
    const QUADS: [[u32; 4]; 6] =
        [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    let mut points: Vec<[f32; 3]> = (0..8u8).map(|c| {
        [if c & 1 > 0 { 3.8 } else { 0. }, if c & 2 > 0 { 0.045 } else { 0. }, if c & 4 > 0 { 0.09 } else { 0. }]
    }).collect();
    points.extend([[-1.3e-5, 0.045, 0.08998], [0., 0.045, 0.089973], [-0.059, 0.13, 0.041], [-0.04, 0.085, 0.023]]);
    let wedge = [[2, 8, 6], [6, 9, 2], [6, 8, 10], [8, 2, 10], [9, 6, 11], [2, 9, 11], [6, 10, 11], [2, 11, 10]];
    for (y_face, x_face) in [(false, false), (false, true), (true, false), (true, true)] {
        let first: Vec<[u32; 3]> = QUADS.iter().enumerate().flat_map(|(q, &[a, b, c, d])| {
            if q == 3 && y_face || q == 4 && x_face { [[b, c, d], [b, d, a]] } else { [[a, b, c], [a, c, d]] }
        }).collect();
        let both = mesh(&points, &[first.clone(), wedge.to_vec()].concat());
        let result = cleaned(&both, &[(both.indices.len(), true)]);
        assert_eq!(result[..12], first, "diagonals {y_face} {x_face}");
        let mut grid = both.clone();
        grid.clean_degenerate_watertight();
        assert_eq!(grid.indices[..36], first.concat(), "diagonals {y_face} {x_face}");
    }
}

#[test]
fn a_split_does_not_repeat_an_edge_the_surface_has() {
    // A flat double sheet: the back already has the edge M-W that splitting
    // the front at M would make again.
    let (w, m) = (2, 3);
    let sheet = mesh(&[[0., 0., 0.], [1., 0., 0.], [0., -1., 0.], [5e-6, 0., 0.]], &[[0, 1, w], [1, 0, m], [w, m, 0], [w, 1, m]]);
    let result = cleaned(&sheet, &[(12, true)]);
    assert!(directed_uses(&result, (m, w)) <= 1 && directed_uses(&result, (w, m)) <= 1, "{result:?}");
}

#[test]
fn an_exact_corner_does_not_let_a_corner_off_the_side_split() {
    // A 10 mm cube. Its top edge has a corner exactly on it 5 µm from the end
    // and another 25 µm from the end, 9 µm above it.
    let (s, off) = (0.01, 9);
    let points = [[0., 0., 0.], [s, 0., 0.], [0., s, 0.], [s, s, 0.], [0., 0., s], [s, 0., s], [0., s, s], [s, s, s],
        [0., 5e-6, s], [0., 2.5e-5, s + 9e-6]];
    let side = [4, 6, 0];
    let cube = mesh(&points, &[[1, 2, 3], [1, 0, 2], [5, off, 4], [5, 6, off], [5, 7, 6], [off, 8, 4], [1, 5, 0],
        [5, 4, 0], [2, 6, 3], [6, 7, 3], side, [4, 8, 6], [8, off, 6], [6, 2, 0], [7, 1, 3], [7, 5, 1]]);
    let result = cleaned(&cube, &[(48, true)]);
    assert!(result.contains(&side), "{result:?}");
}

#[test]
fn the_order_of_an_authored_and_a_boolean_item_changes_nothing() {
    // The same solid twice, once per origin, with a corner exactly on a side.
    let solid = [[0, 1, 2], [1, 0, 3], [1, 3, 4], [3, 0, 4], [0, 2, 4], [2, 1, 4]];
    let twice = mesh(&[[0., 0., 0.], [1., 0., 0.], [1., -0.7, 0.], [2e-5, 0., 0.], [0.5, 0., 1.]], &[solid, solid].concat());
    let [mut first, mut second] = [true, false].map(|authored| cleaned(&twice, &[(18, authored), (18, !authored)]));
    first.sort_unstable();
    second.sort_unstable();
    assert_eq!(first, second);
}
