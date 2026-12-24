// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for #15022:
//! 1. Out-of-range alignment stations (< 0 or > bounded curve length) must be
//!    refused consistently across `IfcLinearPlacement`,
//!    `IfcSectionedSolidHorizontal`, and `AlignmentAxis::evaluate`, instead of
//!    clamping in linear placement and extrapolating in sectioned solids.
//! 2. `IfcPointByDistanceExpression.DistanceAlong` typed as `IfcParameterValue`
//!    must convert `IfcCircle` (plane angle * radius) and `IfcLine` (scaled by
//!    `Dir.Magnitude`) and refuse unsupported basis curves in `IfcLinearPlacement`
//!    via the same shared resolver used by `IfcSectionedSolidHorizontal`.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::placement::resolve_chain;
use ifc_lite_geometry::{AlignmentAxis, GeometryRouter};

/// 100 m `+X` horizontal `IfcCompositeCurve` with a constant 5 % grade
/// `IfcGradientCurve` starting at `(0, 0, 0)`, carrying:
/// - `#20` `IfcAlignment` (for `AlignmentAxis`)
/// - `#51` `IfcLinearPlacement` at `linear_dist`
/// - `#64` `IfcSectionedSolidHorizontal` from `sec_start` to `sec_end`
fn gradient_100m_ifc(linear_dist: &str, sec_start: &str, sec_end: &str) -> String {
    let grade = 0.05_f64;
    let inv = 1.0 / (1.0 + grade * grade).sqrt();
    let vy = grade * inv;
    let v_len = 100.0 * (1.0 + grade * grade).sqrt();
    format!(
        "ISO-10303-21;\nHEADER;\n\
         FILE_DESCRIPTION((''),'2;1');\n\
         FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
         #1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #2=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n\
         #3=IFCUNITASSIGNMENT((#1,#2));\n\
         #4=IFCPROJECT('1000000000000000000001',$,'P',$,$,$,$,$,#3);\n\
         #10=IFCCARTESIANPOINT((0.,0.));\n\
         #11=IFCDIRECTION((1.,0.));\n\
         #12=IFCAXIS2PLACEMENT2D(#10,#11);\n\
         #13=IFCVECTOR(#11,1.);\n\
         #14=IFCLINE(#10,#13);\n\
         #15=IFCCURVESEGMENT(.CONTINUOUS.,#12,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(100.),#14);\n\
         #16=IFCCOMPOSITECURVE((#15),.F.);\n\
         #17=IFCDIRECTION(({inv:?},{vy:?}));\n\
         #18=IFCAXIS2PLACEMENT2D(#10,#17);\n\
         #19=IFCCURVESEGMENT(.CONTINUOUS.,#18,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({v_len:?}),#14);\n\
         #21=IFCGRADIENTCURVE((#19),.F.,#16,$);\n\
         #22=IFCSHAPEREPRESENTATION($,'Axis',$,(#21));\n\
         #23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));\n\
         #20=IFCALIGNMENT('1000000000000000000002',$,'A',$,$,$,#23,$);\n\
         #49=IFCPOINTBYDISTANCEEXPRESSION({linear_dist},$,$,$,#21);\n\
         #50=IFCAXIS2PLACEMENTLINEAR(#49,$,$);\n\
         #51=IFCLINEARPLACEMENT($,#50,$);\n\
         #60=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);\n\
         #61=IFCPOINTBYDISTANCEEXPRESSION({sec_start},$,$,$,#21);\n\
         #62=IFCAXIS2PLACEMENTLINEAR(#61,$,$);\n\
         #63=IFCPOINTBYDISTANCEEXPRESSION({sec_end},$,$,$,#21);\n\
         #65=IFCAXIS2PLACEMENTLINEAR(#63,$,$);\n\
         #64=IFCSECTIONEDSOLIDHORIZONTAL(#21,(#60,#60),(#62,#65));\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn origin_of(m: &[f64; 16]) -> [f64; 3] {
    [m[12], m[13], m[14]]
}

#[test]
fn out_of_range_stations_refused_across_all_three_consumers_on_gradient_curve() {
    // In-range controls agree across all three consumers.
    for (s, want) in [
        (0.0, [0.0, 0.0, 0.0]),
        (50.0, [50.0, 0.0, 2.5]),
        (100.0, [100.0, 0.0, 5.0]),
    ] {
        let src = gradient_100m_ifc(
            &format!("IFCLENGTHMEASURE({s:?})"),
            "IFCLENGTHMEASURE(0.)",
            "IFCLENGTHMEASURE(100.)",
        );
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let router = GeometryRouter::new();

        let placement = decoder.decode_by_id(51).unwrap();
        let strict = router
            .resolve_linear_placement_local_strict(&placement, &mut decoder)
            .expect("in-range linear placement");
        let got = origin_of(&strict);
        for k in 0..3 {
            assert!((got[k] - want[k]).abs() < 1e-6, "s={s} linear {got:?} vs {want:?}");
        }

        let axis = AlignmentAxis::from_content(&src, 20).unwrap();
        let sample = axis.evaluate(s).expect("in-range alignment sampling");
        for k in 0..3 {
            assert!((sample.point[k] - want[k]).abs() < 1e-6, "s={s} sampling {:?}", sample.point);
        }
    }

    // Valid sectioned solid spanning [0, 100] succeeds.
    {
        let src = gradient_100m_ifc(
            "IFCLENGTHMEASURE(50.)",
            "IFCLENGTHMEASURE(0.)",
            "IFCLENGTHMEASURE(100.)",
        );
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let solid = decoder.decode_by_id(64).unwrap();
        let mesh = GeometryRouter::new()
            .process_representation_item(&solid, &mut decoder)
            .expect("in-range sectioned solid");
        assert!(!mesh.positions.is_empty());
    }

    // Out-of-range stations (-10, -0.01, 100.01, 110) must be refused by all three consumers.
    for bad in [-10.0_f64, -0.01, 100.01, 110.0] {
        let (sec_a, sec_b) = if bad < 0.0 {
            (format!("IFCLENGTHMEASURE({bad:?})"), "IFCLENGTHMEASURE(50.)".to_string())
        } else {
            ("IFCLENGTHMEASURE(0.)".to_string(), format!("IFCLENGTHMEASURE({bad:?})"))
        };
        let src = gradient_100m_ifc(&format!("IFCLENGTHMEASURE({bad:?})"), &sec_a, &sec_b);
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let router = GeometryRouter::new();

        let placement = decoder.decode_by_id(51).unwrap();
        assert!(
            router.resolve_linear_placement_local_strict(&placement, &mut decoder).is_err(),
            "station {bad}: IfcLinearPlacement strict must refuse out-of-range station",
        );
        assert!(
            resolve_chain(&placement, &mut decoder).is_err(),
            "station {bad}: IfcLinearPlacement resolve_chain must refuse out-of-range station",
        );
        assert!(
            decoder.refused_records() > 0,
            "station {bad}: refused linear placement must be counted",
        );

        let solid = decoder.decode_by_id(64).unwrap();
        assert!(
            router.process_representation_item(&solid, &mut decoder).is_err(),
            "station {bad}: IfcSectionedSolidHorizontal must refuse out-of-range station",
        );

        let axis = AlignmentAxis::from_content(&src, 20).unwrap();
        assert!(
            axis.evaluate(bad).is_err(),
            "station {bad}: AlignmentAxis::evaluate must refuse out-of-range station",
        );
    }
}

#[test]
fn out_of_range_stations_refused_on_polyline_basis() {
    let make = |d_linear: f64, d_sec_a: f64, d_sec_b: f64| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #2=IFCCARTESIANPOINT((100.,0.,0.));\n\
             #3=IFCPOLYLINE((#1,#2));\n\
             #4=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({d_linear:?}),$,$,$,#3);\n\
             #5=IFCAXIS2PLACEMENTLINEAR(#4,$,$);\n\
             #6=IFCLINEARPLACEMENT($,#5,$);\n\
             #10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);\n\
             #11=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({d_sec_a:?}),$,$,$,#3);\n\
             #12=IFCAXIS2PLACEMENTLINEAR(#11,$,$);\n\
             #13=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({d_sec_b:?}),$,$,$,#3);\n\
             #14=IFCAXIS2PLACEMENTLINEAR(#13,$,$);\n\
             #15=IFCSECTIONEDSOLIDHORIZONTAL(#3,(#10,#10),(#12,#14));\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        )
    };

    // Valid endpoints succeed.
    for d in [0.0, 50.0, 100.0] {
        let src = make(d, 0.0, 100.0);
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let p = decoder.decode_by_id(6).unwrap();
        let m = GeometryRouter::new()
            .resolve_linear_placement_local_strict(&p, &mut decoder)
            .expect("in-range polyline placement");
        assert!((m[12] - d).abs() < 1e-9);
    }

    // Out-of-range stations refused for both linear placement and sectioned solid.
    for bad in [-10.0, -0.01, 100.01, 110.0] {
        let (a, b) = if bad < 0.0 { (bad, 50.0) } else { (0.0, bad) };
        let src = make(bad, a, b);
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let router = GeometryRouter::new();
        let p = decoder.decode_by_id(6).unwrap();
        assert!(
            router.resolve_linear_placement_local_strict(&p, &mut decoder).is_err(),
            "polyline linear placement must refuse {bad}",
        );
        assert!(decoder.refused_records() > 0);
        let s = decoder.decode_by_id(15).unwrap();
        assert!(
            router.process_representation_item(&s, &mut decoder).is_err(),
            "polyline sectioned solid must refuse {bad}",
        );
    }

    // Sloping polyline (horizontal 100 m, vertical 50 m -> 3D length sqrt(12500) ≈ 111.8034 m)
    // with IFC4x1 IfcDistanceExpression AlongHorizontal = .F. refuses stations past 3D length.
    let len_3d = 100.0_f64.hypot(50.0);
    for (d, expect_ok) in [(len_3d, true), (len_3d + 0.05, false), (-0.05, false)] {
        let (a, b) = if d < 0.0 { (d, 10.0) } else { (0.0, d) };
        let src = format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X1'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #2=IFCCARTESIANPOINT((100.,0.,50.));\n\
             #3=IFCPOLYLINE((#1,#2));\n\
             #10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);\n\
             #11=IFCDISTANCEEXPRESSION({a:?},0.,0.,0.,.F.);\n\
             #12=IFCDISTANCEEXPRESSION({b:?},0.,0.,0.,.F.);\n\
             #13=IFCSECTIONEDSOLIDHORIZONTAL(#3,(#10,#10),(#11,#12));\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        );
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let s = decoder.decode_by_id(13).unwrap();
        assert_eq!(
            GeometryRouter::new().process_representation_item(&s, &mut decoder).is_ok(),
            expect_ok,
            "AlongHorizontal=.F. station {d} (3D len {len_3d})",
        );
    }
}

#[test]
fn curved_gradient_exact_endpoint_succeeds_while_past_end_refuses() {
    let arc_len = 50.0 * std::f64::consts::PI; // R = 100 m quarter circle = 157.07963267948966
    let make = |d: f64| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
             #2=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n\
             #3=IFCUNITASSIGNMENT((#1,#2));\n\
             #4=IFCPROJECT('1000000000000000000001',$,'P',$,$,$,$,$,#3);\n\
             #10=IFCCARTESIANPOINT((0.,0.));\n\
             #11=IFCDIRECTION((1.,0.));\n\
             #12=IFCAXIS2PLACEMENT2D(#10,#11);\n\
             #13=IFCCIRCLE(#12,100.);\n\
             #14=IFCCURVESEGMENT(.CONTINUOUS.,#12,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({arc_len:?}),#13);\n\
             #15=IFCCOMPOSITECURVE((#14),.F.);\n\
             #16=IFCVECTOR(#11,1.);\n\
             #17=IFCLINE(#10,#16);\n\
             #18=IFCCURVESEGMENT(.CONTINUOUS.,#12,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({arc_len:?}),#17);\n\
             #19=IFCGRADIENTCURVE((#18),.F.,#15,$);\n\
             #22=IFCSHAPEREPRESENTATION($,'Axis',$,(#19));\n\
             #23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));\n\
             #20=IFCALIGNMENT('1000000000000000000002',$,'A',$,$,$,#23,$);\n\
             #30=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({d:?}),$,$,$,#19);\n\
             #31=IFCAXIS2PLACEMENTLINEAR(#30,$,$);\n\
             #32=IFCLINEARPLACEMENT($,#31,$);\n\
             #40=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);\n\
             #41=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#19);\n\
             #42=IFCAXIS2PLACEMENTLINEAR(#41,$,$);\n\
             #43=IFCSECTIONEDSOLIDHORIZONTAL(#19,(#40,#40),(#42,#31));\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        )
    };

    // Exact authored end and 10-digit rounded end must succeed despite chord shortening.
    for valid_end in [arc_len, 157.0796327] {
        let src = make(valid_end);
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let router = GeometryRouter::new();
        let p = decoder.decode_by_id(32).unwrap();
        let m = router
            .resolve_linear_placement_local_strict(&p, &mut decoder)
            .expect("exact authored arc end must succeed");
        assert!((m[12] - 100.0).abs() < 1e-4 && (m[13] - 100.0).abs() < 1e-4, "{m:?}");
        let s = decoder.decode_by_id(43).unwrap();
        assert!(router.process_representation_item(&s, &mut decoder).is_ok());
        let axis = AlignmentAxis::from_content(&src, 20).unwrap();
        assert!(axis.evaluate(valid_end).is_ok());
    }

    // Past the authored end must refuse across all three consumers.
    for bad in [-0.5, arc_len + 0.5] {
        let src = make(bad);
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let router = GeometryRouter::new();
        let p = decoder.decode_by_id(32).unwrap();
        assert!(router.resolve_linear_placement_local_strict(&p, &mut decoder).is_err(), "{bad}");
        let s = decoder.decode_by_id(43).unwrap();
        assert!(router.process_representation_item(&s, &mut decoder).is_err(), "{bad}");
        let axis = AlignmentAxis::from_content(&src, 20).unwrap();
        assert!(axis.evaluate(bad).is_err(), "{bad}");
    }
}

#[test]
fn linear_placement_converts_parameter_value_on_circle_with_plane_angle_unit() {
    let make = |angle_unit: &str, dist: &str| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
             #3=IFCCIRCLE(#2,10.);\n\
             #4=IFCPOINTBYDISTANCEEXPRESSION({dist},$,$,$,#3);\n\
             #5=IFCAXIS2PLACEMENTLINEAR(#4,$,$);\n\
             #6=IFCLINEARPLACEMENT($,#5,$);\n\
             #10=IFCPROJECT('1000000000000000000001',$,'P',$,$,$,$,$,#12);\n\
             #12=IFCUNITASSIGNMENT((#13,#14));\n\
             #13=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
             {angle_unit}\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        )
    };
    let degree_unit = "#14=IFCCONVERSIONBASEDUNIT(#15,.PLANEANGLEUNIT.,'DEGREE',#16);\n\
                       #15=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n\
                       #16=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(0.017453292519943295),#17);\n\
                       #17=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);";
    let radian_unit = "#14=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);";

    // 90 degrees on radius-10 circle -> (0, 10, 0), tangent (-1, 0, 0).
    {
        let src = make(degree_unit, "IFCPARAMETERVALUE(90.)");
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let router = GeometryRouter::with_units(&src, &mut decoder);
        let p = decoder.decode_by_id(6).unwrap();
        let m = router
            .resolve_linear_placement_local_strict(&p, &mut decoder)
            .expect("90 deg circle parameter");
        assert!(m[12].abs() < 1e-6 && (m[13] - 10.0).abs() < 1e-6 && m[14].abs() < 1e-6, "{m:?}");
        assert!((m[0] + 1.0).abs() < 1e-6 && m[1].abs() < 1e-6, "tangent {m:?}");
    }

    // pi/2 radians on radius-10 circle -> (0, 10, 0).
    {
        let half_pi = std::f64::consts::FRAC_PI_2;
        let src = make(radian_unit, &format!("IFCPARAMETERVALUE({half_pi:?})"));
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let router = GeometryRouter::with_units(&src, &mut decoder);
        let p = decoder.decode_by_id(6).unwrap();
        let m = router
            .resolve_linear_placement_local_strict(&p, &mut decoder)
            .expect("pi/2 rad circle parameter");
        assert!(m[12].abs() < 1e-6 && (m[13] - 10.0).abs() < 1e-6, "{m:?}");
    }

    // Out-of-range circle parameter (outside [0, 2pi] per IFC 4.3.2.0 §8.9.3.18) refused.
    for bad in ["IFCPARAMETERVALUE(-10.)", "IFCPARAMETERVALUE(400.)"] {
        let src = make(degree_unit, bad);
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let router = GeometryRouter::with_units(&src, &mut decoder);
        let p = decoder.decode_by_id(6).unwrap();
        assert!(
            router.resolve_linear_placement_local_strict(&p, &mut decoder).is_err(),
            "{bad} must be refused",
        );
    }
}

#[test]
fn linear_placement_converts_parameter_value_on_scaled_line() {
    let make = |dist: &str| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #2=IFCDIRECTION((1.,0.,0.));\n\
             #3=IFCVECTOR(#2,5.);\n\
             #4=IFCLINE(#1,#3);\n\
             #5=IFCPOINTBYDISTANCEEXPRESSION({dist},$,$,$,#4);\n\
             #6=IFCAXIS2PLACEMENTLINEAR(#5,$,$);\n\
             #7=IFCLINEARPLACEMENT($,#6,$);\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        )
    };

    // Parameter 3 on Dir.Magnitude = 5 -> x = 15 (IFC 4.3.2.0 §8.9.3.37).
    for (dist, want_x) in [
        ("IFCPARAMETERVALUE(3.)", 15.0),
        ("IFCPARAMETERVALUE(-2.)", -10.0),
        ("IFCLENGTHMEASURE(7.)", 7.0),
    ] {
        let src = make(dist);
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let p = decoder.decode_by_id(7).unwrap();
        let m = GeometryRouter::new()
            .resolve_linear_placement_local_strict(&p, &mut decoder)
            .unwrap_or_else(|e| panic!("{dist}: {e}"));
        assert!(
            (m[12] - want_x).abs() < 1e-9 && m[13].abs() < 1e-9 && m[14].abs() < 1e-9,
            "{dist}: got ({}, {}, {}), want ({want_x}, 0, 0)",
            m[12],
            m[13],
            m[14],
        );
    }
}

#[test]
fn linear_placement_refuses_parameter_value_on_unsupported_basis_curves() {
    // IfcGradientCurve with IfcParameterValue -> refused (matches sectioned_positions).
    {
        let src = gradient_100m_ifc(
            "IFCPARAMETERVALUE(5.)",
            "IFCLENGTHMEASURE(0.)",
            "IFCLENGTHMEASURE(50.)",
        );
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let p = decoder.decode_by_id(51).unwrap();
        assert!(
            GeometryRouter::new()
                .resolve_linear_placement_local_strict(&p, &mut decoder)
                .is_err(),
            "IfcParameterValue on IfcGradientCurve must be refused",
        );
        assert!(decoder.refused_records() > 0);
    }

    // IfcPolyline with IfcParameterValue -> refused.
    {
        let src = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #2=IFCCARTESIANPOINT((100.,0.,0.));\n\
             #3=IFCPOLYLINE((#1,#2));\n\
             #4=IFCPOINTBYDISTANCEEXPRESSION(IFCPARAMETERVALUE(0.5),$,$,$,#3);\n\
             #5=IFCAXIS2PLACEMENTLINEAR(#4,$,$);\n\
             #6=IFCLINEARPLACEMENT($,#5,$);\n\
             ENDSEC;\nEND-ISO-10303-21;\n";
        let mut decoder = EntityDecoder::with_index(src, build_entity_index(src));
        let p = decoder.decode_by_id(6).unwrap();
        assert!(
            GeometryRouter::new()
                .resolve_linear_placement_local_strict(&p, &mut decoder)
                .is_err(),
            "IfcParameterValue on IfcPolyline must be refused",
        );
        assert!(decoder.refused_records() > 0);
    }

    // Unsupported typed measure (not IfcLengthMeasure / IfcParameterValue) -> refused.
    {
        let src = gradient_100m_ifc(
            "IFCRATIOMEASURE(0.5)",
            "IFCLENGTHMEASURE(0.)",
            "IFCRATIOMEASURE(0.5)",
        );
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let router = GeometryRouter::new();
        let p = decoder.decode_by_id(51).unwrap();
        assert!(router.resolve_linear_placement_local_strict(&p, &mut decoder).is_err());
        let s = decoder.decode_by_id(64).unwrap();
        assert!(router.process_representation_item(&s, &mut decoder).is_err());
    }
}

#[test]
fn sectioned_solid_on_curved_composite_and_sloping_gradient_admits_exact_endpoint() {
    // Defect #1: quarter-circle IfcCompositeCurve (R = 100, L = 50*pi) in
    // IfcSectionedSolidHorizontal uses ArcLengthMap (along_horizontal = false).
    // Its chord-shortened length is ~6.47e-4 m below 50*pi; exact endpoint must
    // still succeed while past-end refuses.
    let valid_end = 50.0 * std::f64::consts::PI;
    let make_composite = |sec_end: f64| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT((0.,0.));\n\
             #2=IFCDIRECTION((1.,0.));\n\
             #3=IFCAXIS2PLACEMENT2D(#1,#2);\n\
             #4=IFCCIRCLE(#3,100.);\n\
             #5=IFCCURVESEGMENT(.CONTINUOUS.,#3,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({valid_end:.12}),#4);\n\
             #6=IFCCOMPOSITECURVE((#5),.F.);\n\
             #10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);\n\
             #11=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#6);\n\
             #12=IFCAXIS2PLACEMENTLINEAR(#11,$,$);\n\
             #13=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({sec_end:.12}),$,$,$,#6);\n\
             #14=IFCAXIS2PLACEMENTLINEAR(#13,$,$);\n\
             #15=IFCSECTIONEDSOLIDHORIZONTAL(#6,(#10,#10),(#12,#14));\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        )
    };

    let ok_src = make_composite(valid_end);
    let mut decoder = EntityDecoder::with_index(&ok_src, build_entity_index(&ok_src));
    let solid = decoder.decode_by_id(15).unwrap();
    let mesh = GeometryRouter::new()
        .process_representation_item(&solid, &mut decoder)
        .expect("exact endpoint on curved IfcCompositeCurve directrix must succeed");
    assert!(!mesh.is_empty());

    for bad_end in [-0.01, valid_end + 0.01] {
        let bad_src = make_composite(bad_end);
        let mut decoder = EntityDecoder::with_index(&bad_src, build_entity_index(&bad_src));
        let solid = decoder.decode_by_id(15).unwrap();
        assert!(
            GeometryRouter::new()
                .process_representation_item(&solid, &mut decoder)
                .is_err(),
            "out-of-range curved IfcCompositeCurve station {bad_end} must be refused",
        );
    }

    // Sloping curved IfcGradientCurve (R = 100, L = 50*pi, grade = 0.05) with
    // IFC4x1 IfcDistanceExpression (AlongHorizontal = .F.): exact 3D arc length
    // 50*pi*sqrt(1 + 0.05^2) succeeds, past-end refuses.
    let exact_3d = valid_end * (1.0_f64 + 0.05 * 0.05).sqrt();
    let make_sloping_curved = |sec_end: f64| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT((0.,0.));\n\
             #2=IFCDIRECTION((1.,0.));\n\
             #3=IFCAXIS2PLACEMENT2D(#1,#2);\n\
             #4=IFCCIRCLE(#3,100.);\n\
             #5=IFCCURVESEGMENT(.CONTINUOUS.,#3,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({valid_end:.12}),#4);\n\
             #6=IFCCOMPOSITECURVE((#5),.F.);\n\
             #10=IFCCARTESIANPOINT((0.,0.));\n\
             #11=IFCDIRECTION((1.,0.05));\n\
             #12=IFCAXIS2PLACEMENT2D(#10,#11);\n\
             #13=IFCVECTOR(#2,1.);\n\
             #14=IFCLINE(#10,#13);\n\
             #15=IFCCURVESEGMENT(.CONTINUOUS.,#12,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({exact_3d:.12}),#14);\n\
             #21=IFCGRADIENTCURVE((#15),.F.,#6,$);\n\
             #30=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);\n\
             #31=IFCDISTANCEEXPRESSION(0.,0.,0.,0.,.F.);\n\
             #32=IFCDISTANCEEXPRESSION({sec_end:.12},0.,0.,0.,.F.);\n\
             #33=IFCSECTIONEDSOLIDHORIZONTAL(#21,(#30,#30),(#31,#32));\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        )
    };
    let ok_src = make_sloping_curved(exact_3d);
    let mut decoder = EntityDecoder::with_index(&ok_src, build_entity_index(&ok_src));
    let solid = decoder.decode_by_id(33).unwrap();
    let mesh = GeometryRouter::new()
        .process_representation_item(&solid, &mut decoder)
        .expect("exact 3D arc-length endpoint on sloping curved gradient must succeed");
    assert!(!mesh.is_empty());

    let bad_src = make_sloping_curved(exact_3d + 0.01);
    let mut decoder = EntityDecoder::with_index(&bad_src, build_entity_index(&bad_src));
    let solid = decoder.decode_by_id(33).unwrap();
    assert!(
        GeometryRouter::new()
            .process_representation_item(&solid, &mut decoder)
            .is_err(),
        "past-end 3D arc-length station on sloping curved gradient must be refused",
    );
}

#[test]
fn linear_placement_line_magnitude_edge_cases() {
    // Defect #2: huge Dir.Magnitude must not overflow to zero tangent, tiny
    // positive Magnitude must work consistently for length & parameter measures,
    // and non-positive Magnitude must be refused.
    let make = |mag: &str, dist: &str| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #2=IFCDIRECTION((1.,0.,0.));\n\
             #3=IFCVECTOR(#2,{mag});\n\
             #4=IFCLINE(#1,#3);\n\
             #5=IFCPOINTBYDISTANCEEXPRESSION({dist},$,$,$,#4);\n\
             #6=IFCAXIS2PLACEMENTLINEAR(#5,$,$);\n\
             #7=IFCLINEARPLACEMENT($,#6,$);\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        )
    };

    for (mag, dist, want_x) in [
        ("1.E200", "IFCLENGTHMEASURE(10.)", 10.0),
        ("1.E-15", "IFCLENGTHMEASURE(10.)", 10.0),
        ("1.E-15", "IFCPARAMETERVALUE(1.E16)", 10.0),
    ] {
        let src = make(mag, dist);
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let p = decoder.decode_by_id(7).unwrap();
        let m = GeometryRouter::new()
            .resolve_linear_placement_local_strict(&p, &mut decoder)
            .unwrap_or_else(|e| panic!("mag={mag} dist={dist}: {e}"));
        assert!(
            (m[12] - want_x).abs() < 1e-6 && (m[0] - 1.0).abs() < 1e-6,
            "mag={mag} dist={dist}: got {m:?}",
        );
    }

    for (mag, dist) in [
        ("-5.", "IFCLENGTHMEASURE(10.)"),
        ("0.", "IFCLENGTHMEASURE(10.)"),
        ("-5.", "IFCPARAMETERVALUE(2.)"),
    ] {
        let src = make(mag, dist);
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let p = decoder.decode_by_id(7).unwrap();
        assert!(
            GeometryRouter::new()
                .resolve_linear_placement_local_strict(&p, &mut decoder)
                .is_err(),
            "mag={mag} dist={dist} must be refused",
        );
    }
}

#[test]
fn authored_length_never_inflates_unsampled_segment_or_breaks_dangling_parent_fallback() {
    // Defect #3a: second segment has Placement = $ (skipped during sampling).
    // Sampled curve is only 50 m long; station 80 m must be refused, not clamped.
    let skipped = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
         #1=IFCCARTESIANPOINT((0.,0.));\n\
         #2=IFCDIRECTION((1.,0.));\n\
         #3=IFCAXIS2PLACEMENT2D(#1,#2);\n\
         #4=IFCVECTOR(#2,1.);\n\
         #5=IFCLINE(#1,#4);\n\
         #6=IFCCURVESEGMENT(.CONTINUOUS.,#3,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(50.),#5);\n\
         #7=IFCCURVESEGMENT(.CONTINUOUS.,$,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(50.),#5);\n\
         #8=IFCCOMPOSITECURVE((#6,#7),.F.);\n\
         #9=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(80.),$,$,$,#8);\n\
         #10=IFCAXIS2PLACEMENTLINEAR(#9,$,$);\n\
         #11=IFCLINEARPLACEMENT($,#10,$);\n\
         ENDSEC;\nEND-ISO-10303-21;\n";
    let mut decoder = EntityDecoder::with_index(skipped, build_entity_index(skipped));
    let p = decoder.decode_by_id(11).unwrap();
    assert!(
        GeometryRouter::new()
            .resolve_linear_placement_local_strict(&p, &mut decoder)
            .is_err(),
        "skipped segment must not inflate domain length past sampled curve",
    );

    // Defect #3b: dangling ParentCurve still allows lenient sparse fallback
    // (does not turn EntityNotFound into a hard decode error).
    let dangling = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
         #1=IFCCARTESIANPOINT((0.,0.));\n\
         #2=IFCCARTESIANPOINT((100.,0.));\n\
         #3=IFCDIRECTION((1.,0.));\n\
         #4=IFCAXIS2PLACEMENT2D(#1,#3);\n\
         #5=IFCAXIS2PLACEMENT2D(#2,#3);\n\
         #6=IFCCURVESEGMENT(.CONTINUOUS.,#4,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(100.),#9999);\n\
         #7=IFCCURVESEGMENT(.DISCONTINUOUS.,#5,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(0.),#9999);\n\
         #8=IFCCOMPOSITECURVE((#6,#7),.F.);\n\
         #9=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(50.),$,$,$,#8);\n\
         #10=IFCAXIS2PLACEMENTLINEAR(#9,$,$);\n\
         #11=IFCLINEARPLACEMENT($,#10,$);\n\
         ENDSEC;\nEND-ISO-10303-21;\n";
    let mut decoder = EntityDecoder::with_index(dangling, build_entity_index(dangling));
    let p = decoder.decode_by_id(11).unwrap();
    let m = GeometryRouter::new()
        .resolve_linear_placement_local_strict(&p, &mut decoder)
        .expect("lenient sparse fallback on dangling ParentCurve must still resolve");
    assert!((m[12] - 50.0).abs() < 1e-6 && m[13].abs() < 1e-6, "{m:?}");
}

#[test]
fn linear_placement_admits_exact_endpoint_on_trimmed_arc_indexed_arc_and_ifc4_composite() {
    // Defect #4: tessellated curved basis curves beyond IfcCurveSegment.
    let quarter = 5.0 * std::f64::consts::PI; // R = 10, 90 deg arc

    // 4a: IfcTrimmedCurve over IfcCircle.
    let make_trimmed = |dist: f64| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
             #3=IFCCIRCLE(#2,10.);\n\
             #4=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE({half_pi:.12})),.T.,.PARAMETER.);\n\
             #5=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({dist:.12}),$,$,$,#4);\n\
             #6=IFCAXIS2PLACEMENTLINEAR(#5,$,$);\n\
             #7=IFCLINEARPLACEMENT($,#6,$);\n\
             ENDSEC;\nEND-ISO-10303-21;\n",
            half_pi = std::f64::consts::FRAC_PI_2,
        )
    };
    let ok_src = make_trimmed(quarter);
    let mut decoder = EntityDecoder::with_index(&ok_src, build_entity_index(&ok_src));
    let p = decoder.decode_by_id(7).unwrap();
    let m = GeometryRouter::new()
        .resolve_linear_placement_local_strict(&p, &mut decoder)
        .expect("exact endpoint on trimmed circular arc must succeed");
    assert!(m[12].abs() < 1e-4 && (m[13] - 10.0).abs() < 1e-4, "{m:?}");

    let bad_src = make_trimmed(quarter + 0.01);
    let mut decoder = EntityDecoder::with_index(&bad_src, build_entity_index(&bad_src));
    let p = decoder.decode_by_id(7).unwrap();
    assert!(GeometryRouter::new().resolve_linear_placement_local_strict(&p, &mut decoder).is_err());

    // 4b: IfcIndexedPolyCurve with IfcArcIndex (quarter circle R = 10).
    let mid_xy = 10.0 * std::f64::consts::FRAC_1_SQRT_2;
    let make_indexed = |dist: f64| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINTLIST2D(((10.,0.),({mid_xy:.12},{mid_xy:.12}),(0.,10.)));\n\
             #2=IFCINDEXEDPOLYCURVE(#1,(IFCARCINDEX((1,2,3))),.F.);\n\
             #5=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({dist:.12}),$,$,$,#2);\n\
             #6=IFCAXIS2PLACEMENTLINEAR(#5,$,$);\n\
             #7=IFCLINEARPLACEMENT($,#6,$);\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        )
    };
    let ok_src = make_indexed(quarter);
    let mut decoder = EntityDecoder::with_index(&ok_src, build_entity_index(&ok_src));
    let p = decoder.decode_by_id(7).unwrap();
    let m = GeometryRouter::new()
        .resolve_linear_placement_local_strict(&p, &mut decoder)
        .expect("exact endpoint on IfcIndexedPolyCurve arc must succeed");
    assert!(m[12].abs() < 1e-4 && (m[13] - 10.0).abs() < 1e-4, "{m:?}");

    let bad_src = make_indexed(quarter + 0.01);
    let mut decoder = EntityDecoder::with_index(&bad_src, build_entity_index(&bad_src));
    let p = decoder.decode_by_id(7).unwrap();
    assert!(GeometryRouter::new().resolve_linear_placement_local_strict(&p, &mut decoder).is_err());

    // 4c: IFC4 IfcCompositeCurve of IfcCompositeCurveSegment (10 m polyline + R=10 quarter arc).
    let composite_end = 10.0 + quarter;
    let make_ifc4_comp = |dist: f64| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #2=IFCCARTESIANPOINT((10.,0.,0.));\n\
             #3=IFCPOLYLINE((#1,#2));\n\
             #4=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#3);\n\
             #10=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
             #11=IFCCIRCLE(#10,10.);\n\
             #12=IFCTRIMMEDCURVE(#11,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE({half_pi:.12})),.T.,.PARAMETER.);\n\
             #13=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#12);\n\
             #14=IFCCOMPOSITECURVE((#4,#13),.F.);\n\
             #15=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({dist:.12}),$,$,$,#14);\n\
             #16=IFCAXIS2PLACEMENTLINEAR(#15,$,$);\n\
             #17=IFCLINEARPLACEMENT($,#16,$);\n\
             ENDSEC;\nEND-ISO-10303-21;\n",
            half_pi = std::f64::consts::FRAC_PI_2,
        )
    };
    let ok_src = make_ifc4_comp(composite_end);
    let mut decoder = EntityDecoder::with_index(&ok_src, build_entity_index(&ok_src));
    let p = decoder.decode_by_id(17).unwrap();
    let m = GeometryRouter::new()
        .resolve_linear_placement_local_strict(&p, &mut decoder)
        .expect("exact endpoint on IFC4 IfcCompositeCurveSegment arc must succeed");
    assert!(m[12].abs() < 1e-4 && (m[13] - 10.0).abs() < 1e-4, "{m:?}");

    let bad_src = make_ifc4_comp(composite_end + 0.01);
    let mut decoder = EntityDecoder::with_index(&bad_src, build_entity_index(&bad_src));
    let p = decoder.decode_by_id(17).unwrap();
    assert!(GeometryRouter::new().resolve_linear_placement_local_strict(&p, &mut decoder).is_err());
}

#[test]
fn circle_parameter_360_degrees_with_8_digit_factor_admitted_and_361_refused() {
    // Defect #5: 360 * 0.017453293 = 6.28318548 is 1.7e-7 rad past TAU
    // (common 8-digit STEP DEGREE factor); inclusive 0 <= u <= 2*pi must admit
    // 360 deg while still refusing 361 deg.
    let make = |param: &str| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #10=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n\
             #11=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n\
             #12=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.017453293),#10);\n\
             #13=IFCCONVERSIONBASEDUNIT(#11,.PLANEANGLEUNIT.,'DEGREE',#12);\n\
             #14=IFCUNITASSIGNMENT((#13));\n\
             #15=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#14);\n\
             #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
             #3=IFCCIRCLE(#2,10.);\n\
             #4=IFCPOINTBYDISTANCEEXPRESSION({param},$,$,$,#3);\n\
             #5=IFCAXIS2PLACEMENTLINEAR(#4,$,$);\n\
             #6=IFCLINEARPLACEMENT($,#5,$);\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        )
    };

    let ok_src = make("IFCPARAMETERVALUE(360.)");
    let mut decoder = EntityDecoder::with_index(&ok_src, build_entity_index(&ok_src));
    let router = GeometryRouter::with_units(&ok_src, &mut decoder);
    let p = decoder.decode_by_id(6).unwrap();
    let m = router
        .resolve_linear_placement_local_strict(&p, &mut decoder)
        .expect("360 deg on IfcCircle with 8-digit DEGREE factor must succeed");
    assert!((m[12] - 10.0).abs() < 1e-6 && m[13].abs() < 1e-6, "{m:?}");

    let bad_src = make("IFCPARAMETERVALUE(361.)");
    let mut decoder = EntityDecoder::with_index(&bad_src, build_entity_index(&bad_src));
    let router = GeometryRouter::with_units(&bad_src, &mut decoder);
    let p = decoder.decode_by_id(6).unwrap();
    assert!(
        router
            .resolve_linear_placement_local_strict(&p, &mut decoder)
            .is_err(),
        "361 deg must still be refused",
    );
}
