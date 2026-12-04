// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #12675: a Bonsai plan symbol is `RepresentationIdentifier` 'Body' with
//! `RepresentationType` 'Annotation2D' in a `Plan` context. The symbolic walk
//! gated on the identifier alone and never extracted it. 3D 'Body'
//! representations of the Model context must stay excluded.

use ifc_lite_processing::extract_symbolic_data;

/// A window typed by a type whose representation map holds `map_rep`; the
/// occurrence itself carries only a 3D body in #27's context. `contexts`
/// defines #26 (parent) and #27 (sub context).
fn fixture(contexts: &str, map_rep: &str) -> Vec<u8> {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('t'),'2;1');\n\
         FILE_NAME('t.ifc','2026-01-01',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\n\
         ENDSEC;\nDATA;\n\
         #1=IFCCARTESIANPOINT((10.,20.,0.));\n\
         #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
         #3=IFCLOCALPLACEMENT($,#2);\n\
         #4=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #5=IFCAXIS2PLACEMENT3D(#4,$,$);\n\
         {contexts}\
         #10=IFCWINDOW('g',$,'W',$,$,#3,#40,$,$,$,$,$,$);\n\
         #40=IFCPRODUCTDEFINITIONSHAPE($,$,(#45));\n\
         #45=IFCSHAPEREPRESENTATION(#27,'Body','SweptSolid',(#80));\n\
         #80=IFCPOLYLINE((#82,#83));\n\
         #82=IFCCARTESIANPOINT((0.,0.));\n\
         #83=IFCCARTESIANPOINT((9.,9.));\n\
         #20=IFCWINDOWTYPE('t',$,'WT',$,$,$,(#30),$,$,.NOTDEFINED.,.NOTDEFINED.,$,$);\n\
         #21=IFCRELDEFINESBYTYPE('r',$,$,$,(#10),#20);\n\
         #30=IFCREPRESENTATIONMAP(#32,#33);\n\
         #32=IFCAXIS2PLACEMENT2D(#35,$);\n\
         #35=IFCCARTESIANPOINT((0.,0.));\n\
         {map_rep}\
         #36=IFCPOLYLINE((#37,#38));\n\
         #37=IFCCARTESIANPOINT((0.,0.));\n\
         #38=IFCCARTESIANPOINT((1.,0.));\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    )
    .into_bytes()
}

const MODEL: &str = "#26=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);\n\
    #27=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#26,$,.MODEL_VIEW.,$);\n";
const PLAN: &str = "#26=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,#5,$);\n\
    #27=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Plan',*,*,*,*,#26,$,.PLAN_VIEW.,$);\n";

/// Polylines extracted when the type's map representation is `ctx` / `id` / `ty`.
fn count(contexts: &str, ctx: &str, id: &str, ty: &str) -> usize {
    let rep = format!("#33=IFCSHAPEREPRESENTATION({ctx},'{id}','{ty}',(#36));\n");
    extract_symbolic_data(&fixture(contexts, &rep))
        .expect("extraction completes")
        .polylines
        .len()
}

#[test]
fn bonsai_body_annotation2d_in_a_plan_context_is_extracted() {
    assert_eq!(count(PLAN, "#27", "Body", "Annotation2D"), 1);
}

#[test]
fn plan_context_body_curve_set_is_extracted() {
    assert_eq!(count(PLAN, "#27", "Body", "GeometricCurveSet"), 1);
}

/// A subcontext whose own ContextType is derived (`*`) takes its parent's.
#[test]
fn plan_context_is_read_through_the_parent_of_a_subcontext() {
    let contexts = "#26=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,#5,$);\n\
        #27=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body',*,*,*,*,*,#26,$,.PLAN_VIEW.,$);\n";
    assert_eq!(count(contexts, "#27", "Body", "Curve2D"), 1);
}

#[test]
fn annotation2d_type_is_extracted_in_a_model_context() {
    assert_eq!(count(MODEL, "#27", "Body", "Annotation2D"), 1);
}

#[test]
fn enumerated_identifier_is_still_extracted_in_a_model_context() {
    assert_eq!(count(MODEL, "#27", "FootPrint", "Curve2D"), 1);
}

/// Negative: a 3D 'Body' of the Model context stays excluded.
#[test]
fn model_context_body_is_not_extracted() {
    for ty in ["SweptSolid", "Brep", "Tessellation", "GeometricCurveSet"] {
        assert_eq!(count(MODEL, "#27", "Body", ty), 0, "Model/Body/{ty}");
    }
}

/// Negative: a Plan context does not admit a 3D body type.
#[test]
fn plan_context_three_d_body_type_is_not_extracted() {
    for ty in ["SweptSolid", "Brep", "Tessellation", "AdvancedBrep", "CSG"] {
        assert_eq!(count(PLAN, "#27", "Body", ty), 0, "Plan/Body/{ty}");
    }
}

#[test]
fn type_and_context_matching_is_exact() {
    assert_eq!(count(MODEL, "#27", "Body", "Annotation2DX"), 0);
    assert_eq!(count(MODEL, "#27", "Body", "annotation2d"), 0);
    let lookalike = "#26=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Planar',2,1.E-5,#5,$);\n\
        #27=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Planar',*,*,*,*,#26,$,.PLAN_VIEW.,$);\n";
    assert_eq!(count(lookalike, "#27", "Body", "GeometricCurveSet"), 0);
}

/// The occurrence's own representation takes the same path as the type's.
#[test]
fn own_plan_context_annotation2d_is_extracted() {
    let src = String::from_utf8(fixture(
        PLAN,
        "#33=IFCSHAPEREPRESENTATION(#27,'Body','Annotation2D',(#36));\n",
    ))
    .unwrap()
    .replace("(#45));", "(#45,#33));")
    .replace("#21=IFCRELDEFINESBYTYPE('r',$,$,$,(#10),#20);\n", "");
    let data = extract_symbolic_data(src.as_bytes()).expect("extraction completes");
    assert_eq!(data.polylines.len(), 1);
}

/// The Bonsai sample: before the fix the only polyline was the wall's axis;
/// each of the two windows now contributes its authored plan symbol.
#[test]
fn hello_wall_windows_contribute_their_plan_symbols() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../apps/viewer/public/samples/hello-wall.ifc"
    );
    let data = extract_symbolic_data(&std::fs::read(path).expect("sample is checked in"))
        .expect("extraction completes");
    let windows = data
        .polylines
        .iter()
        .filter(|p| p.ifc_type.eq_ignore_ascii_case("IfcWindow"))
        .count();
    assert!(
        windows >= 2,
        "window symbols: {windows} of {} polylines",
        data.polylines.len()
    );
}
