// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14983: openings written as filled faces that meet the border of their face,
//! each other or a post, and a post that is written the same way.

#[path = "fixtures/advanced_solid.rs"]
#[allow(dead_code)] // Several test files share it, and none uses all of it.
mod solid;
#[path = "fixtures/advanced_plate.rs"]
#[allow(dead_code)]
mod plate;
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::Mesh;
use plate::{assert_cut, back, parts, rect, Plate, DEEP, LID, PLATE};

#[test]
fn issue_14983_openings_that_meet_something_are_cut() {
    let whole = rect(PLATE, 1.);
    let mut plate = Plate::new(&whole, &[]);
    plate.face(plate.top, &whole);
    for (group, place) in [[1., 1., 2., 2.], [2., 2., 3., 2.5]].into_iter().enumerate() {
        plate.solid.group = group;
        plate.recess(place, &[]);
    }
    assert_cut("two that touch at a corner", plate, 10.5, 11.25);

    // The front wall stops at the recess, which is open there.
    let rim = vec![[0., 0., 1.], [1., 0., 1.], [2., 0., 1.], [4., 0., 1.], [4., 3., 1.], [0., 3., 1.]];
    let mut plate = Plate::new(&rim, &[0, 1, 2]);
    let front = plate.solid.plane([0.; 3], [0., -1., 0.]);
    let mut wall = vec![[0., 0., 0.], [1., 0., 0.], [2., 0., 0.], [4., 0., 0.], [4., 0., 1.]];
    wall.extend([[2., 0., 1.], [2., 0., DEEP], [1., 0., DEEP], [1., 0., 1.], [0., 0., 1.]]);
    plate.face(front, &wall);
    plate.face(plate.top, &rim);
    plate.recess([1., 0., 2., 1.], &[2]);
    assert_cut("one at the border", plate, 11., 11.5);

    let rim = vec![[0., 0., 1.], [2., 0., 1.], [4., 0., 1.], [4., 3., 1.], [2., 3., 1.], [0., 3., 1.]];
    let mut plate = Plate::new(&rim, &[]);
    plate.face(plate.top, &rect([0., 0., 2., 3.], 1.));
    plate.face(plate.top, &rect([2., 0., 4., 3.], 1.));
    plate.recess([0.5, 1., 1.5, 2.], &[]);
    assert_cut("one in a half of the top", plate, 11., 11.5);
}

/// How the file gives the top of a plate with a post in its recess.
#[derive(Clone, Copy, Debug)]
enum Post {
    /// The top, the opening and the end of the post, each filled.
    Three,
    /// The opening has the post as its hole, and the top covers both.
    Two,
    /// As it should be.
    Right,
}

#[test]
fn issue_14983_a_post_in_an_opening_keeps_its_end() {
    let (whole, hole, post) = (rect(PLATE, 1.), [1., 1., 3., 2.], [1.5, 1.2, 2.5, 1.8]);
    for given in [Post::Three, Post::Two, Post::Right] {
        let mut plate = Plate::new(&whole, &[]);
        plate.walls(&back(rect(hole, 1.)), DEEP, 1., &[]);
        plate.walls(&rect(post, 1.), DEEP, 1., &[]);
        let (floor, top) = (plate.solid.level(DEEP, true), plate.top);
        plate.holed(floor, &rect(hole, DEEP), &back(rect(post, DEEP)));
        match given {
            Post::Three => plate.face(top, &back(rect(hole, 1.))),
            Post::Two => plate.holed(top, &back(rect(hole, 1.)), &rect(post, 1.)),
            Post::Right => plate.holed(top, &whole, &back(rect(hole, 1.))),
        }
        if !matches!(given, Post::Right) {
            plate.face(top, &whole);
        }
        if !matches!(given, Post::Two) {
            plate.face(top, &rect(post, 1.));
        }
        assert_cut(&format!("{given:?}"), plate, 10.6, 11.3);
    }
}

#[test]
fn issue_14983_a_face_that_fills_a_real_hole_stays() {
    let (whole, hole) = (rect(PLATE, 1.), rect([1., 1., 2., 2.], 1.));
    let mut plate = Plate::new(&whole, &[]);
    plate.holed(plate.top, &whole, &back(hole.clone()));
    plate.face(plate.top, &hole);
    assert_cut("the hole", plate, 12., 12.);
}

/// Every triangle, started at its lowest corner, in order.
fn sorted(mesh: &Mesh) -> Vec<[[i64; 3]; 3]> {
    let mut all: Vec<_> = parts(mesh).map(|t| t.map(|p| p.map(|c| (c * 1e6).round() as i64))).collect();
    for t in &mut all {
        let low = (0..3).min_by_key(|&k| t[k]).unwrap();
        t.rotate_left(low);
    }
    all.sort();
    all
}

/// The loops of a post and of a recess run the same way round on the top. Both lids
/// lie there twice, once facing each way, so taking them away changes no solid.
#[test]
fn issue_14983_a_post_or_a_recess_under_a_lid_is_the_one_written_well() {
    use ifc_lite_geometry::TessellationQuality::{High, Highest, Low, Lowest, Medium};
    let whole = rect(PLATE, 1.);
    for (quality, far) in [(Lowest, 0.), (Low, 0.), (Medium, 0.), (High, 0.), (Highest, 0.), (Medium, 1e6)] {
        for (end, drum) in [(DEEP, true), (2., true), (DEEP, false), (2., false)] {
            let given = |lid: bool| {
                let mut plate = Plate::at(far, &whole, &[]);
                plate.solid.quality = quality;
                let (foot, far) = (back(rect(LID, 1.)), plate.solid.level(end, true));
                if end > 1. {
                    plate.walls(&rect(LID, 1.), 1., end, &[]);
                } else {
                    plate.walls(&foot, end, 1., &[]);
                }
                plate.face(far, &rect(LID, end));
                if lid {
                    plate.face(plate.top, &whole);
                    plate.face(plate.top, &foot);
                } else {
                    plate.holed(plate.top, &whole, &foot);
                }
                let plate = if drum { plate } else { plate.bare() };
                plate.solid.mesh()
            };
            let (lid, well) = (given(true), given(false));
            assert_eq!(sorted(&lid), sorted(&well), "{quality:?}, up to {end}, at {far}, with a drum: {drum}");
            let edges = EdgeLedger::build(&lid, VertexKey::GridMul(1e6), Degenerate::Reject);
            assert_eq!(edges.unbalanced().count(), 0, "{quality:?}, up to {end}, at {far}, with a drum: {drum}");
        }
    }
}
