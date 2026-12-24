// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Walls cut straight through. What is left is a plate, so its front face,
//! worked out by hand beside each case, gives every expected value
//! ([`Face::plate`]).

use super::{across, rectangle, wall, X, Z};
use crate::support::{Case, Closure, Expected, Face};

/// The common wall: 6 m long, 3 m high, 0.3 m thick. Its face has 18 m2 and
/// a contour of 18 m.
const L: f64 = 6.0;
const H: f64 = 3.0;
const T: f64 = 0.3;
const FULL: ([f64; 3], [f64; 3]) = ([0.0; 3], [L, T, H]);
/// Openings reach past both faces of the wall, as most exporters draw them.
const PAST: (f64, f64) = (-0.1, T + 0.1);

/// A rectangle in the wall's face: x from, z from, x to, z to.
type Rect = [f64; 4];
/// 1.0 m x 1.2 m: 1.2 m2, contour 4.4 m.
const WINDOW: Rect = [2.0, 0.9, 3.0, 2.1];

/// Rectangular openings in the common wall.
fn cut_wall(name: &str, openings: &[Rect], y: (f64, f64), expected: Option<Expected>) -> Case {
    let openings = openings.to_vec();
    Case::new(name, expected, move |model, placement| {
        // Drawn the usual way, as a footprint going up.
        let body = model.prism(([0.0; 3], Z, X), &rectangle([0.0; 2], [L, T]), H);
        let host = model.product("IFCWALL", placement, body);
        for &[x0, z0, x1, z1] in &openings {
            let cutter = across(model, &rectangle([x0, z0], [x1, z1]), y);
            model.opening(host, placement, cutter);
        }
        host
    })
}

fn through(name: &str, openings: &[Rect], face: Face) -> Case {
    cut_wall(name, openings, PAST, Some(face.plate(T, FULL)))
}

/// The common wall with one window: 18 - 1.2 m2, contours 18 + 4.4 m.
const ONE_WINDOW: Face = Face {
    area: 16.8,
    perimeter: 22.4,
    vertices: 8,
    holes: 1,
    pieces: 1,
};

pub fn one() -> Case {
    through("one through opening", &[WINDOW], ONE_WINDOW)
}

pub fn whole() -> Case {
    let face = Face {
        area: 18.0,
        perimeter: 18.0,
        vertices: 4,
        holes: 0,
        pieces: 1,
    };
    through("no opening", &[], face)
}

fn one_ending_on_both_faces() -> Case {
    cut_wall(
        "opening as deep as the wall",
        &[WINDOW],
        (0.0, T),
        Some(ONE_WINDOW.plate(T, FULL)),
    )
}

fn same_opening_twice() -> Case {
    through("the same opening twice", &[WINDOW, WINDOW], ONE_WINDOW)
}

fn one_inside_the_other() -> Case {
    through(
        "opening inside an opening",
        &[WINDOW, [2.2, 1.0, 2.6, 1.5]],
        ONE_WINDOW,
    )
}

fn overlapping() -> Case {
    // Windows of 1.2 and 1.0 m2 share 0.5 x 0.6 = 0.3, so 1.9 m2 go. Their
    // outline has 8 corners and the contour of its bounding box,
    // 2 (1.5 + 1.6) = 6.2 m.
    let face = Face {
        area: 16.1,
        perimeter: 24.2,
        vertices: 12,
        holes: 1,
        pieces: 1,
    };
    through(
        "two overlapping openings",
        &[WINDOW, [2.5, 1.5, 3.5, 2.5]],
        face,
    )
}

fn touching_along_an_edge() -> Case {
    // Together one opening of 2.0 x 1.2 m: 2.4 m2, contour 6.4 m.
    let face = Face {
        area: 15.6,
        perimeter: 24.4,
        vertices: 8,
        holes: 1,
        pieces: 1,
    };
    through(
        "two openings side by side",
        &[WINDOW, [3.0, 0.9, 4.0, 2.1]],
        face,
    )
}

fn touching_at_a_corner() -> Case {
    // 1.0 x 1.0 and 1.0 x 0.6 m: 1.6 m2, contours 4.0 + 3.2 m. They meet at
    // the point (3, 1.9), so the face has one hole of 8 corners, that point
    // counted twice, and the solid an edge with four faces.
    let face = Face {
        area: 16.4,
        perimeter: 25.2,
        vertices: 12,
        holes: 1,
        pieces: 1,
    };
    let expected = Expected {
        closure: Closure::PinchedEdge,
        detail: Default::default(),
        ..face.plate(T, FULL)
    };
    let openings = [[2.0, 0.9, 3.0, 1.9], [3.0, 1.9, 4.0, 2.5]];
    cut_wall(
        "two openings meeting at a corner",
        &openings,
        PAST,
        Some(expected),
    )
}

fn crossing() -> Case {
    // Slots of 4.0 x 0.2 and 0.2 x 2.0 m share 0.2 x 0.2: 0.8 + 0.4 - 0.04 =
    // 1.16 m2. The cross has 12 corners and a contour of 2 (4 + 2) = 12 m.
    let face = Face {
        area: 16.84,
        perimeter: 30.0,
        vertices: 16,
        holes: 1,
        pieces: 1,
    };
    through(
        "two crossing slots",
        &[[1.0, 1.4, 5.0, 1.6], [2.9, 0.5, 3.1, 2.5]],
        face,
    )
}

/// 1.0 x 2.1 m gone at one edge: 2.1 m2. The contour gains both long sides.
const DOOR: Face = Face {
    area: 15.9,
    perimeter: 22.2,
    vertices: 8,
    holes: 0,
    pieces: 1,
};

fn flush_with_the_bottom() -> Case {
    through("door flush with the floor", &[[2.0, 0.0, 3.0, 2.1]], DOOR)
}

fn past_the_bottom() -> Case {
    through(
        "door reaching below the floor",
        &[[2.0, -0.5, 3.0, 2.1]],
        DOOR,
    )
}

fn flush_with_the_top() -> Case {
    through("opening flush with the top", &[[2.0, 0.9, 3.0, H]], DOOR)
}

fn flush_with_the_end() -> Case {
    // 1.2 m2 at the wall's end; the contour gains two sides of 1.0 m.
    let face = Face {
        area: 16.8,
        perimeter: 20.0,
        vertices: 8,
        holes: 0,
        pieces: 1,
    };
    through(
        "opening flush with the wall's end",
        &[[5.0, 0.9, L, 2.1]],
        face,
    )
}

fn flush_with_a_corner() -> Case {
    // An L is left, with the contour of its bounding box.
    let face = Face {
        area: 15.9,
        perimeter: 18.0,
        vertices: 6,
        holes: 0,
        pieces: 1,
    };
    through("opening flush with a corner", &[[0.0, 0.0, 1.0, 2.1]], face)
}

fn taller_than_the_wall() -> Case {
    // Two walls are left, 2.0 x 3.0 and 3.0 x 3.0 m.
    let face = Face {
        area: 15.0,
        perimeter: 22.0,
        vertices: 8,
        holes: 0,
        pieces: 2,
    };
    through(
        "opening taller than the wall",
        &[[2.0, -1.0, 3.0, 4.0]],
        face,
    )
}

fn longer_than_the_wall() -> Case {
    // 6.0 x 2.0 m are left below it.
    let face = Face {
        area: 12.0,
        perimeter: 16.0,
        vertices: 4,
        holes: 0,
        pieces: 1,
    };
    let expected = face.plate(T, ([0.0; 3], [L, T, 2.0]));
    cut_wall(
        "opening longer than the wall",
        &[[-1.0, 2.0, 7.0, 4.0]],
        PAST,
        Some(expected),
    )
}

fn larger_than_the_wall() -> Case {
    cut_wall(
        "opening larger than the wall",
        &[[-1.0, -1.0, 7.0, 4.0]],
        (-1.0, 1.0),
        None,
    )
}

/// A gable wall, 2 m high at the eaves and 4 m at the ridge: 6 x 2 + 6 x 2 / 2
/// = 18 m2. Its two slopes are the root of 9 + 4 long.
fn gable(name: &str, opening: Rect, face: Face) -> Case {
    let [x0, z0, x1, z1] = opening;
    Case::new(
        name,
        Some(face.plate(T, ([0.0; 3], [L, T, 4.0]))),
        move |model, placement| {
            let outline = [[0.0, 0.0], [L, 0.0], [L, 2.0], [3.0, 4.0], [0.0, 2.0]];
            let host = wall(model, placement, &outline, T);
            let cutter = across(model, &rectangle([x0, z0], [x1, z1]), PAST);
            model.opening(host, placement, cutter);
            host
        },
    )
}

fn inside_a_gable() -> Case {
    let contour = 10.0 + 2.0 * 13f64.sqrt();
    let face = Face {
        area: 16.8,
        perimeter: contour + 4.4,
        vertices: 9,
        holes: 1,
        pieces: 1,
    };
    gable("window in a gable wall", [2.5, 2.0, 3.5, 3.2], face)
}

fn across_a_gable_slope() -> Case {
    // The slope is at 2 + 2x/3. From x = 1 to 2 and above z = 2 the opening
    // takes the integral of 2x/3, which is 1 m2. The contour loses a third
    // of a slope and gains the sides 2/3 and 4/3 and the bottom 1.
    let root = 13f64.sqrt();
    let contour = 10.0 + 2.0 * root - root / 3.0 + 3.0;
    let face = Face {
        area: 17.0,
        perimeter: contour,
        vertices: 9,
        holes: 0,
        pieces: 1,
    };
    gable("opening across a gable's slope", [1.0, 2.0, 2.0, 4.5], face)
}

/// A 4 m high wall clipped by a half space along z = 2 + x/4: a trapezoid of
/// 6 (2 + 3.5) / 2 = 16.5 m2, its slope the root of 36 + 2.25 long.
fn clipped(name: &str, opening: Rect, face: Face) -> Case {
    let [x0, z0, x1, z1] = opening;
    Case::new(
        name,
        Some(face.plate(T, ([0.0; 3], [L, T, 3.5]))),
        move |model, placement| {
            let body = model.prism(([0.0; 3], Z, X), &rectangle([0.0; 2], [L, T]), 4.0);
            // The plane's normal points up and out, and .F. puts the half
            // space's material on that side.
            let frame = model.axis([0.0, 0.0, 2.0], [-1.0, 0.0, 4.0], [4.0, 0.0, 1.0]);
            let plane = model.add(&format!("IFCPLANE(#{frame})"));
            let above = model.add(&format!("IFCHALFSPACESOLID(#{plane},.F.)"));
            let clipped = model.add(&format!(
                "IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#{body},#{above})"
            ));
            let host = model.product("IFCWALL", placement, clipped);
            let cutter = across(model, &rectangle([x0, z0], [x1, z1]), PAST);
            model.opening(host, placement, cutter);
            host
        },
    )
}

fn inside_a_clipped_wall() -> Case {
    let contour = 11.5 + 38.25f64.sqrt() + 4.4;
    let face = Face {
        area: 15.3,
        perimeter: contour,
        vertices: 8,
        holes: 1,
        pieces: 1,
    };
    clipped("window in a clipped wall", [1.0, 0.9, 2.0, 2.1], face)
}

fn across_the_clip() -> Case {
    // From x = 4 to 5 and above z = 2: the integral of x/4 is 9/8 m2. The
    // contour loses the root of 17 over 4 and gains 1 + 5/4 + 1.
    let contour = 11.5 + 38.25f64.sqrt() - 17f64.sqrt() / 4.0 + 3.25;
    let face = Face {
        area: 15.375,
        perimeter: contour,
        vertices: 8,
        holes: 0,
        pieces: 1,
    };
    clipped("opening across the clip", [4.0, 2.0, 5.0, 4.5], face)
}

/// Checks the formula itself on a plain box: 12 triangles, Euler number 2.
#[test]
fn a_plate_without_openings_is_a_box() {
    let face = Face {
        area: 18.0,
        perimeter: 18.0,
        vertices: 4,
        holes: 0,
        pieces: 1,
    };
    let plate = face.plate(T, FULL);
    assert_eq!((plate.min_triangles, plate.euler), (12, 2));
    assert!((plate.volume - L * T * H).abs() < 1e-12);
    assert!((plate.area - 2.0 * (L * H + T * H + L * T)).abs() < 1e-12);
}

crate::support::cases!(
    whole,
    one,
    one_ending_on_both_faces,
    same_opening_twice,
    one_inside_the_other,
    overlapping,
    touching_along_an_edge,
    touching_at_a_corner,
    crossing,
    flush_with_the_bottom,
    past_the_bottom,
    flush_with_the_top,
    flush_with_the_end,
    flush_with_a_corner,
    taller_than_the_wall,
    longer_than_the_wall,
    larger_than_the_wall,
    inside_a_gable,
    across_a_gable_slope,
    inside_a_clipped_wall,
    across_the_clip,
);
