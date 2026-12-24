// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Some programs write a window that ends short of both faces of its wall. It is
//! a hole all the same, also where the openings of a wall are cut face by face.

#[path = "common/cast_in_pairs.rs"]
mod cast_in_pairs;
#[allow(dead_code)] // Shared with the slab tests.
#[path = "common/enclosed_slab.rs"]
mod enclosed_slab;
/// Where `cast_in_pairs` looks for it.
mod host_volume {
    pub use super::enclosed_slab::volume;
}

use cast_in_pairs::{outcome, Block, Cast, SLAB};
use enclosed_slab::{face_area, model, outline_area, processed, volume, Body, HOST};

/// Exactly as deep as the slab.
const THROUGH: [f64; 2] = [-400.0, 0.0];

/// One box, 500 mm square.
const fn single(depth: [f64; 2]) -> [Block; 1] {
    [[[-250.0, 250.0], [-250.0, 250.0], depth]]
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

/// The control: a window that stops short of both wall faces is still opened.
#[test]
fn a_wall_opening_short_of_both_faces_is_still_cut_through_14136() {
    const THICKNESS: f64 = 0.2;
    for (body, what) in [(Body::LShaped, "L-shaped wall"), (Body::Brep, "BREP wall")] {
        let result = processed(&model(("IFCWALL", "$,$"), body, "(0.,1.,0.)", THICKNESS, 1.0), what);
        let removed = outline_area(body) * THICKNESS - volume(&result, HOST);
        // The cutter is padded past each face and the kernel snaps to 1/65536 m.
        assert!((removed - THICKNESS).abs() < 1.0e-3, "{what}: removed {removed}, a hole is {THICKNESS}");
        let faces = face_area(&result, 1);
        assert!((faces - 2.0 * (outline_area(body) - 1.0)).abs() < 1.0e-3, "{what}: open in both faces, area {faces}");
    }
}
