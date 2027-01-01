// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #13373: two broken point lists were drawn as a wrong shape, with nothing
//! counted. A profile's 2D point list dropped a row it could not read, so later
//! indices named the wrong points, and a B-spline surface without control
//! points was drawn as triangles at the origin. Both are refused and counted.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::GeometryRouter;

/// The triangle corners drawn (none for a refusal) and the refusals counted for
/// product #100, whose one representation item is #1.
fn wall(item: &str) -> (Vec<[f64; 3]>, Vec<(String, u64)>) {
    let content = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #100=IFCWALL('0000000000000000000000',$,$,$,$,$,#101,$,$);\n\
         #101=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));\n\
         #102=IFCSHAPEREPRESENTATION($,'Body','SolidModel',(#1));\n{item}ENDSEC;\nEND-ISO-10303-21;\n"
    );
    let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
    let router = GeometryRouter::new();
    let wall = decoder.decode_by_id(100).expect("decode");
    let mut corners = Vec::new();
    if let Ok(parts) = router.process_element_with_submeshes(&wall, &mut decoder) {
        for mesh in parts.sub_meshes.iter().map(|part| &part.mesh) {
            corners.extend(mesh.indices.iter().map(|&i| {
                let at = i as usize * 3;
                std::array::from_fn(|axis| mesh.origin[axis] + f64::from(mesh.positions[at + axis]))
            }));
        }
    }
    (corners, router.take_unsupported_items().into_iter().collect())
}

/// A 4 x 3 x 1 box. Its outline names rows 1, 3, 4 and 5 of `points`; row 2 is
/// not on it.
fn prism(points: &str) -> String {
    format!(
        "#1=IFCEXTRUDEDAREASOLID(#2,#5,#6,1.);\n#2=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#3);\n\
         #3=IFCINDEXEDPOLYCURVE(#4,(IFCLINEINDEX((1,3,4,5,1))),.F.);\n\
         #4=IFCCARTESIANPOINTLIST2D(({points}));\n\
         #5=IFCAXIS2PLACEMENT3D(#7,$,$);\n#6=IFCDIRECTION((0.,0.,1.));\n#7=IFCCARTESIANPOINT((0.,0.,0.));\n"
    )
}

/// The box with `row` as its unused second row.
fn prism_with_row(row: &str) -> String {
    prism(&format!("(0.,0.),{row},(4.,0.),(4.,3.),(0.,3.)"))
}

/// Rows that do not start with two numbers.
const BAD_ROWS: [&str; 5] = ["(9.)", "()", "$", "(9.,'x')", "(9.,$,9.)"];

/// A third value moves no point, so the profile is drawn as if it were absent.
#[test]
fn a_third_value_in_a_2d_point_row_still_draws_the_shape_13373() {
    let (plain, counted) = wall(&prism_with_row("(9.,9.)"));
    assert_eq!((plain.len() / 3, counted), (12, vec![]), "control: the box is drawn");
    for (axis, size) in [4.0, 3.0, 1.0].into_iter().enumerate() {
        let low = plain.iter().map(|p| p[axis]).fold(f64::INFINITY, f64::min);
        let high = plain.iter().map(|p| p[axis]).fold(f64::NEG_INFINITY, f64::max);
        assert!(low.abs() < 1e-5 && (high - size).abs() < 1e-5, "control: axis {axis} spans {low}..{high}");
    }
    for points in [
        "(0.,0.),(9.,9.,7.),(4.,0.),(4.,3.),(0.,3.)",
        "(0.,0.),(9.,9.),(4.,0.,7.),(4.,3.),(0.,3.)",
        "(0.,0.,7.),(9.,9.,7.),(4.,0.,7.),(4.,3.,7.),(0.,3.,7.)",
    ] {
        assert_eq!(wall(&prism(points)), (plain.clone(), vec![]), "{points}");
    }
}

/// Dropping the row moved rows 3 to 5 up by one and drew a triangular prism.
#[test]
fn a_short_2d_point_row_refuses_the_profile_13373() {
    for row in BAD_ROWS {
        let (corners, _) = wall(&prism_with_row(row));
        assert!(corners.is_empty(), "row {row}: {} triangles drawn", corners.len() / 3);
    }
}

#[test]
fn a_refused_2d_point_list_is_counted_13373() {
    for row in BAD_ROWS {
        let (_, counted) = wall(&prism_with_row(row));
        assert_eq!(counted, [("IfcExtrudedAreaSolid".to_string(), 1)], "row {row}");
    }
}

/// A brep of two square faces: #3 on a plane, #4 on a B-spline surface with
/// the control points `net`.
fn brep(net: &str) -> String {
    format!(
        "#1=IFCADVANCEDBREP(#2);\n#2=IFCCLOSEDSHELL((#3,#4));\n\
         #3=IFCADVANCEDFACE((#5),#21,.T.);\n#4=IFCADVANCEDFACE((#6),#22,.T.);\n\
         #5=IFCFACEOUTERBOUND(#7,.T.);\n#6=IFCFACEOUTERBOUND(#8,.T.);\n\
         #7=IFCPOLYLOOP((#11,#12,#13,#14));\n#8=IFCPOLYLOOP((#11,#12,#15,#16));\n\
         #11=IFCCARTESIANPOINT((0.,0.,0.));\n#12=IFCCARTESIANPOINT((4.,0.,0.));\n\
         #13=IFCCARTESIANPOINT((4.,4.,0.));\n#14=IFCCARTESIANPOINT((0.,4.,0.));\n\
         #15=IFCCARTESIANPOINT((4.,0.,4.));\n#16=IFCCARTESIANPOINT((0.,0.,4.));\n\
         #21=IFCPLANE(#23);\n#23=IFCAXIS2PLACEMENT3D(#11,$,$);\n{}",
        surface(22, net)
    )
}

fn surface(id: u32, net: &str) -> String {
    format!(
        "#{id}=IFCBSPLINESURFACEWITHKNOTS(1,1,{net},.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);\n"
    )
}

#[test]
fn a_bspline_surface_without_control_points_is_refused_and_counted_13373() {
    let points = "#11=IFCCARTESIANPOINT((0.,0.,0.));\n#12=IFCCARTESIANPOINT((4.,0.,0.));\n\
                  #15=IFCCARTESIANPOINT((4.,0.,4.));\n#16=IFCCARTESIANPOINT((0.,0.,4.));\n";
    let bare = |net: &str| wall(&format!("{}{points}", surface(1, net)));
    let valid = "((#11,#16),(#12,#15))";
    let (corners, counted) = bare(valid);
    assert!(!corners.is_empty() && counted.is_empty(), "control: {} triangles, {counted:?}", corners.len() / 3);
    let (corners, counted) = wall(&brep(valid));
    assert_eq!((corners.len() / 3, counted), (4, vec![]), "control: both faces are drawn");

    for net in ["()", "((),())", "((#11,#16),())", "((),(#12,#15))"] {
        let (corners, counted) = bare(net);
        assert!(corners.is_empty(), "surface {net}: {} triangles drawn", corners.len() / 3);
        assert_eq!(counted, [("IfcBSplineSurfaceWithKnots".to_string(), 1)], "surface {net}");
        // Under a face, only that face is refused.
        let (corners, counted) = wall(&brep(net));
        assert_eq!(corners.len() / 3, 2, "brep {net}: the plane face alone");
        assert_eq!(counted, [("IfcAdvancedFace".to_string(), 1)], "brep {net}");
    }
}
