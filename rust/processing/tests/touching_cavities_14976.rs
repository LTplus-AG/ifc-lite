// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #14976: solids of an opening that lie wholly inside a slab are closed
//! cavities, also when they touch or overlap.
//!
//! They were cut through both faces of the slab, as a window that ends short of
//! the faces of its wall is. The result was a closed body with a wrong volume
//! and no reported failure, so every test here compares the volume with the one
//! counted from the coordinates of the boxes.

#[path = "common/cast_in_pairs.rs"]
mod cast_in_pairs;
#[path = "common/host_volume.rs"]
mod host_volume;

use cast_in_pairs::{outcome, Block, Cast, SLAB};

/// The depth of the cavities in the issue: 100 mm of cover below, 88 mm above.
const COVERED: [f64; 2] = [-300.0, -88.0];
/// Exactly as deep as the slab.
const THROUGH: [f64; 2] = [-400.0, 0.0];

/// One box, 500 mm square.
const fn single(depth: [f64; 2]) -> [Block; 1] {
    [[[-250.0, 250.0], [-250.0, 250.0], depth]]
}

/// Two boxes with a common side wall.
const fn sharing_a_wall(depth: [f64; 2]) -> [Block; 2] {
    [[[-250.0, 0.0], [-250.0, 250.0], depth], [[0.0, 250.0], [-250.0, 250.0], depth]]
}

/// The two boxes of the file in the issue. They overlap by 100 x 400 mm.
const fn overlapping(first: [f64; 2], second: [f64; 2]) -> [Block; 2] {
    [[[-250.0, 50.0], [-250.0, 250.0], first], [[-50.0, 250.0], [-200.0, 200.0], second]]
}

/// Cut each of `rows` and compare its volume with the one of its openings as
/// drawn, or as given beside it where they are meant to come out deeper. All
/// rows are cut and printed before the first bad one fails the test.
fn check<const N: usize>(rows: [(&str, Cast, Option<&[Block]>); N]) {
    let mut bad = Vec::new();
    for (what, cast, meant) in rows {
        let expected = Cast { blocks: meant.unwrap_or(cast.blocks), ..cast }.expected();
        let got = outcome(&cast.ifc());
        let row = format!(
            "{what}: expected {expected:.4} m3, got {:.4} m3, {} failures, {} open edges",
            got.volume, got.failures, got.open_edges
        );
        println!("ROW {row}, grid cut of {} boxes, {} times too many", got.boxes_cut_by_grid, got.too_many_for_grid);
        // Per opening an eighth of what two boxes share where only their
        // heights differ, the least that any row here can be wrong by.
        let tolerance = 1.0e-4 * (cast.places * cast.places) as f64;
        if (got.volume - expected).abs() > tolerance || got.failures > 0 || got.open_edges > 0 {
            bad.push(row);
        }
    }
    assert!(bad.is_empty(), "{bad:#?}");
}

/// The file of the issue: 0.43524 m³, and 0.392 m³ when cut through.
#[test]
fn overlapping_cavities_stay_closed() {
    let pair = Cast { blocks: &overlapping(COVERED, COVERED), ..SLAB };
    assert!((pair.expected() - 0.43524).abs() < 1.0e-9);
    let up = overlapping(COVERED, [-280.0, -68.0]);
    let down = overlapping(COVERED, [-320.0, -108.0]);
    check([
        ("overlapping", pair, None),
        ("overlapping, second higher", Cast { blocks: &up, ..SLAB }, None),
        ("overlapping, second lower", Cast { blocks: &down, ..SLAB }, None),
        ("overlapping, turned", Cast { turn: 33.0, ..pair }, None),
        ("overlapping, second higher, turned", Cast { blocks: &up, turn: 33.0, ..SLAB }, None),
        ("overlapping, 3 x 3", Cast { places: 3, ..pair }, None),
    ]);
}

#[test]
fn overlapping_cavities_stay_closed_in_a_large_slab() {
    let pair = overlapping(COVERED, COVERED);
    check([
        // The smallest two whose split faces outnumber what the first cut leaves.
        ("overlapping, notched slab, 7 x 7", Cast { places: 7, notched: true, blocks: &pair, ..SLAB }, None),
        ("overlapping, 9 x 9", Cast { places: 9, blocks: &pair, ..SLAB }, None),
        ("overlapping, 12 x 12", Cast { places: 12, blocks: &pair, ..SLAB }, None),
    ]);
}

/// Both files hold the same slab, so they have to give the same volume.
fn check_same(what: &str, one: Cast, other: Cast) {
    check([(what, one, None), (&format!("{what}, the other way round"), other, None)]);
    let [one, other] = [one, other].map(|cast| outcome(&cast.ifc()).volume);
    assert!((one - other).abs() < 1.0e-6, "{what}: {one} m3 and {other} m3");
}

const LARGE: Cast = Cast { places: 7, notched: true, ..SLAB };

#[test]
fn the_order_of_the_openings_does_not_matter() {
    let pair = overlapping(COVERED, COVERED);
    let forwards = Cast { blocks: &pair, ..LARGE };
    check_same("order of the openings", forwards, Cast { backwards: true, ..forwards });
}

#[test]
fn the_order_of_the_boxes_does_not_matter() {
    let [first, second] = overlapping(COVERED, COVERED);
    let (pair, swapped) = ([first, second], [second, first]);
    check_same("order of the boxes", Cast { blocks: &pair, ..LARGE }, Cast { blocks: &swapped, ..LARGE });
}

#[test]
fn cavities_at_different_heights_stay_closed_in_a_large_slab() {
    let pair = overlapping(COVERED, [-280.0, -68.0]);
    check([("overlapping, second higher, 12 x 12", Cast { places: 12, blocks: &pair, ..SLAB }, None)]);
}

/// Known wrong, not meant: these two slabs run into the limit on the work for one
/// element, which #15111 is about, and the engine leaves cavities uncut. It does
/// report the failed cuts, and the mesh is closed. The right number of cavities
/// left in is 0. Whoever improves this should change the numbers.
#[test]
fn large_turned_slabs_still_run_into_the_work_limit_15111() {
    let pair = overlapping(COVERED, [-280.0, -68.0]);
    for (places, left_in, failures) in [(11, 88, 176), (12, 120, 240)] {
        let slab = Cast { places, turn: 33.0, blocks: &pair, ..SLAB };
        let solid = Cast { blocks: &[], ..slab }.expected();
        let one = (solid - slab.expected()) / (places * places) as f64;
        let got = outcome(&slab.ifc());
        let too_much = got.volume - slab.expected();
        println!("LIMIT {places} x {places}: {:.4} m3, {} failures, {} open edges", got.volume, got.failures, got.open_edges);
        let known = "known wrong result of #15111, right is 0 left in; if yours is better, change the numbers";
        let found = ((too_much / one).round() as usize, got.failures, got.open_edges);
        assert_eq!(found, (left_in, failures, 0), "{places} x {places}: {known}");
        // What rounding by a step of 1/65536 m can add over the face of the slab.
        let rounding = solid / (slab.thickness * 1.0e-3) / 65536.0;
        assert!((too_much - left_in as f64 * one).abs() <= rounding, "{places} x {places}: {too_much} m3 too much, {known}");
    }
}

/// Known wrong as before #14976: the second of two pockets ends 1 mm too high in
/// a large slab. The joined pair reaches a face, so its cut is still refused and
/// the boxes are cut one after another. That must not get worse; right is 0.
#[test]
fn pockets_in_a_large_slab_are_no_worse_than_before() {
    let pockets = overlapping([-300.0, 0.0], [-300.0, 0.0]);
    let slab = Cast { blocks: &pockets, ..LARGE };
    let got = outcome(&slab.ifc());
    let too_much = got.volume - slab.expected();
    println!("POCKETS {too_much:+.6} m3, {} failures, {} open edges", got.failures, got.open_edges);
    assert!((-1.0e-3..=0.003_686).contains(&too_much), "{too_much} m3 too much, 0.003685 before");
    assert_eq!((got.failures, got.open_edges), (0, 0));
}

/// Up to 128 boxes in a plain slab, 8 x 8 pairs, are cut as drawn. Larger slabs
/// are cut another way, and 9 x 9 pairs another way than 12 x 12.
#[test]
fn touching_cavities_stay_closed_past_128_boxes() {
    let pair = sharing_a_wall(COVERED);
    let shared = Cast { blocks: &pair, ..SLAB };
    check([
        ("sharing a wall, 8 x 8", Cast { places: 8, ..shared }, None),
        ("sharing a wall, 9 x 9", Cast { places: 9, ..shared }, None),
        ("sharing a wall, 12 x 12", Cast { places: 12, ..shared }, None),
    ]);
}

/// A cavity need not touch another one, only sit in a slab that is no plain box.
#[test]
fn a_lone_cavity_stays_closed() {
    let lone = single(COVERED);
    let slab = Cast { blocks: &lone, ..SLAB };
    check([
        ("one cavity", slab, None),
        ("one cavity, notched slab", Cast { notched: true, ..slab }, None),
        ("one cavity, notched slab, turned", Cast { notched: true, turn: 33.0, ..slab }, None),
    ]);
}

/// How the plate stands in the building decides, not its class or its own axes.
#[test]
fn a_floor_modelled_as_a_wall_keeps_its_cavities() {
    let pair = overlapping(COVERED, COVERED);
    let floor = Cast { entity: "IFCWALL", wall_body: true, blocks: &pair, ..SLAB };
    check([
        ("wall laid flat", floor, None),
        ("wall laid flat, turned", Cast { turn: 33.0, ..floor }, None),
    ]);
}

/// The other side of that: whatever stands is cut like a wall. The two boxes of
/// the window overlap, or the plate lacks a corner, because one box in a plain
/// plate is cut as drawn before the question comes up.
#[test]
fn a_standing_plate_is_still_cut_through() {
    let short = [-180.0, -20.0];
    let (window, windows) = (single(short), overlapping(short, short));
    let (hole, holes) = (single(THROUGH), overlapping(THROUGH, THROUGH));
    let plate = Cast { thickness: 200.0, stands: true, ..SLAB };
    let wall = Cast { entity: "IFCWALL", wall_body: true, blocks: &windows, ..plate };
    let gable = Cast { entity: "IFCWALL", notched: true, blocks: &window, ..plate };
    let upright = Cast { blocks: &windows, ..plate };
    check([
        ("window in a wall", wall, Some(&holes)),
        ("window in a turned wall", Cast { turn: 33.0, ..wall }, Some(&holes)),
        ("window in a wall, site turned", Cast { site_turn: 33.0, ..wall }, Some(&holes)),
        ("window in a turned wall, site turned", Cast { turn: 20.0, site_turn: 13.0, ..wall }, Some(&holes)),
        ("window in a wall without a corner", gable, Some(&hole)),
        ("window in a turned wall without a corner", Cast { turn: 33.0, ..gable }, Some(&hole)),
        ("window in a slab stood upright", upright, Some(&holes)),
        ("window in a turned slab stood upright", Cast { turn: 33.0, ..upright }, Some(&holes)),
    ]);
}

/// Where a hole or a pocket ends and a cavity begins.
#[test]
fn holes_and_pockets_in_a_slab_stay_what_they_are() {
    let hole = single(THROUGH);
    let holes = overlapping(THROUGH, THROUGH);
    let skin = single([-399.5, -0.5]);
    let skins = overlapping([-399.5, -0.5], [-399.5, -0.5]);
    let pocket = single([-300.0, 0.0]);
    let pockets = overlapping([-300.0, 0.0], [-300.0, 0.0]);
    let below = overlapping([-400.0, -88.0], [-400.0, -88.0]);
    fn slab(blocks: &[Block]) -> Cast<'_> {
        Cast { blocks, ..SLAB }
    }
    check([
        ("as deep as the slab", slab(&hole), None),
        ("two as deep as the slab", slab(&holes), None),
        ("two as deep as the slab, turned", Cast { turn: 33.0, ..slab(&holes) }, None),
        ("half a millimetre short on both faces", Cast { notched: true, ..slab(&skin) }, Some(&hole)),
        ("two half a millimetre short on both faces", slab(&skins), Some(&holes)),
        ("pocket", slab(&pocket), None),
        ("two pockets from above", slab(&pockets), None),
        ("two pockets from below", slab(&below), None),
    ]);
}

/// A 200 mm plate that leans by `fall` degrees. The boxes in it are upright and
/// 100 mm deep, so that they still fit in at 10 degrees.
fn leaning(fall: f64, blocks: &[Block]) -> Cast<'_> {
    Cast { thickness: 200.0, fall, blocks, ..SLAB }
}
const INSIDE: [f64; 2] = [-150.0, -50.0];

/// As deep as that plate measures straight up, more than its thickness.
fn right_through(fall: f64) -> [f64; 2] {
    [-200.0 / fall.to_radians().cos(), 0.0]
}

/// Below 3 degrees a plate is a floor or a flat roof, laid to a fall.
#[test]
fn a_flat_roof_keeps_its_cavities() {
    check([("fall of 2.9 degrees", leaning(2.9, &overlapping(INSIDE, INSIDE)), None)]);
}

/// Known leftover: at a small fall the faces around a cavity still store a shared
/// corner a rounding step apart, which leaves these open edges. They were 30 and
/// 18 while the box was cut through. The right number is 0, so lower them once
/// the seams close (#15128; see the test on seams below).
#[test]
fn a_cavity_under_a_small_fall_keeps_a_few_seams() {
    for (fall, open_edges) in [(0.5, 12), (1.0, 6)] {
        let lone = single(INSIDE);
        let roof = leaning(fall, &lone);
        let (expected, got) = (roof.expected(), outcome(&roof.ifc()));
        println!("SEAM fall of {fall} degrees: {:.4} m3, {} open edges, {} wide ones", got.volume, got.open_edges, got.wide_open_edges);
        assert!((got.volume - expected).abs() < 1.0e-4, "fall of {fall}: {expected} but {}", got.volume);
        assert_eq!((got.failures, got.open_edges, got.wide_open_edges), (0, open_edges, 0), "fall of {fall}");
    }
}

/// From there on it is a pitched roof, and cut right through as before.
#[test]
fn a_pitched_roof_is_still_cut_through() {
    // The second box is 20 mm narrower on either side.
    let pair = |depth| -> [Block; 2] {
        [[[-250.0, 50.0], [-250.0, 250.0], depth], [[-50.0, 250.0], [-230.0, 230.0], depth]]
    };
    let inside = pair(INSIDE);
    check([
        ("pitch of 3.1 degrees", leaning(3.1, &inside), Some(&pair(right_through(3.1)))),
        ("pitch of 10 degrees", leaning(10.0, &inside), Some(&pair(right_through(10.0)))),
    ]);
}

/// A fault older than #14976, in a plate that is not level: the faces around the
/// hole store a shared corner a rounding step apart, which leaves 32 open edges.
/// The clean-up that joins such corners runs only if a triangle is thinner than
/// 1:8 (`canonicalize_cut_vertices`), as the 20 mm above make sure of. Once no
/// edge is open here, move the pair to the test above.
#[test]
fn a_hole_in_a_pitched_roof_has_seams_of_a_rounding_step_at_most() {
    for fall in [3.1, 10.0] {
        let expected = leaning(fall, &overlapping(right_through(fall), right_through(fall))).expected();
        let got = outcome(&leaning(fall, &overlapping(INSIDE, INSIDE)).ifc());
        println!("SEAM pitch of {fall} degrees: {} open edges, {} wide ones", got.open_edges, got.wide_open_edges);
        assert!((got.volume - expected).abs() < 1.0e-4, "pitch of {fall}: {expected} but {}", got.volume);
        assert_eq!((got.failures, got.wide_open_edges), (0, 0), "pitch of {fall}");
        assert!(got.open_edges <= 32, "pitch of {fall}: {} open edges", got.open_edges);
    }
}
