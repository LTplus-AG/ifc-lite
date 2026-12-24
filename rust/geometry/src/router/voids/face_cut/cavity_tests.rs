// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Many openings in one slab: cavities that reach no face, pockets, and
//! openings that are written twice, touch or overlap.

use super::tests::{block, check, check_touching, cut_some, prism, shape};
use crate::mesh_check::signed_volume;
use crate::router::voids::CutterKind;
use crate::Mesh;

const SIDE: f64 = 8.8;
const HEIGHT: f64 = 0.4;
const VOLUME: f64 = SIDE * SIDE * HEIGHT;
/// Openings per row, 0.7 m apart, each 0.5 x 0.5 m.
const ROW: usize = 12;
/// A cavity lies between these heights, 88 mm below the top.
const CAVITY: [f64; 2] = [0.1, 0.312];

fn slab() -> Mesh {
    block([0.0; 3], [SIDE, SIDE, HEIGHT])
}

/// A box around the grid place `(i, j)`, from `x[0]` to `x[1]` across and 0.5 m
/// deep, turned by `degrees` about that place.
fn piece((i, j): (usize, usize), x: [f64; 2], z: [f64; 2], degrees: f64) -> CutterKind {
    let (sin, cos) = degrees.to_radians().sin_cos();
    let centre = [0.55 + 0.7 * i as f64, 0.55 + 0.7 * j as f64];
    let at = |x: f64, y: f64| [centre[0] + x * cos - y * sin, centre[1] + x * sin + y * cos, z[0]];
    let ring = [at(x[0], -0.25), at(x[1], -0.25), at(x[1], 0.25), at(x[0], 0.25)];
    shape(prism(&ring, [0.0, 0.0, z[1] - z[0]]))
}

fn grid() -> impl Iterator<Item = (usize, usize)> {
    (0..ROW * ROW).map(|k| (k % ROW, k / ROW))
}

/// The volume left with one 0.5 x 0.5 m hole of `height` at every place.
fn left(height: f64) -> f64 {
    VOLUME - (ROW * ROW) as f64 * 0.25 * height
}

#[test]
fn closed_cavities_turned_by_half_a_degree_keep_their_size() {
    let cavities = grid().map(|at| piece(at, [-0.25, 0.25], CAVITY, 0.5)).collect();
    check(&slab(), cavities, left(0.212));
}

#[test]
fn two_halves_of_a_closed_cavity_stay_closed_in() {
    for degrees in [0.0, 0.5, 33.0] {
        let halves = grid()
            .flat_map(|at| [[-0.25, 0.0], [0.0, 0.25]].map(|x| piece(at, x, CAVITY, degrees)))
            .collect();
        check(&slab(), halves, left(0.212));
    }
}

#[test]
fn an_opening_written_twice_is_cut_once() {
    let twice = grid().flat_map(|at| [0, 1].map(|_| piece(at, [-0.25, 0.25], [0.2, 0.5], 0.5))).collect();
    let (mesh, _) = cut_some(&slab(), twice).expect("the face cut must take this");
    assert!(crate::exact_topology::strict_closed_mesh(&mesh));
    let volume = signed_volume(&mesh);
    assert!((volume - left(0.2)).abs() < 2.0e-5, "{volume}");
}

/// Two pockets at every place, 0.3 m wide, that share 0.1 m of their width.
#[test]
fn overlapping_pockets_take_their_union() {
    for degrees in [0.0, 0.5, 33.0] {
        let pockets = grid()
            .flat_map(|at| [[-0.25, 0.05], [-0.05, 0.25]].map(|x| piece(at, x, [0.2, 0.5], degrees)))
            .collect();
        check_touching(&slab(), pockets, left(0.2));
    }
}

#[test]
fn cavities_pockets_and_holes_in_one_slab() {
    let kinds = [CAVITY, [0.2, 0.5], [-0.1, 0.5]];
    let mixed = grid().enumerate().map(|(k, at)| piece(at, [-0.25, 0.25], kinds[k % 3], 0.5)).collect();
    check(&slab(), mixed, VOLUME - 48.0 * 0.25 * (0.212 + 0.2 + 0.4));
}
