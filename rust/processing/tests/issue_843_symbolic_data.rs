// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for issue #843 — the server's geometric response
//! now exposes 2D symbol data (IfcGrid axes + IfcAnnotation polylines)
//! that previously only the browser-side parser could see.
//!
//! The #843 follow-up full parity refactor moved the 2D-symbol extractor
//! from the wasm bindings into the processing crate. The browser-side
//! parser used to emit a much richer set of primitives than the server
//! scaffolding: IfcCircle disks, IfcEllipse polygons, IfcTextLiteral text
//! annotations, IfcAnnotationFillArea fills, and IfcGrid bubble + tag
//! glyphs. Both pipelines now call into
//! `ifc_lite_processing::extract_symbolic_data`, and `RICH_IFC` below
//! exercises every new primitive family at once. One binary holds both
//! fixtures (they used to be two test targets).

use ifc_lite_processing::extract_symbolic_data;

const SYNTHETIC_IFC: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('issue-843 fixture'),'2;1');
FILE_NAME('test.ifc','2026-05-28T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCCARTESIANPOINT((0.,0.));
#11=IFCCARTESIANPOINT((10.,0.));
#12=IFCCARTESIANPOINT((0.,10.));
#13=IFCCARTESIANPOINT((10.,10.));
#14=IFCCARTESIANPOINT((5.,0.));
#15=IFCCARTESIANPOINT((5.,10.));
#16=IFCCARTESIANPOINT((0.,5.));
#17=IFCCARTESIANPOINT((10.,5.));
#20=IFCPOLYLINE((#10,#11));
#21=IFCPOLYLINE((#12,#13));
#22=IFCPOLYLINE((#14,#15));
#23=IFCPOLYLINE((#16,#17));
#30=IFCGRIDAXIS('A',#20,.T.);
#31=IFCGRIDAXIS('B',#21,.T.);
#32=IFCGRIDAXIS('1',#22,.T.);
#33=IFCGRIDAXIS('2',#23,.T.);
#40=IFCLOCALPLACEMENT($,#5);
#41=IFCGRID('1xScRe4drECQ4DMSqUjd6d',$,'Grid',$,$,#40,$,(#30,#31),(#32,#33),$);
#50=IFCCARTESIANPOINT((0.,0.));
#51=IFCCARTESIANPOINT((1.,0.));
#52=IFCCARTESIANPOINT((1.,1.));
#53=IFCCARTESIANPOINT((0.,1.));
#54=IFCCARTESIANPOINT((0.,0.));
#55=IFCPOLYLINE((#50,#51,#52,#53,#54));
#60=IFCSHAPEREPRESENTATION(#2,'Annotation','Annotation2D',(#55));
#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));
#62=IFCANNOTATION('2xScRe4drECQ4DMSqUjd6d',$,'Note',$,$,#40,#61);
ENDSEC;
END-ISO-10303-21;
"#;

#[test]
fn extracts_grid_axes_from_ifcgrid() {
    let data = extract_symbolic_data(SYNTHETIC_IFC).expect("symbolic extraction must complete");
    assert_eq!(
        data.grid_axes.len(),
        4,
        "expected 4 axes (A, B, 1, 2), got {} (axes: {:?})",
        data.grid_axes.len(),
        data.grid_axes.iter().map(|a| &a.tag).collect::<Vec<_>>(),
    );

    // Axis A endpoints are (0,0)→(10,0). File is in metres so unit scale
    // is identity; the extractor must not warp the values.
    // Axes off y = 0 pin the plan Y-flip on grid endpoints, which axis A
    // (all y = 0) cannot: B runs (0,10)→(10,10) and 1 runs (5,0)→(5,10).
    let endpoints = |tag: &str| data.grid_axes.iter().find(|a| a.tag == tag).unwrap().endpoints;
    assert_eq!(endpoints("A"), [0.0, 0.0, 10.0, 0.0]);
    assert_eq!(endpoints("B"), [0.0, -10.0, 10.0, -10.0]);
    assert_eq!(endpoints("1"), [5.0, 0.0, 5.0, -10.0]);
    assert_eq!(endpoints("2"), [0.0, -5.0, 10.0, -5.0]);

    // Each axis carries its grid's express_id so clients can group axes
    // by grid in a multi-grid model.
    for axis in &data.grid_axes {
        assert_eq!(axis.grid_express_id, 41);
    }
}

#[test]
fn extracts_polylines_from_ifcannotation() {
    let data = extract_symbolic_data(SYNTHETIC_IFC).expect("symbolic extraction must complete");

    // Post #843 full-parity refactor, the server-side extractor matches
    // the browser pipeline 1:1 and emits axis lines as polylines too
    // (representation = "Axis"), in addition to the SymbolicGridAxis
    // endpoint-pair entries. Filter by representation to isolate the
    // annotation polyline.
    let annotations: Vec<_> = data
        .polylines
        .iter()
        .filter(|p| p.representation == "Annotation")
        .collect();
    assert_eq!(
        annotations.len(),
        1,
        "expected 1 annotation polyline, got {} (representations: {:?})",
        annotations.len(),
        data.polylines.iter().map(|p| &p.representation).collect::<Vec<_>>(),
    );

    let pl = annotations[0];
    assert_eq!(pl.ifc_type, "IfcAnnotation");
    // 5 points × 2 coords = 10 floats; the loop closes back on the start.
    // Note: the unit-square IFC coords are (0,0)…(1,1) → after the Y-flip
    // applied to match the section-cut coord system, world Y values are
    // negated (0,0) (1,0) (1,-1) (0,-1) (0,0).
    assert_eq!(pl.points, [0.0, 0.0, 1.0, 0.0, 1.0, -1.0, 0.0, -1.0, 0.0, 0.0]);
    assert!(pl.closed, "unit-square polyline should be recognised as closed");

    // Axis polylines also land in the same collection (parity with browser).
    let axis_polylines: Vec<_> = data
        .polylines
        .iter()
        .filter(|p| p.representation == "Axis")
        .collect();
    assert_eq!(
        axis_polylines.len(),
        4,
        "expected 4 axis polylines (one per IfcGridAxis), got {}",
        axis_polylines.len(),
    );

    // Each axis emits two bubbles (outline + tag at each end), so 4 axes ×
    // 2 ends × 2 stacked text glyphs = 16 text instances.
    assert_eq!(
        data.texts.len(),
        16,
        "expected 16 bubble text instances (4 axes × 2 ends × 2 stacked glyphs), got {}",
        data.texts.len(),
    );
}

#[test]
fn empty_when_no_grids_or_annotations() {
    let minimal = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('empty'),'2;1');
FILE_NAME('','2026-05-28T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
ENDSEC;
END-ISO-10303-21;
"#;
    let data = extract_symbolic_data(minimal).expect("symbolic extraction must complete");
    assert!(data.is_empty(), "empty IFC should produce no symbol data");
}

const RICH_IFC: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('issue-843 parity fixture'),'2;1');
FILE_NAME('parity.ifc','2026-05-28T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6,#7));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);

/* Shared placement at world origin */
#40=IFCLOCALPLACEMENT($,#5);

/* ── IfcCircle (full disk) inside an IfcAnnotation ──────────────── */
#100=IFCCARTESIANPOINT((5.,3.));
#101=IFCAXIS2PLACEMENT2D(#100,$);
#102=IFCCIRCLE(#101,2.0);
#103=IFCSHAPEREPRESENTATION(#2,'Annotation','GeometricCurveSet',(#102));
#104=IFCPRODUCTDEFINITIONSHAPE($,$,(#103));
#105=IFCANNOTATION('AnnoCircle0000000000001',$,'Bubble',$,$,#40,#104);

/* ── IfcTextLiteralWithExtent text annotation ───────────────────── */
#200=IFCCARTESIANPOINT((10.,5.,0.));
#201=IFCAXIS2PLACEMENT3D(#200,$,$);
#202=IFCPLANAREXTENT(0.5,0.4);
#203=IFCTEXTLITERALWITHEXTENT('Hello world',#201,.RIGHT.,#202,'center');
#204=IFCSHAPEREPRESENTATION(#2,'Annotation','Annotation2D',(#203));
#205=IFCPRODUCTDEFINITIONSHAPE($,$,(#204));
#206=IFCANNOTATION('AnnoText00000000000001',$,'Label',$,$,#40,#205);

/* ── IfcAnnotationFillArea with a square outer boundary ─────────── */
#300=IFCCARTESIANPOINT((0.,0.));
#301=IFCCARTESIANPOINT((4.,0.));
#302=IFCCARTESIANPOINT((4.,4.));
#303=IFCCARTESIANPOINT((0.,4.));
#304=IFCCARTESIANPOINT((0.,0.));
#305=IFCPOLYLINE((#300,#301,#302,#303,#304));
#306=IFCANNOTATIONFILLAREA(#305,$);
#307=IFCSHAPEREPRESENTATION(#2,'Annotation','GeometricCurveSet',(#306));
#308=IFCPRODUCTDEFINITIONSHAPE($,$,(#307));
#309=IFCANNOTATION('AnnoFill00000000000001',$,'Fill',$,$,#40,#308);

/* ── IfcEllipse boundary ────────────────────────────────────────── */
#400=IFCCARTESIANPOINT((20.,10.));
#401=IFCAXIS2PLACEMENT2D(#400,$);
#402=IFCELLIPSE(#401,3.0,1.5);
#403=IFCSHAPEREPRESENTATION(#2,'Annotation','GeometricCurveSet',(#402));
#404=IFCPRODUCTDEFINITIONSHAPE($,$,(#403));
#405=IFCANNOTATION('AnnoEllipse000000000001',$,'Oval',$,$,#40,#404);

ENDSEC;
END-ISO-10303-21;
"#;

#[test]
fn emits_circles_for_ifccircle() {
    let data = extract_symbolic_data(RICH_IFC).expect("symbolic extraction must complete");
    assert_eq!(
        data.circles.len(),
        1,
        "expected 1 IfcCircle, got {} (full set: {:#?})",
        data.circles.len(),
        data.circles
    );
    let c = &data.circles[0];
    assert_eq!(c.ifc_type, "IfcAnnotation");
    assert_eq!(c.representation, "Annotation");
    // Center (5, 3) in IFC coords → (5, -3) after Y-flip.
    assert!((c.center_x - 5.0).abs() < 1e-3);
    assert!((c.center_y + 3.0).abs() < 1e-3);
    assert!((c.radius - 2.0).abs() < 1e-3);
    // Full circle: end_angle − start_angle = TAU.
    assert!((c.end_angle - c.start_angle - std::f32::consts::TAU).abs() < 1e-3);
}

#[test]
fn emits_text_for_ifctextliteral_with_extent() {
    let data = extract_symbolic_data(RICH_IFC).expect("symbolic extraction must complete");
    assert_eq!(
        data.texts.len(),
        1,
        "expected exactly 1 IfcTextLiteral (no grid in this fixture), got {} (full set: {:#?})",
        data.texts.len(),
        data.texts
    );
    let t = &data.texts[0];
    assert_eq!(t.content, "Hello world");
    assert_eq!(t.alignment, "center");
    // World position (10, 5, 0) in IFC → (10, -5) after Y-flip.
    assert!((t.x - 10.0).abs() < 1e-3);
    assert!((t.y + 5.0).abs() < 1e-3);
    // Cap height derived from PlanarExtent SizeInY (0.4) × CAP_TO_BOX_RATIO (0.7) = 0.28.
    assert!(
        (t.height - 0.28).abs() < 1e-3,
        "cap height should be SizeInY × 0.7, got {}",
        t.height
    );
}

#[test]
fn emits_fill_for_ifcannotationfillarea() {
    let data = extract_symbolic_data(RICH_IFC).expect("symbolic extraction must complete");
    assert_eq!(
        data.fills.len(),
        1,
        "expected 1 IfcAnnotationFillArea, got {} (full set: {:#?})",
        data.fills.len(),
        data.fills
    );
    let f = &data.fills[0];
    assert_eq!(f.ifc_type, "IfcAnnotation");
    assert_eq!(f.holes_offsets.len(), 0, "no inner boundaries in fixture");
    // The 4 m square (0,0)…(4,4), Y-flipped like every plan point. The
    // polyline closes back on the start, so the extractor receives 5 points.
    assert_eq!(f.points, [0.0, 0.0, 4.0, 0.0, 4.0, -4.0, 0.0, -4.0, 0.0, 0.0]);
    // Default fill colour is opaque black when no IfcStyledItem chain.
    assert_eq!(f.fill_color, [0.0, 0.0, 0.0, 1.0]);
}

#[test]
fn emits_ellipse_as_tessellated_polyline() {
    let data = extract_symbolic_data(RICH_IFC).expect("symbolic extraction must complete");
    // IfcEllipse tessellates to 64 segments + closing point = 65 points (130 floats).
    // It's one of the polylines in the collection alongside the IfcAnnotationFillArea
    // outer boundary (5 points = 10 floats).
    let ellipse = data
        .polylines
        .iter()
        .find(|p| p.points.len() == 130)
        .unwrap_or_else(|| {
            panic!(
                "expected one 65-vertex tessellated ellipse polyline; got point lengths {:?}",
                data.polylines.iter().map(|p| p.points.len()).collect::<Vec<_>>()
            )
        });
    assert!(ellipse.closed, "ellipse tessellation should be closed");

    // Centre (20, 10) becomes (20, -10) after the Y-flip; semi-axes are 3
    // along x and 1.5 along y. Every vertex lies on that ellipse, and the
    // tessellation reaches all four extremes.
    let points: Vec<(f32, f32)> = ellipse.points.chunks_exact(2).map(|p| (p[0], p[1])).collect();
    for &(x, y) in &points {
        let radius = ((x - 20.0) / 3.0).powi(2) + ((y + 10.0) / 1.5).powi(2);
        assert!((radius - 1.0).abs() < 1e-3, "({x}, {y}) is off the ellipse");
    }
    let (xs, ys): (Vec<f32>, Vec<f32>) = points.into_iter().unzip();
    let range = |v: &[f32]| v.iter().fold((f32::INFINITY, f32::NEG_INFINITY), |(lo, hi), &c| (lo.min(c), hi.max(c)));
    let (x_range, y_range) = (range(&xs), range(&ys));
    for (actual, expected) in [(x_range.0, 17.0), (x_range.1, 23.0), (y_range.0, -11.5), (y_range.1, -8.5)] {
        assert!((actual - expected).abs() < 1e-3, "extent x {x_range:?} y {y_range:?}");
    }
}
