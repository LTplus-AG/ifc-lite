// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A thin wall with a window, far from the other walls of its model, is cut
//! as it is near them. With absolute f32 positions, the native default, the
//! cut reads the f32 spacing at the wall's coordinates as noise. At 50 km
//! that is more than half of a 20 mm wall: 0.118 m³ were left of 0.220 m³.

use ifc_lite_processing::{process, MeshData, ProcessingRequest};
use ifc_lite_testkit::mesh::{open_edges, signed_volume, Key};

/// Walls 4 m long and 3 m high, one per x, each with a window of 1 m by 1 m
/// through it. The wall at `far` is turned by `angle` in plan.
fn model(xs: &[f64], far: f64, thickness: f64, angle: f64) -> String {
    let mut data = String::from(
        "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#2=IFCUNITASSIGNMENT((#1));\n\
         #3=IFCPROJECT('0000000000000000000000',$,$,$,$,$,$,$,#2);\n#4=IFCDIRECTION((0.,0.,1.));\n\
         #5=IFCCARTESIANPOINT((0.,0.,0.));\n#6=IFCAXIS2PLACEMENT3D(#5,$,$);\n\
         #7=IFCCARTESIANPOINT((0.3,0.,1.));\n#8=IFCAXIS2PLACEMENT3D(#7,$,$);\n",
    );
    data.push_str(&format!(
        "#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,{thickness:?});\n#11=IFCEXTRUDEDAREASOLID(#10,#6,#4,3.);\n\
         #12=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#11));\n#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));\n\
         #20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,{thickness:?});\n#21=IFCEXTRUDEDAREASOLID(#20,#8,#4,1.);\n\
         #22=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#21));\n#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));\n",
    ));
    for (i, &x) in xs.iter().enumerate() {
        let b = 100 + 10 * i;
        let turn = if x == far { angle } else { 0.0 };
        data.push_str(&format!(
            "#{}=IFCCARTESIANPOINT(({x:?},0.,0.));\n#{}=IFCDIRECTION(({:?},{:?},0.));\n\
             #{}=IFCAXIS2PLACEMENT3D(#{b},#4,#{});\n#{}=IFCLOCALPLACEMENT($,#{});\n\
             #{}=IFCWALL('1{i:0>21}',$,$,$,$,#{},#13,$,$);\n\
             #{}=IFCOPENINGELEMENT('2{i:0>21}',$,$,$,$,#{},#23,$,$);\n\
             #{}=IFCRELVOIDSELEMENT('3{i:0>21}',$,$,$,#{},#{});\n",
            b, b + 1, turn.cos(), turn.sin(), b + 2, b + 1, b + 3, b + 2, b + 4, b + 3, b + 5, b + 3, b + 6, b + 4,
            b + 5,
        ));
    }
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{data}ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn centre_x(mesh: &MeshData) -> f64 {
    let xs = || mesh.positions.chunks_exact(3).map(|p| f64::from(p[0]) + mesh.origin[0]);
    (xs().fold(f64::INFINITY, f64::min) + xs().fold(f64::NEG_INFINITY, f64::max)) / 2.0
}

#[test]
fn a_thin_wall_far_from_the_others_keeps_its_volume() {
    // One wall near the origin puts the frame on the far one, three keep it
    // near the origin, without an offset.
    for near in [&[0.0][..], &[0.0, 5.0, 10.0]] {
        for (far, thickness) in [(50_000.0, 0.02), (12_000.0, 0.005)] {
            for angle in [0.0, 0.5] {
                let context = format!("{} near, {thickness} m at {far} m, turned {angle}", near.len());
                let xs = [near, &[far]].concat();
                let result = process(model(&xs, far, thickness, angle).as_bytes(), &ProcessingRequest::full_pass(), &mut ());
                let walls: Vec<_> = result.meshes.iter().filter(|m| m.ifc_type == "IfcWall").collect();
                assert_eq!(walls.len(), xs.len(), "{context}");
                let centres: Vec<f64> = walls.iter().map(|wall| centre_x(wall)).collect();
                let span = centres.iter().fold(f64::NEG_INFINITY, |a, &b| a.max(b))
                    - centres.iter().fold(f64::INFINITY, |a, &b| a.min(b));
                assert!((span - far).abs() < 1e-3, "{context}: the walls lie {span} m apart");
                // Wall minus window, by hand.
                let expected = (4.0 * 3.0 - 1.0 * 1.0) * thickness;
                for wall in walls {
                    let volume = signed_volume(&wall.positions, &wall.indices);
                    assert!((volume / expected - 1.0).abs() < 0.01, "{context}: {volume} m3, expected {expected}");
                    assert_eq!(open_edges(&wall.positions, &wall.indices, Key::Bits), 0, "{context}");
                }
            }
        }
    }
}
