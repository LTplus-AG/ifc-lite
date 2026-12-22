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
fn a_cutter_thinner_than_the_band_is_not_flattened() {
    let host = box_mesh([0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
    let mut cutter = box_mesh([4.0 - 3.0 * G, 1.0, 1.0], [4.0 + 3.0 * G, 2.0, 2.0]);

    assert_eq!(align(&mut cutter, &host), 0);

    assert_eq!(xs(&cutter), [4.0 - 3.0 * G, 4.0 + 3.0 * G]);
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
