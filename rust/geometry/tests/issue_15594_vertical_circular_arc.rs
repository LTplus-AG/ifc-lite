// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15594: an IFC4x1 `IfcAlignment2DVerSegCircularArc` lies on its circle. It
//! was read as the parabola of the same radius and reported as exact.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{sample_alignment_axes, AlignmentCurve, AlignmentFrame, AlignmentSamplingOptions, Vector3};

/// A straight 200 m axis along +X with one vertical arc from station 0.
fn model(length: f64, height: f64, grade: f64, radius: f64, convex: bool) -> String {
    let convex = if convex { ".T." } else { ".F." };
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X1'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('p',$,$,$,$,$,$,$,#2);\n\
#2=IFCUNITASSIGNMENT((#3));\n\
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#10=IFCCARTESIANPOINT((0.,0.));\n\
#11=IFCLINESEGMENT2D(#10,0.,200.);\n\
#12=IFCALIGNMENT2DHORIZONTALSEGMENT($,$,$,#11);\n\
#13=IFCALIGNMENT2DHORIZONTAL(0.,(#12));\n\
#14=IFCALIGNMENT2DVERSEGCIRCULARARC($,$,$,0.,{length:?},{height:?},{grade:?},{radius:?},{convex});\n\
#15=IFCALIGNMENT2DVERTICAL((#14));\n\
#16=IFCALIGNMENTCURVE(#13,#15,$);\n\
#20=IFCALIGNMENT('a',$,'Road',$,$,$,$,#16);\n\
ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn frame(content: &str, station: f64) -> AlignmentFrame {
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let directrix = decoder.decode_by_id(16).expect("decode the alignment curve");
    AlignmentCurve::parse(&directrix, &mut decoder)
        .expect("parse the alignment curve")
        .expect("an alignment curve")
        .evaluate(station)
}

#[track_caller]
fn assert_frame(frame: &AlignmentFrame, height: f64, tangent: [f64; 3]) {
    assert!((frame.origin.z - height).abs() < 1e-9, "height {} != {height}", frame.origin.z);
    let tangent = Vector3::new(tangent[0], tangent[1], tangent[2]);
    assert!((frame.tangent - tangent).norm() < 1e-9, "tangent {:?} != {tangent:?}", frame.tangent);
}

#[test]
fn a_sag_arc_follows_its_circle() {
    // The circle around (0, 100) with radius 100: 100 - sqrt(100^2 - 60^2) = 20
    // at station 60, rising 3 in 4. The parabola gave 18 and 3 in 5.
    let content = model(60.0, 0.0, 0.0, 100.0, false);
    assert_frame(&frame(&content, 60.0), 20.0, [0.8, 0.0, 0.6]);
    assert_frame(&frame(&content, 28.0), 4.0, [0.96, 0.0, 0.28]);
}

#[test]
fn a_crest_arc_starting_on_a_grade_levels_out() {
    // Grade 3 in 4 on a crest of radius 100 is level after 60 m, 20 m higher.
    let content = model(60.0, 5.0, 0.75, 100.0, true);
    assert_frame(&frame(&content, 0.0), 5.0, [0.8, 0.0, 0.6]);
    assert_frame(&frame(&content, 60.0), 25.0, [1.0, 0.0, 0.0]);
    // Past the arc the profile runs on along its end grade.
    assert_frame(&frame(&content, 80.0), 25.0, [1.0, 0.0, 0.0]);
}

#[test]
fn a_quarter_circle_ends_vertical() {
    let content = model(100.0, 0.0, 0.0, 100.0, false);
    assert_frame(&frame(&content, 100.0), 100.0, [0.0, 0.0, 1.0]);
}

#[test]
fn a_nearly_flat_arc_keeps_its_small_rise() {
    // 100^2 / (2 * 1e12): lost when it is the difference of two radii.
    let z = frame(&model(100.0, 0.0, 0.0, 1e12, false), 100.0).origin.z;
    assert!((z - 5e-9).abs() < 1e-15, "{z:e}");
}

#[test]
fn the_sampled_axis_is_exact_and_on_the_circle() {
    let content = model(60.0, 0.0, 0.0, 100.0, false);
    let options = AlignmentSamplingOptions { spacing_m: 20.0, ..Default::default() };
    let report = sample_alignment_axes(&content, options).expect("sample the axis");
    assert!(report.diagnostics.is_empty(), "{:?}", report.diagnostics);
    let sample = report.axes[0].samples.iter().find(|s| s.geometric_horizontal_distance_m == 60.0);
    let sample = sample.expect("a sample at 60 m");
    assert!((sample.point[2] - 20.0).abs() < 1e-9, "{:?}", sample.point);
    assert!((sample.tangent[2] / sample.tangent[0] - 0.75).abs() < 1e-9, "{:?}", sample.tangent);
}

#[test]
fn an_arc_longer_than_its_circle_is_reported_as_approximate() {
    // Radius 100 ends after 100 m, the file asks for 120: there is no circle to
    // follow, so the parabola stays (120^2 / 200 = 72) and the report says so.
    let content = model(120.0, 0.0, 0.0, 100.0, false);
    assert!((frame(&content, 120.0).origin.z - 72.0).abs() < 1e-9);
    let report = sample_alignment_axes(&content, AlignmentSamplingOptions::default()).expect("sample the axis");
    assert_eq!(report.axes.len(), 1);
    assert!(!report.diagnostics.is_empty(), "an approximated profile was reported as exact");
}
