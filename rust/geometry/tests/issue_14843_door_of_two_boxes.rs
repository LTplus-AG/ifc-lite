// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A door drawn as two boxes, one through the wall and one in front of it, that
//! touch on the wall's face. The parametric box cut puts every face on the kernel's
//! grid, 0.14 l off for this wall. It leaves such a wall to the later stages, which
//! keep the faces where the file has them.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::rect_fast::param_set_enabled_override;
use ifc_lite_geometry::{GeometryRouter, Mesh};
use rustc_hash::FxHashMap;
use std::fmt::Write;

const WALL: [f64; 3] = [7.11, 0.24, 2.5];
const DOOR: [f64; 2] = [0.885, 2.01];

/// The wall and the two doors of AC20-FZK-Haus #18698. `boxes` are the depths of
/// the boxes of each door, from the wall's front at 0 to its back at 0.24.
fn wall_with_doors(boxes: &[(f64, f64)]) -> String {
    let mut ifc = String::from(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n\
         #5=IFCCARTESIANPOINT((0.,0.,0.));\n#6=IFCDIRECTION((0.,0.,1.));\n#7=IFCDIRECTION((1.,0.,0.));\n\
         #8=IFCAXIS2PLACEMENT3D(#5,#6,#7);\n#10=IFCUNITASSIGNMENT((#11));\n\
         #11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#8,$);\n\
         #1=IFCPROJECT('0proj0000000000000001',$,'P',$,$,$,$,(#20),#10);\n\
         #30=IFCLOCALPLACEMENT($,#31);\n#31=IFCAXIS2PLACEMENT3D(#32,#6,#7);\n\
         #32=IFCCARTESIANPOINT((0.,5.75,0.));\n#40=IFCCARTESIANPOINT((3.855,0.12));\n\
         #42=IFCAXIS2PLACEMENT2D(#40,$);\n#43=IFCRECTANGLEPROFILEDEF(.AREA.,'',#42,7.11,0.24);\n\
         #44=IFCEXTRUDEDAREASOLID(#43,#8,#6,2.5);\n\
         #45=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#44));\n\
         #46=IFCPRODUCTDEFINITIONSHAPE($,$,(#45));\n\
         #50=IFCWALLSTANDARDCASE('wall000000000000000001',$,'wall',$,$,#30,#46,$);\n\
         #60=IFCDIRECTION((0.,1.,0.));\n#61=IFCCARTESIANPOINT((0.,0.));\n#62=IFCAXIS2PLACEMENT2D(#61,$);\n\
         #63=IFCRECTANGLEPROFILEDEF(.AREA.,'',#62,0.885,2.01);\n",
    );
    for (door, x) in [(100, 5.66), (200, 2.05)] {
        let mut solids = Vec::new();
        for (n, (from, to)) in boxes.iter().enumerate() {
            let id = door + 3 * n;
            writeln!(ifc, "#{id}=IFCCARTESIANPOINT(({x:?},{from:?},1.005));").unwrap();
            writeln!(ifc, "#{}=IFCAXIS2PLACEMENT3D(#{id},#60,#7);", id + 1).unwrap();
            writeln!(ifc, "#{}=IFCEXTRUDEDAREASOLID(#63,#{},#6,{:?});", id + 2, id + 1, to - from).unwrap();
            solids.push(format!("#{}", id + 2));
        }
        let (body, shape, opening) = (door + 90, door + 91, door + 92);
        writeln!(ifc, "#{body}=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',({}));", solids.join(",")).unwrap();
        writeln!(ifc, "#{shape}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{body}));").unwrap();
        writeln!(ifc, "#{opening}=IFCOPENINGELEMENT('open000000000000000{door}',$,'',$,$,#30,#{shape},$);").unwrap();
        writeln!(ifc, "#{}=IFCRELVOIDSELEMENT('void000000000000000{door}',$,$,$,#50,#{opening});", door + 93).unwrap();
    }
    ifc.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    ifc
}

/// The finished wall, with or without the parametric box cut, and whether that made it.
fn finish(ifc: &str, box_cut: bool) -> (Mesh, bool) {
    param_set_enabled_override(Some(box_cut));
    let mut decoder = EntityDecoder::with_index(ifc, build_entity_index(ifc));
    let router = GeometryRouter::with_units(ifc, &mut decoder);
    let wall = decoder.decode_by_id(50).expect("wall");
    let voids: FxHashMap<u32, Vec<u32>> = [(50, vec![192, 292])].into_iter().collect();
    ifc_lite_geometry::rect_fast::take_param_fires();
    let mesh = router.process_element_with_voids(&wall, &mut decoder, &voids).expect("cut wall");
    let fired = ifc_lite_geometry::rect_fast::take_param_fires() > 0;
    param_set_enabled_override(None);
    (mesh, fired)
}

fn volume(mesh: &Mesh) -> f64 {
    let corner = |i: u32| -> [f64; 3] { std::array::from_fn(|k| f64::from(mesh.positions[3 * i as usize + k])) };
    let six: f64 = mesh.indices.chunks_exact(3)
        .map(|t| {
            let (a, b, c) = (corner(t[0]), corner(t[1]), corner(t[2]));
            a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])
        })
        .sum();
    six / 6.0
}

/// One test, since the switch of the box cut holds for the whole process.
#[test]
fn a_door_of_two_touching_boxes_keeps_the_wall_as_authored() {
    let authored = WALL.iter().product::<f64>() - 2.0 * DOOR[0] * DOOR[1] * WALL[1];

    // One box per door, past both faces: the box cut takes the wall, so it can.
    let (_, fired) = finish(&wall_with_doors(&[(-0.24, 0.48)]), true);
    assert!(fired, "a door of one box");

    let (through, front) = ((0.0, 0.24), (-0.24, 0.0));
    for boxes in [[through, front], [front, through]] {
        let ifc = wall_with_doors(&boxes);
        let (mesh, fired) = finish(&ifc, true);
        assert!(!fired, "{boxes:?}: the box cut took it");
        let error = volume(&mesh) - authored;
        assert!(error.abs() < 2.0e-5, "{boxes:?}: {error} m³ off the file");
        let (later, _) = finish(&ifc, false);
        assert!(
            mesh.positions == later.positions && mesh.indices == later.indices && mesh.origin == later.origin,
            "{boxes:?}: not the wall of the later stages"
        );
    }
}
