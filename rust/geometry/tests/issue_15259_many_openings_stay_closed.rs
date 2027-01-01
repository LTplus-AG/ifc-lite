// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15259: a wall whose faces carry many holes keeps its authored shape. Merging
//! such a face matches the vertices of every hole against those of every
//! neighbouring face; whichever way they are looked up, none may be missed and
//! none may be inserted twice.

mod voids_common;

use voids_common::turned_wall::TurnedWall;

/// Two rows of twelve windows through a turned wall far from the origin.
#[test]
fn a_wall_with_two_rows_of_windows_stays_closed_15259() {
    let window = |i: u32, sill: f64| {
        let start = 300.0 + 700.0 * f64::from(i);
        [start, start + 400.0, -50.0, 250.0, sill, sill + 900.0]
    };
    TurnedWall {
        run: [-0.8346076886788842, 0.5508448111746997],
        at: [348740.170566, 210142.008565],
        size: [8700.0, 200.0, 3000.0],
        openings: [400.0, 1700.0].iter().flat_map(|&sill| (0..12).map(move |i| window(i, sill))).collect(),
    }
    .assert_cut_as_authored();
}
