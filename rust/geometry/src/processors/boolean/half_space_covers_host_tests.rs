// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::half_space_covers_host;
use crate::{Mesh, Point3, Vector3};

/// One horizontal triangle at `z`; only its height counts here.
fn triangle_at(z: f32) -> Mesh {
    let mut mesh = Mesh::new();
    mesh.positions = vec![0.0, 0.0, z, 1.0, 0.0, z, 0.0, 1.0, z];
    mesh.normals = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    mesh.indices = vec![0, 1, 2];
    mesh
}

/// Beside a power of two the f32 steps differ by a factor of two. A point a
/// whole step beyond the plane is really there; up to half a step it can be the
/// plane's own height, rounded. Upwards, and mirrored downwards.
#[test]
fn a_whole_f32_step_beyond_the_plane_is_not_covered() {
    let (below, above) = (2.0_f64.powi(-15), 2.0_f64.powi(-14));
    for sign in [1.0, -1.0] {
        let covers = |z: f32, plane: f64| {
            half_space_covers_host(
                &triangle_at(z * sign as f32),
                Point3::new(0.0, 0.0, plane * sign),
                Vector3::new(0.0, 0.0, sign),
                true,
            )
        };
        assert!(covers(512.0, 512.0), "on the plane, sign {sign}");
        assert!(covers(512.0, 513.0), "behind the plane, sign {sign}");
        assert!(covers(512.0, 512.0 - 0.4 * below), "rounded up to 512, sign {sign}");
        assert!(!covers(512.0, 512.0 - below), "one step above 512 - 2^-15, sign {sign}");
        assert!(covers(512.0 + above as f32, 512.0 + 0.6 * above), "rounded up from 512.6 steps, sign {sign}");
        assert!(!covers(512.0 + above as f32, 512.0), "one step above 512, sign {sign}");
    }
}

/// The flag turns the removed side round, and a position no triangle uses is no
/// part of the host.
#[test]
fn the_flag_and_unused_positions() {
    let plane = |z: f64| Point3::new(0.0, 0.0, z);
    let mut mesh = triangle_at(1.0);
    mesh.positions.extend([0.0, 0.0, 9.0]);
    assert!(half_space_covers_host(&mesh, plane(2.0), Vector3::z(), true));
    assert!(!half_space_covers_host(&mesh, plane(2.0), Vector3::z(), false));
    assert!(half_space_covers_host(&mesh, plane(0.5), Vector3::z(), false));
}
