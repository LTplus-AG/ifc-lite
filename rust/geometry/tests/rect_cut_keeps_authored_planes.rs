// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The analytic cut of a box wall decides on a grid of 1/65,536 m. Its faces must
//! still be those of the file: half a grid step on both sides of a wall of 24 m² is
//! 360 cm³. Since #15691 doors made of two touching boxes take this cut too.

mod voids_common;

use ifc_lite_geometry::mesh_check::{directed_closed_exact, signed_volume, strictly_paired_at};
use ifc_lite_geometry::Mesh;
use voids_common::turned_wall::TurnedWall;

/// 1 cm³, where the grid alone costs 130 to 300 on these walls.
const VOLUME_TOL_M3: f64 = 1.0e-6;
/// The corners of a turned wall are rounded to `f32` along both of its directions.
const TURNED_VOLUME_TOL_M3: f64 = 5.0e-6;
/// Twice the `f32` step between 4 and 8 m, for a corner measured from the middle
/// of its wall and turned into the world.
const PLANE_TOL_MM: f64 = 1.0e-3;

/// An office wall 170 mm thick with one door, both halves of it meeting off centre.
fn office_wall() -> TurnedWall {
    TurnedWall {
        run: [0.0, -1.0],
        at: [51_915.0, 53_850.0],
        size: [8_700.0, 170.0, 2_750.0],
        openings: vec![
            [2_879.271_923_8, 3_889.271_923_8, -170.0, 90.0, 0.0, 2_110.0],
            [2_879.271_923_8, 3_889.271_923_8, 90.0, 340.0, 0.0, 2_110.0],
        ],
    }
}

/// A 300 mm wall with two such doors.
fn institute_wall() -> TurnedWall {
    TurnedWall {
        run: [-1.0, 0.0],
        at: [29_900.0, 9_300.0],
        size: [5_900.0, 300.0, 2_700.0],
        openings: vec![
            [100.0, 1_100.0, -185.0, 115.0, 0.0, 2_100.0],
            [100.0, 1_100.0, 115.0, 415.0, 0.0, 2_100.0],
            [3_100.0, 4_100.0, -185.0, 115.0, 0.0, 2_100.0],
            [3_100.0, 4_100.0, 115.0, 415.0, 0.0, 2_100.0],
        ],
    }
}

/// Every vertex in the wall's own frame (mm), as the boxes of [`TurnedWall`] give it.
fn corners(wall: &TurnedWall, mesh: &Mesh) -> Vec<[f64; 3]> {
    let ([dx, dy], [x, y]) = (wall.run, wall.at);
    let world = |p: &[f32], k: usize| (mesh.origin[k] + f64::from(p[k])) * 1000.0;
    mesh.positions
        .chunks_exact(3)
        .map(|p| {
            let (ex, ey) = (world(p, 0) - x, world(p, 1) - y);
            [ex * dx + ey * dy, ey * dx - ex * dy, world(p, 2)]
        })
        .collect()
}

/// What is wrong with the cut of `wall`: it has to close, to have the volume of the file,
/// to lie on planes of the file, and to have each opening where the file has that one.
fn faults(wall: &TurnedWall, local: bool) -> Vec<String> {
    let mut faults = Vec::new();
    let mesh = wall.cut_as_stored(local, [0.0; 2]);
    if !directed_closed_exact(&mesh) || !strictly_paired_at(&mesh, 1.0e6) {
        faults.push("not closed".to_string());
    }
    let straight = wall.run.contains(&0.0);
    let tolerance = if straight { VOLUME_TOL_M3 } else { TURNED_VOLUME_TOL_M3 };
    let off = signed_volume(&mesh) - wall.volume();
    if off.abs() > tolerance {
        faults.push(format!("volume {:.1} cm3 off", off * 1.0e6));
    }
    let corners = corners(wall, &mesh);
    for corner in &corners {
        for (k, &c) in corner.iter().enumerate() {
            let authored = [0.0, wall.size[k]]
                .into_iter()
                .chain(wall.openings.iter().flat_map(|o| [o[2 * k], o[2 * k + 1]]));
            let off = authored.map(|plane| (c - plane).abs()).fold(f64::INFINITY, f64::min);
            if off > PLANE_TOL_MM {
                faults.push(format!("axis {k}: a corner at {c} is {off:.5} mm off"));
            }
        }
    }
    for (i, opening) in wall.openings.iter().enumerate() {
        for end in 0..8 {
            let wanted = [0, 1, 2].map(|k| opening[2 * k + ((end >> k) & 1)].clamp(0.0, wall.size[k]));
            // Where two openings meet there is no corner left.
            let inside = |o: &[f64; 6]| (0..3).all(|k| o[2 * k] <= wanted[k] && wanted[k] <= o[2 * k + 1]);
            if wall.openings.iter().enumerate().any(|(j, o)| j != i && inside(o)) {
                continue;
            }
            if !corners.iter().any(|c| (0..3).all(|k| (c[k] - wanted[k]).abs() <= PLANE_TOL_MM)) {
                faults.push(format!("opening {i} has no corner at {wanted:?}"));
            }
        }
    }
    faults
}

/// Both ways of storing are looked at before the test fails.
fn assert_as_authored(wall: &TurnedWall) {
    let faults = [true, false].map(|local| faults(wall, local));
    let shown: Vec<_> = faults.iter().map(|f| f.iter().take(6).collect::<Vec<_>>()).collect();
    assert!(faults.iter().all(Vec::is_empty), "local frame: {:#?}\nworld: {:#?}", shown[0], shown[1]);
}

/// The same wall close to the origin and turned by 20 degrees in plan.
fn turned(mut wall: TurnedWall) -> TurnedWall {
    let (sin, cos) = 20.0_f64.to_radians().sin_cos();
    wall.run = [cos, sin];
    wall.at = [1_200.0, 700.0];
    wall
}

#[test]
fn a_door_of_two_touching_boxes_keeps_the_planes_of_the_file() {
    assert_as_authored(&office_wall());
}

#[test]
fn two_doors_of_two_touching_boxes_keep_the_planes_of_the_file() {
    assert_as_authored(&institute_wall());
}

#[test]
fn a_plain_window_keeps_the_planes_of_the_file() {
    let mut wall = office_wall();
    wall.openings = vec![[2_879.3, 3_889.3, -100.0, 270.0, 910.0, 2_110.0]];
    assert_as_authored(&wall);
}

#[test]
fn a_turned_wall_with_one_door_keeps_the_planes_of_the_file() {
    assert_as_authored(&turned(office_wall()));
}

#[test]
fn a_turned_wall_with_two_doors_keeps_the_planes_of_the_file() {
    assert_as_authored(&turned(institute_wall()));
}

/// Both sills round to the middle of the wall, one from 7 um below and one from 5 um
/// above. At the same distance the grid would have the volume of the file by chance, and
/// keep the wall.
#[test]
fn two_windows_with_sills_12_um_apart_each_keep_their_own() {
    assert_as_authored(&TurnedWall {
        run: [1.0, 0.0],
        at: [0.0, 0.0],
        size: [4_000.0, 250.0, 3_000.0],
        openings: vec![
            [500.0, 1_500.0, -100.0, 350.0, 1_499.993, 2_500.0],
            [2_500.0, 3_500.0, -100.0, 350.0, 1_500.005, 2_500.0],
        ],
    });
}
