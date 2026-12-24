// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Faces that meet after a cut store their shared corners alike (#14824).

use super::*;
use crate::csg::ClippingProcessor;
use crate::kernel::mesh_bridge::tris_to_mesh;
use crate::mesh::Mesh;
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use nalgebra::Vector3;

fn stored(n: f64) -> Point3<f64> {
    Point3::new(n, 0.0, 0.0)
}

#[test]
fn a_corner_is_found_across_cell_borders_and_only_within_reach() {
    // The far corner makes the reach 2^-20; cells are 2^-19 wide.
    let reach = 2.0f64.powi(-20);
    let at = [Point2::new(64.0, 0.0), Point2::new(0.0, 0.0), Point2::new(4.0 * reach, 0.0)];
    let corners = Corners::new(at.iter().zip([1.0, 2.0, 3.0]).map(|(p, n)| (*p, stored(n))));
    for (dx, dy) in [(0.9, 0.0), (-0.9, 0.0), (0.0, 0.9), (0.0, -0.9), (-0.6, -0.6)] {
        for (corner, n) in at.iter().zip([1.0, 2.0, 3.0]) {
            let p = corner + nalgebra::Vector2::new(dx, dy) * reach;
            assert_eq!(corners.find(p), Some(stored(n)), "{dx} {dy}");
        }
    }
    assert_eq!(corners.find(Point2::new(2.0 * reach, 0.0)), None);
    assert_eq!(corners.find(Point2::new(1.0, 1.0)), None);
}

#[test]
fn of_two_corners_within_reach_the_nearer_one_is_found() {
    let near = 2.0f64.powi(-21);
    let corners = Corners::new(
        [(64.0, 1.0), (0.0, 2.0), (near, 3.0)].into_iter().map(|(x, n)| (Point2::new(x, 0.0), stored(n))),
    );
    assert_eq!(corners.find(Point2::new(0.4 * near, 0.0)), Some(stored(2.0)));
    assert_eq!(corners.find(Point2::new(0.6 * near, 0.0)), Some(stored(3.0)));
}

#[test]
fn nothing_is_found_without_corners() {
    assert_eq!(Corners::default().find(Point2::origin()), None);
}

/// A bar 4.5 m long and 100 x 50 mm in section, with a step of `rise` metres along
/// its upper side, in a unit of which `unit` make a metre.
fn stepped_bar(rise: f64, unit: f64) -> Mesh {
    let section = [[0.0, 0.0], [0.1, 0.0], [0.1, 0.05], [0.05, 0.05], [0.05, 0.05 + rise], [0.0, 0.05 + rise]];
    let at = |i: usize, z: f64| [section[i][0] * unit, section[i][1] * unit, z * unit];
    let mut tris = Vec::new();
    for [a, b, c] in [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 5]] {
        tris.push([at(a, 4.5), at(b, 4.5), at(c, 4.5)]);
        tris.push([at(a, 0.0), at(c, 0.0), at(b, 0.0)]);
    }
    for i in 0..section.len() {
        let j = (i + 1) % section.len();
        tris.push([at(i, 0.0), at(j, 0.0), at(j, 4.5)]);
        tris.push([at(i, 0.0), at(j, 4.5), at(i, 4.5)]);
    }
    let mut bar = tris_to_mesh(&tris);
    bar.plane_tags = None; // as the output of a cut
    bar
}

#[test]
fn issue_14824_faces_that_meet_store_the_same_corners() {
    let open = |mesh: &Mesh| {
        EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle).unbalanced().count()
    };
    for unit in [1.0, 1000.0] {
        let bar = stepped_bar(600.0e-6, unit);
        assert_eq!(open(&bar), 0, "the bar itself, 1 m = {unit} units");
        let output = ClippingProcessor::with_unit_scale(1.0 / unit).consolidate(bar);
        assert!(output.triangle_count() > 0);
        assert_eq!(open(&output), 0, "1 m = {unit} units");
    }
}

#[test]
fn issue_14824_a_corner_off_the_plane_is_flattened() {
    let on_floor = |z: f64| on_plane(&Point3::new(8.0, 0.0, z), &Point3::origin(), &Vector3::z());
    // An f32 step is 2^-20 at 8 m.
    assert!(on_floor(2.0f64.powi(-20)));
    assert!(!on_floor(15.0e-6));
}
