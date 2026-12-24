// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14697: an opening authored as two boxes that meet inside a turned wall
//! kept a sheet of wall between them. f32 storage moved the shared face apart,
//! and the cut was closed, so nothing sent it to the snapped retry.

mod voids_common;

use voids_common::turned_wall::TurnedWall;

/// A door and a window sharing a jamb, each two half-depth boxes, 300 m out.
#[test]
fn no_sheet_stays_between_two_touching_boxes() {
    for (degrees, at, thickness) in
        [(20.0_f64, [300e3, 300e3], 300.0), (17.0, [200e3, 200e3], 200.0), (35.0, [200e3, 200e3], 300.0)]
    {
        let (sin, cos) = degrees.to_radians().sin_cos();
        let meet = thickness / 2.0;
        TurnedWall {
            run: [cos, sin],
            at,
            size: [2800.0, thickness, 3000.0],
            openings: vec![
                [400.0, 1400.0, meet, thickness + 300.0, -15.0, 2295.0],
                [400.0, 1400.0, -300.0, meet, -15.0, 2295.0],
                [1400.0, 2300.0, meet, thickness + 300.0, 385.0, 2295.0],
                [1400.0, 2300.0, -300.0, meet, 385.0, 2295.0],
            ],
        }
        .assert_cut_as_authored();
    }
}
