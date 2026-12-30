// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// #15022
use super::*;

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
fn indexed_arc_scale_relative_degeneracy_in_sectioned_and_linear_placement() {
    // Quarter-circle IfcArcIndex at both normal (R = 10) and tiny (R = 1e-8)
    // scale, plus genuinely collinear IfcArcIndex (in-order and folded).
    // Full f64 precision ({:?}) ensures tiny-radius points are not truncated.
    let make_arc = |p1: (f64, f64), p2: (f64, f64), p3: (f64, f64), linear_dist: f64, sec_a: f64, sec_b: f64| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINTLIST2D((({x1:?},{y1:?}),({x2:?},{y2:?}),({x3:?},{y3:?})));\n\
             #2=IFCINDEXEDPOLYCURVE(#1,(IFCARCINDEX((1,2,3))),.F.);\n\
             #4=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({linear_dist:?}),$,$,$,#2);\n\
             #5=IFCAXIS2PLACEMENTLINEAR(#4,$,$);\n\
             #6=IFCLINEARPLACEMENT($,#5,$);\n\
             #20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);\n\
             #21=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({sec_a:?}),$,$,$,#2);\n\
             #22=IFCAXIS2PLACEMENTLINEAR(#21,$,$);\n\
             #23=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({sec_b:?}),$,$,$,#2);\n\
             #24=IFCAXIS2PLACEMENTLINEAR(#23,$,$);\n\
             #25=IFCSECTIONEDSOLIDHORIZONTAL(#2,(#20,#20),(#22,#24));\n\
             #31=IFCDISTANCEEXPRESSION({sec_a:?},0.,0.,0.,.T.);\n\
             #32=IFCDISTANCEEXPRESSION({sec_b:?},0.,0.,0.,.T.);\n\
             #33=IFCSECTIONEDSOLIDHORIZONTAL(#2,(#20,#20),(#31,#32));\n\
             ENDSEC;\nEND-ISO-10303-21;\n",
            x1 = p1.0,
            y1 = p1.1,
            x2 = p2.0,
            y2 = p2.1,
            x3 = p3.0,
            y3 = p3.1,
        )
    };

    // 1. Quarter-circle IfcArcIndex at normal and tiny (R = 1e-8) scale.
    for (radius, excess) in [(10.0_f64, 0.01_f64), (1e-8_f64, 1e-10_f64)] {
        let mid_xy = radius * std::f64::consts::FRAC_1_SQRT_2;
        let quarter = 0.5 * std::f64::consts::PI * radius;
        let p1 = (radius, 0.0);
        let p2 = (mid_xy, mid_xy);
        let p3 = (0.0, radius);

        let ok_src = make_arc(p1, p2, p3, quarter, 0.0, quarter);
        let mut decoder = EntityDecoder::with_index(&ok_src, build_entity_index(&ok_src));
        let router = GeometryRouter::new();
        let p = decoder.decode_by_id(6).unwrap();
        let m = router
            .resolve_linear_placement_local_strict(&p, &mut decoder)
            .unwrap_or_else(|e| panic!("radius={radius}: exact quarter-arc linear placement failed: {e}"));
        assert!(
            m[12].abs() < 1e-9 * radius && (m[13] - radius).abs() < 1e-9 * radius,
            "radius={radius}: endpoint {m:?}",
        );
        for id in [25, 33] {
            let s = decoder.decode_by_id(id).unwrap();
            let mesh = router
                .process_representation_item(&s, &mut decoder)
                .unwrap_or_else(|e| panic!("radius={radius} #{id}: exact quarter-arc sectioned solid failed: {e}"));
            assert!(!mesh.is_empty());
        }

        for bad in [-excess, quarter + excess] {
            let (a, b) = if bad < 0.0 { (bad, quarter * 0.5) } else { (0.0, bad) };
            let bad_src = make_arc(p1, p2, p3, bad, a, b);
            let mut decoder = EntityDecoder::with_index(&bad_src, build_entity_index(&bad_src));
            let router = GeometryRouter::new();
            let p = decoder.decode_by_id(6).unwrap();
            assert!(
                router.resolve_linear_placement_local_strict(&p, &mut decoder).is_err(),
                "radius={radius} bad={bad}: IfcLinearPlacement must refuse out-of-range indexed arc",
            );
            for id in [25, 33] {
                let s = decoder.decode_by_id(id).unwrap();
                assert!(
                    router.process_representation_item(&s, &mut decoder).is_err(),
                    "radius={radius} bad={bad} #{id}: IfcSectionedSolidHorizontal must refuse out-of-range indexed arc",
                );
            }
        }
    }

    // 2. Genuinely collinear IfcArcIndex (in-order and folded) at normal and tiny scale.
    for (scale, excess) in [(10.0_f64, 0.01_f64), (1e-8_f64, 1e-10_f64)] {
        for (label, p2, p3, expected_len, end_x) in [
            ("in-order", (0.5 * scale, 0.0), (scale, 0.0), scale, scale),
            ("folded", (scale, 0.0), (0.5 * scale, 0.0), 1.5 * scale, 0.5 * scale),
        ] {
            let p1 = (0.0, 0.0);
            let ok_src = make_arc(p1, p2, p3, expected_len, 0.0, expected_len);
            let mut decoder = EntityDecoder::with_index(&ok_src, build_entity_index(&ok_src));
            let router = GeometryRouter::new();
            let p = decoder.decode_by_id(6).unwrap();
            let m = router
                .resolve_linear_placement_local_strict(&p, &mut decoder)
                .unwrap_or_else(|e| panic!("collinear {label} scale={scale}: linear failed: {e}"));
            assert!(
                (m[12] - end_x).abs() < 1e-9 * scale && m[13].abs() < 1e-9 * scale,
                "collinear {label} scale={scale}: {m:?}",
            );
            for id in [25, 33] {
                let s = decoder.decode_by_id(id).unwrap();
                let mesh = router
                    .process_representation_item(&s, &mut decoder)
                    .unwrap_or_else(|e| panic!("collinear {label} scale={scale} #{id}: sectioned failed: {e}"));
                assert!(!mesh.is_empty());
            }

            for bad in [-excess, expected_len + excess] {
                let (a, b) = if bad < 0.0 { (bad, expected_len * 0.5) } else { (0.0, bad) };
                let bad_src = make_arc(p1, p2, p3, bad, a, b);
                let mut decoder = EntityDecoder::with_index(&bad_src, build_entity_index(&bad_src));
                let router = GeometryRouter::new();
                let p = decoder.decode_by_id(6).unwrap();
                assert!(
                    router.resolve_linear_placement_local_strict(&p, &mut decoder).is_err(),
                    "collinear {label} scale={scale} bad={bad}: linear must refuse out-of-range",
                );
                for id in [25, 33] {
                    let s = decoder.decode_by_id(id).unwrap();
                    assert!(
                        router.process_representation_item(&s, &mut decoder).is_err(),
                        "collinear {label} scale={scale} bad={bad} #{id}: sectioned must refuse out-of-range",
                    );
                }
            }
        }
    }
}
