// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The steel sections, I, L, T, U, C and Z, each once with sharp corners and
//! once with all its radii. The outlines are read off the drawings in the
//! IFC4 documentation, point by point from the lower left corner on,
//! counter-clockwise, the centre of the bounding box at the origin. Every
//! sharp corner is looked for in the result: the area alone is the same for a
//! section that is mirrored or whose parts lie in the wrong place.

use super::profiles::beam;
use crate::support::{cases, Case, Section};

/// `outline`, the corners in `radii` rounded: a radius and where it applies.
fn rounded(outline: &[[f64; 2]], radii: &[(f64, &[usize])]) -> Section {
    let mut corners: Vec<_> = outline.iter().map(|p| [p[0], p[1], 0.0]).collect();
    for (radius, places) in radii {
        for &i in *places {
            corners[i][2] = *radius;
        }
    }
    Section::rounded(&corners)
}

/// 200 x 400 mm, web 10 mm, flanges 20 mm.
const I: [[f64; 2]; 12] = [
    [-0.1, -0.2],
    [0.1, -0.2],
    [0.1, -0.18],
    [0.005, -0.18],
    [0.005, 0.18],
    [0.1, 0.18],
    [0.1, 0.2],
    [-0.1, 0.2],
    [-0.1, 0.18],
    [-0.005, 0.18],
    [-0.005, -0.18],
    [-0.1, -0.18],
];

fn i_shape() -> Case {
    beam(
        "I section",
        "IFCISHAPEPROFILEDEF(.AREA.,$,$,0.2,0.4,0.01,0.02,$,$,$)",
        Section::polygon(&I),
    )
}

fn i_shape_with_fillets() -> Case {
    beam(
        "I section with fillets",
        "IFCISHAPEPROFILEDEF(.AREA.,$,$,0.2,0.4,0.01,0.02,0.02,$,$)",
        rounded(&I, &[(0.02, &[3, 4, 9, 10])]),
    )
}

/// The radius of the flanges' inner edges is new in IFC4.
fn i_shape_with_all_radii() -> Case {
    beam(
        "I section with all radii",
        "IFCISHAPEPROFILEDEF(.AREA.,$,$,0.2,0.4,0.01,0.02,0.02,0.008,$)",
        rounded(&I, &[(0.02, &[3, 4, 9, 10]), (0.008, &[2, 5, 8, 11])]),
    )
}

/// 300 mm high, web 10 mm, below a flange of 200 x 20 mm, above 100 x 15 mm.
const UNEQUAL_I: [[f64; 2]; 12] = [
    [-0.1, -0.15],
    [0.1, -0.15],
    [0.1, -0.13],
    [0.005, -0.13],
    [0.005, 0.135],
    [0.05, 0.135],
    [0.05, 0.15],
    [-0.05, 0.15],
    [-0.05, 0.135],
    [-0.005, 0.135],
    [-0.005, -0.13],
    [-0.1, -0.13],
];

fn asymmetric_i_shape() -> Case {
    beam(
        "unequal I section",
        "IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,0.2,0.3,0.01,0.02,$,0.1,0.015,$,$,$,$,$)",
        Section::polygon(&UNEQUAL_I),
    )
}

fn asymmetric_i_shape_with_all_radii() -> Case {
    beam(
        "unequal I section with all radii",
        "IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,0.2,0.3,0.01,0.02,0.012,0.1,0.015,0.009,0.006,$,0.004,$)",
        rounded(
            &UNEQUAL_I,
            &[
                (0.012, &[3, 10]),
                (0.009, &[4, 9]),
                (0.006, &[2, 11]),
                (0.004, &[5, 8]),
            ],
        ),
    )
}

/// 200 mm high, 100 mm wide, 10 mm thick: the upright leg on the left.
const L: [[f64; 2]; 6] = [
    [-0.05, -0.1],
    [0.05, -0.1],
    [0.05, -0.09],
    [-0.04, -0.09],
    [-0.04, 0.1],
    [-0.05, 0.1],
];

fn l_shape() -> Case {
    beam(
        "L section",
        "IFCLSHAPEPROFILEDEF(.AREA.,$,$,0.2,0.1,0.01,$,$,$)",
        Section::polygon(&L),
    )
}

fn l_shape_with_all_radii() -> Case {
    beam(
        "L section with all radii",
        "IFCLSHAPEPROFILEDEF(.AREA.,$,$,0.2,0.1,0.01,0.012,0.006,$)",
        rounded(&L, &[(0.012, &[3]), (0.006, &[2, 4])]),
    )
}

/// Moved by 0.3, 0.1 and turned by 90 degrees: `(x, y)` goes to
/// `(0.3 - y, 0.1 + x)`.
fn l_shape_moved_and_turned() -> Case {
    let outline = L.map(|[x, y]| [0.3 - y, 0.1 + x]);
    let expected = Section::polygon(&outline).extruded(3.0);
    Case::new("L section, turned", Some(expected), |model, placement| {
        let at = model.add("IFCCARTESIANPOINT((0.3,0.1))");
        let x = model.add("IFCDIRECTION((0.0,1.0))");
        let position = model.add(&format!("IFCAXIS2PLACEMENT2D(#{at},#{x})"));
        let profile = model.add(&format!(
            "IFCLSHAPEPROFILEDEF(.AREA.,$,#{position},0.2,0.1,0.01,$,$,$)"
        ));
        let body = model.extruded(profile, [0.0, 0.0, 1.0], 3.0);
        model.product("IFCBEAM", placement, body)
    })
}

/// 200 mm high, flange 150 x 15 mm on top, web 10 mm.
const T: [[f64; 2]; 8] = [
    [-0.005, -0.1],
    [0.005, -0.1],
    [0.005, 0.085],
    [0.075, 0.085],
    [0.075, 0.1],
    [-0.075, 0.1],
    [-0.075, 0.085],
    [-0.005, 0.085],
];

fn t_shape() -> Case {
    beam(
        "T section",
        "IFCTSHAPEPROFILEDEF(.AREA.,$,$,0.2,0.15,0.01,0.015,$,$,$,$,$)",
        Section::polygon(&T),
    )
}

fn t_shape_with_all_radii() -> Case {
    beam(
        "T section with all radii",
        "IFCTSHAPEPROFILEDEF(.AREA.,$,$,0.2,0.15,0.01,0.015,0.01,0.005,0.003,$,$)",
        rounded(&T, &[(0.01, &[2, 7]), (0.005, &[3, 6]), (0.003, &[0, 1])]),
    )
}

/// 200 mm high, flanges 80 x 12 mm, web 10 mm on the left.
const U: [[f64; 2]; 8] = [
    [-0.04, -0.1],
    [0.04, -0.1],
    [0.04, -0.088],
    [-0.03, -0.088],
    [-0.03, 0.088],
    [0.04, 0.088],
    [0.04, 0.1],
    [-0.04, 0.1],
];

fn u_shape() -> Case {
    beam(
        "U section",
        "IFCUSHAPEPROFILEDEF(.AREA.,$,$,0.2,0.08,0.01,0.012,$,$,$)",
        Section::polygon(&U),
    )
}

fn u_shape_with_all_radii() -> Case {
    beam(
        "U section with all radii",
        "IFCUSHAPEPROFILEDEF(.AREA.,$,$,0.2,0.08,0.01,0.012,0.012,0.006,$)",
        rounded(&U, &[(0.012, &[3, 4]), (0.006, &[2, 5])]),
    )
}

/// 200 x 70 mm, 3 mm thick, the lips on the right 20 mm long from outside.
const C: [[f64; 2]; 12] = [
    [-0.035, -0.1],
    [0.035, -0.1],
    [0.035, -0.08],
    [0.032, -0.08],
    [0.032, -0.097],
    [-0.032, -0.097],
    [-0.032, 0.097],
    [0.032, 0.097],
    [0.032, 0.08],
    [0.035, 0.08],
    [0.035, 0.1],
    [-0.035, 0.1],
];

fn c_shape() -> Case {
    beam(
        "C section",
        "IFCCSHAPEPROFILEDEF(.AREA.,$,$,0.2,0.07,0.003,0.02,$)",
        Section::polygon(&C),
    )
}

/// The thickness is constant, so a corner of 4 mm inside has 7 mm outside.
fn c_shape_with_radius() -> Case {
    beam(
        "C section with radius",
        "IFCCSHAPEPROFILEDEF(.AREA.,$,$,0.2,0.07,0.003,0.02,0.004)",
        rounded(&C, &[(0.004, &[4, 5, 6, 7]), (0.007, &[0, 1, 10, 11])]),
    )
}

/// 200 mm high, web 10 mm in the middle, flanges 80 x 12 mm measured over the
/// web: the lower one to the right, the upper one to the left.
const Z: [[f64; 2]; 8] = [
    [-0.005, -0.1],
    [0.075, -0.1],
    [0.075, -0.088],
    [0.005, -0.088],
    [0.005, 0.1],
    [-0.075, 0.1],
    [-0.075, 0.088],
    [-0.005, 0.088],
];

fn z_shape() -> Case {
    beam(
        "Z section",
        "IFCZSHAPEPROFILEDEF(.AREA.,$,$,0.2,0.08,0.01,0.012,$,$)",
        Section::polygon(&Z),
    )
}

fn z_shape_with_all_radii() -> Case {
    beam(
        "Z section with all radii",
        "IFCZSHAPEPROFILEDEF(.AREA.,$,$,0.2,0.08,0.01,0.012,0.012,0.006)",
        rounded(&Z, &[(0.012, &[3, 7]), (0.006, &[2, 6])]),
    )
}

cases![
    i_shape,
    i_shape_with_fillets,
    asymmetric_i_shape,
    l_shape,
    l_shape_with_all_radii,
    l_shape_moved_and_turned,
    t_shape,
    t_shape_with_all_radii,
    u_shape,
    u_shape_with_all_radii,
    c_shape;
    // The flanges of the Z touch its web only at a point and point the wrong
    // way; its radii, that of the C and those of the I flanges are not read.
    wrong_on_main:
    z_shape,
    z_shape_with_all_radii,
    c_shape_with_radius,
    i_shape_with_all_radii,
    asymmetric_i_shape_with_all_radii,
];

/// In IFC2X3 the last value of the unequal I is `CentreOfGravityInY`, measured
/// from the middle of the height. IFC4 has the radius of the lower flange's
/// edges in its place, and 42 mm would round a flange 15 mm thick away.
///
/// Areas times heights of the lower flange, the upper one and the web:
/// -0.0015 x 0.1425 + 0.004 x 0.14 - 0.00265 x 0.0025 = 0.000339625, over the
/// area of 0.00815 it is 0.0416718 m.
#[test]
fn centre_of_gravity_in_ifc2x3_is_no_radius() {
    let mut outline = UNEQUAL_I.map(|[x, y]| [x, -y]);
    outline.reverse();
    beam(
        "unequal I section, IFC2X3",
        "IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,0.1,0.3,0.01,0.015,$,0.2,0.02,$,0.0416718)",
        Section::polygon(&outline),
    )
    .as_ifc2x3()
    .check();
}
