// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The grid of the analytic cut moves every face by up to 7.6 um, and on these walls its
//! errors cancel. Putting only some of the faces back on the planes of the file took up
//! to 3.5 cm³ away. A wall that cannot take all of them stays on the grid.

mod voids_common;

use ifc_lite_geometry::mesh_check::{directed_closed_exact, signed_volume};
use voids_common::turned_wall::{Box6, TurnedWall};

fn assert_volume(length: f64, openings: Vec<Box6>) {
    let wall = TurnedWall { run: [1.0, 0.0], at: [0.0, 0.0], size: [length, 250.0, 3_000.0], openings };
    let off = [true, false].map(|local| {
        let mesh = wall.cut_as_stored(local, [0.0; 2]);
        assert!(directed_closed_exact(&mesh), "local frame {local}: not closed");
        (signed_volume(&mesh) - wall.volume()) * 1.0e6
    });
    assert!(off.iter().all(|cm3| cm3.abs() <= 1.0), "{off:?} cm3 off, in the local frame and in the world");
}

/// The head is 7 um below the top of the wall and becomes the top. The sill alone
/// would go back.
#[test]
fn a_window_that_loses_a_strip_above_it() {
    assert_volume(4_000.0, vec![[1_500.0, 2_500.0, -100.0, 350.0, 1_499.993, 2_999.993]]);
}

/// The sills are 14 um apart and have a corner in common.
#[test]
fn two_windows_side_by_side_with_different_sills() {
    assert_volume(
        6_000.0,
        vec![
            [1_000.0, 4_000.0, -100.0, 350.0, 1_500.007, 2_500.003_5],
            [4_000.0, 5_000.0, -100.0, 350.0, 1_499.993, 2_500.003_5],
        ],
    );
}

/// A head under a sill, 3.5 um apart and on one line of the grid.
#[test]
fn a_window_above_the_end_of_another() {
    assert_volume(
        5_000.0,
        vec![
            [500.0, 3_500.0, -100.0, 350.0, 500.0, 1_500.003_5],
            [3_000.0, 4_500.0, -100.0, 350.0, 1_500.007, 2_500.0],
        ],
    );
}
