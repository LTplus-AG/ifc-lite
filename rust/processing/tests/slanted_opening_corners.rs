// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #16018: a four-cornered opening that is not quite a rectangle was cut as one when
//! its slant stayed under 1 % of the side. Every authored corner must survive.

use ifc_lite_processing::{process, ProcessingRequest};

/// Kernel grid, in metres: how far a cut vertex may lie from its source.
/// A box may miss a corner by one grid step and the exact cut by 0.87 (half a
/// step per axis, in 3D); 1.5 leaves room for f32 output.
const GRID: f64 = 1.0 / 65_536.0;

/// A 0.2 m slab with one opening through it, written in `unit` metres.
fn model(slab: f64, hole: &[[f64; 2]; 4], unit: f64) -> String {
    let ring = |first: usize, p: &[[f64; 2]; 4]| -> String {
        let points: String = p
            .iter()
            .enumerate()
            .map(|(i, p)| format!("#{}=IFCCARTESIANPOINT(({:?},{:?}));\n", first + i, p[0] / unit, p[1] / unit))
            .collect();
        format!(
            "{points}#{}=IFCPOLYLINE((#{first},#{},#{},#{},#{first}));\n#{}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{});\n",
            first + 4, first + 1, first + 2, first + 3, first + 5, first + 4
        )
    };
    let length = if unit == 1.0 { "$" } else { ".MILLI." };
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((0.,0.,1.));\n#4=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
         #5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);\n#6=IFCSIUNIT(*,.LENGTHUNIT.,{length},.METRE.);\n\
         #7=IFCUNITASSIGNMENT((#6));\n#8=IFCPROJECT('0000000000000000000001',$,'p',$,$,$,$,(#5),#7);\n#9=IFCLOCALPLACEMENT($,#4);\n\
         {}{}\
         #40=IFCEXTRUDEDAREASOLID(#25,#4,#2,{thick:?});\n#41=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#40));\n\
         #42=IFCPRODUCTDEFINITIONSHAPE($,$,(#41));\n#100=IFCSLAB('0000000000000000000002',$,'slab',$,$,#9,#42,$,.FLOOR.);\n\
         #50=IFCEXTRUDEDAREASOLID(#35,#4,#2,{thick:?});\n#51=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#50));\n\
         #52=IFCPRODUCTDEFINITIONSHAPE($,$,(#51));\n#53=IFCOPENINGELEMENT('0000000000000000000003',$,'o',$,$,#9,#52,$,.OPENING.);\n\
         #54=IFCRELVOIDSELEMENT('0000000000000000000004',$,$,$,#100,#53);\nENDSEC;\nEND-ISO-10303-21;\n",
        ring(20, &[[0.0, 0.0], [slab, 0.0], [slab, slab], [0.0, slab]]),
        ring(30, hole),
        thick = 0.2 / unit,
    )
}

/// The authored corner, on either face, furthest from any slab vertex.
fn largest_gap(slab: f64, hole: &[[f64; 2]; 4], unit: f64) -> f64 {
    let result = process(model(slab, hole, unit).as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    let vertices: Vec<[f64; 3]> = result
        .meshes
        .iter()
        .filter(|m| m.express_id == 100)
        .flat_map(|m| m.positions.chunks_exact(3).map(|p| [0, 1, 2].map(|k| f64::from(p[k]) + m.origin[k])))
        .map(|p| result.frame.to_world(p))
        .collect();
    hole.iter()
        .flat_map(|p| [[p[0], p[1], 0.0], [p[0], p[1], 0.2]])
        .map(|c| {
            vertices
                .iter()
                .map(|v| ((v[0] - c[0]).powi(2) + (v[1] - c[1]).powi(2) + (v[2] - c[2]).powi(2)).sqrt())
                .fold(f64::MAX, f64::min)
        })
        .fold(0.0, f64::max)
}

#[test]
fn a_slanted_opening_keeps_its_corners() {
    // Sizes and slants around the old 1 % limit, on a 1 m and on a 10 m opening.
    for unit in [1.0, 0.001] {
        for size in [1.0, 10.0] {
            for slant in [1.6e-5, 1.6e-4, 5.0e-3, 9.0e-3, 2.0e-2] {
                let (a, s) = (size, slant * size);
                let hole = [[a, a], [2.0 * a, a], [2.0 * a, 2.0 * a], [a + s, 2.0 * a]];
                let gap = largest_gap(3.0 * size, &hole, unit);
                assert!(gap <= 1.5 * GRID, "unit {unit}, {size} m, slant {} mm: corner {} mm off", s * 1e3, gap * 1e3);
            }
        }
    }
}

#[test]
fn a_parallelogram_keeps_its_corners() {
    // Equal opposite sides, so only the angle tells it from a rectangle. Both
    // stay under the old limit: 110 mm over 11.13 m, 9 mm over 1 m.
    for unit in [1.0, 0.001] {
        for (width, length, slant) in [(1.0, 11.13, 0.11), (1.0, 1.0, 0.009)] {
            let hole = [[1.0, 1.0], [1.0 + width, 1.0], [1.0 + width + slant, 1.0 + length], [1.0 + slant, 1.0 + length]];
            let gap = largest_gap(length + 2.0, &hole, unit);
            assert!(gap <= 1.5 * GRID, "unit {unit}, {width} x {length} m: corner {} mm off", gap * 1e3);
        }
    }
}

#[test]
fn a_real_rectangle_keeps_its_corners_at_any_turn() {
    for degrees in [0.0_f64, 0.01, 7.0, 45.0] {
        let (sin, cos) = degrees.to_radians().sin_cos();
        let hole = [[-0.6, -0.4], [0.6, -0.4], [0.6, 0.4], [-0.6, 0.4]].map(|[x, y]| [2.0 + x * cos - y * sin, 2.0 + x * sin + y * cos]);
        let gap = largest_gap(4.0, &hole, 1.0);
        assert!(gap <= 1.5 * GRID, "{degrees} degrees: corner {} mm off", gap * 1e3);
    }
}
