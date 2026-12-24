// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Solids given by flat faces: as `IfcFacetedBrep`, as polygons and as
//! triangles.

use super::faces_writer::Faces;
use crate::openings::rectangle;
use crate::support::{cases, Case, Expected, Facets, Section, StepModel, P2};

/// `solid`, written by `write`.
fn case(
    name: &str,
    solid: Faces,
    expected: Expected,
    write: impl Fn(&Faces, &mut StepModel) -> u32 + 'static,
) -> Case {
    Case::new(name, Some(expected), move |model, placement| {
        let body = write(&solid, model);
        model.product("IFCMEMBER", placement, body)
    })
}

fn brep(solid: &Faces, model: &mut StepModel) -> u32 {
    let shell = solid.shell(model, false);
    model.add(&format!("IFCFACETEDBREP(#{shell})"))
}

fn cube() -> (Faces, Expected) {
    let outline = rectangle([0.0; 2], [1.0; 2]);
    let expected = Section::polygon(&outline).extruded(1.0);
    (Faces::prism(&outline, &[], (0.0, 1.0)), expected)
}

fn cube_as_brep() -> Case {
    let (solid, expected) = cube();
    case("cube: B-rep", solid, expected, brep)
}

fn cube_as_polygons() -> Case {
    let (solid, expected) = cube();
    case("cube: polygons", solid, expected, Faces::polygons)
}

fn cube_as_triangles() -> Case {
    let (solid, expected) = cube();
    case("cube: triangles", solid, expected, Faces::triangles)
}

/// Every face has its own points, equal to those of its neighbours.
fn cube_with_repeated_points() -> Case {
    let (solid, expected) = cube();
    case("cube: repeated points", solid, expected, |solid, model| {
        let shell = solid.shell(model, true);
        model.add(&format!("IFCFACETEDBREP(#{shell})"))
    })
}

/// The bounds of every second face are written the other way round, and say
/// so in their orientation flag. That is the same solid.
fn cube_with_reversed_bounds() -> Case {
    let (solid, expected) = cube();
    case("cube: reversed bounds", solid, expected, |solid, model| {
        let shell = solid.shell_with(model, false, |face| face % 2 == 0);
        model.add(&format!("IFCFACETEDBREP(#{shell})"))
    })
}

/// All faces look inwards, which the standard forbids. This project turns
/// closed solids outwards.
fn cube_inside_out() -> Case {
    let (solid, expected) = cube();
    case("cube: inside out", solid.turned_round(), expected, brep)
}

/// A comb of three teeth: 1.0 x 0.2 m2 and three times 0.2 x 0.4.
const COMB: [P2; 12] = [
    [0.0, 0.0],
    [1.0, 0.0],
    [1.0, 0.6],
    [0.8, 0.6],
    [0.8, 0.2],
    [0.6, 0.2],
    [0.6, 0.6],
    [0.4, 0.6],
    [0.4, 0.2],
    [0.2, 0.2],
    [0.2, 0.6],
    [0.0, 0.6],
];

fn comb() -> (Faces, Expected) {
    let expected = Section::polygon(&COMB).extruded(0.5);
    (Faces::prism(&COMB, &[], (0.0, 0.5)), expected)
}

fn concave_cap_as_brep() -> Case {
    let (solid, expected) = comb();
    case("concave cap: B-rep", solid, expected, brep)
}

fn concave_cap_as_polygons() -> Case {
    let (solid, expected) = comb();
    case("concave cap: polygons", solid, expected, Faces::polygons)
}

/// 1.0 x 0.8 x 0.2 m with a square and a three-cornered hole.
fn pierced() -> (Faces, Expected) {
    let outline = rectangle([0.0; 2], [1.0, 0.8]);
    let square = rectangle([0.1, 0.1], [0.4, 0.4]);
    let triangle = vec![[0.6, 0.2], [0.9, 0.2], [0.6, 0.6]];
    let expected = Section::polygon(&outline)
        .without(Section::polygon(&square))
        .without(Section::polygon(&triangle))
        .extruded(0.2);
    let solid = Faces::prism(&outline, &[square, triangle], (0.0, 0.2));
    (solid, expected)
}

fn faces_with_holes_as_brep() -> Case {
    let (solid, expected) = pierced();
    case("faces with holes: B-rep", solid, expected, brep)
}

fn faces_with_holes_as_polygons() -> Case {
    let (solid, expected) = pierced();
    case(
        "faces with holes: polygons",
        solid,
        expected,
        Faces::polygons,
    )
}

/// The cube with one upper corner raised by 0.1 m, so its upper face is not
/// flat. Which way it is cut in two is not said: one triangle of 0.5 m2 has
/// the raised corner, which adds `0.5 x 0.1 / 3` m3, or two have it, which
/// adds twice that. Two sides grow by half of 0.1 m2, the upper face to
/// `0.5 + sqrt(1 + 2 x 0.01) / 2`; the other way it is 13 mm2 larger.
fn a_face_that_is_not_flat() -> Case {
    let (mut solid, mut expected) = cube();
    let raised = |corner: &mut [f64; 3]| {
        if *corner == [1.0; 3] {
            corner[2] = 1.1;
        }
    };
    solid.corners.iter_mut().for_each(raised);
    expected.detail.corners.iter_mut().for_each(raised);
    expected.volume = 1.0 + 0.05 / 3.0;
    expected.detail.facets = Facets {
        volume: (0.0, 0.05 / 3.0),
        ..Facets::default()
    };
    expected.area = 5.0 + 0.1 + 0.5 + 1.02_f64.sqrt() / 2.0;
    expected.bounds.1[2] = 1.1;
    case("face that is not flat", solid, expected, brep)
}

/// A cube of 2 m around an empty cube of 1 m: 7 m3, 30 m2. Two closed
/// surfaces have the Euler number 4. The faces of the inner one look into the
/// cavity, away from the material.
fn cavity() -> Case {
    let cavity = Faces::prism(&rectangle([0.5; 2], [1.5; 2]), &[], (0.5, 1.5)).turned_round();
    let outer = Faces::prism(&rectangle([0.0; 2], [2.0; 2]), &[], (0.0, 2.0));
    let mut expected = Section::polygon(&rectangle([0.0; 2], [2.0; 2])).extruded(2.0);
    (expected.volume, expected.area) = (7.0, 30.0);
    (expected.min_triangles, expected.euler) = (24, 4);
    expected.detail.corners.extend(&cavity.corners);
    case("cavity", outer, expected, move |outer, model| {
        let (outer, inner) = (outer.shell(model, false), cavity.shell(model, false));
        model.add(&format!("IFCFACETEDBREPWITHVOIDS(#{outer},(#{inner}))"))
    })
}

cases![
    cube_as_brep,
    cube_as_polygons,
    cube_as_triangles,
    cube_with_repeated_points,
    cube_with_reversed_bounds,
    cube_inside_out,
    concave_cap_as_brep,
    concave_cap_as_polygons,
    faces_with_holes_as_brep,
    faces_with_holes_as_polygons,
    a_face_that_is_not_flat;
    // The cavity is filled: 8 m3.
    wrong_on_main:
    cavity,
];
