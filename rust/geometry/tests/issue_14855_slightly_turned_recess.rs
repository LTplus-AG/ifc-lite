// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14855: a recess turned by up to 0.057° against its extruded wall was cut
//! parallel to the wall. The wall is 4 x 0.2 x 3 m. The recess is 50 mm deep in
//! the middle and turned about its own centre, which lies on the wall's face.

mod voids_common;

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh, RouterConfig};
use voids_common::production::build_void_index_like_production;

const DEPTH: f64 = 0.05;
const MIDDLE: f64 = 2.0;
/// Over the 0.10 mm of #14843, under the smallest error asserted here.
const ALLOWED: f64 = 1.5e-4;

fn model(width: f64, degrees: f64) -> String {
    let (sin, cos) = degrees.to_radians().sin_cos();
    // The extrusion starts DEPTH before the centre and runs along (-sin, cos).
    let start = [MIDDLE + DEPTH * sin, -DEPTH * cos];
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0SlightTurn00000000001',$,'P',$,$,$,$,(#10),#7);\n#7=IFCUNITASSIGNMENT((#8));\n\
         #8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);\n\
         #11=IFCAXIS2PLACEMENT3D(#12,$,$);\n#12=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);\n\
         #14=IFCDIRECTION((0.,0.,1.));\n#23=IFCLOCALPLACEMENT($,#11);\n\
         #60=IFCCARTESIANPOINT((2.,0.1));\n#61=IFCAXIS2PLACEMENT2D(#60,$);\n\
         #62=IFCRECTANGLEPROFILEDEF(.AREA.,$,#61,4.,0.2);\n#63=IFCEXTRUDEDAREASOLID(#62,#11,#14,3.);\n\
         #50=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#63));\n#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));\n\
         #100=IFCWALL('0SlightTurn00000000002',$,'Wall',$,$,#23,#51,$,$);\n\
         #110=IFCCARTESIANPOINT(({x:?},{y:?},1.5));\n#113=IFCDIRECTION(({across:?},{cos:?},0.));\n\
         #114=IFCDIRECTION(({cos:?},{sin:?},0.));\n#111=IFCAXIS2PLACEMENT3D(#110,#113,#114);\n\
         #112=IFCLOCALPLACEMENT(#23,#111);\n\
         #120=IFCCARTESIANPOINT((0.,0.));\n#121=IFCAXIS2PLACEMENT2D(#120,$);\n\
         #122=IFCRECTANGLEPROFILEDEF(.AREA.,$,#121,{width:?},1.);\n#123=IFCEXTRUDEDAREASOLID(#122,#11,#14,{length:?});\n\
         #124=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#123));\n#125=IFCPRODUCTDEFINITIONSHAPE($,$,(#124));\n\
         #200=IFCOPENINGELEMENT('0SlightTurn00000000003',$,'Recess',$,$,#112,#125,$,.RECESS.);\n\
         #300=IFCRELVOIDSELEMENT('0SlightTurn00000000004',$,$,$,#100,#200);\nENDSEC;\nEND-ISO-10303-21;\n",
        x = start[0], y = start[1], across = -sin, length = 2.0 * DEPTH,
    )
}

fn cut(content: &str, local_frame: bool) -> Mesh {
    let voids = build_void_index_like_production(content);
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let host = decoder.decode_by_id(100).unwrap();
    let router =
        GeometryRouter::from_config(RouterConfig { local_frame: Some(local_frame), ..RouterConfig::default() });
    router.process_element_with_voids(&host, &mut decoder, &voids).expect("the wall meshes")
}

/// `(x, depth)` of every corner on the recess floor.
fn floor(mesh: &Mesh) -> Vec<(f64, f64)> {
    mesh.positions
        .chunks_exact(3)
        .map(|p| (mesh.origin[0] + f64::from(p[0]), mesh.origin[1] + f64::from(p[1])))
        .filter(|(_, y)| (0.03..0.07).contains(y))
        .collect()
}

#[test]
fn the_floor_follows_a_slight_turn_of_the_recess() {
    let mut failures = Vec::new();
    for width in [1.0, 3.0] {
        for turn in [0.0, 0.02, 0.03, 0.05, 0.057, 0.058, 0.1] {
            for degrees in if turn == 0.0 { vec![0.0] } else { vec![turn, -turn] } {
                for local_frame in [false, true] {
                    let floor = floor(&cut(&model(width, degrees), local_frame));
                    let (sin, cos) = f64::to_radians(degrees).sin_cos();
                    let depth = |x: f64| DEPTH / cos + (x - MIDDLE) * sin / cos;
                    let ends = [-0.5, 0.5].map(|side| MIDDLE + side * width);
                    let reached = ends.iter().all(|end| floor.iter().any(|(x, _)| (x - end).abs() < 1.0e-3));
                    let worst = floor.iter().map(|&(x, y)| y - depth(x)).fold(0.0, |a: f64, b| {
                        if b.abs() > a.abs() { b } else { a }
                    });
                    let line = format!(
                        "{width} m turned {degrees}°, local_frame={local_frame}: floor off by {:+.3} mm, both ends {reached}",
                        worst * 1.0e3
                    );
                    println!("[#14855] {line}");
                    if !reached || worst.abs() > ALLOWED {
                        failures.push(line);
                    }
                }
            }
        }
    }
    assert!(failures.is_empty(), "{} cuts:\n{}", failures.len(), failures.join("\n"));
}
