// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14988: an opening that covers a whole turned wall and ends flush with it
//! leaves nothing, also where the f32 rounding of the world coordinates puts
//! the two flush ends some micrometres apart.

mod voids_common;

use voids_common::turned_wall::TurnedWall;

#[test]
fn a_flush_opening_consumes_a_turned_wall_far_from_the_origin_14988() {
    let mut left = Vec::new();
    for distance_m in [0.0, 30.0, 100.0, 200.0, 500.0, 900.0] {
        for degrees in [10.0_f64, 17.0, 33.0, 36.0, 43.0, 63.0, 80.0] {
            let (sin, cos) = degrees.to_radians().sin_cos();
            let wall = TurnedWall {
                run: [cos, sin],
                at: [distance_m * 1000.0 + 123.0, distance_m * 1000.0 + 457.0],
                size: [4000.0, 200.0, 3000.0],
                openings: vec![[-1000.0, 4000.0, -1000.0, 1200.0, -1000.0, 4000.0]],
            };
            for local_frame in [false, true] {
                let triangles = wall.cut(local_frame).triangle_count();
                if triangles != 0 {
                    left.push((distance_m, degrees, local_frame, triangles));
                }
            }
        }
    }
    assert!(left.is_empty(), "left over (m, degrees, local frame, triangles): {left:?}");
}

/// The rounding that is allowed for must not swallow a real rest.
#[test]
fn a_real_strip_of_a_far_turned_wall_stays_14988() {
    for distance_m in [0.0, 200.0, 900.0] {
        let (sin, cos) = 33.0_f64.to_radians().sin_cos();
        let wall = TurnedWall {
            run: [cos, sin],
            at: [distance_m * 1000.0 + 123.0, distance_m * 1000.0 + 457.0],
            size: [4000.0, 200.0, 3000.0],
            openings: vec![[-1000.0, 3998.0, -1000.0, 1200.0, -1000.0, 4000.0]],
        };
        for local_frame in [false, true] {
            assert!(!wall.cut(local_frame).is_empty(), "{distance_m} m, local frame {local_frame}");
        }
    }
}
