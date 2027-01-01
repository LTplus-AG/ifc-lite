// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

fn profile(ifc: &str, id: u32) -> GradientProfile {
    let index = ifc_lite_core::build_entity_index(ifc);
    let mut decoder = EntityDecoder::with_index(ifc, index);
    let curve = decoder.decode_by_id(id).unwrap();
    GradientProfile::from_curve(&curve, &mut decoder).expect("parse gradient")
}

/// Abridged from the buildingSMART "Viadotto Acerno" bridge: constant
/// grade, an R = 8000 crest arc, constant grade, closing marker.
const ACERNO: &str = r#"DATA;
#1=IFCDIRECTION((1.,0.));
#2=IFCVECTOR(#1,1.);
#3=IFCCARTESIANPOINT((0.,0.));
#4=IFCLINE(#3,#2);
#5=IFCAXIS2PLACEMENT2D(#3,$);
#6=IFCCIRCLE(#5,8000.);
#10=IFCCARTESIANPOINT((0.,55.3272130954399));
#11=IFCDIRECTION((9.99915467899166E-1,-1.30021942760379E-2));
#12=IFCAXIS2PLACEMENT2D(#10,#11);
#13=IFCCURVESEGMENT(.CONTINUOUS.,#12,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(134.07),#4);
#20=IFCCARTESIANPOINT((134.059288865966,53.5840008197099));
#21=IFCDIRECTION((9.99915467899166E-1,-1.30021942760379E-2));
#22=IFCAXIS2PLACEMENT2D(#20,#21);
#23=IFCCURVESEGMENT(.CONTSAMEGRADIENT.,#22,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(38.3),#6);
#30=IFCCARTESIANPOINT((172.359870103523,53.1776610240199));
#31=IFCDIRECTION((9.99966254946E-1,-8.21489559836E-3));
#32=IFCAXIS2PLACEMENT2D(#30,#31);
#33=IFCCURVESEGMENT(.CONTSAMEGRADIENT.,#32,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(176.48),#4);
#40=IFCCARTESIANPOINT((348.841611735963,51.7278330195199));
#41=IFCDIRECTION((9.99966254946E-1,-8.21489559836E-3));
#42=IFCAXIS2PLACEMENT2D(#40,#41);
#43=IFCCURVESEGMENT(.DISCONTINUOUS.,#42,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(0.),#4);
#50=IFCGRADIENTCURVE((#13,#23,#33,#43),.F.,$,$);
ENDSEC;
"#;

#[test]
fn hits_authored_heights_at_segment_starts() {
    let p = profile(ACERNO, 50);
    for (station, height) in [
        (0.0, 55.3272130954399),
        (134.059288865966, 53.5840008197099),
        (172.359870103523, 53.1776610240199),
        (348.841611735963, 51.7278330195199),
    ] {
        let (h, _) = p.evaluate(station);
        assert!((h - height).abs() < 1e-3, "station {station}: {h} vs {height}");
    }
}

#[test]
fn arc_ends_on_the_next_segment_tangentially() {
    let p = profile(ACERNO, 50);
    // Just before the arc/line junction the arc's height and grade must
    // agree with the following line's start (continuity the file declares).
    let (h, g) = p.evaluate(172.359870103523 - 1e-6);
    assert!((h - 53.1776610240199).abs() < 2e-3, "arc end height {h}");
    assert!((g - -8.21517280533015E-3).abs() < 1e-5, "arc end grade {g}");
}

#[test]
fn constant_grade_is_linear_and_extrapolates() {
    let p = profile(ACERNO, 50);
    let (h, g) = p.evaluate(67.0);
    assert!((h - (55.3272130954399 - 0.0130032934717528 * 67.0)).abs() < 1e-6);
    assert!((g - -0.0130032934717528).abs() < 1e-9);
    // Past the closing marker (10 m on) its grade continues.
    let (h_end, _) = p.evaluate(358.841611735963);
    assert!((h_end - (51.7278330195199 - 8.21517280533015E-3 * 10.0)).abs() < 1e-4, "{h_end}");
}

#[test]
fn non_gradient_curve_is_none() {
    let ifc = "DATA;\n#1=IFCCARTESIANPOINT((0.,0.));\n#2=IFCPOLYLINE((#1,#1));\nENDSEC;\n";
    let index = ifc_lite_core::build_entity_index(ifc);
    let mut decoder = EntityDecoder::with_index(ifc, index);
    let e = decoder.decode_by_id(2).unwrap();
    assert!(GradientProfile::from_curve(&e, &mut decoder).is_none());
}

#[test]
fn final_circle_keeps_curving_without_closing_marker() {
    // #5327: IfcGradientCurve need not have a trailing zero-length
    // segment. The final circle's own radius and length still define
    // its elevation and tangent.
    let ifc = "DATA;\n#1=IFCCARTESIANPOINT((0.,0.));\n#2=IFCAXIS2PLACEMENT2D(#1,$);\n#3=IFCCIRCLE(#2,100.);\n#4=IFCCURVESEGMENT(.CONTINUOUS.,#2,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(20.),#3);\n#5=IFCGRADIENTCURVE((#4),.F.,$,$);\nENDSEC;";
    let p = profile(ifc, 5);
    let (h, grade) = p.evaluate(10.0);
    assert!((h - (100.0 - (10000.0_f64 - 100.0).sqrt())).abs() < 1e-8);
    assert!((grade - 10.0 / (10000.0_f64 - 100.0).sqrt()).abs() < 1e-8);
}

#[test]
fn unknown_parent_does_not_silently_become_parabola() {
    // #5327: shape inference from adjacent grades only applies to
    // known profile parents. An arbitrary parent must not fabricate
    // an elevation profile.
    let ifc = "DATA;\n#1=IFCCARTESIANPOINT((0.,0.));\n#2=IFCAXIS2PLACEMENT2D(#1,$);\n#3=IFCCLOTHOID(#2,100.);\n#4=IFCCURVESEGMENT(.CONTINUOUS.,#2,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(20.),#3);\n#5=IFCGRADIENTCURVE((#4),.F.,$,$);\nENDSEC;";
    let index = ifc_lite_core::build_entity_index(ifc);
    let mut decoder = EntityDecoder::with_index(ifc, index);
    let curve = decoder.decode_by_id(5).unwrap();
    assert!(GradientProfile::from_curve(&curve, &mut decoder).is_none());
}
