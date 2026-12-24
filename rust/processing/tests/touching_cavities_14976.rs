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

use cast_in_pairs::{outcome, Block, Cast, Outcome, SLAB};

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

/// Cut each of `rows` and compare it with the volume of `right`, which is the
/// row itself unless its openings are meant to come out deeper than drawn. All
/// rows are cut and printed before the first bad one fails the test.
fn check<const N: usize>(rows: [(&str, Cast, Option<&[Block]>); N]) -> [Outcome; N] {
    let mut bad = Vec::new();
    let outcomes = rows.map(|(what, cast, meant)| {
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
        got
    });
    assert!(bad.is_empty(), "{bad:#?}");
    outcomes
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
    check([("overlapping, 12 x 12", Cast { places: 12, blocks: &pair, ..SLAB }, None)]);
}

#[test]
fn cavities_at_different_heights_stay_closed_in_a_large_slab() {
    let pair = overlapping(COVERED, [-280.0, -68.0]);
    check([("overlapping, second higher, 12 x 12", Cast { places: 12, blocks: &pair, ..SLAB }, None)]);
}

/// Up to 128 boxes in a plain slab are cut as drawn. Past that, two boxes that
/// share a wall are merged first: 9 x 9 pairs are few enough for the grid cut
/// then, 12 x 12 pairs go to the exact kernel.
#[test]
fn touching_cavities_stay_closed_past_128_boxes() {
    let pair = sharing_a_wall(COVERED);
    let shared = Cast { blocks: &pair, ..SLAB };
    let outcomes = check([
        ("sharing a wall, 8 x 8", Cast { places: 8, ..shared }, None),
        ("sharing a wall, 9 x 9", Cast { places: 9, ..shared }, None),
        ("sharing a wall, 12 x 12", Cast { places: 12, ..shared }, None),
    ]);
    assert_eq!(outcomes.each_ref().map(|o| o.boxes_cut_by_grid), [128, 81, 0]);
    assert_eq!(outcomes.each_ref().map(|o| o.too_many_for_grid), [0, 0, 1]);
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

/// A plate that leans by `fall` degrees, with an upright box wholly inside it.
/// Both are 200 mm and 100 mm thick, so that the box fits in at 10 degrees.
const INSIDE: [Block; 1] = single([-150.0, -50.0]);
const fn leaning(fall: f64) -> Cast<'static> {
    Cast { thickness: 200.0, fall, blocks: &INSIDE, ..SLAB }
}

/// Up to 3 degrees a plate is a floor or a flat roof, laid to a fall.
#[test]
fn a_flat_roof_keeps_its_cavity() {
    check([("fall of 2.9 degrees", leaning(2.9), None)]);
}

/// Beyond that it is a pitched roof, and cut right through as before.
#[test]
fn a_pitched_roof_is_still_cut_through() {
    // Straight up, the plate measures more than its thickness.
    let depth = |fall: f64| single([-200.0 / fall.to_radians().cos(), 0.0]);
    let (just_over, pitched) = (depth(3.1), depth(10.0));
    check([
        ("pitch of 3.1 degrees", leaning(3.1), Some(&just_over)),
        ("pitch of 10 degrees", leaning(10.0), Some(&pitched)),
    ]);
}
