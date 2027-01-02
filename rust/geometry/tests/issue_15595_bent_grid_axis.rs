// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15595: a grid axis that bends is followed along its course. It was replaced
//! by the line from its first point to its last, which put the product beside
//! the axis and turned it the wrong way.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::placement::{resolve_chain, PlacementError};
use std::f64::consts::{FRAC_1_SQRT_2, SQRT_2};

/// The issue's axis: up to (10, 10) and down again.
const ROOF: &[[f64; 2]] = &[[0.0, 0.0], [10.0, 10.0], [20.0, 0.0]];

struct Axis<'a> {
    points: &'a [[f64; 2]],
    same_sense: bool,
}

fn along(points: &[[f64; 2]]) -> Axis<'_> {
    Axis { points, same_sense: true }
}

fn axis_records(first_id: u32, axis: &Axis) -> String {
    let sense = if axis.same_sense { ".T." } else { ".F." };
    let ids: Vec<String> = (0..axis.points.len()).map(|i| format!("#{}", first_id + 2 + i as u32)).collect();
    let points: String = axis
        .points
        .iter()
        .zip(&ids)
        .map(|([x, y], id)| format!("{id}=IFCCARTESIANPOINT(({x:?},{y:?}));\n"))
        .collect();
    let curve = first_id + 1;
    format!("{points}#{curve}=IFCPOLYLINE(({}));\n#{first_id}=IFCGRIDAXIS('A',#{curve},{sense});\n", ids.join(","))
}

/// The placement `#3` on the crossing of axes `#100` and `#200`: its origin and
/// its local +X.
fn place_records(axes: &str, offsets: [f64; 3], direction: &str) -> Result<([f64; 3], [f64; 2]), PlacementError> {
    let [u, v, z] = offsets;
    let content = format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n{axes}\
#1=IFCDIRECTION((0.,1.,0.));\n\
#2=IFCVIRTUALGRIDINTERSECTION((#100,#200),({u:?},{v:?},{z:?}));\n\
#3=IFCGRIDPLACEMENT($,#2,{direction});\n\
ENDSEC;\nEND-ISO-10303-21;\n"
    );
    let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
    let placement = decoder.decode_by_id(3).expect("decode the placement");
    let m = resolve_chain(&placement, &mut decoder)?;
    Ok(([m[(0, 3)], m[(1, 3)], m[(2, 3)]], [m[(0, 0)], m[(1, 0)]]))
}

fn place(first: Axis, second: Axis, offsets: [f64; 3]) -> Result<([f64; 3], [f64; 2]), PlacementError> {
    place_records(&(axis_records(100, &first) + &axis_records(200, &second)), offsets, "$")
}

#[track_caller]
fn assert_place(got: Result<([f64; 3], [f64; 2]), PlacementError>, origin: [f64; 3], x_axis: [f64; 2]) {
    let (at, x) = got.expect("a resolved placement");
    let near = |a: &[f64], b: &[f64]| a.iter().zip(b).all(|(a, b)| (a - b).abs() < 1e-9);
    assert!(near(&at, &origin), "origin {at:?} != {origin:?}");
    assert!(near(&x, &x_axis), "x axis {x:?} != {x_axis:?}");
}

const UP: [f64; 2] = [FRAC_1_SQRT_2, FRAC_1_SQRT_2];
const DOWN: [f64; 2] = [FRAC_1_SQRT_2, -FRAC_1_SQRT_2];

#[test]
fn the_product_stands_on_the_bent_axis_and_follows_it() {
    let v = |x: f64| [[x, -5.0], [x, 15.0]];
    assert_place(place(along(ROOF), along(&v(5.0)), [0.0; 3]), [5.0, 5.0, 0.0], UP);
    assert_place(place(along(ROOF), along(&v(15.0)), [0.0; 3]), [15.0, 5.0, 0.0], DOWN);
    // On the corner both pieces meet the other axis: one crossing, not two.
    assert_place(place(along(ROOF), along(&v(10.0)), [0.0; 3]), [10.0, 10.0, 0.0], UP);
    assert_place(place(along(ROOF), along(&v(0.0)), [0.0; 3]), [0.0, 0.0, 0.0], UP);
}

#[test]
fn a_reversed_axis_points_the_other_way() {
    let first = Axis { points: ROOF, same_sense: false };
    assert_place(place(first, along(&[[5.0, -5.0], [5.0, 15.0]]), [0.0; 3]), [5.0, 5.0, 0.0], [-UP[0], -UP[1]]);
}

#[test]
fn offsets_follow_the_bend() {
    let v = [[5.0, -5.0], [5.0, 15.0]];
    // The rising piece moved sqrt(2) to its left is y = x + 2.
    assert_place(place(along(ROOF), along(&v), [SQRT_2, 0.0, 4.0]), [5.0, 7.0, 4.0], UP);
    // The left of the second axis is -X.
    assert_place(place(along(ROOF), along(&v), [0.0, 3.0, 0.0]), [2.0, 2.0, 0.0], UP);
    // The moved pieces meet at (10, 12), beyond where the drawn ones end.
    let ridge = [[10.0, -5.0], [10.0, 15.0]];
    assert_place(place(along(ROOF), along(&ridge), [SQRT_2, 0.0, 0.0]), [10.0, 12.0, 0.0], UP);
    // Against the curve, the left is the other side: y = x - 2.
    let reversed = Axis { points: ROOF, same_sense: false };
    assert_place(place(reversed, along(&v), [SQRT_2, 0.0, 0.0]), [5.0, 3.0, 0.0], [-UP[0], -UP[1]]);
}

#[test]
fn an_explicit_direction_wins_over_the_tangent() {
    let axes = axis_records(100, &along(ROOF)) + &axis_records(200, &along(&[[5.0, -5.0], [5.0, 15.0]]));
    assert_place(place_records(&axes, [0.0; 3], "#1"), [5.0, 5.0, 0.0], [0.0, 1.0]);
}

#[test]
fn a_bent_second_axis_moves_the_product_and_does_not_turn_it() {
    assert_place(place(along(&[[5.0, -5.0], [5.0, 15.0]]), along(ROOF), [0.0; 3]), [5.0, 5.0, 0.0], [1.0, 0.0]);
}

#[test]
fn axes_that_stop_short_run_on_to_their_crossing() {
    assert_place(place(along(ROOF), along(&[[5.0, 20.0], [5.0, 30.0]]), [0.0; 3]), [5.0, 5.0, 0.0], UP);
    assert_place(place(along(ROOF), along(&[[25.0, -9.0], [25.0, 9.0]]), [0.0; 3]), [25.0, -5.0, 0.0], DOWN);
}

#[test]
fn two_crossings_are_refused_and_one_drawn_crossing_is_enough() {
    // Through both pieces: IFC calls such axes ambiguous.
    let got = place(along(ROOF), along(&[[0.0, 4.0], [20.0, 6.0]]), [0.0; 3]);
    assert!(matches!(got, Err(PlacementError::Missing { at: 3, .. })), "{got:?}");
    // The same line drawn over the first piece only crosses once.
    let at = 40.0 / 9.0;
    assert_place(place(along(ROOF), along(&[[0.0, 4.0], [10.0, 5.0]]), [0.0; 3]), [at, at, 0.0], UP);
}

#[test]
fn an_arc_axis_is_followed() {
    // A quarter circle of radius 10 around the origin, crossed at 45 degrees.
    // Its chord crosses there at (5, 5), 2.9 m inside the arc.
    let arc = "#101=IFCTRIMMEDCURVE(#102,(#105),(#106),.T.,.CARTESIAN.);\n\
#102=IFCCIRCLE(#103,10.);\n#103=IFCAXIS2PLACEMENT2D(#104,$);\n#104=IFCCARTESIANPOINT((0.,0.));\n\
#105=IFCCARTESIANPOINT((10.,0.));\n#106=IFCCARTESIANPOINT((0.,10.));\n#100=IFCGRIDAXIS('A',#101,.T.);\n";
    let axes = arc.to_owned() + &axis_records(200, &along(&[[0.0, 0.0], [20.0, 20.0]]));
    let (at, _) = place_records(&axes, [0.0; 3], "$").expect("a resolved placement");
    let radius = at[0].hypot(at[1]);
    assert!((radius - 10.0).abs() < 0.05 && (at[0] - at[1]).abs() < 1e-9, "{at:?}");
}

#[test]
fn a_straight_axis_with_more_points_is_still_one_line() {
    let v = [[4.0, -5.0], [4.0, 15.0]];
    let two = place(along(&[[0.0, 1.0], [10.0, 6.0]]), along(&v), [1.0, 2.0, 0.0]).expect("two points");
    let three = place(along(&[[0.0, 1.0], [5.0, 3.5], [10.0, 6.0]]), along(&v), [1.0, 2.0, 0.0]).expect("three points");
    assert_eq!(two, three);
    assert_eq!(three.1, [1.0, 0.0], "a straight axis keeps the grid's orientation");
}
