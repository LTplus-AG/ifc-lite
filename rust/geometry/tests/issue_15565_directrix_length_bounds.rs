// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for #15565: IFC4x3 types the `StartParam` / `EndParam` of
//! `IfcSurfaceCurveSweptAreaSolid` and `IfcFixedReferenceSweptAreaSolid` as
//! `IfcCurveMeasureSelect`. An `IfcLengthMeasure` is a length along the
//! directrix in file length units. Read as the curve's own parameter it meant
//! edges of a polyline, multiples of a line's vector or angles of a conic.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{GeometryRouter, Result};
use ifc_lite_testkit::{mesh::{bbox, signed_volume}, step::step_file};
use std::f64::consts::{FRAC_1_SQRT_2, PI};

/// Section half-width (m) of every case but the volume one.
const HALF: f32 = 0.1;
/// Slack of an end cap that is square to its last chord, not to the curve.
const TOL_M: f64 = 5e-3;
const DEGREES: &str = "#2=IFCCONVERSIONBASEDUNIT(#3,.PLANEANGLEUNIT.,'DEGREE',#4);\n\
    #3=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n\
    #4=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#5);\n\
    #5=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);";
const RADIANS: &str = "#2=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);";

type Swept = (Vec<f32>, Vec<u32>);

/// A square section of side `side` swept along `directrix` (which defines #50)
/// with `bounds`, its first axis kept towards +Z.
fn sweep_with(directrix: &str, bounds: &str, side: f64, angle_unit: &str) -> Result<Swept> {
    let content = step_file(
        "IFC4X3_ADD2",
        &[
            "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
            angle_unit,
            "#6=IFCUNITASSIGNMENT((#1,#2));",
            "#10=IFCCARTESIANPOINT((0.,0.,0.));",
            "#11=IFCAXIS2PLACEMENT3D(#10,$,$);",
            "#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);",
            "#13=IFCPROJECT('0Test00000000000015565',$,'Test',$,$,$,$,(#12),#6);",
            "#14=IFCLOCALPLACEMENT($,#11);",
            "#15=IFCDIRECTION((1.,0.,0.));",
            "#16=IFCDIRECTION((0.,0.,1.));",
            format!("#18=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{side:?},{side:?});").as_str(),
            directrix,
            format!("#21=IFCFIXEDREFERENCESWEPTAREASOLID(#18,$,#50,{bounds},#16);").as_str(),
            "#22=IFCSHAPEREPRESENTATION(#12,'Body','AdvancedSweptSolid',(#21));",
            "#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));",
            "#24=IFCBUILDINGELEMENTPROXY('0Test0000000000000Sweep',$,'Sweep',$,$,#14,#23,$,$);",
        ],
    );
    let entity_index = ifc_lite_core::build_entity_index(&content);
    let mut decoder = EntityDecoder::with_index(&content, entity_index);
    let router = GeometryRouter::with_units(&content, &mut decoder);
    let element = decoder.decode_by_id(24).expect("decode element");
    let mesh = router.process_element(&element, &mut decoder)?;
    Ok((mesh.positions, mesh.indices))
}

fn bounds_of(directrix: &str, bounds: &str) -> ([f32; 3], [f32; 3]) {
    let (positions, indices) = sweep_with(directrix, bounds, 2.0 * f64::from(HALF), RADIANS)
        .unwrap_or_else(|error| panic!("{bounds} refused: {error}"));
    assert!(!indices.is_empty(), "{bounds} swept nothing (#15565)");
    bbox(&positions)
}

fn lengths(start: f64, end: f64) -> String {
    format!("IFCLENGTHMEASURE({start:?}),IFCLENGTHMEASURE({end:?})")
}

fn assert_within(tolerance: f64, label: &str, got: f32, want: f64) {
    assert!((f64::from(got) - want).abs() < tolerance, "{label}: got {got:.4} m, want {want:.4} m (#15565)");
}

fn assert_close(label: &str, got: f32, want: f64) {
    assert_within(TOL_M, label, got, want);
}

/// The extent along x of a sweep on the x axis.
fn assert_x(label: &str, (min, max): ([f32; 3], [f32; 3]), from: f64, to: f64) {
    assert_close(&format!("{label}, min x"), min[0], from);
    assert_close(&format!("{label}, max x"), max[0], to);
}

const EDGE: &str = "#40=IFCCARTESIANPOINT((10.,0.,0.));\n#50=IFCPOLYLINE((#10,#40));";
/// `IfcVector` of magnitude 10: one unit of its parameter is 10 m.
const LINE: &str = "#40=IFCVECTOR(#15,10.);\n#50=IFCLINE(#10,#40);";

#[test]
fn lengths_on_one_polyline_edge_sweep_the_metres_they_name() {
    let (positions, indices) = sweep_with(EDGE, &lengths(2.0, 8.0), 1.0, RADIANS).unwrap();
    assert_x("polyline", bbox(&positions), 2.0, 8.0);
    let volume = signed_volume(&positions, &indices);
    assert!((volume - 6.0).abs() < 1e-3, "volume {volume} m3, want 6 (#15565)");
}

#[test]
fn lengths_run_over_polyline_edges_of_different_length() {
    // 4 m along x, then 6 m along y: 2 m to 7 m is (2,0) -> (4,0) -> (4,3).
    let bent = "#40=IFCCARTESIANPOINT((4.,0.,0.));\n#41=IFCCARTESIANPOINT((4.,6.,0.));\n\
        #50=IFCPOLYLINE((#10,#40,#41));";
    let (min, max) = bounds_of(bent, &lengths(2.0, 7.0));
    assert_close("min x", min[0], 2.0);
    assert_close("max y", max[1], 3.0);
}

#[test]
fn lengths_on_a_line_do_not_scale_with_its_vector() {
    assert_x("line", bounds_of(LINE, &lengths(2.0, 8.0)), 2.0, 8.0);
}

#[test]
fn a_length_and_a_parameter_each_keep_their_own_meaning() {
    for (bounds, from, to) in [
        ("IFCLENGTHMEASURE(2.),IFCPARAMETERVALUE(0.5)", 2.0, 5.0),
        ("IFCPARAMETERVALUE(0.5),IFCLENGTHMEASURE(8.)", 5.0, 8.0),
        ("IFCLENGTHMEASURE(2.),$", 2.0, 10.0),
        ("$,IFCLENGTHMEASURE(8.)", 0.0, 8.0),
        // Parameters alone stay as they were.
        ("IFCPARAMETERVALUE(0.2),IFCPARAMETERVALUE(0.8)", 2.0, 8.0),
    ] {
        for (label, directrix) in [("polyline", EDGE), ("line", LINE)] {
            assert_x(&format!("{label} {bounds}"), bounds_of(directrix, bounds), from, to);
        }
    }
}

#[test]
fn lengths_on_a_circle_are_arc_lengths_in_any_angle_unit() {
    let circle = "#50=IFCCIRCLE(#11,10.);";
    for unit in [RADIANS, DEGREES] {
        // A quarter turn from (10,0) to (0,10).
        let (positions, _) = sweep_with(circle, &lengths(0.0, 5.0 * PI), 0.2, unit).unwrap();
        let (min, max) = bbox(&positions);
        assert_close("min x", min[0], 0.0);
        assert_close("min y", min[1], 0.0);
        assert_close("max y", max[1], 10.0 + f64::from(HALF));
    }
}

#[test]
fn lengths_on_an_ellipse_are_arc_lengths() {
    // A quarter of the ellipse with semi-axes 4 and 2 is 4.844224 m long.
    let (min, max) = bounds_of("#50=IFCELLIPSE(#11,4.,2.);", &lengths(0.0, 4.844224110273838));
    assert_close("min x", min[0], 0.0);
    assert_close("min y", min[1], 0.0);
    assert_close("max y", max[1], 2.0 + f64::from(HALF));
}

/// 5 m along x, then a left turn of radius 10 m about (5,10). Half of the
/// quarter arc ends at 45 degrees, with its section square to the arc there.
const HALF_WAY: f64 = 5.0 + 2.5 * PI;

fn assert_ends_half_way_round(tolerance: f64, (min, max): ([f32; 3], [f32; 3])) {
    let outer = (10.0 + f64::from(HALF)) * FRAC_1_SQRT_2;
    let inner = (10.0 - f64::from(HALF)) * FRAC_1_SQRT_2;
    assert_within(tolerance, "min x", min[0], 0.0);
    assert_within(tolerance, "max x", max[0], 5.0 + outer);
    assert_within(tolerance, "max y", max[1], 10.0 - inner);
}

#[test]
fn lengths_run_through_the_lines_and_arcs_of_a_composite_curve() {
    let composite = "#40=IFCVECTOR(#15,1.);\n#41=IFCLINE(#10,#40);\n\
        #42=IFCTRIMMEDCURVE(#41,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(5.)),.T.,.PARAMETER.);\n\
        #43=IFCCARTESIANPOINT((5.,10.,0.));\n#44=IFCDIRECTION((0.,-1.,0.));\n\
        #45=IFCAXIS2PLACEMENT3D(#43,#16,#44);\n#46=IFCCIRCLE(#45,10.);\n\
        #47=IFCTRIMMEDCURVE(#46,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.5707963267949)),.T.,.PARAMETER.);\n\
        #48=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#42);\n\
        #49=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.T.,#47);\n\
        #50=IFCCOMPOSITECURVE((#48,#49),.F.);";
    assert_ends_half_way_round(TOL_M, bounds_of(composite, &lengths(0.0, HALF_WAY)));
}

#[test]
fn lengths_follow_the_travel_direction_of_a_reversed_segment() {
    // Written (10,0) -> (8,0) -> (0,0), travelled backwards: 0 m to 4 m lies
    // inside the 8 m edge, not across the 2 m one.
    let reversed = "#40=IFCCARTESIANPOINT((10.,0.,0.));\n#41=IFCCARTESIANPOINT((8.,0.,0.));\n\
        #42=IFCPOLYLINE((#40,#41,#10));\n\
        #43=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.F.,#42);\n#50=IFCCOMPOSITECURVE((#43),.F.);";
    assert_x("reversed", bounds_of(reversed, &lengths(0.0, 4.0)), 0.0, 4.0);
}

#[test]
fn lengths_cut_an_indexed_poly_curve() {
    let s = 10.0 * FRAC_1_SQRT_2;
    let indexed = format!(
        "#40=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(5.,0.,0.),({:?},{:?},0.),(15.,10.,0.)));\n\
         #50=IFCINDEXEDPOLYCURVE(#40,(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4))),.F.);",
        5.0 + s,
        10.0 - s,
    );
    // Sampled in eight chords: the last one turns the end section by 5.6 degrees.
    assert_ends_half_way_round(0.012, bounds_of(&indexed, &lengths(0.0, HALF_WAY)));
}

#[test]
fn lengths_cut_a_trimmed_curve_from_its_own_start() {
    // The trimmed line runs from x = 1 to x = 9.
    let line = "#40=IFCVECTOR(#15,1.);\n#41=IFCLINE(#10,#40);\n\
        #50=IFCTRIMMEDCURVE(#41,(IFCPARAMETERVALUE(1.)),(IFCPARAMETERVALUE(9.)),.T.,.PARAMETER.);";
    assert_x("trimmed line", bounds_of(line, &lengths(2.0, 5.0)), 3.0, 6.0);
    // Half a turn of radius 10, cut to its first quarter.
    let circle = "#41=IFCCIRCLE(#11,10.);\n\
        #50=IFCTRIMMEDCURVE(#41,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(3.14159265358979)),.T.,.PARAMETER.);";
    let (min, max) = bounds_of(circle, &lengths(0.0, 5.0 * PI));
    assert_close("min x", min[0], 0.0);
    assert_close("max y", max[1], 10.0 + f64::from(HALF));
}

const ALIGNMENT: &str = "#40=IFCVECTOR(#15,1.);\n#41=IFCLINE(#10,#40);\n#42=IFCCARTESIANPOINT((0.,0.));\n\
    #45=IFCDIRECTION((1.,0.));\n#43=IFCAXIS2PLACEMENT2D(#42,#45);\n\
    #44=IFCCURVESEGMENT(.DISCONTINUOUS.,#43,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(10.),#41);\n\
    #50=IFCCOMPOSITECURVE((#44),.F.);";

#[test]
fn lengths_cut_a_horizontal_alignment() {
    assert_x("alignment", bounds_of(ALIGNMENT, &lengths(2.0, 8.0)), 2.0, 8.0);
}

/// A parameter on it is refused with or without a length beside it, so the
/// bound is never dropped in silence.
#[test]
fn a_parameter_on_a_horizontal_alignment_stays_refused() {
    for bounds in ["IFCPARAMETERVALUE(2.),IFCPARAMETERVALUE(8.)", "IFCPARAMETERVALUE(2.),IFCLENGTHMEASURE(8.)"] {
        let swept = sweep_with(ALIGNMENT, bounds, 0.2, RADIANS);
        assert!(!swept.is_ok_and(|(_, indices)| !indices.is_empty()), "{bounds} swept a guess");
    }
}
