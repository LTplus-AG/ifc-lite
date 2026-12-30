// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #14988: an opening cut that leaves nothing is made a second time on a
//! finer grid. The element pays for both (#1109), also where the second one is
//! given up.
//!
//! The limit is one for the whole process, so this file has a single test.

use ifc_lite_geometry::kernel::arrangement::box_mesh;
use ifc_lite_geometry::kernel::{
    budget,
    mesh_bridge::{subtract, tris_to_mesh},
};
use ifc_lite_geometry::{ClippingProcessor, GroupCut, GroupReject};

#[test]
fn the_element_pays_for_the_second_opening_cut() {
    // A wall in metres and an opening box that ends 0.1 mm before the wall's end.
    let wall = tris_to_mesh(&box_mesh([0.0; 3], [4.0, 0.2, 3.0]));
    let cutter = tris_to_mesh(&box_mesh([-1.0; 3], [3.9999, 1.0, 4.0]));

    let first = {
        let _element = budget::enter_element();
        assert!(
            subtract(&wall, &cutter).is_empty(),
            "the first cut leaves nothing"
        );
        assert!(!budget::tripped(), "within the default limit");
        budget::element_count()
    };

    let clipper = ClippingProcessor::new();
    let expected = {
        let _element = budget::enter_element();
        let outcome = clipper.subtract_mesh(&wall, &cutter);
        let GroupCut::Cut(rest) = outcome else {
            panic!("{outcome:?}")
        };
        assert!(!rest.is_empty(), "the second cut leaves the strip");
        let both = budget::element_count();
        assert!(
            both > first,
            "{both} checks charged, {first} for the first cut alone"
        );
        assert!(!budget::tripped());
        rest
    };
    assert!(clipper.take_failures().is_empty());

    // #14988: a distant unused point in either buffer must not erase
    // the 100 µm strip. The indexed triangles are exactly the same.
    for on_wall in [true, false] {
        let _element = budget::enter_element();
        let mut host = wall.clone();
        let mut tool = cutter.clone();
        let mesh = if on_wall { &mut host } else { &mut tool };
        mesh.positions.extend([1024., 0., 0.]);
        mesh.normals.extend([0., 0., 1.]);
        let outcome = clipper.subtract_mesh(&host, &tool);
        let GroupCut::Cut(rest) = outcome else {
            panic!("{outcome:?}")
        };
        assert_eq!(rest.positions, expected.positions, "on_wall={on_wall}");
        assert_eq!(rest.indices, expected.indices, "on_wall={on_wall}");
        assert!(clipper.take_failures().is_empty());
    }

    // Enough for the first cut, and not for one check more.
    budget::set_element_cap(Some(first + 1));
    let _element = budget::enter_element();
    let outcome = clipper.subtract_mesh(&wall, &cutter);
    let GroupCut::Cut(rest) = &outcome else {
        panic!("the first cut stands: {outcome:?}")
    };
    assert!(rest.is_empty(), "the second cut was given up");
    assert!(
        clipper.take_failures().is_empty(),
        "the first cut had nothing to record"
    );
    assert!(budget::tripped(), "the element has nothing left");
    let next = clipper.subtract_mesh(&wall, &cutter);
    assert!(
        matches!(next, GroupCut::Rejected(GroupReject::BudgetTripped)),
        "a later cut of the element is refused: {next:?}"
    );
}
