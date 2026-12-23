// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14698: merging coplanar faces must not tear an opening cut the kernel
//! returned closed. The torn cut is the next opening's host, and there a
//! hairline misleads the inside test: whole faces stay in the wall.

mod voids_common;

use ifc_lite_testkit::mesh::{open_edges, Key};
use voids_common::production::{build_void_index_like_production, fold_origin};
use voids_common::turned_wall::TurnedWall;

/// Two groups of door, narrow strip and window in a thin wall, each made of a
/// box on either side of `meet`. Came back open with 1.85% too much volume.
#[test]
fn a_wall_with_many_openings_stays_closed() {
    let pair = |x0: f64, x1: f64, meet: f64, sill: f64| {
        [[x0, x1, meet, meet + 640.0, sill, 2295.0], [x0, x1, meet - 500.0, meet, sill, 2295.0]]
    };
    let openings = [
        pair(700.0, 1710.0, 150.0, -15.0),
        pair(1710.0, 1770.0, 67.5, -3.0),
        pair(1770.0, 2780.0, 150.0, 385.0),
        pair(3380.0, 4390.0, 0.0, -15.0),
        pair(4390.0, 4440.0, 0.0, -3.0),
        pair(4440.0, 5450.0, 0.0, 385.0),
    ];
    TurnedWall {
        run: [-0.8346076886788842, 0.5508448111746997],
        at: [348740.170566, 210142.008565],
        size: [6750.0, 150.0, 3000.0],
        openings: openings.concat(),
    }
    .assert_cut_as_authored();
}

/// A wall of a real house, open on its own origin before the fix.
#[test]
fn a_wall_of_a_real_house_stays_closed() {
    let content = ifc_lite_testkit::fixture_text_or_skip!("issues/841_house_stack_overflow.ifc");
    let voids = build_void_index_like_production(&content);
    let index = ifc_lite_core::build_entity_index(&content);
    let mut decoder = ifc_lite_core::EntityDecoder::with_index(&content, index);
    let scale = ifc_lite_geometry::GeometryRouter::with_units(&content, &mut decoder).unit_scale();
    let wall = decoder.decode_by_id(2152).expect("decode wall #2152");
    let mut mesh = ifc_lite_geometry::GeometryRouter::with_scale_and_local_frame(scale, true)
        .process_element_with_voids(&wall, &mut decoder, &voids)
        .expect("cut wall #2152");
    fold_origin(&mut mesh);
    assert_eq!(open_edges(&mesh.positions, &mesh.indices, Key::Grid(1.0e-3)), 0);
}
