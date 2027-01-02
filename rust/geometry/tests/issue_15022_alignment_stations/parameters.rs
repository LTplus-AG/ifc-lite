// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// #15022
use super::*;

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
fn circle_parameter_360_degrees_with_8_digit_factor_admitted_and_out_of_range_refused() {
    // 360 * 0.017453293 = 6.28318548 is 1.7e-7 rad past TAU (common 8-digit
    // STEP DEGREE factor); inclusive 0 <= u <= 2*pi must admit 360 deg while
    // refusing -1 deg and 361 deg in BOTH IfcLinearPlacement and
    // IfcSectionedSolidHorizontal, including at tiny radius (1e-8) where a 1e-9
    // distance floor would otherwise admit 361 deg.
    let make = |radius: f64, linear_param: &str, sec_start: &str, sec_end: &str| {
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
             #3=IFCCIRCLE(#2,{radius:?});\n\
             #4=IFCPOINTBYDISTANCEEXPRESSION({linear_param},$,$,$,#3);\n\
             #5=IFCAXIS2PLACEMENTLINEAR(#4,$,$);\n\
             #6=IFCLINEARPLACEMENT($,#5,$);\n\
             #20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);\n\
             #21=IFCPOINTBYDISTANCEEXPRESSION({sec_start},$,$,$,#3);\n\
             #22=IFCAXIS2PLACEMENTLINEAR(#21,$,$);\n\
             #23=IFCPOINTBYDISTANCEEXPRESSION({sec_end},$,$,$,#3);\n\
             #24=IFCAXIS2PLACEMENTLINEAR(#23,$,$);\n\
             #25=IFCSECTIONEDSOLIDHORIZONTAL(#3,(#20,#20),(#22,#24));\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        )
    };

    for radius in [10.0_f64, 1e-8] {
        // Rounded 360 deg accepted in both consumers.
        let ok_src = make(
            radius,
            "IFCPARAMETERVALUE(360.)",
            "IFCPARAMETERVALUE(0.)",
            "IFCPARAMETERVALUE(360.)",
        );
        let mut decoder = EntityDecoder::with_index(&ok_src, build_entity_index(&ok_src));
        let router = GeometryRouter::with_units(&ok_src, &mut decoder);
        let p = decoder.decode_by_id(6).unwrap();
        let m = router
            .resolve_linear_placement_local_strict(&p, &mut decoder)
            .unwrap_or_else(|e| panic!("radius={radius}: 360 deg linear placement failed: {e}"));
        assert!(
            (m[12] - radius).abs() < 1e-9 * radius && m[13].abs() < 1e-9 * radius,
            "radius={radius}: {m:?}",
        );
        let s = decoder.decode_by_id(25).unwrap();
        let mesh = router
            .process_representation_item(&s, &mut decoder)
            .unwrap_or_else(|e| panic!("radius={radius}: 360 deg sectioned solid failed: {e}"));
        assert!(!mesh.is_empty());

        // -1 deg and 361 deg refused in both consumers at both normal and tiny radius.
        for bad in ["IFCPARAMETERVALUE(-1.)", "IFCPARAMETERVALUE(361.)"] {
            let (sec_a, sec_b) = if bad.contains('-') {
                (bad, "IFCPARAMETERVALUE(90.)")
            } else {
                ("IFCPARAMETERVALUE(0.)", bad)
            };
            let bad_src = make(radius, bad, sec_a, sec_b);
            let mut decoder = EntityDecoder::with_index(&bad_src, build_entity_index(&bad_src));
            let router = GeometryRouter::with_units(&bad_src, &mut decoder);
            let p = decoder.decode_by_id(6).unwrap();
            assert!(
                router.resolve_linear_placement_local_strict(&p, &mut decoder).is_err(),
                "radius={radius} {bad}: IfcLinearPlacement must refuse out-of-range circle angle",
            );
            let s = decoder.decode_by_id(25).unwrap();
            assert!(
                router.process_representation_item(&s, &mut decoder).is_err(),
                "radius={radius} {bad}: IfcSectionedSolidHorizontal must refuse out-of-range circle angle",
            );
        }
    }
}

#[test]
fn direct_circle_length_path_enforces_circumference_bounds_in_both_consumers() {
    // Direct IfcCircle directrix (where AlignmentCurve::parse returns None)
    // must still enforce [0, 2*pi*R] for IfcLengthMeasure and IFC4x1
    // IfcDistanceExpression in IfcSectionedSolidHorizontal, and scale-invariant
    // endpoint tolerance in both consumers at tiny radius (1e-8).
    let make = |radius: f64, linear_dist: f64, sec_a: f64, sec_b: f64| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
             #3=IFCCIRCLE(#2,{radius:?});\n\
             #4=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({linear_dist:?}),$,$,$,#3);\n\
             #5=IFCAXIS2PLACEMENTLINEAR(#4,$,$);\n\
             #6=IFCLINEARPLACEMENT($,#5,$);\n\
             #20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);\n\
             #21=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({sec_a:?}),$,$,$,#3);\n\
             #22=IFCAXIS2PLACEMENTLINEAR(#21,$,$);\n\
             #23=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({sec_b:?}),$,$,$,#3);\n\
             #24=IFCAXIS2PLACEMENTLINEAR(#23,$,$);\n\
             #25=IFCSECTIONEDSOLIDHORIZONTAL(#3,(#20,#20),(#22,#24));\n\
             #31=IFCDISTANCEEXPRESSION({sec_a:?},0.,0.,0.,.T.);\n\
             #32=IFCDISTANCEEXPRESSION({sec_b:?},0.,0.,0.,.T.);\n\
             #33=IFCSECTIONEDSOLIDHORIZONTAL(#3,(#20,#20),(#31,#32));\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        )
    };

    for (radius, excess) in [(10.0_f64, 0.01_f64), (1e-8_f64, 1.745e-10_f64)] {
        let circ = std::f64::consts::TAU * radius;

        // Exact [0, 2*pi*R] succeeds in both consumers and both sectioned position schemas.
        let ok_src = make(radius, circ, 0.0, circ);
        let mut decoder = EntityDecoder::with_index(&ok_src, build_entity_index(&ok_src));
        let router = GeometryRouter::new();
        let p = decoder.decode_by_id(6).unwrap();
        assert!(
            router.resolve_linear_placement_local_strict(&p, &mut decoder).is_ok(),
            "radius={radius}: exact circumference must succeed in IfcLinearPlacement",
        );
        for id in [25, 33] {
            let s = decoder.decode_by_id(id).unwrap();
            let mesh = router
                .process_representation_item(&s, &mut decoder)
                .unwrap_or_else(|e| panic!("radius={radius} #{id}: exact circumference failed: {e}"));
            assert!(!mesh.is_empty());
        }

        // Negative and past-circumference distances refused everywhere.
        for bad in [-excess, circ + excess] {
            let (a, b) = if bad < 0.0 { (bad, circ * 0.5) } else { (0.0, bad) };
            let bad_src = make(radius, bad, a, b);
            let mut decoder = EntityDecoder::with_index(&bad_src, build_entity_index(&bad_src));
            let router = GeometryRouter::new();
            let p = decoder.decode_by_id(6).unwrap();
            assert!(
                router.resolve_linear_placement_local_strict(&p, &mut decoder).is_err(),
                "radius={radius} bad={bad}: IfcLinearPlacement must refuse out-of-range length",
            );
            for id in [25, 33] {
                let s = decoder.decode_by_id(id).unwrap();
                assert!(
                    router.process_representation_item(&s, &mut decoder).is_err(),
                    "radius={radius} bad={bad} #{id}: IfcSectionedSolidHorizontal must refuse out-of-range length",
                );
            }
        }
    }

    // Malformed direct IfcCircle (non-positive Radius) must be refused instead of
    // silently falling back to straight_y_frame.
    for bad_radius in [0.0, -5.0] {
        let src = make(bad_radius, 1.0, 0.0, 1.0);
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let router = GeometryRouter::new();
        for id in [25, 33] {
            let s = decoder.decode_by_id(id).unwrap();
            assert!(
                router.process_representation_item(&s, &mut decoder).is_err(),
                "bad_radius={bad_radius} #{id}: malformed IfcCircle directrix must be refused",
            );
        }
    }
}
