// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Shapes that lie just within a tolerance: a half-space that ends a few
//! millimetres above a wall, a sheet far thinner than it is long, and an
//! outline with many corners. They are exact all the same.

use crate::openings::rectangle;
use crate::support::{
    cases, compare, on_threads, real, Case, Closure, Expected, Section, Site, StepModel, NEAR, P2,
    P3,
};

const X: P3 = [1.0, 0.0, 0.0];
const Z: P3 = [0.0, 0.0, 1.0];

/// A block between two corners.
fn block(low: P3, high: P3) -> Expected {
    let [a, b, c] = [0, 1, 2].map(|k| high[k] - low[k]);
    Expected {
        volume: a * b * c,
        area: 2.0 * (a * b + b * c + c * a),
        bounds: (low, high),
        min_triangles: 12,
        euler: 2,
        closure: Closure::Manifold,
        detail: Default::default(),
    }
}

/// 5.004 m from corner to corner.
const WALL: P3 = [4.0, 0.2, 3.0];

/// The part of a cut wall that goes.
#[derive(Clone, Copy)]
enum Goes {
    Above,
    Below,
}

/// The wall less everything above or below a level plane, `over` metres over
/// the top of the wall.
fn cut(name: &str, goes: Goes, over: f64, left: Option<Expected>) -> Case {
    Case::new(name, left, move |model, placement| {
        let outline = rectangle([0.0; 2], [WALL[0], WALL[1]]);
        let body = model.prism(([0.0; 3], Z, X), &outline, WALL[2]);
        let frame = model.axis([0.0, 0.0, WALL[2] + over], Z, X);
        let plane = model.add(&format!("IFCPLANE(#{frame})"));
        // With the flag set, the half-space is on the side the plane's normal
        // points away from.
        let flag = match goes {
            Goes::Above => ".F.",
            Goes::Below => ".T.",
        };
        let half = model.add(&format!("IFCHALFSPACESOLID(#{plane},{flag})"));
        let rest = model.add(&format!(
            "IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#{body},#{half})"
        ));
        let shape = model.shape("Clipping", rest);
        model.product_of("IFCWALL", placement, shape)
    })
}

fn everything_goes_10_mm_over() -> Case {
    cut("half-space 10 mm over the wall", Goes::Below, 0.010, None)
}

fn everything_goes_4_mm_over() -> Case {
    cut("half-space 4 mm over the wall", Goes::Below, 0.004, None)
}

fn everything_goes_up_to_the_top() -> Case {
    cut("half-space up to the wall's top", Goes::Below, 0.0, None)
}

fn a_strip_of_4_mm_stays() -> Case {
    let [length, width, height] = WALL;
    let left = block([0.0, 0.0, height - 0.004], [length, width, height]);
    cut("all but 4 mm go", Goes::Below, -0.004, Some(left))
}

fn a_strip_of_4_mm_goes() -> Case {
    let [length, width, height] = WALL;
    let left = block([0.0; 3], [length, width, height - 0.004]);
    cut("only 4 mm go", Goes::Above, -0.004, Some(left))
}

fn nothing_goes_from_4_mm_over() -> Case {
    let left = block([0.0; 3], WALL);
    cut("half-space from 4 mm over", Goes::Above, 0.004, Some(left))
}

/// A column whose outline has 48 corners on a circle of 0.25 m, 3 m high: 48
/// triangles of 0.25^2 sin(7.5) / 2 make 0.195789 m2, and 0.587368 m3. Drawn
/// as straight lines, so no corner may go, round as it looks.
fn a_column_of_48_corners() -> Case {
    let outline: Vec<P2> = (0..48)
        .map(|i| (f64::from(i) * 7.5).to_radians().sin_cos())
        .map(|(sin, cos)| [0.25 * cos, 0.25 * sin])
        .collect();
    let expected = Section::polygon(&outline).extruded(3.0);
    Case::new(
        "column of 48 corners",
        Some(expected),
        move |model, placement| {
            let body = model.prism(([0.0; 3], Z, X), &outline, 3.0);
            model.product("IFCCOLUMN", placement, body)
        },
    )
}

cases![
    everything_goes_10_mm_over,
    a_strip_of_4_mm_stays,
    a_strip_of_4_mm_goes,
    nothing_goes_from_4_mm_over;
    // An empty result is thrown away, and the whole wall kept, if the plane
    // is within a thousandth of the wall's diagonal from one of its corners.
    wrong_on_main:
    everything_goes_4_mm_over,
    everything_goes_up_to_the_top,
    // Outlines of 24 corners or more lose those within 1 % of the diagonal.
    a_column_of_48_corners,
];

/// A foil 5 m long and 3 m high, 0.4 mm thick: 0.006 m3, and all but 64 cm2 of
/// its surface are the two large sides.
fn foil(prefix: &str, metres: f64) {
    let size = [5.0, 0.0004, 3.0];
    let unit = format!("IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.)");
    let mut model = StepModel::with_units(|model| vec![model.add(&unit)]);
    let [length, thickness, height] = size.map(|v| v / metres);
    let frame = model.axis(NEAR.at, NEAR.z, NEAR.x);
    let placement = model.placement(None, frame);
    let outline = rectangle([0.0; 2], [length, thickness]);
    let body = model.prism(([0.0; 3], Z, X), &outline, height);
    let id = model.product("IFCCOVERING", placement, body);
    let result = on_threads(1, model.finish().as_bytes());
    let site = Site {
        at: NEAR.at.map(|v| v * metres),
        ..NEAR
    };
    let run = format!("foil in units of {} m", real(metres));
    let wrong = compare(&run, Some(&block([0.0; 3], size)), &result, id, &site);
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}

#[test]
fn a_foil_in_metres() {
    foil("$", 1.0);
}

mod foil_wrong_on_main {
    /// Top and bottom are left out where a profile is 10,000 times as long as
    /// it is wide, unless it is under a thousandth of the file's unit.
    #[test]
    fn a_foil_in_millimetres() {
        super::foil(".MILLI.", 0.001);
    }
}
