// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Copies: one shape (`IfcRepresentationMap`) drawn by several products, each
//! moved, turned, mirrored or scaled by its own operator. A copy must be as
//! exact as the same shape drawn by itself at that place and size: every
//! tolerance is that of the finished copy, not of the shape before scaling.

mod many;
mod operator;

use crate::support::{cases, Case, Closure, Detail, Expected, Face, Section, StepModel, P3};
use operator::{Operator, PLAIN, X, Y, Z};

/// An L in plan, away from the origin and unlike itself in any mirror.
/// 1.2 x 0.4 and 0.4 x 0.5 m2; 2.4 m of its contour run along x, 1.8 along y.
const OUTLINE: [[f64; 2]; 6] = [
    [0.2, 0.1],
    [1.4, 0.1],
    [1.4, 0.5],
    [0.6, 0.5],
    [0.6, 1.0],
    [0.2, 1.0],
];
const LEVELS: [f64; 2] = [0.3, 0.8];

/// The L, `size` times as large, as a shape to copy.
fn source(model: &mut StepModel, size: f64) -> u32 {
    let outline = OUTLINE.map(|p| p.map(|v| v * size));
    let [low, high] = LEVELS.map(|v| v * size);
    let body = model.prism(([0.0, 0.0, low], Z, X), &outline, high - low);
    let shape = model.shape("SweptSolid", body);
    model.map(shape)
}

/// What the L becomes when it is drawn `size` times as large and then moved
/// by all `operators`, the first one first. Sides stay flat and corners stay
/// right-angled, so each factor simply multiplies its own direction.
fn expected(size: f64, operators: &[Operator]) -> Expected {
    let [a, b, c] = [0, 1, 2].map(|k| {
        operators
            .iter()
            .fold(size, |factor, operator| factor * operator.scale[k])
    });
    let corners: Vec<P3> = LEVELS
        .iter()
        .flat_map(|&z| OUTLINE.map(|p| [p[0] * size, p[1] * size, z * size]))
        .map(|p| operators.iter().fold(p, |p, operator| operator.apply(p)))
        .collect();
    let mut bounds = (corners[0], corners[0]);
    for p in &corners {
        bounds.0 = [0, 1, 2].map(|k| bounds.0[k].min(p[k]));
        bounds.1 = [0, 1, 2].map(|k| bounds.1[k].max(p[k]));
    }
    Expected {
        volume: 0.68 * a * b * 0.5 * c,
        area: 2.0 * 0.68 * a * b + (2.4 * a + 1.8 * b) * 0.5 * c,
        bounds,
        min_triangles: 20,
        euler: 2,
        closure: Closure::Manifold,
        detail: Detail {
            corners,
            ..Detail::default()
        },
    }
}

fn copy_of(name: &str, size: f64, operator: Operator) -> Case {
    let expected = expected(size, &[operator]);
    Case::new(name, Some(expected), move |model, placement| {
        let map = source(model, size);
        draw(model, map, placement, &operator)
    })
}

/// A product that draws `map` moved by `operator`.
fn draw(model: &mut StepModel, map: u32, placement: u32, operator: &Operator) -> u32 {
    let operator = operator.write(model);
    let shape = model.mapped(map, operator);
    model.product_of("IFCMEMBER", placement, shape)
}

const MIRRORED: Operator = Operator {
    x: [-1.0, 0.0, 0.0],
    ..PLAIN
};

/// Turned about z by the angle of a 3-4-5 triangle.
const TURNED: Operator = Operator {
    x: [0.6, 0.8, 0.0],
    y: [-0.8, 0.6, 0.0],
    at: [5.0, -2.0, 0.7],
    ..PLAIN
};

/// Turned about a slanting axis; all nine numbers are thirds.
const TURNED_IN_SPACE: Operator = Operator {
    x: [2.0 / 3.0, 2.0 / 3.0, -1.0 / 3.0],
    y: [-1.0 / 3.0, 2.0 / 3.0, 2.0 / 3.0],
    z: [2.0 / 3.0, -1.0 / 3.0, 2.0 / 3.0],
    at: [1.0, 2.0, 3.0],
    ..PLAIN
};

fn scaled(operator: Operator, scale: P3) -> Operator {
    Operator { scale, ..operator }
}

fn plain() -> Case {
    copy_of("copy: plain", 1.0, PLAIN)
}

fn turned() -> Case {
    copy_of("copy: moved and turned", 1.0, TURNED)
}

fn turned_in_space() -> Case {
    copy_of("copy: turned in space", 1.0, TURNED_IN_SPACE)
}

fn mirrored() -> Case {
    copy_of("copy: mirrored", 1.0, MIRRORED)
}

fn mirrored_and_turned() -> Case {
    let operator = Operator {
        y: TURNED.y.map(|v| -v),
        ..TURNED
    };
    copy_of("copy: mirrored and turned", 1.0, operator)
}

/// Three mirrors in one: every axis is reversed.
fn mirrored_through_a_point() -> Case {
    let operator = Operator {
        x: X.map(|v| -v),
        y: Y.map(|v| -v),
        z: Z.map(|v| -v),
        ..PLAIN
    };
    copy_of("copy: mirrored through a point", 1.0, operator)
}

fn scaled_evenly() -> Case {
    copy_of("copy: 2.5 times", 1.0, scaled(TURNED, [2.5; 3]))
}

fn scaled_unevenly() -> Case {
    let operator = scaled(TURNED, [2.0, 0.5, 3.0]);
    copy_of("copy: scaled unevenly", 1.0, operator)
}

fn mirrored_and_scaled_unevenly() -> Case {
    let operator = scaled(MIRRORED, [2.0, 0.5, 3.0]);
    copy_of("copy: mirrored and scaled unevenly", 1.0, operator)
}

/// 12 mm long, like a bolt.
fn small() -> Case {
    copy_of("copy: a hundredth", 1.0, scaled(TURNED, [0.01; 3]))
}

/// 1.2 mm long, its shortest edge 0.4 mm.
fn very_small() -> Case {
    copy_of("copy: a thousandth", 1.0, scaled(TURNED, [0.001; 3]))
}

/// 120 m long.
fn very_large() -> Case {
    copy_of("copy: 100 times", 1.0, scaled(TURNED, [100.0; 3]))
}

/// Drawn 1.2 mm long and enlarged to 1.2 m. An error of one step of the
/// kernel's grid, made before the copy is scaled, would be 15 mm after it.
fn drawn_very_small() -> Case {
    copy_of(
        "copy: drawn a thousandth, enlarged",
        0.001,
        scaled(TURNED, [1000.0; 3]),
    )
}

/// Drawn 1.2 km long and reduced to 1.2 m.
fn drawn_very_large() -> Case {
    copy_of(
        "copy: drawn 1000 times, reduced",
        1000.0,
        scaled(TURNED, [0.001; 3]),
    )
}

/// A mirrored and enlarged copy of a turned copy.
fn copy_of_a_copy() -> Case {
    let outer = scaled(MIRRORED, [2.0; 3]);
    let expected = expected(1.0, &[TURNED, outer]);
    Case::new(
        "copy: of a copy",
        Some(expected),
        move |model, placement| {
            let inner = source(model, 1.0);
            let operator = TURNED.write(model);
            let shape = model.mapped(inner, operator);
            let map = model.map(shape);
            draw(model, map, placement, &outer)
        },
    )
}

/// A round column of radius 0.5 m and height 1 m, stretched to an ellipse of
/// 1.0 x 0.5 m and to 3 m height.
fn a_round_column_stretched() -> Case {
    let expected = Section::ellipse(1.0, 0.5).extruded(3.0);
    Case::new(
        "copy: round column stretched",
        Some(expected),
        |model, placement| {
            let profile = model.add("IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.5)");
            let body = model.extruded(profile, Z, 1.0);
            let shape = model.shape("SweptSolid", body);
            let map = model.map(shape);
            draw(model, map, placement, &scaled(PLAIN, [2.0, 1.0, 3.0]))
        },
    )
}

/// The common wall of 6.0 x 0.3 x 3.0 m, drawn as a copy of a box, and a
/// window of 1.0 x 1.2 m cut into the copy, from `x` on.
fn a_wall_with_a_window(name: &str, size: P3, operator: Operator, x: f64) -> Case {
    let (from, to) = (operator.apply([0.0; 3]), operator.apply(size));
    let bounds = (
        [0, 1, 2].map(|k| from[k].min(to[k])),
        [0, 1, 2].map(|k| from[k].max(to[k])),
    );
    let face = Face {
        area: 18.0 - 1.2,
        perimeter: 18.0 + 4.4,
        vertices: 8,
        holes: 1,
        pieces: 1,
    };
    let expected = face.plate(0.3, bounds);
    Case::new(name, Some(expected), move |model, placement| {
        let plan = crate::openings::rectangle([0.0; 2], [size[0], size[1]]);
        let body = model.prism(([0.0; 3], Z, X), &plan, size[2]);
        let shape = model.shape("SweptSolid", body);
        let map = model.map(shape);
        let host = draw(model, map, placement, &operator);
        let window = crate::openings::rectangle([x, 0.9], [x + 1.0, 2.1]);
        let cutter = crate::openings::across(model, &window, (-0.1, 0.4));
        model.opening(host, placement, cutter);
        host
    })
}

fn a_window_in_a_mirrored_wall() -> Case {
    let size = [6.0, 0.3, 3.0];
    a_wall_with_a_window("copy: window in a mirrored wall", size, MIRRORED, -3.0)
}

fn a_window_in_a_stretched_cube() -> Case {
    let operator = scaled(PLAIN, [6.0, 0.3, 3.0]);
    a_wall_with_a_window("copy: window in a stretched cube", [1.0; 3], operator, 2.0)
}

cases![
    plain,
    turned,
    turned_in_space,
    mirrored,
    mirrored_and_turned,
    mirrored_through_a_point,
    scaled_evenly,
    scaled_unevenly,
    mirrored_and_scaled_unevenly,
    small,
    very_small,
    very_large,
    drawn_very_small,
    drawn_very_large,
    copy_of_a_copy,
    a_round_column_stretched,
    a_window_in_a_mirrored_wall,
    a_window_in_a_stretched_cube,
];
