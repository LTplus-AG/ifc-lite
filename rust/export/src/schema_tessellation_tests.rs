// SPDX-License-Identifier: MPL-2.0
//! #12565, as `schema-converter-tessellation.test.ts`: tessellated face sets reach IFC2X3 as faceted breps or surface models.
use crate::step::{export_step_with_diagnostics, StepOptions};

fn model(schema: &str, data: &str) -> String {
    format!("ISO-10303-21;HEADER;FILE_SCHEMA(('{schema}'));ENDSEC;DATA;\n{data}\nENDSEC;END-ISO-10303-21;")
}
fn to2x3() -> StepOptions {
    StepOptions {
        schema: Some("IFC2X3".into()),
        ..StepOptions::default()
    }
}
fn convert(schema: &str, data: &str) -> Result<(String, Vec<String>), String> {
    export_step_with_diagnostics(model(schema, data).as_bytes(), &to2x3())
        .map(|(o, _, w)| (o, w))
        .map_err(|e| e.to_string())
}
fn lines(out: &str) -> Vec<String> {
    out.lines()
        .filter(|l| l.starts_with('#'))
        .map(String::from)
        .collect()
}
fn record(out: &str, id: u32) -> String {
    lines(out)
        .into_iter()
        .find(|l| l.starts_with(&format!("#{id}=")))
        .unwrap_or_default()
}
fn of_type(out: &str, ty: &str) -> Vec<String> {
    lines(out)
        .into_iter()
        .filter(|l| l.contains(&format!("={ty}(")))
        .collect()
}
fn refs(line: &str) -> Vec<u32> {
    line.split('#')
        .skip(2)
        .map(|r| {
            r.chars()
                .take_while(char::is_ascii_digit)
                .collect::<String>()
                .parse()
                .unwrap()
        })
        .collect()
}

const CONTEXT: &str = "#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);\n#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);\n#3=IFCAXIS2PLACEMENT3D(#4,$,$);\n#4=IFCCARTESIANPOINT((0.,0.,0.));";
const CUBE_POINTS: &str =
    "((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.),(0.,0.,1.),(1.,0.,1.),(1.,1.,1.),(0.,1.,1.))";
const CUBE_TRIANGLES: &str = "((1,3,2),(1,4,3),(5,6,7),(5,7,8),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,4,8),(3,8,7),(4,1,5),(4,5,8))";
fn shape(items: &str) -> String {
    format!("#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',({items}));")
}
fn cube(closed: &str, normals: &str) -> String {
    format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D({CUBE_POINTS});\n#11=IFCTRIANGULATEDFACESET(#10,{normals},{closed},{CUBE_TRIANGLES},$);\n{}", shape("#11"))
}

#[test]
fn a_closed_triangulated_set_is_a_faceted_brep_with_shared_points() {
    let (out, _) = convert("IFC4", &cube(".T.", "$")).unwrap();
    let brep = record(&out, 11);
    assert!(brep.starts_with("#11=IFCFACETEDBREP(#"), "{brep}");
    let shell = refs(&brep)[0];
    assert_eq!(refs(&record(&out, shell)).len(), 12);
    assert_eq!(
        of_type(&out, "IFCCARTESIANPOINT").len(),
        9,
        "8 shared points and the context origin"
    );
    assert_eq!(of_type(&out, "IFCFACE").len(), 12);
    assert_eq!(of_type(&out, "IFCPOLYLOOP").len(), 12);
    assert_eq!(of_type(&out, "IFCFACEOUTERBOUND").len(), 12);
    assert!(of_type(&out, "IFCFACEBOUND").is_empty());
    assert!(!out.contains("POINTLIST3D") && !out.contains("TRIANGULATEDFACESET"));
    assert_eq!(
        record(&out, 12),
        "#12=IFCSHAPEREPRESENTATION(#2,'Body','Brep',(#11));"
    );
    assert_eq!(record(&out, 10), "");
}

#[test]
fn coord_index_is_one_based() {
    let (out, _) = convert("IFC4", &cube(".T.", "$")).unwrap();
    let loop_ = of_type(&out, "IFCPOLYLOOP").remove(0);
    let coords: Vec<String> = refs(&loop_).into_iter().map(|p| record(&out, p)).collect();
    assert!(
        coords[0].contains("((0.,0.,0.))")
            && coords[1].contains("((1.,1.,0.))")
            && coords[2].contains("((1.,0.,0.))"),
        "{coords:?}"
    );
}

#[test]
fn an_open_set_is_a_face_based_surface_model() {
    let (out, _) = convert("IFC4", &cube(".F.", "$")).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL((#"));
    assert_eq!(of_type(&out, "IFCCONNECTEDFACESET").len(), 1);
    assert!(of_type(&out, "IFCCLOSEDSHELL").is_empty());
    assert_eq!(
        record(&out, 12),
        "#12=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#11));"
    );
}

#[test]
fn an_unset_closed_is_a_surface_model_and_is_reported() {
    let (out, warnings) = convert("IFC4", &cube("$", "$")).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL("));
    assert!(warnings
        .join("\n")
        .contains("1 face set(s) leave Closed unset"));
}

#[test]
fn normals_are_dropped_and_reported() {
    let (out, warnings) = convert("IFC4", &cube(".T.", "(((0.,0.,1.)))")).unwrap();
    assert!(!out.contains("(0.,0.,1.)))"));
    assert!(
        warnings.join("\n").contains("1 face set Normals"),
        "{warnings:?}"
    );
}

#[test]
fn coord_index_goes_through_pn_index() {
    let data = format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(5.,0.,0.),(5.,5.,0.),(9.,9.,9.)));\n#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),(3,1,2));\n{}", shape("#11"));
    let (out, _) = convert("IFC4", &data).unwrap();
    let loop_ = of_type(&out, "IFCPOLYLOOP").remove(0);
    let coords: Vec<String> = refs(&loop_)
        .into_iter()
        .map(|p| record(&out, p).split_once('=').unwrap().1.to_string())
        .collect();
    assert_eq!(
        coords,
        [
            "IFCCARTESIANPOINT((5.,5.,0.));",
            "IFCCARTESIANPOINT((0.,0.,0.));",
            "IFCCARTESIANPOINT((5.,0.,0.));"
        ]
    );
    assert_eq!(
        of_type(&out, "IFCCARTESIANPOINT").len(),
        4,
        "the unused point is not written"
    );
}

fn two_sets() -> String {
    format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D({CUBE_POINTS});\n#11=IFCTRIANGULATEDFACESET(#10,$,.T.,{CUBE_TRIANGLES},$);\n#13=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);\n{}", shape("#11,#13"))
}

#[test]
fn sets_over_one_list_share_points_and_a_mixed_representation_is_a_surface_model() {
    let (out, warnings) = convert("IFC4", &two_sets()).unwrap();
    assert_eq!(of_type(&out, "IFCCARTESIANPOINT").len(), 9);
    assert_eq!(
        record(&out, 12),
        "#12=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#11,#13));"
    );
    assert!(record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL("));
    assert!(warnings
        .join("\n")
        .contains("1 closed face set(s) share a representation with an open one"));
}

#[test]
fn a_polygonal_set_with_voids_writes_inner_bounds() {
    let data = format!("{CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(4.,0.,0.),(4.,4.,0.),(0.,4.,0.),(1.,1.,0.),(2.,1.,0.),(2.,2.,0.),(1.,2.,0.)));\n#20=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,2,3,4),((5,6,7,8)));\n#21=IFCINDEXEDPOLYGONALFACE((1,2,3,4));\n#11=IFCPOLYGONALFACESET(#10,.F.,(#20,#21),$);\n{}", shape("#11"));
    let (out, _) = convert("IFC4", &data).unwrap();
    assert_eq!(of_type(&out, "IFCFACE").len(), 2);
    assert_eq!(of_type(&out, "IFCFACEOUTERBOUND").len(), 2);
    assert_eq!(of_type(&out, "IFCFACEBOUND").len(), 1);
    assert_eq!(of_type(&out, "IFCPOLYLOOP").len(), 3);
    assert_eq!(of_type(&out, "IFCCARTESIANPOINT").len(), 9);
    assert!(
        !out.contains("INDEXEDPOLYGONALFACE")
            && !out.contains("POLYGONALFACESET")
            && !out.contains("POINTLIST3D")
    );
    assert!(record(&out, 11).starts_with("#11=IFCFACEBASEDSURFACEMODEL("));
}

#[test]
fn colour_maps_are_dropped_and_reported() {
    let data = format!("{}\n#30=IFCCOLOURRGBLIST(((1.,0.,0.)));\n#31=IFCINDEXEDCOLOURMAP(#11,$,#30,(1,1,1,1,1,1,1,1,1,1,1,1));", cube(".T.", "$"));
    let (out, warnings) = convert("IFC4", &data).unwrap();
    assert!(!out.contains("IFCINDEXEDCOLOURMAP") && !out.contains("IFCCOLOURRGBLIST"));
    assert!(
        warnings
            .join("\n")
            .contains("1 IfcIndexedColourMap dropped"),
        "{warnings:?}"
    );
}

#[test]
fn an_index_outside_the_list_is_refused() {
    assert!(convert("IFC4", &cube(".T.", "$").replace("(1,3,2)", "(1,3,99)")).is_err());
}

#[test]
fn an_ifc4x3_point_list_with_a_tag_list_converts() {
    let data = cube(".T.", "$").replace(
        &format!("POINTLIST3D({CUBE_POINTS})"),
        &format!("POINTLIST3D({CUBE_POINTS},$)"),
    );
    let (out, _) = convert("IFC4X3", &data).unwrap();
    assert!(record(&out, 11).starts_with("#11=IFCFACETEDBREP("));
    assert_eq!(of_type(&out, "IFCFACE").len(), 12);
}
