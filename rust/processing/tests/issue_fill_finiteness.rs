// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `fill.rs`'s `IfcAnnotationFillArea` boundary-ring extraction did not guard
//! coordinates with `is_finite()`, unlike `items.rs`'s line/polyline
//! extraction which does (`x.is_finite() && y.is_finite()` before pushing a
//! point). A coordinate past f32's range flowed out of `extract_curve_ring`
//! as `f32::INFINITY`, through the WASM boundary, into `Drawing2DState`.
//!
//! Both fixtures below carry the identical far point (#11) on the second
//! point of a multi-point boundary, so the only variable is which extraction
//! path reads it — `IfcAnnotationFillArea` (fill.rs) vs. a bare `IfcPolyline`
//! on an `IfcAnnotation` (items.rs). The fixtures used to spell it `1.E400`,
//! but since #7678 the decoder refuses any literal past f32's range, so the
//! whole polyline was refused upstream and neither guard ran. Now every
//! literal is an ordinary REAL and the file's length unit is 1.E30 m: #11
//! lies at 1.E39 m, finite in f64 and infinite only at the f32 plan cast,
//! where `push_finite_point` guards. The other points land at 0, 5 and 10 m.
//! Extraction runs in the raw IFC frame: the overlay frame would re-base
//! the far point toward the origin.

use ifc_lite_processing::{extract_symbolic_data_with_provenance_in_frame, MeshFrame, SymbolicData};

fn extract(fixture: &str) -> SymbolicData {
    extract_symbolic_data_with_provenance_in_frame(fixture, MeshFrame::RawIfc)
        .expect("symbolic extraction must complete")
        .into_parts()
        .0
}

const FILL_AREA_WITH_INFINITE_COORD: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('fill-finiteness fixture'),'2;1');
FILE_NAME('test.ifc','2026-09-08',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCCONVERSIONBASEDUNIT(#7,.LENGTHUNIT.,'1.E30 m',#8);
#7=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#8=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.E30),#9);
#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCCARTESIANPOINT((0.,0.));
#11=IFCCARTESIANPOINT((1.E9,5.E-30));
#12=IFCCARTESIANPOINT((1.E-29,1.E-29));
#13=IFCCARTESIANPOINT((0.,1.E-29));
#20=IFCPOLYLINE((#10,#11,#12,#13));
#21=IFCANNOTATIONFILLAREA(#20,$);
#40=IFCLOCALPLACEMENT($,#5);
#60=IFCSHAPEREPRESENTATION(#2,'Annotation','Annotation2D',(#21));
#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));
#62=IFCANNOTATION('2xScRe4drECQ4DMSqUjd6d',$,'Note',$,$,#40,#61);
ENDSEC;
END-ISO-10303-21;
"#;

const BARE_POLYLINE_WITH_INFINITE_COORD: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('fill-finiteness contrast fixture'),'2;1');
FILE_NAME('test.ifc','2026-09-08',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCCONVERSIONBASEDUNIT(#7,.LENGTHUNIT.,'1.E30 m',#8);
#7=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#8=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.E30),#9);
#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCCARTESIANPOINT((0.,0.));
#11=IFCCARTESIANPOINT((1.E9,5.E-30));
#12=IFCCARTESIANPOINT((1.E-29,1.E-29));
#20=IFCPOLYLINE((#10,#11,#12));
#40=IFCLOCALPLACEMENT($,#5);
#60=IFCSHAPEREPRESENTATION(#2,'Annotation','Annotation2D',(#20));
#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));
#62=IFCANNOTATION('2xScRe4drECQ4DMSqUjd6d',$,'Note',$,$,#40,#61);
ENDSEC;
END-ISO-10303-21;
"#;

/// `items.rs` drops the one point whose plan coordinate is not finite and
/// keeps the rest of the polyline: (0,0) and (10,10) m.
#[test]
fn contrast_fixture_bare_polyline_drops_the_non_finite_point() {
    let data = extract(BARE_POLYLINE_WITH_INFINITE_COORD);
    let points: Vec<&[f32]> = data.polylines.iter().map(|p| p.points.as_slice()).collect();
    assert_eq!(
        points,
        [[0.0, 0.0, 10.0, -10.0].as_slice()],
        "the polyline keeps (0,0) and (10,10) and drops only the 1.E39 m point"
    );
}

/// RED (before the original fix): `IfcAnnotationFillArea`'s boundary ring
/// propagated the non-finite coordinate straight into
/// `SymbolicFillArea.points`. GREEN: the ring drops that one point, like the
/// polyline above, and the fill keeps its three finite corners.
#[test]
fn fill_area_boundary_ring_must_not_emit_non_finite_points() {
    let data = extract(FILL_AREA_WITH_INFINITE_COORD);
    let points: Vec<&[f32]> = data.fills.iter().map(|f| f.points.as_slice()).collect();
    assert_eq!(
        points,
        [[0.0, 0.0, 10.0, -10.0, 0.0, -10.0].as_slice()],
        "fill.rs must drop the 1.E39 m point and emit only finite corners"
    );
}
