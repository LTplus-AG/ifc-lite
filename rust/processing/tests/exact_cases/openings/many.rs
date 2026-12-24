// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! 1, 10, 100 and 1,000 openings in one wall, square and triangular ones. The
//! Euler number counts the holes as a whole number, so one that is missing
//! can not hide in a tolerance.

use super::{across, rectangle, X, Z};
use crate::support::{Case, Face};

const T: f64 = 0.3;
/// Every opening has a square of this size to itself.
const PITCH: f64 = 0.5;
/// Its lower left corner in that square.
const OFFSET: f64 = 0.1;
/// The side of a square opening, and the legs of a triangular one.
const SIDE: f64 = 0.3;

#[derive(Clone, Copy)]
pub enum Shape {
    Square,
    /// Right-angled: no axis-aligned box describes it.
    Triangle,
}

impl Shape {
    fn outline(self, [x, z]: [f64; 2]) -> Vec<[f64; 2]> {
        let mut outline = rectangle([x, z], [x + SIDE, z + SIDE]);
        if let Shape::Triangle = self {
            outline.remove(2);
        }
        outline
    }

    /// Area, contour and corners.
    fn measures(self) -> (f64, f64, usize) {
        match self {
            Shape::Square => (SIDE * SIDE, 4.0 * SIDE, 4),
            Shape::Triangle => (SIDE * SIDE / 2.0, (2.0 + 2f64.sqrt()) * SIDE, 3),
        }
    }
}

/// `columns` x `rows` openings in a wall that is just large enough.
pub fn grid(shape: Shape, columns: usize, rows: usize) -> Case {
    let count = columns * rows;
    let (length, height) = (PITCH * columns as f64, PITCH * rows as f64);
    let (area, contour, corners) = shape.measures();
    let face = Face {
        area: length * height - count as f64 * area,
        perimeter: 2.0 * (length + height) + count as f64 * contour,
        vertices: 4 + count * corners,
        holes: count,
        pieces: 1,
    };
    let kind = match shape {
        Shape::Square => "square",
        Shape::Triangle => "triangular",
    };
    let expected = face.plate(T, ([0.0; 3], [length, T, height]));
    Case::new(
        format!("{count} {kind} openings"),
        Some(expected),
        move |model, placement| {
            let body = model.prism(([0.0; 3], Z, X), &rectangle([0.0; 2], [length, T]), height);
            let host = model.product("IFCWALL", placement, body);
            for i in 0..count {
                let corner = [i % columns, i / columns].map(|k| k as f64 * PITCH + OFFSET);
                let cutter = across(model, &shape.outline(corner), (-0.1, T + 0.1));
                model.opening(host, placement, cutter);
            }
            host
        },
    )
}

fn square_1() -> Case {
    grid(Shape::Square, 1, 1)
}

fn square_10() -> Case {
    grid(Shape::Square, 5, 2)
}

fn square_100() -> Case {
    grid(Shape::Square, 20, 5)
}

fn square_1000() -> Case {
    grid(Shape::Square, 100, 10)
}

fn triangular_1() -> Case {
    grid(Shape::Triangle, 1, 1)
}

fn triangular_10() -> Case {
    grid(Shape::Triangle, 5, 2)
}

fn triangular_100() -> Case {
    grid(Shape::Triangle, 20, 5)
}

fn triangular_1000() -> Case {
    grid(Shape::Triangle, 100, 10)
}

crate::support::cases!(
    square_1,
    square_10,
    square_100,
    triangular_1,
    triangular_10;
    // Open edges, and five times as many triangles as needed (1,612).
    wrong_on_main:
    triangular_100;
    // More than 150 s, where 100 openings take less than one.
    too_slow_on_main:
    square_1000,
    triangular_1000,
);
