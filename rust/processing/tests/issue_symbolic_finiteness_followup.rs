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
//! center into a non-finite world point. Fixed by guarding inside
//! `output_cap.rs`'s `push_circle`, the single chokepoint every
//! circle-producing call site feeds through (mirroring how
//! `push_finite_point` is the chokepoint for point-list pushes), rather than
//! at the `items.rs` call site — a per-call-site guard is exactly what let
//! this gap open despite the sibling polyline/ellipse paths already being
//! guarded post-transform.
//!
//! The fixtures used to poison a placement with the literal `1.E400`, which
//! the decoder refuses since #7678 (as it does any literal past f32's
//! range), so the item was refused upstream and none of these guards ran.
//! Now the ambient placement nests two `IfcLocalPlacement`s that each move
//! 2.E38 m along x: every literal is an ordinary REAL, the composed x is
//! 4.E38 m, finite in f64 and infinite only at the f32 plan cast. The raw
//! IFC frame keeps it there; the overlay frame would re-base it to the
//! origin.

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
#7=IFCCARTESIANPOINT((2.E38,0.,0.));
#8=IFCAXIS2PLACEMENT3D(#7,$,$);
#41=IFCLOCALPLACEMENT($,#8);
#40=IFCLOCALPLACEMENT(#41,#8);
"#;

/// Gap 1: the ambient placement (#40 in #41) puts the circle's world center
/// at x = 4.E38 m, while the `IfcCircle` itself (#70-#72) has a perfectly
/// finite local center. `items.rs` only checks the local center, so the
/// non-finite value must be caught POST-transform, at (or before)
/// `push_circle`.
const CIRCLE_WITH_INFINITE_AMBIENT_PLACEMENT: &str = r#"
#70=IFCCARTESIANPOINT((0.,0.));
#71=IFCAXIS2PLACEMENT2D(#70,$);
#72=IFCCIRCLE(#71,2.);
#60=IFCSHAPEREPRESENTATION(#2,'Annotation','Curve2D',(#72));
#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));
#62=IFCANNOTATION('1xScRe4drECQ4DMSqUjd6e',$,'Note',$,$,#40,#61);
ENDSEC;
END-ISO-10303-21;
"#;

/// Gap 2a: `grid.rs`'s `IfcGridAxis` endpoint sampling. The grid sits in
/// the same far placement, so both endpoints of the finite local axis
/// (#10-#20) are non-finite in plan.
const GRID_AXIS_WITH_INFINITE_ENDPOINT: &str = r#"
#10=IFCCARTESIANPOINT((0.,0.));
#11=IFCCARTESIANPOINT((1.,5.));
#20=IFCPOLYLINE((#10,#11));
#30=IFCGRIDAXIS('A1',#20,.T.);
#50=IFCGRID('2xScRe4drECQ4DMSqUjd6e',$,'Grid',$,$,#40,$,(#30),(),());
ENDSEC;
END-ISO-10303-21;
"#;

/// Gap 2b: `text.rs`'s `IfcTextLiteral` placement. Same ambient placement
/// as the circle fixture above, but through the text literal's own
/// `Placement` composition instead of a bare item transform.
const TEXT_LITERAL_WITH_INFINITE_AMBIENT_PLACEMENT: &str = r#"
#70=IFCCARTESIANPOINT((0.,0.,0.));
#71=IFCAXIS2PLACEMENT3D(#70,$,$);
#72=IFCTEXTLITERAL('Hello',#71,.LEFT.);
#60=IFCSHAPEREPRESENTATION(#2,'Annotation','Annotation2D',(#72));
#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));
#62=IFCANNOTATION('3xScRe4drECQ4DMSqUjd6e',$,'Note',$,$,#40,#61);
ENDSEC;
END-ISO-10303-21;
"#;

/// The fixture, with the two nested placement steps at `step` metres each.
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

/// Control: the same fixtures with 1 m placement steps emit each item at
/// x + 2, so the drops above come from the finiteness guards and not from
/// fixtures the extractor cannot read at all.
#[test]
fn well_formed_controls_emit_each_item() {
    let circle = extract(CIRCLE_WITH_INFINITE_AMBIENT_PLACEMENT, "1.");
    let centers: Vec<_> = circle.circles.iter().map(|c| (c.center_x, c.center_y, c.radius)).collect();
    assert_eq!(centers, [(2.0, 0.0, 2.0)]);
    let grid = extract(GRID_AXIS_WITH_INFINITE_ENDPOINT, "1.");
    let endpoints: Vec<_> = grid.grid_axes.iter().map(|a| a.endpoints).collect();
    assert_eq!(endpoints, [[2.0, 0.0, 3.0, -5.0]]);
    let text = extract(TEXT_LITERAL_WITH_INFINITE_AMBIENT_PLACEMENT, "1.");
    let texts: Vec<_> = text.texts.iter().map(|t| (t.content.as_str(), t.x, t.y)).collect();
    assert_eq!(texts, [("Hello", 2.0, 0.0)]);
}
