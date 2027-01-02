// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::HostPose;
use crate::{Mesh, Vector3};

/// A box of `size`, tilted by `fall` degrees about the X axis.
fn tilted(size: [f64; 3], fall: f64) -> Mesh {
    let (sin, cos) = fall.to_radians().sin_cos();
    let mut mesh = Mesh::new();
    // Faces wound outwards: each corner's bits are its place along X, Y and Z.
    for face in [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] {
        let first = (mesh.positions.len() / 3) as u32;
        for corner in face {
            let [x, y, z] = [0, 1, 2].map(|k| if corner >> k & 1 == 1 { size[k] } else { 0.0 });
            mesh.positions.extend([x, y * cos - z * sin, y * sin + z * cos].map(|v| v as f32));
        }
        mesh.indices.extend([0, 1, 2, 0, 2, 3].map(|k| first + k));
    }
    mesh
}

fn lies(size: [f64; 3], fall: f64, turned: bool) -> bool {
    HostPose::new(&tilted(size, fall), turned).lies_flat()
}

#[test]
fn a_plate_lies_flat_below_a_fall_of_three_degrees_14976() {
    for fall in [0.0, 1.5, 2.9, -2.9, 180.0, 182.9] {
        assert!(lies([6.0, 5.0, 0.4], fall, false), "a floor with a fall of {fall} degrees");
    }
    for fall in [3.1, -3.1, 10.0, 45.0, 90.0, 183.1] {
        assert!(!lies([6.0, 5.0, 0.4], fall, false), "a plate pitched by {fall} degrees");
    }
}

/// Only the largest faces count, so what stands on a narrow side is no floor.
#[test]
fn what_stands_does_not_lie_flat_14976() {
    for (what, size) in [("wall", [6.0, 0.4, 3.0]), ("column", [0.4, 0.4, 3.0]), ("beam", [6.0, 0.3, 0.5])] {
        assert!(!lies(size, 0.0, false), "{what}");
    }
    // In the frame of a turned wall Y is up and Z crosses the wall.
    assert!(!lies([6.0, 3.0, 0.4], 0.0, true));
    assert!(lies([6.0, 0.4, 3.0], 0.0, true));
}

/// World rounding projects onto the cut normal (including through wall-frame
/// rotation), so a 100 m shift perpendicular to the cut cannot widen it (#14570).
#[test]
fn world_rounding_projects_onto_cut_normal_and_ignores_perpendicular_shift_14570() {
    let host = tilted([10.0, 1.0, 3.0], 0.0);
    let unshifted = HostPose::new(&host, false);
    assert_eq!(unshifted.world_rounding_along(&Vector3::y()), 0.0);

    // Relativised straight wall shifted 100 m along X only (#7921).
    let shifted_x = HostPose::with_world_bounds(
        &host, false, None, ((100.0, 0.0, 0.0), (110.0, 1.0, 3.0)),
    );
    assert!(shifted_x.world_rounding_along(&Vector3::y()) < 1.0e-6);
    assert!(shifted_x.world_rounding_along(&Vector3::x()) > 20.0e-6);

    // Turned wall (33 deg in XY) shifted 100 m along Z only: wall-frame Z maps
    // to the horizontal world normal, orthogonal to world Z.
    let (sin, cos) = 33.0_f64.to_radians().sin_cos();
    let axes = [Vector3::new(cos, sin, 0.0), Vector3::z(), Vector3::new(-sin, cos, 0.0)];
    let turned_z = HostPose::with_world_bounds(
        &host, true, Some(axes), ((0.0, 0.0, 100.0), (4.0, 4.0, 103.0)),
    );
    assert!(turned_z.world_rounding_along(&Vector3::z()) < 2.0e-6);
    assert!(turned_z.world_rounding_along(&Vector3::y()) > 20.0e-6);
}
