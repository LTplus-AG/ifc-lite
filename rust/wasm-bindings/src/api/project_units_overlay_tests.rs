// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14634: grid lines and alignments of the 3D view are drawn in the units of
//! the project they belong to.

#[path = "../../../processing/tests/common/mixed_unit_drawings_14634.rs"]
mod mixed_unit_drawings;
#[path = "../../../processing/tests/common/mixed_units_14634.rs"]
mod mixed_units;

use super::super::alignment_lines::extract_alignment_line_vertices;
use super::super::grid_lines::extract_grid_axes;
use mixed_unit_drawings::{drawn, with_drawings, ALIGNMENT, GRID};
use mixed_units::{id, with_a_refused_unit, Units, METRE, METRE_DEGREE, MILLIMETRE_DEGREE};

const PAIRS: [[Units; 2]; 4] = [
    [METRE, MILLIMETRE_DEGREE],
    [MILLIMETRE_DEGREE, METRE],
    [METRE, METRE_DEGREE],
    [METRE_DEGREE, METRE],
];

#[test]
fn grid_axes_are_drawn_in_the_units_of_their_project() {
    for units in PAIRS {
        let axes = extract_grid_axes(&drawn(units), None);
        for project in [0, 1] {
            let axis = axes.iter().find(|axis| axis.grid_id == id(project, GRID)).expect("an axis");
            let length = axis.end[0] - axis.start[0];
            assert!((length - 10.0).abs() < 1e-3, "{units:?}: the axis of project {project} is {length} m long");
        }
    }
}

/// The file with the alignment of one project only, so its lines are known.
fn aligned(units: [Units; 2], project: usize) -> String {
    let other = format!("#{}=IFCALIGNMENT(", id(1 - project, ALIGNMENT));
    let file = drawn(units);
    let (before, rest) = file.split_once(&other).expect("the other alignment");
    let (_, after) = rest.split_once(";\n").expect("the end of its record");
    format!("{before}{after}")
}

#[test]
fn alignments_are_drawn_in_the_units_of_their_project() {
    for units in PAIRS {
        for project in [0, 1] {
            let vertices = extract_alignment_line_vertices(&aligned(units, project), None);
            assert!(!vertices.is_empty(), "{units:?}: the alignment of project {project} is missing");
            let extent = |axis: usize| {
                let along = || vertices.iter().skip(axis).step_by(3).copied();
                along().fold(f32::NEG_INFINITY, f32::max) - along().fold(f32::INFINITY, f32::min)
            };
            // A quarter circle in plan: x and z of the renderer.
            for axis in [0, 2] {
                let size = extent(axis);
                assert!((size - 100.0).abs() < 0.1, "{units:?}: the alignment of project {project} spans {size} m");
            }
        }
    }
}

#[test]
fn a_refused_unit_leaves_out_the_axes_of_its_own_project() {
    let file = with_drawings(&with_a_refused_unit(), [METRE, MILLIMETRE_DEGREE]);
    let grids: Vec<u32> = extract_grid_axes(&file, None).iter().map(|axis| axis.grid_id).collect();
    assert_eq!(grids, [id(0, GRID)]);
}
