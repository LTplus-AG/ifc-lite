// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings turned by less than a degree or a little more: one by itself in a
//! wall and in a slab, and one among others that overlap it. A turned
//! rectangle takes just as much as a straight one. The rectangle around it
//! takes more: at 0.8 degrees and 1.65 x 0.9 m, 15 litres of a 0.3 m wall.

use super::turned::free_corners;
use super::{across, rectangle, X, Z};
use crate::support::{cases, Case, Closure, Expected, Face, P2, P3};

/// A rectangle around `center`, turned by `angle` in radians.
pub(super) fn turned([x, y]: P2, [length, width]: P2, angle: f64) -> [P2; 4] {
    let (sin, cos) = angle.sin_cos();
    let (a, b) = (length / 2.0, width / 2.0);
    [[-a, -b], [a, -b], [a, b], [-a, b]]
        .map(|[u, v]| [x + u * cos - v * sin, y + u * sin + v * cos])
}

/// A plate of 6.0 x 3.0 x 0.3 m with one opening of 1.65 x 0.9 m in the
/// middle, turned in the plane of the plate.
struct Plate {
    degrees: f64,
    lying: bool,
}

const LENGTH: f64 = 6.0;
const WIDTH: f64 = 3.0;
const THICKNESS: f64 = 0.3;

impl Plate {
    fn case(self) -> Case {
        let Self { degrees, lying } = self;
        let opening = turned([3.0, 1.5], [1.65, 0.9], degrees.to_radians());
        let face = Face {
            area: LENGTH * WIDTH - 1.65 * 0.9,
            perimeter: 2.0 * (LENGTH + WIDTH) + 2.0 * (1.65 + 0.9),
            vertices: 8,
            holes: 1,
            pieces: 1,
        };
        // The face lies in x and y, or stands in x and z.
        let place = move |[u, v]: P2, depth: f64| match lying {
            true => [u, v, depth],
            false => [u, depth, v],
        };
        let corners = [0.0, THICKNESS]
            .into_iter()
            .flat_map(|depth| opening.map(|p| place(p, depth)))
            .collect();
        let expected = face
            .plate(THICKNESS, ([0.0; 3], place([LENGTH, WIDTH], THICKNESS)))
            .with_corners(corners);
        let class = if lying { "IFCSLAB" } else { "IFCWALL" };
        Case::new(
            format!("opening turned by {degrees} degrees, {class}"),
            Some(expected),
            move |model, placement| {
                let outline = rectangle([0.0; 2], [LENGTH, WIDTH]);
                let mut plate = |outline: &[P2], from: f64, to: f64| match lying {
                    true => model.prism(([0.0, 0.0, from], Z, X), outline, to - from),
                    false => across(model, outline, (from, to)),
                };
                let body = plate(&outline, 0.0, THICKNESS);
                let cutter = plate(&opening, -0.1, THICKNESS + 0.1);
                let host = model.product(class, placement, body);
                model.opening(host, placement, cutter);
                host
            },
        )
    }
}

fn wall_0_2_degrees() -> Case {
    let (degrees, lying) = (0.2, false);
    Plate { degrees, lying }.case()
}

fn wall_0_8_degrees() -> Case {
    let (degrees, lying) = (0.8, false);
    Plate { degrees, lying }.case()
}

fn wall_2_degrees() -> Case {
    let (degrees, lying) = (2.0, false);
    Plate { degrees, lying }.case()
}

fn slab_0_2_degrees() -> Case {
    let (degrees, lying) = (0.2, true);
    Plate { degrees, lying }.case()
}

fn slab_0_8_degrees() -> Case {
    let (degrees, lying) = (0.8, true);
    Plate { degrees, lying }.case()
}

fn slab_2_degrees() -> Case {
    let (degrees, lying) = (2.0, true);
    Plate { degrees, lying }.case()
}

/// Center, size, angle in radians, and the height of the opening's bottom: 0
/// goes through the slab, all others are recesses.
type Opening = (P2, P2, f64, f64);

/// A slab of 10 x 8 x 0.4 m and what is left of it. A search with random
/// openings found these five, because one opening of each is nearly straight;
/// their numbers are rounded to few digits.
///
/// Worked out apart from any mesh, in exact fractions. At each height the
/// openings make holes, whose contours were followed from corner to crossing;
/// their areas agree with adding up strips between all corners and crossings.
/// Volume and walls are these times the heights they reach over; top, ledges
/// and bottom together are twice what is left of the bottom.
struct Slab {
    name: &'static str,
    openings: &'static [Opening],
    volume: f64,
    area: f64,
    /// Points where at least three faces meet.
    vertices: usize,
    /// Holes through the bottom.
    holes: usize,
}

const SIZE: P3 = [10.0, 8.0, 0.4];

impl Slab {
    fn case(self) -> Case {
        let openings: Vec<([P2; 4], f64)> = self
            .openings
            .iter()
            .map(|&(center, size, angle, bottom)| (turned(center, size, angle), bottom))
            .collect();
        let all: Vec<_> = openings.iter().map(|(outline, _)| *outline).collect();
        let through: Vec<_> = openings
            .iter()
            .filter(|(_, bottom)| *bottom == 0.0)
            .map(|(outline, _)| *outline)
            .collect();
        let mut corners: Vec<P3> = free_corners(&through, 0.0).collect();
        corners.extend(free_corners(&all, SIZE[2]));
        let euler = 2 - 2 * self.holes as i64;
        let expected = Expected {
            volume: self.volume,
            area: self.area,
            bounds: ([0.0; 3], SIZE),
            // `V - E + F` is the Euler number, and `2 E = 3 F`.
            min_triangles: (2 * self.vertices as i64 - 2 * euler) as usize,
            euler,
            closure: Closure::Manifold,
            detail: Default::default(),
        };
        Case::new(
            self.name,
            Some(expected.with_corners(corners)),
            move |model, placement| {
                let outline = rectangle([0.0; 2], [SIZE[0], SIZE[1]]);
                let body = model.prism(([0.0; 3], Z, X), &outline, SIZE[2]);
                let host = model.product("IFCSLAB", placement, body);
                for (outline, bottom) in &openings {
                    let from = if *bottom == 0.0 { -0.1 } else { *bottom };
                    let cutter = model.prism(([0.0, 0.0, from], Z, X), outline, 0.5 - from);
                    model.opening(host, placement, cutter);
                }
                host
            },
        )
    }
}

/// The first opening is turned by 0.46 degrees.
fn five_openings_and_two_recesses() -> Case {
    Slab {
        name: "nearly straight, 5 openings and 2 recesses",
        openings: &[
            ([4.085, 2.0525], [1.69, 1.955], 0.007994, 0.0),
            ([3.7725, 3.82], [1.655, 1.81], 0.567661, 0.0),
            ([4.03, 3.1025], [1.28, 1.085], 0.062898, 0.0),
            ([2.785, 2.3275], [1.23, 1.455], 0.282044, 0.0),
            ([2.06, 1.6675], [0.76, 0.545], 0.186993, 0.0),
            ([4.06, 2.945], [0.7, 1.8], 0.126075, 0.001),
            ([3.865, 2.745], [1.57, 1.84], 0.266983, 0.001),
        ],
        volume: 28.732950499,
        area: 164.010039068,
        vertices: 52,
        holes: 1,
    }
    .case()
}

/// The fifth opening is turned by 0.36 degrees.
fn twelve_openings_and_three_recesses() -> Case {
    Slab {
        name: "nearly straight, 12 openings and 3 recesses",
        openings: &[
            ([6.75, 5.9425], [0.47, 1.315], 0.305735, 0.0),
            ([2.68, 5.815], [1.05, 1.16], 0.564316, 0.0),
            ([5.1075, 2.55], [0.995, 0.37], 0.296638, 0.0),
            ([3.18, 4.295], [1.27, 1.89], 0.238926, 0.0),
            ([6.005, 3.9375], [1.62, 1.645], 0.006251, 0.0),
            ([5.5225, 2.5675], [0.965, 1.405], 0.553843, 0.0),
            ([3.2925, 4.9275], [1.845, 0.765], 0.32499, 0.0),
            ([2.74, 3.74], [0.42, 1.15], 0.489988, 0.0),
            ([8.13, 4.015], [1.87, 1.8], 0.283418, 0.0),
            ([5.2325, 4.3075], [1.615, 1.015], 0.201861, 0.0),
            ([6.98, 3.8875], [1.77, 0.695], 0.249452, 0.0),
            ([1.575, 5.845], [0.52, 0.72], 0.046987, 0.0),
            ([1.8525, 3.135], [0.905, 0.76], 0.32418, 0.15),
            ([4.095, 4.27], [1.58, 0.67], 0.330991, 0.35),
            ([2.2525, 2.265], [1.295, 1.41], 0.590939, 0.25),
        ],
        volume: 26.031581484,
        area: 162.869722996,
        vertices: 138,
        holes: 4,
    }
    .case()
}

/// The recess is turned by 0.62 degrees.
fn five_openings_and_one_recess() -> Case {
    Slab {
        name: "nearly straight, 5 openings and 1 recess",
        openings: &[
            ([3.85, 3.7], [2.0, 1.5], 0.329822, 0.0),
            ([2.85, 2.525], [0.3, 0.95], 0.466555, 0.0),
            ([2.15, 2.6], [0.8, 0.5], 0.108544, 0.0),
            ([1.65, 3.225], [0.7, 0.25], 0.268417, 0.0),
            ([3.6, 1.925], [1.7, 0.45], 0.025016, 0.0),
            ([3.725, 4.375], [1.75, 1.05], 0.010865, 0.05),
        ],
        volume: 29.878482507,
        area: 172.503298268,
        vertices: 60,
        holes: 3,
    }
    .case()
}

/// The last recess is turned by 0.82 degrees.
fn two_openings_and_three_recesses() -> Case {
    Slab {
        name: "nearly straight, 2 openings and 3 recesses",
        openings: &[
            ([2.625, 2.675], [0.35, 1.35], 0.55708, 0.0),
            ([4.2, 2.15], [1.9, 0.9], 0.305272, 0.0),
            ([6.55, 3.825], [0.9, 1.05], 0.530252, 0.25),
            ([1.975, 1.525], [1.05, 0.55], 0.563317, 0.05),
            ([3.025, 2.9], [1.65, 0.9], 0.014233, 0.05),
        ],
        volume: 30.378292748,
        area: 176.079925087,
        vertices: 58,
        holes: 2,
    }
    .case()
}

/// The first recess is turned by 0.88 degrees.
fn five_openings_and_three_recesses() -> Case {
    Slab {
        name: "nearly straight, 5 openings and 3 recesses",
        openings: &[
            ([1.375, 3.5], [0.75, 0.5], 0.074261, 0.0),
            ([3.125, 4.375], [0.75, 1.75], 0.344478, 0.0),
            ([2.5, 2.75], [1.5, 0.5], 0.165414, 0.0),
            ([1.375, 2.375], [0.25, 0.75], 0.185587, 0.0),
            ([1.75, 2.625], [0.5, 0.75], 0.396918, 0.0),
            ([2.625, 3.375], [1.25, 1.75], 0.015354, 0.001),
            ([3.125, 3.375], [0.75, 0.75], 0.482988, 0.001),
            ([2.25, 2.25], [1.0, 0.5], 0.177794, 0.25),
        ],
        volume: 30.20932999,
        area: 174.673037641,
        vertices: 78,
        holes: 3,
    }
    .case()
}

cases![
    wall_2_degrees,
    slab_2_degrees;
    // Less than one degree counts as straight, and the rectangle around the
    // opening is cut: 8 to 29 litres too much of each slab (#14569).
    wrong_on_main:
    wall_0_2_degrees,
    wall_0_8_degrees,
    slab_0_2_degrees,
    slab_0_8_degrees,
    five_openings_and_two_recesses,
    twelve_openings_and_three_recesses,
    five_openings_and_one_recess,
    two_openings_and_three_recesses,
    five_openings_and_three_recesses,
];
