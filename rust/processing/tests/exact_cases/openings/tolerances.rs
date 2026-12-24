// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings that a fixed tolerance changes: too small to be cut, almost a
//! rectangle, almost at the end of the wall, next to another one, or moved to
//! a grid. What is drawn is what must be cut, however small the difference.

use super::nearly_straight::turned;
use super::{across, rectangle, X, Z};
use crate::support::{cases, Case, Closure, Expected, Face, P2, P3};

/// A plate with openings that go through, all drawn in its plane.
struct Plate {
    /// The two sides of its face.
    size: P2,
    thickness: f64,
    /// Lying, its face is in x and y; standing, in x and z.
    lying: bool,
    openings: Vec<Vec<P2>>,
    /// How far the openings are drawn past both faces.
    past: f64,
}

fn area(outline: &[P2]) -> f64 {
    let next = outline.iter().cycle().skip(1);
    let twice: f64 = outline
        .iter()
        .zip(next)
        .map(|(a, b)| a[0] * b[1] - b[0] * a[1])
        .sum();
    twice / 2.0
}

fn contour(outline: &[P2]) -> f64 {
    let next = outline.iter().cycle().skip(1);
    let sides = outline.iter().zip(next);
    sides.map(|(a, b)| (b[0] - a[0]).hypot(b[1] - a[1])).sum()
}

impl Plate {
    /// The openings may not touch each other or the edge.
    fn expected(&self) -> Expected {
        let [length, width] = self.size;
        let taken: f64 = self.openings.iter().map(|o| area(o)).sum();
        let contours: f64 = self.openings.iter().map(|o| contour(o)).sum();
        let corners: usize = self.openings.iter().map(Vec::len).sum();
        let face = Face {
            area: length * width - taken,
            perimeter: 2.0 * (length + width) + contours,
            vertices: 4 + corners,
            holes: self.openings.len(),
            pieces: 1,
        };
        let place = |[u, v]: P2, depth: f64| {
            if self.lying {
                [u, v, depth]
            } else {
                [u, depth, v]
            }
        };
        let corners: Vec<P3> = [0.0, self.thickness]
            .into_iter()
            .flat_map(|depth| self.openings.iter().flatten().map(move |&p| (p, depth)))
            .map(|(p, depth)| place(p, depth))
            .collect();
        face.plate(self.thickness, ([0.0; 3], place(self.size, self.thickness)))
            .with_corners(corners)
    }

    fn case(self, name: &str, expected: Expected) -> Case {
        let class = if self.lying { "IFCSLAB" } else { "IFCWALL" };
        Case::new(name, Some(expected), move |model, placement| {
            let mut drawn = |outline: &[P2], from: f64, to: f64| {
                if self.lying {
                    model.prism(([0.0, 0.0, from], Z, X), outline, to - from)
                } else {
                    across(model, outline, (from, to))
                }
            };
            let body = drawn(&rectangle([0.0; 2], self.size), 0.0, self.thickness);
            let cutters: Vec<u32> = self
                .openings
                .iter()
                .map(|outline| drawn(outline, -self.past, self.thickness + self.past))
                .collect();
            let host = model.product(class, placement, body);
            for cutter in cutters {
                model.opening(host, placement, cutter);
            }
            host
        })
    }

    fn within_tolerance(self, name: &str) -> Case {
        let expected = self.expected();
        self.case(name, expected)
    }

    /// The faces may be moved by nothing but rounding to `f32`.
    fn rounded_only(self, name: &str) -> Case {
        let expected = self.expected().rounded_only();
        self.case(name, expected)
    }
}

/// A plate of 100 x 100 x 10 mm with four square holes of 20 x 20 mm: 84 of
/// 100 cm3 stay. Each hole is 4 cm3, and with 5 mm more at both ends the box
/// around a turned one is 16 cm3.
fn small_holes(angle: f64) -> Plate {
    let at = [0.025, 0.075];
    let centers = at.into_iter().flat_map(|x| at.map(|y| [x, y]));
    Plate {
        size: [0.1; 2],
        thickness: 0.01,
        lying: true,
        openings: centers
            .map(|center| turned(center, [0.02; 2], angle).to_vec())
            .collect(),
        past: 0.005,
    }
}

fn small_straight_holes() -> Case {
    small_holes(0.0).within_tolerance("four holes of 20 mm")
}

fn small_turned_holes() -> Case {
    small_holes(std::f64::consts::FRAC_PI_4).within_tolerance("four holes of 20 mm, turned")
}

/// A wall of 4.0 x 0.2 x 3.0 m, 2.4 m3, with one opening.
fn wall_with(opening: &[P2]) -> Plate {
    Plate {
        size: [4.0, 3.0],
        thickness: 0.2,
        lying: false,
        openings: vec![opening.to_vec()],
        past: 0.1,
    }
}

/// 1 x 1 m less a corner of 0.2 x 0.2 / 2 = 0.02 m2: 2.4 - 0.196 = 2.204 m3.
fn a_corner_cut_off() -> Case {
    let opening = [[1.5, 1.0], [2.5, 1.0], [2.5, 1.8], [2.3, 2.0], [1.5, 2.0]];
    wall_with(&opening).within_tolerance("opening with a corner cut off")
}

/// 1 x 1 m with a sill that rises by 9 mm: 0.9955 m2 go, 2.2009 m3 stay.
fn a_sloping_sill() -> Case {
    let opening = [[1.5, 1.0], [2.5, 1.009], [2.5, 2.0], [1.5, 2.0]];
    wall_with(&opening).within_tolerance("opening with a sloping sill")
}

/// Where an opening ends that leaves 0.15 mm of the wall beside it.
const NEAR_THE_END: f64 = 4.0 - 0.000_15;

/// 0.99985 x 1 m go: 2.4 - 0.19997 = 2.20003 m3.
fn a_rectangle_near_the_end() -> Case {
    let opening = rectangle([3.0, 1.0], [NEAR_THE_END, 2.0]);
    wall_with(&opening).rounded_only("rectangle 0.15 mm from the end")
}

/// The same less a corner of 0.5 x 0.5 / 2 m2, too much to pass for a
/// rectangle: 2.4 - 0.2 (0.99985 - 0.125) = 2.22503 m3.
fn five_corners_near_the_end() -> Case {
    let opening = [
        [3.0, 1.0],
        [NEAR_THE_END, 1.0],
        [NEAR_THE_END, 2.0],
        [3.5, 2.0],
        [3.0, 1.5],
    ];
    wall_with(&opening).rounded_only("five corners 0.15 mm from the end")
}

/// A sheet of 1 x 2 m, 1 mm thick, with an opening of 0.5 x 0.5 m: 1.75
/// litres. A step of 1/65536 m is 1.5 % of its thickness.
fn a_thin_sheet() -> Case {
    let sheet = Plate {
        size: [1.0, 2.0],
        thickness: 0.001,
        lying: true,
        openings: vec![rectangle([0.25, 0.75], [0.75, 1.25])],
        past: 0.1,
    };
    sheet.rounded_only("sheet of 1 mm")
}

/// A slab 0.4 m thick with `side * side` openings of 0.8 x 0.6 m, one every 2 m.
/// Of its (2 side + 1)^2 m2, 0.48 are taken by each.
fn slab(side: usize) -> Plate {
    let at = |i: usize| 2.0 * i as f64 + 1.5;
    let openings = (0..side * side)
        .map(|i| [at(i % side), at(i / side)])
        .map(|[x, y]| rectangle([x - 0.4, y - 0.3], [x + 0.4, y + 0.3]))
        .collect();
    Plate {
        size: [2.0 * side as f64 + 1.0; 2],
        thickness: 0.4,
        lying: true,
        openings,
        past: 0.1,
    }
}

/// 8.52 m2 x 0.4 m = 3.408 m3.
fn a_slab_with_1_opening() -> Case {
    slab(1).rounded_only("slab of 0.4 m, 1 opening")
}

/// (289 - 30.72) m2 x 0.4 m = 103.312 m3.
fn a_slab_with_64_openings() -> Case {
    slab(8).rounded_only("slab of 0.4 m, 64 openings")
}

/// A wall of 4.0 x 0.15 x 3.0 m, 1.8 m3, cut by boxes from below it up to
/// 2.1 m, each given by its x and its y.
fn doors(name: &str, boxes: &'static [(P2, P2)], expected: Expected) -> Case {
    Case::new(name, Some(expected), move |model, placement| {
        let body = across(model, &rectangle([0.0; 2], [4.0, 3.0]), (0.0, 0.15));
        let host = model.product("IFCWALL", placement, body);
        for &([x0, x1], [y0, y1]) in boxes {
            let cutter = across(model, &rectangle([x0, -0.1], [x1, 2.1]), (y0, y1));
            model.opening(host, placement, cutter);
        }
        host
    })
}

/// What is left if a sliding door's pocket, 50 mm thick in the middle of the
/// wall, is seen from x = 1.5 to 2.5.
fn with_a_pocket(volume: f64, area: f64, min_triangles: usize) -> Expected {
    let back = [0.05, 0.1]
        .into_iter()
        .flat_map(|y| [0.0, 2.1].map(|z| [2.5, y, z]))
        .collect();
    let expected = Expected {
        volume,
        area,
        bounds: ([0.0; 3], [4.0, 0.15, 3.0]),
        min_triangles,
        euler: 2,
        closure: Closure::Manifold,
        detail: Default::default(),
    };
    expected.with_corners(back)
}

/// The pocket alone, 0.105 m3. Surfaces: faces 2 x 12, bottom 0.55, top 0.6,
/// ends 0.9, and in the pocket 2 x 2.1, 2 x 0.105 and 0.05: 30.51 m2. 16
/// corners.
fn a_pocket() -> Case {
    let expected = with_a_pocket(1.695, 30.51, 28);
    doors("door pocket", &[([1.5, 2.5], [0.05, 0.1])], expected)
}

/// With the door of 1.0 x 2.1 m, 0.315 m3, that the pocket reaches 0.1 m into.
/// Surfaces: faces 2 x 9.9, bottom 0.4, top 0.6, ends 0.9, the door's sides
/// 0.315 and 0.21 and its head 0.15, and in the pocket 2 x 2.1, 0.105 and
/// 0.05: 26.73 m2. Corners: 8 of the wall, 8 of the door, 4 where the pocket
/// meets it and 4 at the pocket's end.
fn a_pocket_beside_its_door() -> Case {
    doors(
        "door and its pocket",
        &[([0.5, 1.5], [-0.1, 0.25]), ([1.4, 2.5], [0.05, 0.1])],
        with_a_pocket(1.38, 26.73, 44),
    )
}

cases![
    small_straight_holes,
    a_pocket,
    a_rectangle_near_the_end;
    wrong_on_main:
    // Openings whose bounding box is below 0.1 litres are not cut.
    small_turned_holes,
    // Within 3 % of a box counts as a box.
    a_corner_cut_off,
    a_sloping_sill,
    // An edge within 0.2 mm of the end is moved past it.
    five_corners_near_the_end,
    // The faces of a cut host are moved to a grid of 1/65536 m.
    a_thin_sheet,
    a_slab_with_1_opening,
    a_slab_with_64_openings,
    // An opening between both faces is lengthened through them.
    a_pocket_beside_its_door,
];
