// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcExtrudedAreaSolidTapered` whose end section is turned against its
//! start. Every wall is then twisted, and split along one diagonal each they
//! all cut inwards or all bulge out: a 1 x 0.1 m section turned by 30 degrees
//! over 1 m enclosed 0.0114 m3 where its ruled surfaces enclose 0.0955.

use ifc_lite_geometry::{extrude_profile_lofted, Mesh, Point2, Profile2D};
use ifc_lite_testkit::mesh::{open_edges, signed_volume, Key};

/// A `width` x `height` rectangle about the origin, turned by `angle`.
fn rectangle(width: f64, height: f64, angle: f64) -> Vec<Point2<f64>> {
    let (sin, cos) = angle.sin_cos();
    [(-0.5, -0.5), (0.5, -0.5), (0.5, 0.5), (-0.5, 0.5)]
        .map(|(x, y)| (x * width, y * height))
        .map(|(x, y)| Point2::new(x * cos - y * sin, x * sin + y * cos))
        .to_vec()
}

fn closed_volume(mesh: &Mesh, what: &str) -> f64 {
    assert_eq!(open_edges(&mesh.positions, &mesh.indices, Key::Bits), 0, "{what}: open");
    signed_volume(&mesh.positions, &mesh.indices)
}

/// The ruled volume of a section of `area` turned by `angle` over 1 m: the
/// section at `t` is the start scaled by `|1 - t + t e^(i angle)|`.
fn turned_volume(area: f64, angle: f64) -> f64 {
    area * (2.0 + angle.cos()) / 3.0
}

#[test]
fn a_turned_section_encloses_its_ruled_volume() {
    for degrees in [30.0f64, -30.0, 75.0] {
        let angle = degrees.to_radians();
        for (width, height) in [(1.0, 0.1), (1.0, 1.0)] {
            for clockwise in [false, true] {
                let section = |angle| {
                    let mut ring = rectangle(width, height, angle);
                    if clockwise {
                        ring.reverse();
                    }
                    Profile2D::new(ring)
                };
                let what = format!("{width} x {height}, {degrees} degrees, clockwise {clockwise}");
                let mesh = extrude_profile_lofted(&section(0.0), &section(angle), 1.0, None).unwrap();
                let (volume, ruled) = (closed_volume(&mesh, &what), turned_volume(width * height, angle));
                assert!((volume - ruled).abs() < 1e-6, "{what}: {volume}, ruled {ruled}");
                // Two caps of two triangles, four walls of four.
                assert_eq!(mesh.indices.len() / 3, 20, "{what}");
            }
        }
    }
}

#[test]
fn a_turned_hole_encloses_its_ruled_volume() {
    let angle = 30f64.to_radians();
    let section = |angle| {
        let mut profile = Profile2D::new(rectangle(1.0, 1.0, angle));
        let mut hole = rectangle(0.5, 0.5, angle);
        hole.reverse();
        profile.add_hole(hole);
        profile
    };
    let mesh = extrude_profile_lofted(&section(0.0), &section(angle), 1.0, None).unwrap();
    let (volume, ruled) = (closed_volume(&mesh, "hollow"), turned_volume(0.75, angle));
    assert!((volume - ruled).abs() < 1e-6, "{volume}, ruled {ruled}");
}

#[test]
fn a_taper_without_a_turn_keeps_two_triangles_per_wall() {
    // Parallel edges: every wall is a planar trapezoid.
    let (start, end) = (rectangle(200.0, 200.0, 0.0), rectangle(200.0, 600.0, 0.0));
    let mesh = extrude_profile_lofted(&Profile2D::new(start), &Profile2D::new(end), 2000.0, None).unwrap();
    assert_eq!((mesh.vertex_count(), mesh.indices.len() / 3), (24, 12));
}
