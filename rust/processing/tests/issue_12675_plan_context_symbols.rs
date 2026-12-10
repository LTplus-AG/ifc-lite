// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #12675: a plan symbol is marked by its `Plan` context or its
//! `Annotation2D` type, not only by its identifier.
//!
//! Bonsai writes a window's plan symbol as `IfcShapeRepresentation(<Plan
//! subcontext>, 'Body', 'Annotation2D', (IfcGeometricCurveSet))` on the type's
//! `RepresentationMaps`, and the occurrence reaches it through a `Plan`-context
//! `'Body'` `MappedRepresentation`. The walk used to read only representations
//! identified `Plan` / `Annotation` / `FootPrint` / `Axis`, so neither was drawn.
//! Integration test through the public `extract_symbolic_data`.

use ifc_lite_processing::extract_symbolic_data;

/// Window at (10,20) typed by a window type whose one map holds the symbol
/// `MAP_REP` (`#33`): a curve set with a polyline (0,0)-(1,0). `occurrence_rep`
/// is the window's own shape (`#40` Model Body only, `#41` Model Body plus a
/// Plan Body mapped representation of the type's map).
fn fixture(occurrence_rep: &str, map_rep: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('t'),'2;1');\n\
         FILE_NAME('t.ifc','2026-01-01',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\n\
         ENDSEC;\nDATA;\n\
         #1=IFCCARTESIANPOINT((10.,20.,0.));\n\
         #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
         #3=IFCLOCALPLACEMENT($,#2);\n\
         #11=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #12=IFCAXIS2PLACEMENT3D(#11,$,$);\n\
         #14=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#12,$);\n\
         #15=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#14,$,.MODEL_VIEW.,$);\n\
         #23=IFCCARTESIANPOINT((0.,0.));\n\
         #25=IFCAXIS2PLACEMENT2D(#23,$);\n\
         #26=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-05,#25,$);\n\
         #28=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Plan',*,*,*,*,#26,$,.PLAN_VIEW.,$);\n\
         #29=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body',$,*,*,*,*,#26,$,.PLAN_VIEW.,$);\n\
         #10=IFCWINDOW('g',$,'W',$,$,#3,{occurrence_rep},$,$,$,$,$,$);\n\
         #40=IFCPRODUCTDEFINITIONSHAPE($,$,(#45));\n\
         #41=IFCPRODUCTDEFINITIONSHAPE($,$,(#45,#46));\n\
         #42=IFCPRODUCTDEFINITIONSHAPE($,$,(#45,#49));\n\
         #49=IFCSHAPEREPRESENTATION(#28,'Box','BoundingBox',(#90));\n\
         #90=IFCBOUNDINGBOX(#11,1.,1.,1.);\n\
         #45=IFCSHAPEREPRESENTATION(#15,'Body','SweptSolid',(#80));\n\
         #46=IFCSHAPEREPRESENTATION(#28,'Body','MappedRepresentation',(#47));\n\
         #47=IFCMAPPEDITEM(#30,#48);\n\
         #48=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#11,$,$);\n\
         #80=IFCPOLYLINE((#81,#82));\n\
         #81=IFCCARTESIANPOINT((0.,0.));\n\
         #82=IFCCARTESIANPOINT((9.,9.));\n\
         #20=IFCWINDOWTYPE('t',$,'WT',$,$,$,(#30),$,$,.WINDOW.,.SINGLE_PANEL.,$,$);\n\
         #21=IFCRELDEFINESBYTYPE('r',$,$,$,(#10),#20);\n\
         #30=IFCREPRESENTATIONMAP(#25,#33);\n\
         {map_rep}\n\
         #36=IFCGEOMETRICCURVESET((#37));\n\
         #37=IFCPOLYLINE((#38,#39));\n\
         #38=IFCCARTESIANPOINT((0.,0.));\n\
         #39=IFCCARTESIANPOINT((1.,0.));\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// Bonsai's shape of the symbol: Plan context, `'Body'`, `Annotation2D`.
const BONSAI_SYMBOL: &str = "#33=IFCSHAPEREPRESENTATION(#28,'Body','Annotation2D',(#36));";

/// The polylines drawn for the window, with their x values.
fn window_lines(source: &str) -> Vec<Vec<f32>> {
    let data = extract_symbolic_data(source).expect("extraction completes");
    for line in &data.polylines {
        assert_eq!(line.express_id, 10, "attributed to the window: {:?}", data.polylines);
    }
    data.polylines.iter().map(|l| l.points.chunks_exact(2).map(|p| p[0]).collect()).collect()
}

fn assert_symbol_at_window(lines: &[Vec<f32>]) {
    assert_eq!(lines.len(), 1, "exactly the plan symbol: {lines:?}");
    let x = &lines[0];
    assert!((x[0] - 10.0).abs() < 1e-4 && (x[1] - 11.0).abs() < 1e-4, "x: {x:?}");
}

#[test]
fn plan_body_annotation2d_on_the_type_is_drawn() {
    assert_symbol_at_window(&window_lines(&fixture("#40", BONSAI_SYMBOL)));
}

#[test]
fn plan_body_mapped_representation_on_the_occurrence_is_drawn_once() {
    assert_symbol_at_window(&window_lines(&fixture("#41", BONSAI_SYMBOL)));
}

/// `Annotation2D` alone marks a 2D symbol, whatever context it sits in.
#[test]
fn annotation2d_outside_a_plan_context_is_drawn() {
    let rep = "#33=IFCSHAPEREPRESENTATION(#15,'Body','Annotation2D',(#36));";
    assert_symbol_at_window(&window_lines(&fixture("#40", rep)));
}

/// A subcontext that leaves `ContextType` unset takes its parent's `Plan`.
#[test]
fn subcontext_without_a_context_type_inherits_plan_from_its_parent() {
    let rep = "#33=IFCSHAPEREPRESENTATION(#29,'Body','Curve2D',(#36));";
    assert_symbol_at_window(&window_lines(&fixture("#40", rep)));
}

/// A Plan-context rep that draws nothing (a bounding box) does not stop the
/// type's plan symbol from being drawn, as an identified symbol would.
#[test]
fn plan_context_rep_that_draws_nothing_keeps_the_type_fallback() {
    assert_symbol_at_window(&window_lines(&fixture("#42", BONSAI_SYMBOL)));
}

/// A Plan-context rep without an identifier is labelled `Plan`, not `""`.
#[test]
fn plan_context_rep_without_identifier_is_labelled_plan() {
    let rep = "#33=IFCSHAPEREPRESENTATION(#28,$,'Curve2D',(#36));";
    let data = extract_symbolic_data(&fixture("#40", rep)).expect("extraction completes");
    assert_eq!(data.polylines.len(), 1, "{:?}", data.polylines);
    assert_eq!(data.polylines[0].representation, "Plan");
}

/// Counter-case: a `'Body'` in a Model context that is not `Annotation2D`
/// stays out, as before.
#[test]
fn model_body_is_not_a_plan_symbol() {
    let rep = "#33=IFCSHAPEREPRESENTATION(#15,'Body','Curve2D',(#36));";
    assert!(window_lines(&fixture("#40", rep)).is_empty());
}

/// The issue's model (Bonsai 0.8.0): both windows get their authored plan
/// symbol next to the wall's Axis line.
#[test]
fn hello_wall_windows_get_their_bonsai_plan_symbols() {
    let source = include_str!("../../../apps/viewer/public/samples/hello-wall.ifc");
    let data = extract_symbolic_data(source).expect("extraction completes");
    let owners = |identifier: &str| {
        data.polylines.iter().filter(|l| l.representation == identifier).map(|l| l.express_id).collect::<std::collections::HashSet<_>>()
    };
    assert_eq!(owners("Axis").len(), 1, "the wall's Axis: {:?}", data.polylines);
    assert_eq!(owners("Body").len(), 2, "one plan symbol per window: {:?}", data.polylines);
}
