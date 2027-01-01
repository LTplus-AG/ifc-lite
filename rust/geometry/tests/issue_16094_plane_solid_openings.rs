// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #16094: openings written as filled faces in a solid of plane faces only, and the
//! solids whose edges do not say whether a loop bounds an opening or a lump.

#[path = "fixtures/advanced_solid.rs"]
#[allow(dead_code)] // Several test files share it, and none uses all of it.
mod solid;
#[path = "fixtures/advanced_plate.rs"]
#[allow(dead_code)]
mod plate;
use plate::{assert_cut, assert_uncut, back, one_recess, parts, rect, Plate, DEEP, LID, PLATE};
use solid::Senses;

/// What the piece under the lid is, a recess or a lump.
#[derive(Clone, Copy, Debug)]
enum Piece {
    /// The senses say recess, the loops as they are written say lump.
    RecessBySenses,
    /// The other way round.
    LumpBySenses,
}

/// A plate and a piece under its top that shares no edge with it. Every bound of the
/// piece is `.F.`, every other one `.T.`: each edge runs once each way with the senses
/// and without them, and the two readings disagree about the piece.
fn undecided(piece: Piece) -> Plate {
    let whole = rect(PLATE, 1.);
    let mut plate = Plate::new(&whole, &[]);
    plate.solid.senses = Senses::Forward;
    plate.face(plate.top, &whole);
    plate.solid.senses = Senses::Backward;
    match piece {
        Piece::RecessBySenses => plate.recess(LID, &[]),
        Piece::LumpBySenses => {
            plate.walls(&rect(LID, 1.), DEEP, 1., &[]);
            let floor = plate.solid.level(DEEP, false);
            plate.face(floor, &back(rect(LID, DEEP)));
            plate.face(plate.top, &rect(LID, 1.));
        }
    }
    plate
}

/// #16084 cut this one: it took the senses without asking whether the loops as they are
/// written agree. It keeps its filled face again, as before #16084.
#[test]
fn issue_16094_a_round_solid_that_reads_both_ways_keeps_its_lid() {
    assert_uncut("recess by its senses", undecided(Piece::RecessBySenses), 14.);
}

/// Nothing in the file says which reading is right, so every face stays as it is given.
#[test]
fn issue_16094_a_solid_that_reads_both_ways_keeps_its_lid() {
    for piece in [Piece::RecessBySenses, Piece::LumpBySenses] {
        assert_uncut(&format!("{piece:?}"), undecided(piece).bare(), 14.);
    }
    assert_uncut("lump by its senses", undecided(Piece::LumpBySenses), 14.);
}

/// Where both readings agree about every loop on the plane, either of them is a proof.
#[test]
fn issue_16094_senses_that_agree_on_a_plane_prove_its_opening() {
    for senses in [Senses::Forward, Senses::Backward] {
        let whole = rect(PLATE, 1.);
        let mut plate = Plate::new(&whole, &[]);
        plate.solid.senses = senses;
        plate.face(plate.top, &whole);
        plate.recess(LID, &[]);
        assert_cut(&format!("{senses:?}"), plate, 10., 11.);
    }
}

#[test]
fn issue_16094_a_solid_of_plane_faces_gets_its_opening() {
    assert_cut("a recess", one_recess(), 10., 11.);
}

/// A window frame as its exporter writes it: two panes wide, both sides filled, each
/// opening with a lid on either side. The outline of a side is a lone `IfcFaceBound`
/// marked `.F.`, though its edges already run the right way.
#[test]
fn issue_16094_a_window_frame_opens() {
    let whole = rect(PLATE, 1.);
    let mut frame = Plate::new(&whole, &[]);
    frame.solid.faces.truncate(frame.drum);
    frame.walls(&whole, 0., 1., &[]);
    let under = frame.solid.level(0., false);
    for (plane, ring) in [(frame.top, whole.clone()), (under, back(rect(PLATE, 0.)))] {
        let edges = frame.solid.polygon(&ring);
        frame.solid.filled(plane, &edges, false);
    }
    for place in [[0.5, 0.5, 1.5, 2.5], [2., 0.5, 3.5, 2.5]] {
        frame.walls(&back(rect(place, 1.)), 0., 1., &[]);
        frame.face(frame.top, &back(rect(place, 1.)));
        frame.face(under, &rect(place, 0.));
    }
    assert_cut("the frame", frame.clone(), 7., 7.);
    let mesh = frame.bare().solid.mesh();
    let below: f64 = parts(&mesh)
        .filter(|t| t.iter().all(|p| p[2].abs() < 1e-6))
        .map(|[a, b, c]| 0.5 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])))
        .sum();
    assert!((below + 7.).abs() < 1e-5, "{below} m2 under the frame, not -7");
}

/// A plate with two recesses. The lid of the second lies on a plane of its own, that of
/// the first on the plane of the top or on its own as well.
fn two_lids(first_on_the_top: bool) -> Plate {
    let whole = rect(PLATE, 1.);
    let mut plate = Plate::new(&whole, &[]);
    plate.face(plate.top, &whole);
    let other = plate.solid.level(1., true);
    if !first_on_the_top {
        plate.top = other;
    }
    plate.recess([0.5, 1., 1.5, 2.], &[]);
    plate.top = plate.solid.level(1., true);
    plate.recess([2., 1., 3., 2.], &[]);
    plate
}

/// One recess proves itself, the lid of the other lies on a plane of its own. Faces
/// would still cover each other after the cut, so no face changes.
#[test]
fn issue_16094_faces_that_still_cover_each_other_undo_the_cut() {
    assert_uncut("one lid of two", two_lids(true), 14.);
    // Where no two faces name one plane, nothing is tried. Each triangle has to be the same.
    let [undone, untried] = [true, false].map(|on_the_top| two_lids(on_the_top).bare().solid.drawn());
    assert_eq!((undone.positions, undone.indices), (untried.positions, untried.indices));
}

/// Eleven blocks beside the plate, so that its shell has too many faces to compare in pairs.
#[test]
fn issue_16094_a_shell_of_many_faces_gets_its_opening() {
    let mut plate = one_recess();
    for x in (0..11).map(|k| 20. + 2. * f64::from(k)) {
        let place = [x, 0., x + 1., 1.];
        plate.walls(&rect(place, 1.), 0., 1., &[]);
        for (z, up) in [(0., false), (1., true)] {
            let (plane, ring) = (plate.solid.level(z, up), rect(place, z));
            plate.face(plane, &if up { ring } else { back(ring) });
        }
    }
    assert!(plate.clone().bare().solid.faces.len() > 64);
    assert_cut("a plate and eleven blocks", plate, 10., 22.);
}
