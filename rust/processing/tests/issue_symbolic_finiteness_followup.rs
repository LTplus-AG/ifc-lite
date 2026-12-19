// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Follow-up coverage for the finiteness sweep in `issue_fill_finiteness.rs`.
//!
//! That test only contrasts `fill.rs` against `items.rs`'s bare-polyline
//! path — it says nothing about `grid.rs`'s or `text.rs`'s guards, nor about
//! a FOURTH gap an adversarial review of PR #4185 found: `items.rs`'s
//! `IfcCircle` branch checks only its own LOCAL `center_x`/`center_y` before
//! `return`ing early, then pushes the POST-transform `(px, py)` unchecked.
//! An ambient placement far enough out turns a perfectly finite local
//! center into a non-finite world point.
//! Fixed by guarding inside `output_cap.rs`'s `push_circle`, the single
//! chokepoint every circle-producing call site feeds through (mirroring how
//! `push_finite_point` is the chokepoint for point-list pushes), rather than
//! at the `items.rs` call site — a per-call-site guard is exactly what let
//! this gap open despite the sibling polyline/ellipse paths already being
//! guarded post-transform.
//!
//! The fixtures used to poison a placement or point with the literal
//! `1.E400`, which the decoder refuses since #7678. That left the grid case
//! vacuous (the whole axis curve was refused upstream, so `grid.rs`'s guard
//! never ran) and the circle and text cases dependent on a refused placement
//! turning into a NaN transform. Every fixture now sits in two nested
//! `IfcLocalPlacement`s that each move 2.E38 m along x: every literal is an
//! ordinary REAL, and the composed position (4.E38 m) is finite in f64 and
//! infinite only at the f32 plan cast. The raw IFC frame keeps it there; the
//! overlay frame would re-base it to the origin. Each case has a control
//! with 1 m steps, which must emit the item at x = 2.

use ifc_lite_processing::{extract_symbolic_data_with_provenance_in_frame, MeshFrame, SymbolicData};

const BOILERPLATE_HEADER: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('symbolic finiteness follow-up fixture'),'2;1');
FILE_NAME('test.ifc','2026-09-09',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6e',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
"#;

/// Gap 1: the annotation's placement (#40 in #41) moves the `IfcCircle`
/// (#70-#72), whose local center is perfectly finite, to x = 4.E38 m.
/// `items.rs` only checks the local center, so the non-finite value must be
/// caught POST-transform, at (or before) `push_circle`.
const CIRCLE_WITH_INFINITE_AMBIENT_PLACEMENT: &str = r#"
#7=IFCCARTESIANPOINT((2.E38,0.,0.));
#8=IFCAXIS2PLACEMENT3D(#7,$,$);
#41=IFCLOCALPLACEMENT($,#8);
#40=IFCLOCALPLACEMENT(#41,#8);
#70=IFCCARTESIANPOINT((0.,0.));
#71=IFCAXIS2PLACEMENT2D(#70,$);
#72=IFCCIRCLE(#71,2.);
#60=IFCSHAPEREPRESENTATION(#2,'Annotation','Curve2D',(#72));
#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));
#62=IFCANNOTATION('1xScRe4drECQ4DMSqUjd6e',$,'Note',$,$,#40,#61);
ENDSEC;
END-ISO-10303-21;
"#;

/// Gap 2a: `grid.rs`'s `IfcGridAxis` endpoint sampling. The grid's
/// placement (#40 in #41) moves the finite local axis (#10-#20) to
/// x = 4.E38 m, so both plan endpoints are non-finite.
const GRID_AXIS_WITH_INFINITE_ENDPOINT: &str = r#"
#7=IFCCARTESIANPOINT((2.E38,0.,0.));
#8=IFCAXIS2PLACEMENT3D(#7,$,$);
#41=IFCLOCALPLACEMENT($,#8);
#40=IFCLOCALPLACEMENT(#41,#8);
#10=IFCCARTESIANPOINT((0.,0.));
#11=IFCCARTESIANPOINT((1.,5.));
#20=IFCPOLYLINE((#10,#11));
#30=IFCGRIDAXIS('A1',#20,.T.);
#50=IFCGRID('2xScRe4drECQ4DMSqUjd6e',$,'Grid',$,$,#40,$,(#30),(),());
ENDSEC;
END-ISO-10303-21;
"#;

/// Gap 2b: `text.rs`'s `IfcTextLiteral` placement. Same nested placement
/// chain as the circle fixture above, but through the text literal's own
/// `Placement` composition instead of a bare item transform.
const TEXT_LITERAL_WITH_INFINITE_AMBIENT_PLACEMENT: &str = r#"
#7=IFCCARTESIANPOINT((2.E38,0.,0.));
#8=IFCAXIS2PLACEMENT3D(#7,$,$);
#41=IFCLOCALPLACEMENT($,#8);
#40=IFCLOCALPLACEMENT(#41,#8);
#70=IFCCARTESIANPOINT((0.,0.,0.));
#71=IFCAXIS2PLACEMENT3D(#70,$,$);
#72=IFCTEXTLITERAL('Hello',#71,.LEFT.);
#60=IFCSHAPEREPRESENTATION(#2,'Annotation','Annotation2D',(#72));
#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));
#62=IFCANNOTATION('3xScRe4drECQ4DMSqUjd6e',$,'Note',$,$,#40,#61);
ENDSEC;
END-ISO-10303-21;
"#;

/// `body` in the raw IFC frame, with each nested placement step set to
/// `step` metres.
fn extract(body: &str, step: &str) -> SymbolicData {
    let content = format!("{BOILERPLATE_HEADER}{body}").replace("2.E38", step);
    extract_symbolic_data_with_provenance_in_frame(&content, MeshFrame::RawIfc)
        .expect("symbolic extraction must complete")
        .into_parts()
        .0
}

/// RED (before the `push_circle` guard existed): the circle's non-finite
/// world-space center survived into `SymbolicCircle`. GREEN: the circle is
/// dropped entirely, matching `items.rs`'s existing whole-item convention
/// for a degenerate `IfcCircle` (e.g. non-positive radius).
#[test]
fn circle_with_non_finite_ambient_placement_is_dropped() {
    let data = extract(CIRCLE_WITH_INFINITE_AMBIENT_PLACEMENT, "2.E38");
    assert!(
        data.circles.is_empty(),
        "a circle whose post-transform center is non-finite must be dropped by push_circle, \
         got {:?}",
        data.circles
    );
}

/// RED (if grid.rs's post-transform finiteness check were reverted): the
/// axis (and its bubble text/tag) would carry an Infinity endpoint. GREEN:
/// the whole axis is dropped (an axis is two points defining a segment, not
/// a droppable-point list).
#[test]
fn grid_axis_with_non_finite_endpoint_is_dropped() {
    let data = extract(GRID_AXIS_WITH_INFINITE_ENDPOINT, "2.E38");
    assert!(
        data.grid_axes.is_empty(),
        "a grid axis with a non-finite endpoint must be dropped, got {:?}",
        data.grid_axes
    );
    assert!(
        data.polylines.is_empty(),
        "the axis's rendered polyline must not be emitted either, got {:?}",
        data.polylines
    );
    assert!(
        data.texts.is_empty(),
        "the axis's bubble/tag text must not be emitted either, got {:?}",
        data.texts
    );
}

/// RED (if text.rs's finiteness check on the composed placement were
/// reverted): the text literal would carry an Infinity (x, y). GREEN: the
/// whole text item is dropped.
#[test]
fn text_literal_with_non_finite_placement_is_dropped() {
    let data = extract(TEXT_LITERAL_WITH_INFINITE_AMBIENT_PLACEMENT, "2.E38");
    assert!(
        data.texts.is_empty(),
        "a text literal whose composed placement is non-finite must be dropped, got {:?}",
        data.texts
    );
}

/// Control: the grid with 1 m placement steps emits its axis at x + 2, so
/// the drop above comes from the finiteness guard and not from a fixture
/// the extractor cannot read at all.
#[test]
fn well_formed_grid_control_emits_the_axis() {
    let endpoints: Vec<_> =
        extract(GRID_AXIS_WITH_INFINITE_ENDPOINT, "1.").grid_axes.iter().map(|a| a.endpoints).collect();
    assert_eq!(endpoints, [[2.0, 0.0, 3.0, -5.0]]);
}

/// Control: the circle with 1 m placement steps is emitted, centred at x = 2.
#[test]
fn well_formed_circle_control_emits_the_circle() {
    let circles: Vec<_> = extract(CIRCLE_WITH_INFINITE_AMBIENT_PLACEMENT, "1.")
        .circles
        .iter()
        .map(|c| [c.center_x, c.center_y, c.radius])
        .collect();
    assert_eq!(circles, [[2.0, 0.0, 2.0]]);
}

/// Control: the text literal with 1 m placement steps is emitted at x = 2.
#[test]
fn well_formed_text_control_emits_the_text() {
    let data = extract(TEXT_LITERAL_WITH_INFINITE_AMBIENT_PLACEMENT, "1.");
    let texts: Vec<_> = data
        .texts
        .iter()
        .map(|t| (t.content.as_str(), t.x, t.y))
        .collect();
    assert_eq!(texts, [("Hello", 2.0, 0.0)]);
}
