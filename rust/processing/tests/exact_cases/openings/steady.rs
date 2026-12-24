// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What a cut leaves may not depend on where the wall stands, nor on the order
//! of its openings. Each plate is tried at every place and in three orders,
//! and must be the drawn shape each time: the same volume, closed, as many
//! holes, and every vertex on one of the drawn lines. A face may lie 0.5 um
//! and its rounding to `f32` from where it is drawn. That holds 100 km away as
//! well, for a mesh has an origin of its own.

use super::{across, rectangle, X, Z};
use crate::support::{
    compare, on_threads, vertices, Block, Boxes, Expected, Site, StepModel, P2, P3,
};
use ifc_lite_processing::ProcessingResult;

/// The plate's sides and thickness. These, and all openings that are not about
/// small distances, are whole multiples of 1/64 m, which every binary grid has.
const SIDES: P2 = [6.0, 3.0];
const THICKNESS: f64 = 0.3125;

/// A rectangle in the plane of the plate, and from which depth to which it is
/// cut.
#[derive(Clone, Copy)]
struct Cut {
    from: P2,
    to: P2,
    depth: P2,
}

/// Past both faces.
const THROUGH: P2 = [-0.125, THICKNESS + 0.125];

const fn cut(from: P2, to: P2, depth: P2) -> Cut {
    Cut { from, to, depth }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Host {
    /// Stands: its plane is x and z, its thickness goes along y.
    Wall,
    /// Lies: its plane is x and y, its thickness goes along z.
    Slab,
}

impl Host {
    fn place(self, [u, v]: P2, depth: f64) -> P3 {
        match self {
            Host::Wall => [u, depth, v],
            Host::Slab => [u, v, depth],
        }
    }

    fn boxes(self, cuts: &[Cut]) -> Boxes {
        let block = |cut: &Cut| -> Block {
            let [low, high] = cut.depth;
            (self.place(cut.from, low), self.place(cut.to, high))
        };
        let cuts: Vec<Block> = cuts.iter().map(block).collect();
        Boxes::new(self.place(SIDES, THICKNESS), &cuts)
    }

    fn draw(self, model: &mut StepModel, cut: &Cut) -> u32 {
        let (outline, [low, high]) = (rectangle(cut.from, cut.to), cut.depth);
        match self {
            Host::Wall => across(model, &outline, (low, high)),
            Host::Slab => model.prism(([0.0, 0.0, low], Z, X), &outline, high - low),
        }
    }

    /// The plate at `site` with `cuts` in this order.
    fn process(self, site: &Site, cuts: &[Cut]) -> (ProcessingResult, u32) {
        let class = match self {
            Host::Wall => "IFCWALL",
            Host::Slab => "IFCSLAB",
        };
        let mut model = StepModel::metres();
        let frame = model.axis(site.at, site.z, site.x);
        let placement = model.placement(None, frame);
        let body = self.draw(&mut model, &cut([0.0; 2], SIDES, [0.0, THICKNESS]));
        let host = model.product(class, placement, body);
        for cut in cuts {
            let body = self.draw(&mut model, cut);
            model.opening(host, placement, body);
        }
        (on_threads(1, model.finish().as_bytes()), host)
    }
}

/// How many vertices lie on no line that two drawn faces have in common, and
/// one of them.
fn off_the_lines(found: &[P3], boxes: &Boxes, limit: f64) -> Option<(usize, P3)> {
    let on_a_plane = |p: &P3, k: usize| boxes.planes[k].iter().any(|v| (v - p[k]).abs() <= limit);
    let off = |p: &&P3| (0..3).filter(|&k| on_a_plane(p, k)).count() < 2;
    let mut off = found.iter().filter(off);
    let first = off.next()?;
    Some((1 + off.count(), *first))
}

fn check(host: Host, site: &Site, cuts: &[Cut]) {
    let boxes = host.boxes(cuts);
    let expected: Expected = boxes.expected().rounded_only();
    let (result, id) = host.process(site, cuts);
    let run = format!("{host:?}, {}", site.name);
    let mut wrong = compare(&run, Some(&expected), &result, id, site);
    let limit = expected.tolerances().1;
    if let Some((count, one)) = off_the_lines(&vertices(&result, id, site), &boxes, limit) {
        wrong.push(format!(
            "{run}: {count} vertices lie on no drawn line, one at {one:?}"
        ));
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}

const fn moved(name: &'static str, at: P3) -> Site {
    Site {
        name,
        at,
        z: Z,
        x: X,
    }
}

const ORIGIN: Site = moved("at the origin", [0.0; 3]);
const BY_0_3_MM: Site = moved("moved by 0.3 mm", [0.0003; 3]);
const BY_8_M: Site = moved("moved by 7.77 m", [7.77; 3]);
const BY_512_M: Site = moved("moved by 512 m", [512.0; 3]);
/// 80, 60, 100 is a right triangle.
const BY_100_KM: Site = moved("moved by 100 km", [80_000.0, 60_000.0, 0.0]);

fn turned_30() -> Site {
    let (sin, cos) = 30f64.to_radians().sin_cos();
    Site {
        name: "turned by 30 degrees",
        x: [cos, sin, 0.0],
        ..ORIGIN
    }
}

const TURNED_90: Site = Site {
    name: "turned by 90 degrees",
    x: [0.0, 1.0, 0.0],
    ..ORIGIN
};

fn turned_30_100_km_away() -> Site {
    Site {
        name: "turned by 30 degrees, 100 km away",
        at: BY_100_KM.at,
        ..turned_30()
    }
}

/// The openings as listed, backwards, and mixed up in the same way each time.
#[derive(Clone, Copy)]
enum Order {
    Forwards,
    Backwards,
    Mixed,
}

fn in_order(cuts: &[Cut], order: Order) -> Vec<Cut> {
    let n = cuts.len();
    assert!(!n.is_multiple_of(3), "3 i + 1 must reach every opening");
    let number = |i| match order {
        Order::Forwards => i,
        Order::Backwards => n - 1 - i,
        Order::Mixed => (3 * i + 1) % n,
    };
    (0..n).map(|i| cuts[number(i)]).collect()
}

/// One test for each place, so that a run shows which ones are wrong.
macro_rules! places {
    ($($name:ident: $host:ident $cuts:expr;)*) => {$(
        mod $name {
            use super::*;

            #[test]
            fn at_the_origin() {
                check(Host::$host, &ORIGIN, $cuts);
            }

            #[test]
            fn moved_by_0_3_mm() {
                check(Host::$host, &BY_0_3_MM, $cuts);
            }

            #[test]
            fn moved_by_7_77_m() {
                check(Host::$host, &BY_8_M, $cuts);
            }

            #[test]
            fn moved_by_512_m() {
                check(Host::$host, &BY_512_M, $cuts);
            }

            #[test]
            fn moved_by_100_km() {
                check(Host::$host, &BY_100_KM, $cuts);
            }

            #[test]
            fn turned_by_30_degrees() {
                check(Host::$host, &turned_30(), $cuts);
            }

            #[test]
            fn turned_by_90_degrees() {
                check(Host::$host, &TURNED_90, $cuts);
            }

            #[test]
            fn turned_and_moved_by_100_km() {
                check(Host::$host, &turned_30_100_km_away(), $cuts);
            }
        }
    )*};
}

/// One test for each order.
macro_rules! orders {
    ($($name:ident: $host:ident $cuts:expr;)*) => {$(
        mod $name {
            use super::*;

            #[test]
            fn forwards() {
                check(Host::$host, &ORIGIN, &in_order($cuts, Order::Forwards));
            }

            #[test]
            fn backwards() {
                check(Host::$host, &ORIGIN, &in_order($cuts, Order::Backwards));
            }

            #[test]
            fn mixed() {
                check(Host::$host, &ORIGIN, &in_order($cuts, Order::Mixed));
            }
        }
    )*};
}

const WINDOW: &[Cut] = &[cut([2.0, 0.875], [3.0, 2.125], THROUGH)];

/// A recess that leaves 0.18 mm of the plate, less than the 0.2 mm that two
/// lengthenings of 0.1 mm take.
const SKIN: &[Cut] = &[cut(
    [2.0, 0.875],
    [3.0, 2.125],
    [-0.125, THICKNESS - 0.000_18],
)];

/// A door, a window beside it that reaches into it, one that shares an edge
/// with the window, one that lies in it, and one apart.
const OVERLAPPING: &[Cut] = &[
    cut([0.5, 0.25], [1.5, 2.25], THROUGH),
    cut([1.25, 1.0], [2.5, 2.0], THROUGH),
    cut([2.5, 1.0], [3.25, 2.0], THROUGH),
    cut([1.75, 1.25], [2.0, 1.5], THROUGH),
    cut([4.0, 0.5], [5.0, 1.5], THROUGH),
];

/// Two pairs whose edges lie 3 to 5 um apart: in the first the upper edges, in
/// the second the sides.
const NEAR_EDGES: &[Cut] = &[
    cut([1.0, 1.0], [2.0, 2.0], THROUGH),
    cut([1.5, 1.0], [2.5, 2.000_004], THROUGH),
    cut([4.0, 0.5], [5.0, 1.5], THROUGH),
    cut([4.000_003, 1.25], [5.000_005, 2.25], THROUGH),
];

/// Two niches from opposite sides with `web` between their backs where they
/// face each other, and two windows.
const fn niches(web: f64) -> [Cut; 4] {
    [
        cut([1.0, 1.0], [2.0, 2.0], [-0.125, 0.125]),
        cut([1.5, 0.5], [2.5, 1.5], [0.125 + web, THROUGH[1]]),
        cut([3.0, 1.0], [3.5, 2.0], THROUGH),
        cut([4.0, 1.0], [5.0, 2.0], THROUGH),
    ]
}

places! {
    a_window_in_a_wall: Wall WINDOW;
    a_shaft_in_a_slab: Slab WINDOW;
}

orders! {
    overlapping_in_a_wall: Wall OVERLAPPING;
    overlapping_in_a_slab: Slab OVERLAPPING;
}

/// Openings that end inside the plate are lengthened by 0.1 mm, and edges are
/// moved to a grid of 1/65536 m.
mod wrong_on_main {
    use super::*;

    places! {
        a_skin_of_0_18_mm_in_a_wall: Wall SKIN;
        a_skin_of_0_18_mm_in_a_slab: Slab SKIN;
    }

    orders! {
        edges_4_um_apart_in_a_wall: Wall NEAR_EDGES;
        edges_4_um_apart_in_a_slab: Slab NEAR_EDGES;
        a_web_of_1_mm_in_a_wall: Wall &niches(0.001);
        a_web_of_1_mm_in_a_slab: Slab &niches(0.001);
        a_web_of_0_1_mm_in_a_wall: Wall &niches(0.000_1);
        a_web_of_0_1_mm_in_a_slab: Slab &niches(0.000_1);
        a_web_of_8_um_in_a_wall: Wall &niches(0.000_008);
        a_web_of_8_um_in_a_slab: Slab &niches(0.000_008);
    }
}
