// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Six rectangular openings in a slab, all turned by different angles and
//! overlapping in one long group: five go through, one is a recess. A
//! search with random openings found it: main left 2.3 litres too little.

use super::{X, Z};
use crate::support::{cases, Case, Closure, Expected, P2, P3};

/// 10 x 8 m, 0.4 m thick.
const SIZE: P3 = [10.0, 8.0, 0.4];
/// The bottom of the recess.
const FLOOR: f64 = 0.05;

const THROUGH: [[P2; 4]; 5] = [
    [
        [2.245512798, 1.034511555],
        [2.585703305, 1.244916923],
        [1.954487202, 2.265488445],
        [1.614296695, 2.055083077],
    ],
    [
        [1.404875886, 2.73376801],
        [3.22371154, 3.436858945],
        [2.845124114, 4.41623199],
        [1.02628846, 3.713141055],
    ],
    [
        [1.417518982, 2.281109198],
        [2.152389299, 2.430994549],
        [2.032481018, 3.018890802],
        [1.297610701, 2.869005451],
    ],
    [
        [1.954867164, 2.147615377],
        [2.254827997, 2.152462958],
        [2.245132836, 2.752384623],
        [1.945172003, 2.747537042],
    ],
    [
        [2.793186112, 2.474466559],
        [3.55060611, 2.731983448],
        [2.906813888, 4.625533441],
        [2.14939389, 4.368016552],
    ],
];

const RECESS: [P2; 4] = [
    [1.768683888, 3.167166039],
    [2.807460799, 3.767950966],
    [1.931316112, 5.282833961],
    [0.892539201, 4.682049034],
];

/// Area, contour and corners of the one hole all openings of a level make
/// together. Calculated apart from any mesh, in exact fractions: every
/// contour is cut where two cross, and the parts inside another opening are
/// left out. The areas are confirmed by adding up strips between all corners
/// and crossings.
struct Hole {
    area: f64,
    contour: f64,
    corners: usize,
}

const BELOW: Hole = Hole {
    area: 3.895840181,
    contour: 12.871846641,
    corners: 20,
};
const ABOVE: Hole = Hole {
    area: 5.106241289,
    contour: 14.608188108,
    corners: 22,
};

fn is_inside(p: P2, outline: &[P2; 4]) -> bool {
    (0..4).all(|i| {
        let (a, b) = (outline[i], outline[(i + 1) % 4]);
        (b[0] - a[0]) * (p[1] - a[1]) > (b[1] - a[1]) * (p[0] - a[0])
    })
}

/// The corners of `openings` that lie in no other one, at the height `z`.
pub(super) fn free_corners(openings: &[[P2; 4]], z: f64) -> impl Iterator<Item = P3> + '_ {
    let free = move |p: &P2| !openings.iter().any(|other| is_inside(*p, other));
    openings
        .iter()
        .flatten()
        .copied()
        .filter(free)
        .map(move |p| [p[0], p[1], z])
}

fn turned_and_overlapping() -> Case {
    let [length, width, thickness] = SIZE;
    let plan = length * width;
    let all: Vec<[P2; 4]> = THROUGH.into_iter().chain([RECESS]).collect();
    let mut corners: Vec<P3> = free_corners(&THROUGH, 0.0).collect();
    corners.extend(free_corners(&all, thickness));
    let expected = Expected {
        volume: plan * thickness - BELOW.area * FLOOR - ABOVE.area * (thickness - FLOOR),
        // Top, and bottom with the floor of the recess; ends; both walls.
        area: 2.0 * (plan - BELOW.area)
            + 2.0 * (length + width) * thickness
            + BELOW.contour * FLOOR
            + ABOVE.contour * (thickness - FLOOR),
        bounds: ([0.0; 3], SIZE),
        // The hole goes through, so `V - E + F = 0` and `F = 2 V`. Corners: 8
        // of the slab, both holes, and at the height of the floor two of the
        // lower hole, two of the recess and two crossings.
        min_triangles: 2 * (8 + BELOW.corners + ABOVE.corners + 6),
        euler: 0,
        closure: Closure::Manifold,
        detail: Default::default(),
    };
    Case::new(
        "turned and overlapping openings",
        Some(expected.with_corners(corners)),
        |model, placement| {
            let outline = super::rectangle([0.0; 2], [SIZE[0], SIZE[1]]);
            let body = model.prism(([0.0; 3], Z, X), &outline, SIZE[2]);
            let host = model.product("IFCSLAB", placement, body);
            for opening in &THROUGH {
                let cutter = model.prism(([0.0, 0.0, -0.1], Z, X), opening, 0.6);
                model.opening(host, placement, cutter);
            }
            let cutter = model.prism(([0.0, 0.0, FLOOR], Z, X), &RECESS, 0.45);
            model.opening(host, placement, cutter);
            host
        },
    )
}

cases![
    ;
    // 30.015703 m3 instead of 30.018024.
    wrong_on_main:
    turned_and_overlapping,
];
