// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_geometry::{extrude_profile_lofted, Point2, Profile2D};

// #13230: a tapered void must face inward on every side, in both triangle
// winding and vertex normals. End caps and outer walls are excluded by geometry.
#[test]
fn tapered_hole_faces_the_void() {
    let profile = |r: f64| {
        let mut p = Profile2D::new(vec![
            Point2::new(-4., -4.),
            Point2::new(4., -4.),
            Point2::new(4., 4.),
            Point2::new(-4., 4.),
        ]);
        p.add_hole(vec![
            Point2::new(-r, -r),
            Point2::new(-r, r),
            Point2::new(r, r),
            Point2::new(r, -r),
        ]);
        p
    };
    let mesh = extrude_profile_lofted(&profile(1.), &profile(2.), 3., None).unwrap();
    let mut walls = 0;
    for face in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [face[0], face[1], face[2]].map(|i| {
            let offset = i as usize * 3;
            &mesh.positions[offset..offset + 3]
        });
        if a[0].abs() > 2. || (a[2] == b[2] && a[2] == c[2]) {
            continue;
        }
        let nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
        let ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
        assert!(nx * a[0] + ny * a[1] < 0., "hole triangle faces outward");
        for &i in face {
            let j = i as usize * 3;
            assert!(mesh.normals[j] * nx + mesh.normals[j + 1] * ny > 0.);
        }
        walls += 1;
    }
    assert_eq!(walls, 8, "two triangles per hole wall");
}
