// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for #15022:
//! 1. Out-of-range alignment stations (< 0 or > bounded curve length) must be
//!    refused consistently across `IfcLinearPlacement`,
//!    `IfcSectionedSolidHorizontal`, and `AlignmentAxis::evaluate`, instead of
//!    clamping in linear placement and extrapolating in sectioned solids.
//!    A solid along an `IfcPolyline` keeps the part that lies on the line.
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

fn x_range(mesh: &ifc_lite_geometry::Mesh) -> (f32, f32) {
    let x = || mesh.positions.iter().step_by(3).copied();
    (x().fold(f32::INFINITY, f32::min), x().fold(f32::NEG_INFINITY, f32::max))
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
        // The two centred 2 x 1 profiles must actually reach the sampled endpoints.
        for (x, z) in [(0., 0.), (100., 5.)] {
            for y in [-1., 1.] {
                for height in [z - 0.5, z + 0.5] {
                    assert!(mesh.positions.chunks_exact(3).any(|p| {
                        (p[0] - x).abs() < 1e-6
                            && (p[1] - y).abs() < 1e-6
                            && (p[2] - height).abs() < 1e-6
                    }), "missing section corner at ({x}, {y}, {height})");
                }
            }
        }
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
fn out_of_range_stations_place_nothing_past_a_polyline() {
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

    // This differs from the first fix of #15022, which refused the solid too. A
    // placement is a point: on the line or not. A solid is a range: the part on
    // the line is certain, so it is drawn and the missing length is reported.
    // Still nothing is evaluated past the line.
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
        let (from, to, missing) = if bad < 0.0 { (0.0, 50.0, -bad) } else { (0.0, 100.0, bad - 100.0) };
        let s = decoder.decode_by_id(15).unwrap();
        let mesh = router.process_representation_item(&s, &mut decoder).expect("part on the line");
        assert_eq!(x_range(&mesh), (from, to), "{bad}: drawn past the line");
        let (total, named) = router.take_budget_refusal_report();
        assert_eq!((total, named.len()), (1, 1), "{bad}: one line");
        let drawn = ((to - from) * 1000.0).round();
        assert_eq!((named[0].source_id, named[0].limit, named[0].reached),
            (15, drawn as u32, (f64::from(drawn) + missing * 1000.0).round() as u64), "{bad}");
    }

    // Both sections off the line: nothing of the solid is certain.
    for (a, b) in [(-10.0, -5.0), (105.0, 110.0), (-10.0, 0.0), (100.0, 110.0)] {
        let src = make(0.0, a, b);
        let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
        let s = decoder.decode_by_id(15).unwrap();
        assert!(GeometryRouter::new().process_representation_item(&s, &mut decoder).is_err(), "{a} to {b}");
    }

    // Not a polyline: a composite can have segments the sampler left out, so the
    // end it reads need not be the real end.
    let src = make(0.0, 0.0, 110.0)
        .replace("#3=IFCPOLYLINE((#1,#2));", "#30=IFCPOLYLINE((#1,#2));\n#31=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.T.,#30);\n#3=IFCCOMPOSITECURVE((#31),.F.);");
    let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
    let s = decoder.decode_by_id(15).unwrap();
    assert!(GeometryRouter::new().process_representation_item(&s, &mut decoder).is_err(), "composite");

    // A section that changes across the end: its shape there is not in the file.
    let src = make(0.0, 0.0, 110.0)
        .replace("#15=", "#16=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,3.,1.);\n#15=")
        .replace("(#10,#10)", "(#10,#16)");
    let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
    let s = decoder.decode_by_id(15).unwrap();
    let error = GeometryRouter::new().process_representation_item(&s, &mut decoder).unwrap_err().to_string();
    assert!(error.contains("the section changes across the end of the line"), "{error}");

    // Sloping polyline (horizontal 100 m, vertical 50 m -> 3D length sqrt(12500) ≈ 111.8034 m)
    // with IFC4x1 IfcDistanceExpression AlongHorizontal = .F. ends the solid at the 3D length.
    let len_3d = 100.0_f64.hypot(50.0);
    for (d, notes) in [(len_3d, 0), (len_3d + 0.05, 1), (-0.05, 1)] {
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
        let router = GeometryRouter::new();
        let mesh = router.process_representation_item(&s, &mut decoder).expect("part on the line");
        let end = if d < 0.0 { 10.0 * 100.0 / len_3d } else { 100.0 };
        let (x0, x1) = x_range(&mesh);
        assert!(x0.abs() < 1e-5 && (x1 - end as f32).abs() < 1e-5, "station {d} (3D len {len_3d}): {x0} to {x1}");
        assert_eq!(router.take_budget_refusal_report().0, notes, "station {d}");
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
        assert!((axis.length_m() - arc_len).abs() < 1e-9);
        assert_eq!(axis.geometric_boundaries_m().last(), Some(&axis.length_m()));
        let end = axis.evaluate(valid_end).unwrap();
        for (coordinate, placed) in end.point.into_iter().zip(origin_of(&m)) {
            assert!((coordinate - placed).abs() < 1e-9);
        }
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

// #15022: converting 1001 mm to metres and back overshoots the corner by one ulp.
#[test]
fn millimetre_axis_preserves_the_heading_at_its_exported_boundary() {
    let src = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X1'));ENDSEC;DATA;
#1=IFCPROJECT('p',$,$,$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCCARTESIANPOINT((1001.,0.,0.));
#12=IFCCARTESIANPOINT((1001.,1000.,0.));
#13=IFCPOLYLINE((#10,#11,#12));
#20=IFCALIGNMENT('a',$,'Road',$,$,$,$,#13);
ENDSEC;END-ISO-10303-21;";
    let axis = AlignmentAxis::from_content(src, 20).unwrap();
    let corner = axis.geometric_boundaries_m()[1];
    assert_eq!(corner, 1001.0 * 0.001);
    let at = axis.evaluate(corner).unwrap();
    assert_eq!(at.point, [corner, 0., 0.]);
    assert_eq!(at.tangent, [1., 0., 0.]);
    assert_eq!(axis.evaluate(corner.next_down()).unwrap().tangent, [1., 0., 0.]);
    assert!((axis.evaluate(corner.next_up()).unwrap().tangent[1] - 1.).abs() < 1e-12);
}

// #15022: the base projects to 100 m even though its spatial length is 125 m.
#[test]
fn gradient_base_cannot_borrow_a_sloped_chords_spatial_length() {
    let src = gradient_100m_ifc("IFCLENGTHMEASURE(110.)", "IFCLENGTHMEASURE(0.)", "IFCLENGTHMEASURE(110.)")
        .replace("#16=IFCCOMPOSITECURVE((#15),.F.);", "#70=IFCCARTESIANPOINT((0.,0.,0.));
#71=IFCCARTESIANPOINT((100.,0.,75.));
#72=IFCPOLYLINE((#70,#71));
#73=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.T.,#72);
#16=IFCCOMPOSITECURVE((#73),.F.);");
    let axis = AlignmentAxis::from_content(&src, 20).unwrap();
    assert_eq!(axis.length_m(), 100.);
    assert!(axis.evaluate(100.).is_ok());
    assert!(axis.evaluate(110.).is_err());
    let mut decoder = EntityDecoder::with_index(&src, build_entity_index(&src));
    let router = GeometryRouter::new();
    let placement = decoder.decode_by_id(51).unwrap();
    assert!(router.resolve_linear_placement_local_strict(&placement, &mut decoder).is_err());
    let solid = decoder.decode_by_id(64).unwrap();
    assert!(router.process_representation_item(&solid, &mut decoder).is_err());
}

#[path = "issue_15022_alignment_stations/parameters.rs"]
mod parameters;
#[path = "issue_15022_alignment_stations/curves.rs"]
mod curves;
