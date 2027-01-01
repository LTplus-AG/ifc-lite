// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14983: faces on top of each other that prove no opening. A solid keeps all of its
//! faces then, also where one of its openings would be proven.

#[path = "fixtures/advanced_solid.rs"]
#[allow(dead_code)] // Several test files share it, and none uses all of it.
mod solid;
#[path = "fixtures/advanced_plate.rs"]
#[allow(dead_code)]
mod plate;
use plate::{assert_uncut, back, one_recess, rect, top, Corners, Plate, DEEP, LID, PLATE};
use solid::Solid;

/// None of these proves an opening, so every face stays as it is given.
#[test]
fn issue_14983_faces_that_prove_no_opening_stay() {
    let whole = rect(PLATE, 1.);
    // The opening lies across two halves of the top.
    let rim = vec![[0., 0., 1.], [2., 0., 1.], [4., 0., 1.], [4., 3., 1.], [2., 3., 1.], [0., 3., 1.]];
    let mut across = Plate::new(&rim, &[]);
    across.face(across.top, &rect([0., 0., 2., 3.], 1.));
    across.face(across.top, &rect([2., 0., 4., 3.], 1.));
    across.recess([1., 1., 3., 2.], &[]);
    // The floor of the recess names the plane of the top.
    let mut floor = Plate::new(&whole, &[]);
    floor.face(floor.top, &whole);
    floor.walls(&back(rect([1., 1., 3., 2.], 1.)), DEEP, 1., &[]);
    floor.face(floor.top, &rect([1., 1., 3., 2.], DEEP));
    floor.face(floor.top, &back(rect([1., 1., 3., 2.], 1.)));
    // Two recesses that stand in each other.
    let mut crossed = Plate::new(&whole, &[]);
    crossed.face(crossed.top, &whole);
    for (group, place) in [[1., 1., 2., 2.], [1.5, 1.5, 2.5, 2.5]].into_iter().enumerate() {
        crossed.solid.group = group;
        crossed.recess(place, &[]);
    }
    for (what, plate) in [("across two halves", across), ("a floor on the plane of the top", floor), ("crossed", crossed)] {
        let (up, down) = top(&plate.solid.mesh());
        assert!((up + down - 14.).abs() < 1e-5, "{what}: {up} m2 up and {down} m2 down");
    }
}

/// Two blocks, one on top of the other's height: an end of each names one plane and
/// one sense, though one looks up and one down.
#[test]
fn issue_14983_one_plane_that_proves_nothing_keeps_every_lid() {
    let mut plate = one_recess();
    let shared = plate.solid.level(3., true);
    for (place, [from, to]) in [([0., 0., 1., 1.], [2., 3.]), ([2., 0., 3., 1.], [3., 4.])] {
        let (low, high) = (plate.solid.level(from, false), plate.solid.level(to, true));
        plate.walls(&rect(place, 1.), from, to, &[]);
        plate.face(if from == 3. { shared } else { low }, &back(rect(place, from)));
        plate.face(if to == 3. { shared } else { high }, &rect(place, to));
    }
    assert_uncut("a plane with a wrong sense", plate, 14.);
}

/// A shell whose only round face comes out flat takes no part in any of this.
#[test]
fn issue_14983_a_shell_without_a_round_face_keeps_every_lid() {
    let whole = rect(PLATE, 1.);
    let mut plate = Plate { solid: Solid::new(), top: 0 };
    plate.top = plate.solid.level(1., true);
    plate.face(plate.top, &whole);
    plate.recess(LID, &[]);
    let down = plate.solid.level(0., false);
    plate.face(down, &back(rect(PLATE, 0.)));
    plate.walls(&whole, 0., 1., &[0]);
    // The profile has one point, so there is nothing to revolve.
    let at = plate.solid.point(0., 0., 0.);
    let line = plate.solid.add(&format!("IFCPOLYLINE((#{at}))"));
    let profile = plate.solid.add(&format!("IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#{line})"));
    let axis = plate.solid.add("IFCAXIS1PLACEMENT(#4,#5)");
    let round = plate.solid.add(&format!("IFCSURFACEOFREVOLUTION(#{profile},$,#{axis})"));
    plate.face(round, &vec![[0., 0., 0.], [4., 0., 0.], [4., 0., 1.], [0., 0., 1.]]);
    assert_uncut("a round face that is flat", plate, 14.);
}

/// A post stands over a slit in the border of the plate. Its corners touch the slit,
/// so no corner of one lies inside the other.
#[test]
fn issue_14983_a_foot_over_a_slit_is_no_opening() {
    for width in [1e-3, 2e-6, 1e-6] {
        let (y, half) = (2.995, 2.9975);
        let (x0, x1) = (2., 2. + width);
        let rim = [[4., 0.], [4., 3.], [x1, 3.], [x1, y], [x0, y], [x0, 3.], [0., 3.], [0., 0.]];
        let rim: Corners = rim.map(|[x, y]| [x, y, 1.]).into();
        let foot = [[1., y], [3., y], [3., half - 1e-3], [x1, half], [3., half + 1e-3], [3., 3.], [1., 3.]];
        let mut foot: Corners = foot.map(|[x, y]| [x, y, 1.]).into();
        foot.extend([[1., half + 1e-3, 1.], [x0, half, 1.], [1., half - 1e-3, 1.]]);
        let mut plate = Plate::new(&rim, &[]);
        plate.face(plate.top, &rim);
        plate.solid.group = 1;
        plate.walls(&foot, 1., 2., &[]);
        let high = plate.solid.level(2., true);
        plate.face(high, &foot.iter().map(|&[x, y, _]| [x, y, 2.]).collect());
        plate.face(plate.top, &back(foot));
        // The notches take 1.999e-3 m2 from the foot.
        assert_uncut("a foot over a slit", plate, 12.008);
    }
}

/// A post whose foot crosses itself turns round in one half. Cut out of the top, that
/// half would lie there twice.
#[test]
fn issue_14983_a_foot_that_crosses_itself_is_no_opening() {
    let whole = rect(PLATE, 1.);
    let foot = |z| vec![[2.8, 0.8, z], [2.8, 2.4, z], [0.8, 0.8, z], [0.8, 2., z]];
    let mut plate = Plate::new(&whole, &[]);
    plate.face(plate.top, &whole);
    plate.walls(&foot(1.), 1., 2., &[]);
    let high = plate.solid.level(2., true);
    plate.face(high, &foot(2.));
    plate.face(plate.top, &back(foot(1.)));
    let (up, down) = top(&plate.solid.mesh());
    assert!(up + down > 12. - 1e-5, "{up} m2 up and {down} m2 down, less than the whole top");
}

#[test]
fn issue_14983_one_recess_under_two_lids_keeps_both() {
    let whole = rect(PLATE, 1.);
    let mut plate = Plate::new(&whole, &[]);
    plate.face(plate.top, &whole);
    let floor = plate.solid.level(DEEP, true);
    let rim = |z| vec![[1., 1., z], [2., 1., z], [3., 1., z], [3., 2., z], [2., 2., z], [1., 2., z]];
    plate.walls(&back(rim(1.)), DEEP, 1., &[]);
    plate.face(floor, &rim(DEEP));
    plate.face(plate.top, &back(rect([1., 1., 2., 2.], 1.)));
    plate.face(plate.top, &back(rect([2., 1., 3., 2.], 1.)));
    assert_uncut("two lids with one edge", plate, 14.);
}

/// Only faces on one and the same `IfcPlane` are compared.
#[test]
fn issue_14983_lids_on_another_surface_stay() {
    let whole = rect(PLATE, 1.);
    let mut plate = Plate::new(&whole, &[]);
    let [a, b, c, d] = [[0., 0.], [0., 3.], [4., 0.], [4., 3.]].map(|[x, y]| plate.solid.point(x, y, 1.));
    plate.top = plate.solid.add(&format!(
        "IFCBSPLINESURFACEWITHKNOTS(1,1,((#{a},#{b}),(#{c},#{d})),.PLANE_SURF.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.)"
    ));
    plate.face(plate.top, &whole);
    plate.recess(LID, &[]);
    assert_uncut("a flat spline surface", plate, 14.);
}

/// Their ids differ in the highest bit alone.
#[test]
fn issue_14983_a_lid_on_a_plane_of_its_own_stays() {
    let whole = rect(PLATE, 1.);
    let mut plate = Plate::new(&whole, &[]);
    plate.face(plate.top, &whole);
    let other = plate.top + (1 << 31);
    plate.solid.plane_as(other, [0., 0., 1.]);
    plate.top = other;
    plate.recess(LID, &[]);
    assert_uncut("two planes", plate, 14.);
}

/// Three faces lie on each other here, and one of them belongs to the solid: a cut
/// would leave the post open below.
#[test]
fn issue_14983_a_post_over_a_recess_of_its_size_keeps_every_lid() {
    let mut plate = one_recess();
    plate.solid.group = 1;
    plate.walls(&rect(LID, 1.), 1., 2., &[]);
    let high = plate.solid.level(2., true);
    plate.face(high, &rect(LID, 2.));
    plate.face(plate.top, &back(rect(LID, 1.)));
    assert_uncut("a post over a recess", plate, 16.);
}
