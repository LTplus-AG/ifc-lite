// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings that do not leave a plate: niches, stepped openings, crossing
//! tunnels and a vertical shaft through a sloped slab.

use super::{across, rectangle, X, Y, Z};
use crate::support::{Case, Closure, Expected, StepModel};

/// The common wall, 6.0 x 0.3 x 3.0 m: 5.4 m3 and
/// 2 (18 + 0.9 + 1.8) = 41.4 m2.
const WALL: [f64; 3] = [6.0, 0.3, 3.0];
/// 1.2 m2 with a contour of 4.4 m.
const WINDOW: [[f64; 2]; 2] = [[2.0, 0.9], [3.0, 2.1]];
/// 2.24 m2 with a contour of 6.0 m, all around the window.
const REBATE: [[f64; 2]; 2] = [[1.8, 0.7], [3.2, 2.3]];

/// A rectangle in the wall's face, and from which y to which it is cut.
type Cut = ([[f64; 2]; 2], (f64, f64));

/// The corners of a niche's back, `y` behind the wall's front.
fn back(y: f64) -> Vec<[f64; 3]> {
    let [[x0, z0], [x1, z1]] = WINDOW;
    vec![[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]]
}

fn manifold(volume: f64, area: f64, size: [f64; 3], min_triangles: usize, euler: i64) -> Expected {
    let bounds = ([0.0; 3], size);
    Expected {
        volume,
        area,
        bounds,
        min_triangles,
        euler,
        closure: Closure::Manifold,
        detail: Default::default(),
    }
}

/// A box of `size` with one corner at the origin.
fn block(model: &mut StepModel, class: &str, placement: u32, size: [f64; 3]) -> u32 {
    let body = model.prism(
        ([0.0; 3], Z, X),
        &rectangle([0.0; 2], [size[0], size[1]]),
        size[2],
    );
    model.product(class, placement, body)
}

/// The common wall, cut by rectangles that each reach from one y to another.
fn cut_wall(name: &str, cuts: &'static [Cut], expected: Expected) -> Case {
    Case::new(name, Some(expected), move |model, placement| {
        let host = block(model, "IFCWALL", placement, WALL);
        for &([a, b], y) in cuts {
            let cutter = across(model, &rectangle(a, b), y);
            model.opening(host, placement, cutter);
        }
        host
    })
}

fn blind() -> Case {
    // A niche 0.2 deep takes 0.24 m3. Its back replaces the wall's face, its
    // sides add 4.4 x 0.2 = 0.88 m2. Triangles: front 8, back 2, the four
    // ends 8, the niche's sides 8 and back 2.
    let expected = manifold(5.16, 42.28, WALL, 28, 2).with_corners(back(0.2));
    cut_wall("blind opening", &[(WINDOW, (-0.1, 0.2))], expected)
}

fn blind_from_both_sides() -> Case {
    // Two niches 0.13 deep leave a skin of 0.04: 2 x 0.156 m3 go, and
    // 2 x 4.4 x 0.13 = 1.144 m2 of sides come. Triangles: both faces 16, the
    // ends 8, each niche 10.
    let floors = [back(0.13), back(0.17)].concat();
    let expected = manifold(5.088, 42.544, WALL, 44, 2).with_corners(floors);
    cut_wall(
        "a niche on either side",
        &[(WINDOW, (-0.1, 0.13)), (WINDOW, (0.17, 0.4))],
        expected,
    )
}

fn stepped() -> Case {
    // A rebate of 1.4 x 1.6 m, 0.1 deep, around a window going through:
    // 0.224 + 1.2 x 0.2 = 0.464 m3. Surfaces: front 18 - 2.24, back 18 - 1.2,
    // ends 5.4, rebate's bottom 2.24 - 1.2 and sides 6.0 x 0.1, reveal
    // 4.4 x 0.2: 40.48 m2. Six times 8 triangles.
    let expected = manifold(4.936, 40.48, WALL, 48, 0);
    cut_wall(
        "window with a rebate",
        &[(REBATE, (-0.1, 0.1)), (WINDOW, (-0.1, 0.4))],
        expected,
    )
}

fn crossing_tunnels() -> Case {
    // Two tunnels of 0.5 x 0.5 m through a 2 m cube share a cube of 0.5:
    // 0.5 + 0.5 - 0.125 = 0.875 m3. Surfaces: the cube's 24 less four mouths
    // of 0.25; floor and ceiling, a cross of 1.75 each; eight side walls of
    // 0.75 x 0.5: 23 + 3.5 + 3 = 29.5 m2. Triangles: 4 x 8 for the pierced
    // sides, 4 for the others, 2 x 10 for the crosses, 16 for the side walls.
    // Four mouths on one cavity are three through holes: 2 - 2 x 3 = -4.
    let expected = manifold(7.125, 29.5, [2.0; 3], 72, -4);
    Case::new(
        "two crossing tunnels",
        Some(expected),
        |model, placement| {
            let host = block(model, "IFCBUILDINGELEMENTPROXY", placement, [2.0; 3]);
            let mouth = rectangle([0.75, 0.75], [1.25, 1.25]);
            let along_y = across(model, &mouth, (-0.1, 2.1));
            model.opening(host, placement, along_y);
            // With Z along +x and X along +y this frame's Y is up.
            let along_x = model.prism(([-0.1, 0.0, 0.0], X, Y), &mouth, 2.2);
            model.opening(host, placement, along_x);
            host
        },
    )
}

fn shaft_through_a_slope() -> Case {
    // A 6.0 x 4.0 x 0.3 m slab on a slope of 3 in 4 and a vertical shaft of
    // 1.0 x 0.8 m in plan. The cosine of the slope is 0.8: the shaft is
    // 0.3 / 0.8 long inside the slab, takes 0.8 x 0.3 / 0.8 = 0.3 m3 of its
    // 7.2, and its mouths are 1.0 x 0.8 / 0.8 = 1 m2. Surfaces: 2 (24 - 1),
    // the ends 20 x 0.3, two shaft walls of 1.0 x 0.3 along the slope, two of
    // 1.0 x 0.375 across it: 46 + 6 + 0.6 + 0.75 = 53.35 m2.
    let expected = manifold(6.9, 53.35, [6.0, 4.0, 0.3], 32, 0);
    let case = Case::new(
        "vertical shaft through a sloped slab",
        Some(expected),
        |model, placement| {
            let host = block(model, "IFCSLAB", placement, [6.0, 4.0, 0.3]);
            // Up in the world, seen from the tilted slab.
            let up = [0.0, 0.6, 0.8];
            // 0.6 m down the shaft from the middle of the slab, (3, 2, 0.15).
            let start = [3.0, 2.0 - 0.6 * up[1], 0.15 - 0.6 * up[2]];
            let shaft = model.prism((start, up, X), &rectangle([-0.5, -0.4], [0.5, 0.4]), 1.2);
            model.opening(host, placement, shaft);
            host
        },
    );
    case.tilted()
}

crate::support::cases!(
    stepped,
    crossing_tunnels,
    shaft_through_a_slope;
    // The fast cut of box openings lengthens each by 0.1 mm at both ends, so
    // the back of a niche lies 0.1 mm too deep.
    wrong_on_main:
    blind,
    blind_from_both_sides,
);
