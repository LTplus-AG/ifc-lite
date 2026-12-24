// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcAdvancedBrep`: solids whose faces lie on planes and cylinders. Each is
//! also an extrusion, whose exact measures are known; the round edges where a
//! cap meets a cylinder have to be divided alike on both sides, or the solid
//! is open there.

use super::advanced_writer::{prism, Contour, Side};
use crate::openings::rectangle;
use crate::support::{cases, Case, Section, P2};
use std::f64::consts::FRAC_PI_2;

fn solid(name: &str, contours: Vec<Contour>, section: Section, height: f64) -> Case {
    let expected = section.extruded(height);
    Case::new(name, Some(expected), move |model, placement| {
        let body = prism(model, &contours, height);
        model.product("IFCMEMBER", placement, body)
    })
}

fn straight(outline: &[P2]) -> Contour {
    outline.iter().map(|&p| (p, Side::Line)).collect()
}

/// A circle around the origin of one arc, which begins and ends at (r, 0).
fn circle(r: f64, ccw: bool) -> Contour {
    let centre = [0.0; 2];
    vec![([r, 0.0], Side::Arc { centre, ccw })]
}

const L: [P2; 6] = [
    [0.1, 0.1],
    [0.7, 0.1],
    [0.7, 0.3],
    [0.3, 0.3],
    [0.3, 0.5],
    [0.1, 0.5],
];

fn flat_faces_only() -> Case {
    let section = Section::polygon(&L);
    solid("advanced B-rep: L", vec![straight(&L)], section, 0.8)
}

/// The side is one face that meets itself at a seam.
fn a_cylinder_with_a_seam() -> Case {
    solid(
        "advanced B-rep: cylinder with a seam",
        vec![circle(0.5, true)],
        Section::circle(0.5),
        1.0,
    )
}

/// The side is two half cylinders, as most programs write it.
fn a_cylinder_in_two_halves() -> Case {
    let arc = Side::Arc {
        centre: [0.0; 2],
        ccw: true,
    };
    solid(
        "advanced B-rep: cylinder in two halves",
        vec![vec![([0.5, 0.0], arc), ([-0.5, 0.0], arc)]],
        Section::circle(0.5),
        1.0,
    )
}

/// Two flat sides, one round.
fn a_quarter_cylinder() -> Case {
    let arc = Side::Arc {
        centre: [0.0; 2],
        ccw: true,
    };
    let contour = vec![
        ([0.0, 0.0], Side::Line),
        ([0.8, 0.0], arc),
        ([0.0, 0.8], Side::Line),
    ];
    solid(
        "advanced B-rep: quarter cylinder",
        vec![contour],
        Section::ring_piece(0.0, 0.8, FRAC_PI_2),
        0.4,
    )
}

/// 0.6 x 0.4 m with corners of radius 0.1 m: four flat sides, four round.
fn a_box_with_round_corners() -> Case {
    let (x, y, r) = (0.3, 0.2, 0.1);
    let arc = |cx: f64, cy: f64| Side::Arc {
        centre: [cx, cy],
        ccw: true,
    };
    let contour = vec![
        ([r - x, -y], Side::Line),
        ([x - r, -y], arc(x - r, r - y)),
        ([x, r - y], Side::Line),
        ([x, y - r], arc(x - r, y - r)),
        ([x - r, y], Side::Line),
        ([r - x, y], arc(r - x, y - r)),
        ([-x, y - r], Side::Line),
        ([-x, r - y], arc(r - x, r - y)),
    ];
    let corners = rectangle([-x, -y], [x, y]);
    let rounded: Vec<_> = corners.iter().map(|p| [p[0], p[1], r]).collect();
    solid(
        "advanced B-rep: round corners",
        vec![contour],
        Section::rounded(&rounded),
        0.5,
    )
}

/// The hole's side is a cylinder that is passed on its inside.
fn a_plate_with_a_round_hole() -> Case {
    let plate = rectangle([-0.5, -0.4], [0.5, 0.4]);
    solid(
        "advanced B-rep: plate with a round hole",
        vec![straight(&plate), circle(0.2, false)],
        Section::polygon(&plate).without(Section::circle(0.2)),
        0.1,
    )
}

fn a_tube() -> Case {
    solid(
        "advanced B-rep: tube",
        vec![circle(0.5, true), circle(0.4, false)],
        Section::circle(0.5).without(Section::circle(0.4)),
        1.0,
    )
}

cases![
    flat_faces_only,
    a_quarter_cylinder,
    a_box_with_round_corners,
    a_plate_with_a_round_hole,
    a_tube;
    // Open edges between the caps and the side.
    wrong_on_main:
    a_cylinder_with_a_seam,
    a_cylinder_in_two_halves,
];
