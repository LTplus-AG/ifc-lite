// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Extrusions in directions other than straight up, and very short edges.

use crate::openings::rectangle;
use crate::support::{cases, Case, Expected, Section, P2, P3};

/// `outline` swept by `depth` along `direction`.
fn sweep(name: &str, outline: Vec<P2>, direction: P3, depth: f64, expected: Expected) -> Case {
    Case::new(name, Some(expected), move |model, placement| {
        let profile = model.polygon(&outline);
        let body = model.extruded(profile, direction, depth);
        model.product("IFCBEAM", placement, body)
    })
}

/// 0.4 x 0.3 m, 5 m along (0.6, 0, 0.8), so (3, 0, 4) from end to end. The
/// volume is the area times the height of 4 m. The two sides along x are
/// 0.4 m x 4 m, the two along y are 0.3 m x 5 m.
fn oblique() -> Case {
    let mut expected = Section::polygon(&rectangle([0.0; 2], [0.4, 0.3])).extruded(4.0);
    expected.area = 2.0 * 0.12 + 2.0 * 0.4 * 4.0 + 2.0 * 0.3 * 5.0;
    expected.bounds.1[0] = 3.4;
    for corner in &mut expected.detail.corners {
        corner[0] += corner[2] * 0.75;
    }
    sweep(
        "oblique extrusion",
        rectangle([0.0; 2], [0.4, 0.3]),
        [0.6, 0.0, 0.8],
        5.0,
        expected,
    )
}

fn downwards() -> Case {
    let mut expected = Section::polygon(&rectangle([0.0; 2], [0.4, 0.3])).extruded(2.0);
    (expected.bounds.0[2], expected.bounds.1[2]) = (-2.0, 0.0);
    for corner in &mut expected.detail.corners {
        corner[2] -= 2.0;
    }
    sweep(
        "downward extrusion",
        rectangle([0.0; 2], [0.4, 0.3]),
        [0.0, 0.0, -1.0],
        2.0,
        expected,
    )
}

/// Only the way a direction points counts, not its length.
fn along_a_long_direction() -> Case {
    let outline = rectangle([0.0; 2], [0.4, 0.3]);
    let expected = Section::polygon(&outline).extruded(2.0);
    sweep(
        "direction of length 5",
        outline,
        [0.0, 0.0, 5.0],
        2.0,
        expected,
    )
}

/// A block from x = `from` to `to`, 0.3 m wide and 3 m high, one corner cut
/// off by 20 x 15 um, which leaves an edge of 25 um. Between 512 and 1024 m
/// two neighbouring `f32` numbers are 61 um apart, so the edge may shrink to
/// a point, but the block must stay closed and keep its volume.
fn cut_corner(from: f64, to: f64) -> Vec<P2> {
    vec![
        [from, 0.0],
        [to, 0.0],
        [to, 0.3 - 15.0e-6],
        [to - 20.0e-6, 0.3],
        [from, 0.3],
    ]
}

const UP: P3 = [0.0, 0.0, 1.0];

fn short_edge() -> Case {
    let outline = cut_corner(0.0, 1.0);
    let expected = Section::polygon(&outline).extruded(3.0);
    sweep("edge of 25 um", outline, UP, 3.0, expected)
}

/// The block is drawn 700 m from the product's own origin.
fn short_edge_drawn_far_away() -> Case {
    let outline = cut_corner(700.0, 701.0);
    let expected = Section::polygon(&outline).extruded(3.0);
    sweep("edge of 25 um, drawn at 700 m", outline, UP, 3.0, expected)
}

/// The block is drawn at its own origin and placed 700 m away.
fn short_edge_placed_far_away() -> Case {
    let expected = Section::polygon(&cut_corner(700.0, 701.0)).extruded(3.0);
    Case::new(
        "edge of 25 um, placed at 700 m",
        Some(expected),
        |model, placement| {
            let profile = model.polygon(&cut_corner(0.0, 1.0));
            let body = model.extruded(profile, UP, 3.0);
            let there = model.axis([700.0, 0.0, 0.0], UP, [1.0, 0.0, 0.0]);
            let placement = model.placement(Some(placement), there);
            model.product("IFCBEAM", placement, body)
        },
    )
}

/// The block itself is 900 m long, so no choice of origin brings both ends
/// near it.
fn short_edge_on_a_long_block() -> Case {
    let outline = cut_corner(0.0, 900.0);
    let expected = Section::polygon(&outline).extruded(3.0);
    sweep("edge of 25 um, 900 m long", outline, UP, 3.0, expected)
}

/// A mast 20 m long that leans by a thousandth, 0.057 degrees: its top is
/// 19.8 mm to the side. Two sides are slanted, 0.1 m x 20 m, two upright.
fn leaning_mast() -> Case {
    let lean = 0.000_99;
    let height = 20.0 / f64::hypot(lean, 1.0);
    let outline = rectangle([0.0; 2], [0.1; 2]);
    let mut expected = Section::polygon(&outline).extruded(height);
    expected.area = 2.0 * 0.01 + 2.0 * 0.1 * height + 2.0 * 0.1 * 20.0;
    expected.bounds.1[0] += lean * height;
    for corner in &mut expected.detail.corners {
        corner[0] += lean * corner[2];
    }
    sweep("leaning mast", outline, [lean, 0.0, 1.0], 20.0, expected)
}

cases![
    oblique,
    downwards,
    along_a_long_direction,
    short_edge,
    short_edge_drawn_far_away,
    short_edge_placed_far_away,
    short_edge_on_a_long_block;
    // A direction less than 0.001 sideways counts as upright.
    wrong_on_main:
    leaning_mast,
];
