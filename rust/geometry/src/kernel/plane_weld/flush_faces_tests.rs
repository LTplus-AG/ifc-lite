// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::kernel::arrangement::box_mesh;

const G: f64 = 1.0 / 65536.0;

/// The distinct x coordinates of `mesh`, ascending.
fn xs(mesh: &[Tri]) -> Vec<f64> {
    let mut xs: Vec<f64> = mesh.iter().flatten().map(|p| p[0]).collect();
    xs.sort_unstable_by(f64::total_cmp);
    xs.dedup();
    xs
}

#[test]
fn a_face_within_the_band_moves_with_all_its_corners() {
    let host = box_mesh([0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
    let mut cutter = box_mesh([1.0, 1.0, 1.0], [4.0 - 7.0 * G, 2.0, 2.0]);
    let before = cutter.clone();

    assert!(align(&mut cutter, &host) > 0);

    for (new, old) in cutter.iter().flatten().zip(before.iter().flatten()) {
        let x = if old[0] == 1.0 { 1.0 } else { 4.0 };
        assert_eq!(*new, [x, old[1], old[2]]);
    }
}

#[test]
fn a_corner_of_two_flush_faces_reaches_both_planes() {
    let host = box_mesh([0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
    let mut cutter = box_mesh([1.0, 1.0, 1.0], [4.0 - 7.0 * G, 4.0 + 5.0 * G, 2.0]);

    align(&mut cutter, &host);

    assert_eq!(cutter, box_mesh([1.0, 1.0, 1.0], [4.0, 4.0, 2.0]));
}

#[test]
fn faces_beyond_the_band_or_already_on_a_plane_stay() {
    let host = box_mesh([0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
    for x in [4.0 - 9.0 * G, 4.0] {
        let mut cutter = box_mesh([1.0, 1.0, 1.0], [x, 2.0, 2.0]);
        let before = cutter.clone();
        assert_eq!(align(&mut cutter, &host), 0);
        assert_eq!(cutter, before);
    }
}

#[test]
fn two_coordinates_bound_for_one_plane_are_left_to_the_corner_rules() {
    let host = box_mesh([0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
    let mut cutter = box_mesh([4.0 - 3.0 * G, 1.0, 1.0], [4.0 + 3.0 * G, 2.0, 2.0]);

    assert_eq!(align(&mut cutter, &host), 0);

    assert_eq!(xs(&cutter), [4.0 - 3.0 * G, 4.0 + 3.0 * G]);
}

/// A closed prism over the convex `ring`, from z = `bottom` to z = `top`.
fn convex_prism(ring: &[[f64; 2]], bottom: f64, top: f64) -> Vec<Tri> {
    let at = |i: usize, z: f64| [ring[i][0], ring[i][1], z];
    let mut tris = Vec::new();
    for i in 1..ring.len() - 1 {
        tris.push([at(0, bottom), at(i + 1, bottom), at(i, bottom)]);
        tris.push([at(0, top), at(i, top), at(i + 1, top)]);
    }
    for i in 0..ring.len() {
        let j = (i + 1) % ring.len();
        tris.push([at(i, bottom), at(j, bottom), at(j, top)]);
        tris.push([at(i, bottom), at(j, top), at(i, top)]);
    }
    tris
}

/// Host and cutter share the chamfer x + y = 6 exactly. Moving the cutter's
/// right side onto x = 4 would take its corner (4 - 3G, 2 + 3G) off the
/// chamfer, so that side stays. The top moves along the chamfer and may go.
#[test]
fn a_face_whose_corner_lies_on_a_shared_chamfer_stays() {
    let host = convex_prism(&[[0.0, 0.0], [4.0, 0.0], [4.0, 2.0], [2.0, 4.0], [0.0, 4.0]], 0.0, 4.0);
    let ring = [[0.0, 0.0], [4.0 - 3.0 * G, 0.0], [4.0 - 3.0 * G, 2.0 + 3.0 * G], [2.0, 4.0], [0.0, 4.0]];
    let mut cutter = convex_prism(&ring, 1.0, 4.0 - 3.0 * G);

    assert!(align(&mut cutter, &host) > 0);

    assert_eq!(cutter, convex_prism(&ring, 1.0, 4.0));
}

#[test]
fn a_face_with_a_host_vertex_stays() {
    let mut host = box_mesh([0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
    let corner = [4.0 - 3.0 * G, 1.0, 1.0];
    host.push([corner, [5.0, 1.0, 1.5], [6.0, 2.0, 1.0]]);
    let mut cutter = box_mesh([1.0, 1.0, 1.0], [corner[0], 2.0, 2.0]);

    assert_eq!(align(&mut cutter, &host), 0);

    assert_eq!(xs(&cutter), [1.0, corner[0]]);
}
