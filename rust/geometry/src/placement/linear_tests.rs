// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for `linear.rs` (#859): authored `CartesianPosition` precedence
//! and polyline sampling.

use super::*;
use crate::{GeometryRouter, Point3, Vector3};
use super::linear::sample_polyline_at_distance;

// #12991: two placements using the same parameter-trimmed linear basis.
const SHARED_ARC: &str = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X3'));ENDSEC;DATA;
    #1=IFCCARTESIANPOINT((0.,0.));
    #2=IFCAXIS2PLACEMENT2D(#1,$);
    #3=IFCCIRCLE(#2,10.);
    #4=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(45.)),(IFCPARAMETERVALUE(90.)),.T.,.PARAMETER.);
    #5=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#4);
    #6=IFCAXIS2PLACEMENTLINEAR(#5,$,$);
    #7=IFCLINEARPLACEMENT($,#6,$);
    #8=IFCLINEARPLACEMENT($,#6,$);
    ENDSEC;END-ISO-10303-21;";

#[test]
fn linear_basis_reseed_updates_warm_and_new_placements_12991() {
    let mut decoder = ifc_lite_core::EntityDecoder::new(SHARED_ARC);
    let first = decoder.decode_by_id(7).unwrap();
    let second = decoder.decode_by_id(8).unwrap();
    decoder.seed_unit_scales(1., 1_f64.to_radians());
    let before = resolve_chain(&first, &mut decoder).unwrap();
    assert!((before[(0, 3)] - 10. / 2_f64.sqrt()).abs() < 1e-9);

    decoder.seed_unit_scales(1., 2_f64.to_radians());
    for placement in [&second, &first] {
        let after = resolve_chain(placement, &mut decoder).unwrap();
        assert!(after[(0, 3)].abs() < 1e-9, "{after:?}");
        assert!((after[(1, 3)] - 10.).abs() < 1e-9, "{after:?}");
    }
}

#[test]
fn length_scale_reseed_resamples_warm_and_new_linear_placements_12991() {
    let content = SHARED_ARC.replace("IFCLENGTHMEASURE(0.)", "IFCLENGTHMEASURE(1.)");
    let angle_scale = 1_f64.to_radians();
    let mut decoder = ifc_lite_core::EntityDecoder::new(&content);
    let first = decoder.decode_by_id(7).unwrap();
    let second = decoder.decode_by_id(8).unwrap();
    decoder.seed_unit_scales(0.001, angle_scale);
    let coarse = resolve_chain(&first, &mut decoder).unwrap();

    let mut fresh = ifc_lite_core::EntityDecoder::new(&content);
    fresh.seed_unit_scales(1., angle_scale);
    let expected = resolve_chain(&second, &mut fresh).unwrap();
    assert_ne!(
        coarse, expected,
        "distance must distinguish the two sample densities"
    );

    decoder.seed_unit_scales(1., angle_scale);
    assert_eq!(
        resolve_chain(&second, &mut decoder).unwrap(),
        expected,
        "stale basis"
    );
    assert_eq!(
        resolve_chain(&first, &mut decoder).unwrap(),
        expected,
        "stale transform"
    );
}

#[test]
fn linear_basis_cache_hit_honors_cancellation_12991() {
    use crate::resource::{ExecutionAccount, ExecutionPolicy, ResourceLimits};
    let mut decoder = ifc_lite_core::EntityDecoder::new(SHARED_ARC);
    let first = decoder.decode_by_id(7).unwrap();
    let second = decoder.decode_by_id(8).unwrap();
    decoder.seed_unit_scales(1., 1_f64.to_radians());
    let expected = resolve_chain(&first, &mut decoder).unwrap();

    let account = ExecutionAccount::new(ExecutionPolicy::Bounded(ResourceLimits::default()));
    account.cancel();
    let result = account.scope(|| resolve_chain(&second, &mut decoder));
    assert!(matches!(result, Err(PlacementError::ProgramStopped(_))), "{result:?}");
    assert!(decoder.get_placement_transform_cached(second.id).is_none());
    assert_eq!(decoder.refused_records(), 0);

    let active = ExecutionAccount::new(ExecutionPolicy::Bounded(ResourceLimits::default()));
    assert_eq!(active.scope(|| resolve_chain(&second, &mut decoder)).unwrap(), expected);
}

mod cartesian_position_tests {
    use super::*;
    use ifc_lite_core::EntityDecoder;

    /// An `IfcLinearPlacement` whose curve IS sampleable (a straight
    /// polyline; sampling would put the origin at (5, 0, 0)) but that also
    /// carries an authored `CartesianPosition` at (10, 20, 30). The authored
    /// position wins: it is exact by construction, whereas the sampler is
    /// bounded by its sampling density, so the exporter's pre-baked answer
    /// stays the more trustworthy of the two whenever it exists.
    const AUTHORED_IFC: &str = "ISO-10303-21;\nHEADER;\n\
FILE_DESCRIPTION((''),'2;1');\n\
FILE_NAME('t.ifc','2024-01-01T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
#2=IFCCARTESIANPOINT((100.,0.,0.));\n\
#3=IFCPOLYLINE((#1,#2));\n\
#4=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(5.),$,$,$,#3);\n\
#5=IFCAXIS2PLACEMENTLINEAR(#4,$,$);\n\
#6=IFCCARTESIANPOINT((10.,20.,30.));\n\
#7=IFCAXIS2PLACEMENT3D(#6,$,$);\n\
#8=IFCLINEARPLACEMENT($,#5,#7);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    #[test]
    fn authored_cartesian_position_wins_over_curve_sampling() {
        let mut decoder = EntityDecoder::new(AUTHORED_IFC);
        let placement = decoder.decode_by_id(8).expect("decode #8");
        let m = resolve_chain(&placement, &mut decoder).expect("resolve linear placement");
        assert!(
            (m[(0, 3)] - 10.0).abs() < 1e-9
                && (m[(1, 3)] - 20.0).abs() < 1e-9
                && (m[(2, 3)] - 30.0).abs() < 1e-9,
            "authored CartesianPosition (10, 20, 30) must win; got \
             ({}, {}, {}) — (5, 0, 0) means the sampler took priority",
            m[(0, 3)],
            m[(1, 3)],
            m[(2, 3)],
        );
    }

    /// Same precedence on an `IfcGradientCurve` basis. `DistanceAlong` = 5 m
    /// runs along the horizontal `BaseCurve` to `(5, 0, 50.5)`; the authored
    /// `CartesianPosition` still wins when present.
    #[test]
    fn authored_position_wins_over_gradient_curve_elevation() {
        let gradient = AUTHORED_IFC.replace(
            "#4=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(5.),$,$,$,#3);",
            "#20=IFCCARTESIANPOINT((0.,50.));\n#21=IFCDIRECTION((1.,0.1));\n#22=IFCAXIS2PLACEMENT2D(#20,#21);\n\
#23=IFCDIRECTION((1.,0.));\n#24=IFCVECTOR(#23,1.);\n#25=IFCLINE(#20,#24);\n\
#26=IFCCURVESEGMENT(.CONTINUOUS.,#22,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(100.),#25);\n\
#27=IFCGRADIENTCURVE((#26),.F.,#3,$);\n\
#4=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(5.),$,$,$,#27);",
        );
        for (content, want) in [
            (gradient.clone(), (10.0, 20.0, 30.0)),
            (
                gradient.replace("#8=IFCLINEARPLACEMENT($,#5,#7);", "#8=IFCLINEARPLACEMENT($,#5,$);"),
                (5.0, 0.0, 50.5),
            ),
        ] {
            let mut decoder = EntityDecoder::new(&content);
            let placement = decoder.decode_by_id(8).expect("decode #8");
            let m = resolve_chain(&placement, &mut decoder).expect("resolve linear placement");
            let got = (m[(0, 3)], m[(1, 3)], m[(2, 3)]);
            assert!((got.0 - want.0).abs() < 1e-6 && (got.1 - want.1).abs() < 1e-6 && (got.2 - want.2).abs() < 1e-6,
                "expected {want:?}, got {got:?}");
        }
    }

    /// #5327: authored vertical chainage can begin at 1000 while the
    /// horizontal base curve begins at local station zero. Linear placement
    /// evaluates `DistanceAlong` along the horizontal base curve and rebases
    /// the vertical profile before placing an object without CartesianPosition.
    #[test]
    fn gradient_linear_placement_rebases_authored_station_along_horizontal() {
        let content = AUTHORED_IFC.replace(
            "#4=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(5.),$,$,$,#3);",
            "#20=IFCCARTESIANPOINT((1000.,50.));\n#21=IFCDIRECTION((1.,0.1));\n#22=IFCAXIS2PLACEMENT2D(#20,#21);\n\
#23=IFCDIRECTION((1.,0.));\n#24=IFCVECTOR(#23,1.);\n#25=IFCLINE(#20,#24);\n\
#26=IFCCURVESEGMENT(.CONTINUOUS.,#22,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(100.),#25);\n\
#27=IFCGRADIENTCURVE((#26),.F.,#3,$);\n\
#4=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(5.),$,$,$,#27);",
        ).replace("#8=IFCLINEARPLACEMENT($,#5,#7);", "#8=IFCLINEARPLACEMENT($,#5,$);");
        let mut decoder = EntityDecoder::new(&content);
        let placement = decoder.decode_by_id(8).expect("decode placement");
        let m = resolve_chain(&placement, &mut decoder).expect("resolve placement");
        assert!((m[(0, 3)] - 5.0).abs() < 1e-6, "horizontal station = {}", m[(0, 3)]);
        assert!((m[(2, 3)] - 50.5).abs() < 1e-6, "rebased elevation = {}", m[(2, 3)]);
    }

    /// With no authored position (`$`), the sampler still resolves the
    /// station: 5 m along the +X polyline.
    #[test]
    fn sampler_still_used_when_no_authored_position() {
        let content = AUTHORED_IFC.replace("#8=IFCLINEARPLACEMENT($,#5,#7);", "#8=IFCLINEARPLACEMENT($,#5,$);");
        let mut decoder = EntityDecoder::new(&content);
        let placement = decoder.decode_by_id(8).expect("decode #8");
        let m = resolve_chain(&placement, &mut decoder).expect("resolve linear placement");
        assert!(
            (m[(0, 3)] - 5.0).abs() < 1e-9 && m[(1, 3)].abs() < 1e-9 && m[(2, 3)].abs() < 1e-9,
            "sampling a straight +X polyline at 5 m must give (5, 0, 0); got \
             ({}, {}, {})",
            m[(0, 3)],
            m[(1, 3)],
            m[(2, 3)],
        );
    }

    /// #7335: a writer bakes the strict local frame back into the file, so it
    /// must stay in file units whatever unit scale the router renders with,
    /// for both the sampled curve and the authored CartesianPosition.
    #[test]
    fn strict_local_frame_is_in_file_units_for_any_router_scale() {
        for content in [
            AUTHORED_IFC.to_string(),
            AUTHORED_IFC.replace("#8=IFCLINEARPLACEMENT($,#5,#7);", "#8=IFCLINEARPLACEMENT($,#5,$);"),
        ] {
            let mut decoder = EntityDecoder::new(&content);
            let placement = decoder.decode_by_id(8).expect("decode #8");
            let metre = GeometryRouter::with_scale(1.0)
                .resolve_linear_placement_local_strict(&placement, &mut decoder)
                .expect("strict local frame");
            let milli = GeometryRouter::with_scale(0.001)
                .resolve_linear_placement_local_strict(&placement, &mut decoder)
                .expect("strict local frame");
            assert_eq!(metre, milli);
            assert!(metre[12] >= 5.0, "translation stays in file units: {metre:?}");
        }
    }

    /// A writer must not bake a frame that rendering refuses (#14048): a
    /// station or offset beyond the f32 range of a mesh.
    #[test]
    fn strict_local_frame_refuses_what_no_mesh_can_hold() {
        let sampled = AUTHORED_IFC.replace("#8=IFCLINEARPLACEMENT($,#5,#7);", "#8=IFCLINEARPLACEMENT($,#5,$);");
        for (position, admitted) in [
            ("IFCLENGTHMEASURE(5.),$,3.E38,$", true),
            ("IFCLENGTHMEASURE(1.E39),$,$,$", false),
            ("IFCLENGTHMEASURE(5.),$,1.E39,$", false),
        ] {
            let content = sampled.replace("IFCLENGTHMEASURE(5.),$,$,$", position);
            assert!(content.contains(position), "{position}");
            let mut decoder = EntityDecoder::new(&content);
            let placement = decoder.decode_by_id(8).expect("decode #8");
            let strict = GeometryRouter::with_scale(1.0)
                .resolve_linear_placement_local_strict(&placement, &mut decoder);
            assert_eq!(strict.is_ok(), admitted, "{position}: {strict:?}");
            assert_eq!(resolve_chain(&placement, &mut decoder).is_ok(), admitted, "{position}");
            assert_eq!(decoder.refused_records() > 0, !admitted, "{position}");
        }
    }
}

mod sample_polyline_tests {
    use super::*;

    #[test]
    fn samples_at_start_middle_end() {
        // Straight line along +X from (0,0,0) to (10,0,0) in 1 m segments.
        let samples: Vec<Point3<f64>> = (0..=10)
            .map(|i| Point3::new(i as f64, 0.0, 0.0))
            .collect();

        let (p0, t0) = sample_polyline_at_distance(&samples, 0.0).unwrap();
        assert!((p0 - Point3::new(0.0, 0.0, 0.0)).norm() < 1e-9);
        assert!((t0 - Vector3::new(1.0, 0.0, 0.0)).norm() < 1e-9);

        let (p5, t5) = sample_polyline_at_distance(&samples, 5.0).unwrap();
        assert!((p5 - Point3::new(5.0, 0.0, 0.0)).norm() < 1e-9);
        assert!((t5 - Vector3::new(1.0, 0.0, 0.0)).norm() < 1e-9);

        let (p10, _) = sample_polyline_at_distance(&samples, 10.0).unwrap();
        assert!((p10 - Point3::new(10.0, 0.0, 0.0)).norm() < 1e-9);
    }

    #[test]
    fn refuses_out_of_range_distances() {
        let samples = vec![
            Point3::new(0.0, 0.0, 0.0),
            Point3::new(3.0, 4.0, 0.0), // length 5
        ];
        // #15022: out-of-range stations before 0 or past the end are refused
        // instead of silently clamping to the endpoints.
        for bad in [-1.0, -0.01, 5.01, 99.0, f64::NAN, f64::INFINITY] {
            assert!(
                sample_polyline_at_distance(&samples, bad).is_none(),
                "distance {bad} must be refused",
            );
        }
        // Endpoints (and floating-point rounding at the end) remain admitted.
        for (d, want) in [
            (0.0, Point3::new(0.0, 0.0, 0.0)),
            (5.0, Point3::new(3.0, 4.0, 0.0)),
            (5.0 + 1e-12, Point3::new(3.0, 4.0, 0.0)),
        ] {
            let (p, t) = sample_polyline_at_distance(&samples, d).expect("valid endpoint");
            assert!((p - want).norm() < 1e-9);
            assert!((t.norm() - 1.0).abs() < 1e-9, "tangent must be unit");
        }
    }

    #[test]
    fn empty_returns_none() {
        let none = sample_polyline_at_distance(&[], 0.0);
        assert!(none.is_none());
        let single = sample_polyline_at_distance(&[Point3::new(0.0, 0.0, 0.0)], 0.0);
        assert!(single.is_none());
    }
}

mod ellipse_and_ratio_regression_tests {
    use super::*;
    use ifc_lite_core::EntityDecoder;

    /// Exact quarter-perimeter of an ellipse with semi-axes (10, 5):
    /// 10 * E(sqrt(3)/2) = 12.110560275684595.
    const QUARTER_ELLIPSE_10_5: f64 = 12.110560275684595;

    #[test]
    fn trimmed_ellipse_admits_exact_endpoint_and_rejects_beyond_arc_length() {
        let make_param = |dist: f64, sense: &str| {
            format!(
                "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
                 #1=IFCCARTESIANPOINT((0.,0.));\n\
                 #2=IFCAXIS2PLACEMENT2D(#1,$);\n\
                 #3=IFCELLIPSE(#2,10.,5.);\n\
                 #4=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.5707963267948966)),{sense},.PARAMETER.);\n\
                 #5=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({dist:.15}),$,$,$,#4);\n\
                 #6=IFCAXIS2PLACEMENTLINEAR(#5,$,$);\n\
                 #7=IFCLINEARPLACEMENT($,#6,$);\n\
                 ENDSEC;\nEND-ISO-10303-21;\n"
            )
        };

        // Exact authored quarter-ellipse endpoint stays admitted (chord length is ~12.110484).
        let ok_src = make_param(QUARTER_ELLIPSE_10_5, ".T.");
        let mut decoder = EntityDecoder::new(&ok_src);
        let placement = decoder.decode_by_id(7).expect("decode #7");
        let m = resolve_chain(&placement, &mut decoder)
            .expect("exact trimmed IfcEllipse endpoint must be admitted");
        assert!(m[(0, 3)].abs() < 1e-9, "endpoint x={}", m[(0, 3)]);
        assert!((m[(1, 3)] - 5.0).abs() < 1e-9, "endpoint y={}", m[(1, 3)]);

        // Stations past the true arc length or before 0 stay rejected.
        for bad in [-1e-4, QUARTER_ELLIPSE_10_5 + 1e-4, QUARTER_ELLIPSE_10_5 + 0.01] {
            let bad_src = make_param(bad, ".T.");
            let mut decoder = EntityDecoder::new(&bad_src);
            let placement = decoder.decode_by_id(7).expect("decode #7");
            assert!(
                resolve_chain(&placement, &mut decoder).is_err(),
                "trimmed IfcEllipse station {bad} must be rejected",
            );
        }

        // Reverse-sense (.F.) sweeps the complementary three-quarter arc.
        let three_quarter = 3.0 * QUARTER_ELLIPSE_10_5;
        let rev_ok = make_param(three_quarter, ".F.");
        let mut decoder = EntityDecoder::new(&rev_ok);
        let placement = decoder.decode_by_id(7).expect("decode #7");
        let m = resolve_chain(&placement, &mut decoder)
            .expect("reverse-sense trimmed IfcEllipse endpoint must be admitted");
        assert!(m[(0, 3)].abs() < 1e-9, "rev endpoint x={}", m[(0, 3)]);
        assert!((m[(1, 3)] - 5.0).abs() < 1e-9, "rev endpoint y={}", m[(1, 3)]);

        let rev_bad = make_param(three_quarter + 1e-4, ".F.");
        let mut decoder = EntityDecoder::new(&rev_bad);
        let placement = decoder.decode_by_id(7).expect("decode #7");
        assert!(resolve_chain(&placement, &mut decoder).is_err());

        // Cartesian-trimmed IfcEllipse in a 3D placement and degree-trimmed swapped axes.
        let make_cartesian = |dist: f64| {
            format!(
                "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
                 #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
                 #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
                 #3=IFCELLIPSE(#2,10.,5.);\n\
                 #10=IFCCARTESIANPOINT((10.,0.,0.));\n\
                 #11=IFCCARTESIANPOINT((0.,5.,0.));\n\
                 #4=IFCTRIMMEDCURVE(#3,(#10),(#11),.T.,.CARTESIAN.);\n\
                 #5=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({dist:.15}),$,$,$,#4);\n\
                 #6=IFCAXIS2PLACEMENTLINEAR(#5,$,$);\n\
                 #7=IFCLINEARPLACEMENT($,#6,$);\n\
                 ENDSEC;\nEND-ISO-10303-21;\n"
            )
        };
        let cart_ok = make_cartesian(QUARTER_ELLIPSE_10_5);
        let mut decoder = EntityDecoder::new(&cart_ok);
        let placement = decoder.decode_by_id(7).expect("decode #7");
        let m = resolve_chain(&placement, &mut decoder)
            .expect("Cartesian-trimmed IfcEllipse endpoint must be admitted");
        assert!(m[(0, 3)].abs() < 1e-9 && (m[(1, 3)] - 5.0).abs() < 1e-9);

        let cart_bad = make_cartesian(QUARTER_ELLIPSE_10_5 + 1e-4);
        let mut decoder = EntityDecoder::new(&cart_bad);
        let placement = decoder.decode_by_id(7).expect("decode #7");
        assert!(resolve_chain(&placement, &mut decoder).is_err());

        // Degree-unit trimmed IfcEllipse with SemiAxis1 < SemiAxis2 (5, 10).
        let make_deg = |dist: f64| {
            format!(
                "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
                 #1=IFCCARTESIANPOINT((0.,0.));\n\
                 #2=IFCAXIS2PLACEMENT2D(#1,$);\n\
                 #3=IFCELLIPSE(#2,5.,10.);\n\
                 #4=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(90.)),.T.,.PARAMETER.);\n\
                 #5=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({dist:.15}),$,$,$,#4);\n\
                 #6=IFCAXIS2PLACEMENTLINEAR(#5,$,$);\n\
                 #7=IFCLINEARPLACEMENT($,#6,$);\n\
                 ENDSEC;\nEND-ISO-10303-21;\n"
            )
        };
        let deg_ok = make_deg(QUARTER_ELLIPSE_10_5);
        let mut decoder = EntityDecoder::new(&deg_ok);
        decoder.seed_unit_scales(1.0, 1_f64.to_radians());
        let placement = decoder.decode_by_id(7).expect("decode #7");
        let m = resolve_chain(&placement, &mut decoder)
            .expect("degree-trimmed IfcEllipse endpoint must be admitted");
        assert!(m[(0, 3)].abs() < 1e-9 && (m[(1, 3)] - 10.0).abs() < 1e-9);

        let deg_bad = make_deg(QUARTER_ELLIPSE_10_5 + 1e-4);
        let mut decoder = EntityDecoder::new(&deg_bad);
        decoder.seed_unit_scales(1.0, 1_f64.to_radians());
        let placement = decoder.decode_by_id(7).expect("decode #7");
        assert!(resolve_chain(&placement, &mut decoder).is_err());

        // Short seam-crossing trim (359 deg -> 1 deg, .T. -> 2 deg arc ~0.1745595 m).
        let seam_arc = 0.1745595028224195;
        let make_seam = |dist: f64| {
            format!(
                "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
                 #1=IFCCARTESIANPOINT((0.,0.));\n\
                 #2=IFCAXIS2PLACEMENT2D(#1,$);\n\
                 #3=IFCELLIPSE(#2,10.,5.);\n\
                 #4=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(359.)),(IFCPARAMETERVALUE(1.)),.T.,.PARAMETER.);\n\
                 #5=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({dist:.15}),$,$,$,#4);\n\
                 #6=IFCAXIS2PLACEMENTLINEAR(#5,$,$);\n\
                 #7=IFCLINEARPLACEMENT($,#6,$);\n\
                 ENDSEC;\nEND-ISO-10303-21;\n"
            )
        };
        let seam_ok = make_seam(seam_arc);
        let mut decoder = EntityDecoder::new(&seam_ok);
        decoder.seed_unit_scales(1.0, 1_f64.to_radians());
        let placement = decoder.decode_by_id(7).expect("decode #7");
        let m = resolve_chain(&placement, &mut decoder)
            .expect("short seam-crossing trimmed IfcEllipse endpoint must be admitted");
        assert!((m[(0, 3)] - 9.998476951564).abs() < 1e-6);
        assert!((m[(1, 3)] - 0.087262032186).abs() < 1e-6);

        let seam_bad = make_seam(seam_arc + 1e-4);
        let mut decoder = EntityDecoder::new(&seam_bad);
        decoder.seed_unit_scales(1.0, 1_f64.to_radians());
        let placement = decoder.decode_by_id(7).expect("decode #7");
        assert!(resolve_chain(&placement, &mut decoder).is_err());
    }

    #[test]
    fn bare_ellipse_admits_exact_perimeter_and_rejects_beyond() {
        let perimeter = 4.0 * QUARTER_ELLIPSE_10_5;
        let make_bare = |dist: f64| {
            format!(
                "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
                 #1=IFCCARTESIANPOINT((0.,0.));\n\
                 #2=IFCDIRECTION((1.E40,0.));\n\
                 #3=IFCAXIS2PLACEMENT2D(#1,#2);\n\
                 #4=IFCELLIPSE(#3,10.,5.);\n\
                 #5=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({dist:.15}),$,$,$,#4);\n\
                 #6=IFCAXIS2PLACEMENTLINEAR(#5,$,$);\n\
                 #7=IFCLINEARPLACEMENT($,#6,$);\n\
                 ENDSEC;\nEND-ISO-10303-21;\n"
            )
        };

        // Full perimeter closes at 2*pi -> exact (10, 0, 0) with tangent (0, 1, 0),
        // and non-f32 2D RefDirection ratios normalize cleanly.
        let end_src = make_bare(perimeter);
        let mut decoder = EntityDecoder::new(&end_src);
        let placement = decoder.decode_by_id(7).expect("decode #7");
        let m = resolve_chain(&placement, &mut decoder)
            .expect("exact bare IfcEllipse perimeter endpoint must be admitted");
        assert!((m[(0, 3)] - 10.0).abs() < 1e-9, "end x={}", m[(0, 3)]);
        assert!(m[(1, 3)].abs() < 1e-9, "end y={}", m[(1, 3)]);
        assert!(m[(2, 3)].abs() < 1e-9, "end z={}", m[(2, 3)]);
        assert!(m[(0, 0)].abs() < 1e-9 && (m[(1, 0)] - 1.0).abs() < 1e-9);

        // Quarter perimeter lands on (0, 5, 0) with tangent (-1, 0, 0).
        let qtr_src = make_bare(QUARTER_ELLIPSE_10_5);
        let mut decoder = EntityDecoder::new(&qtr_src);
        let placement = decoder.decode_by_id(7).expect("decode #7");
        let m = resolve_chain(&placement, &mut decoder)
            .expect("quarter bare IfcEllipse station must resolve");
        assert!(m[(0, 3)].abs() < 1e-9, "qtr x={}", m[(0, 3)]);
        assert!((m[(1, 3)] - 5.0).abs() < 1e-9, "qtr y={}", m[(1, 3)]);
        assert!((m[(0, 0)] + 1.0).abs() < 1e-9 && m[(1, 0)].abs() < 1e-9);

        for bad in [-1e-4, perimeter + 1e-4, perimeter + 0.01] {
            let bad_src = make_bare(bad);
            let mut decoder = EntityDecoder::new(&bad_src);
            let placement = decoder.decode_by_id(7).expect("decode #7");
            assert!(
                resolve_chain(&placement, &mut decoder).is_err(),
                "bare IfcEllipse station {bad} must be rejected",
            );
        }

        // 3D-placed bare IfcEllipse in the XZ plane (Location=(1,2,3), Axis=(0,-1,0),
        // RefDirection=(1,0,0) -> local Y = Axis x X = (0,0,1)) preserves its 3D frame.
        let make_bare_3d = |dist: f64| {
            format!(
                "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
                 #1=IFCCARTESIANPOINT((1.,2.,3.));\n\
                 #2=IFCDIRECTION((0.,-1.E40,0.));\n\
                 #3=IFCDIRECTION((1.E40,0.,0.));\n\
                 #4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
                 #5=IFCELLIPSE(#4,10.,5.);\n\
                 #6=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({dist:.15}),$,$,$,#5);\n\
                 #7=IFCAXIS2PLACEMENTLINEAR(#6,$,$);\n\
                 #8=IFCLINEARPLACEMENT($,#7,$);\n\
                 ENDSEC;\nEND-ISO-10303-21;\n"
            )
        };
        for (dist, want) in [
            (perimeter, [11.0, 2.0, 3.0]),
            (QUARTER_ELLIPSE_10_5, [1.0, 2.0, 8.0]),
        ] {
            let src = make_bare_3d(dist);
            let mut decoder = EntityDecoder::new(&src);
            let placement = decoder.decode_by_id(8).expect("decode #8");
            let m = resolve_chain(&placement, &mut decoder)
                .expect("3D-placed bare IfcEllipse must preserve 3D frame");
            assert!((m[(0, 3)] - want[0]).abs() < 1e-9, "3d x={}", m[(0, 3)]);
            assert!((m[(1, 3)] - want[1]).abs() < 1e-9, "3d y={}", m[(1, 3)]);
            assert!((m[(2, 3)] - want[2]).abs() < 1e-9, "3d z={}", m[(2, 3)]);
        }
        let bad_3d = make_bare_3d(perimeter + 1e-4);
        let mut decoder = EntityDecoder::new(&bad_3d);
        let placement = decoder.decode_by_id(8).expect("decode #8");
        assert!(resolve_chain(&placement, &mut decoder).is_err());

        // Non-positive or missing semi-axes on bare IfcEllipse stay refused.
        for axes in ["0.,5.", "10.,-5.", "$,5."] {
            let src = format!(
                "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
                 #1=IFCCARTESIANPOINT((0.,0.));\n\
                 #2=IFCAXIS2PLACEMENT2D(#1,$);\n\
                 #3=IFCELLIPSE(#2,{axes});\n\
                 #4=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#3);\n\
                 #5=IFCAXIS2PLACEMENTLINEAR(#4,$,$);\n\
                 #6=IFCLINEARPLACEMENT($,#5,$);\n\
                 ENDSEC;\nEND-ISO-10303-21;\n"
            );
            let mut decoder = EntityDecoder::new(&src);
            let placement = decoder.decode_by_id(6).expect("decode #6");
            assert!(
                resolve_chain(&placement, &mut decoder).is_err(),
                "bare IfcEllipse with invalid axes ({axes}) must be refused",
            );
        }
    }

    #[test]
    fn bare_ellipse_seam_endpoint_matches_start_for_extreme_aspect_ratio() {
        // XZ-placed ellipse with semi-axes (10000, 0.001) and OffsetLongitudinal=1:
        // sin(TAU) ~ -2.45e-16 scaled by a/b = 1e7 would otherwise produce a ~2.45e-9
        // horizontal tangent residual (> 1e-9), flipping the vertical-tangent frame
        // at the closing seam relative to station 0.
        let perimeter = 40_000.000_000_003_37;
        let make_xz = |dist: f64| {
            format!(
                "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
                 #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
                 #2=IFCDIRECTION((0.,-1.,0.));\n\
                 #3=IFCDIRECTION((1.,0.,0.));\n\
                 #4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
                 #5=IFCELLIPSE(#4,10000.,0.001);\n\
                 #6=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({dist:.15}),$,$,1.,#5);\n\
                 #7=IFCAXIS2PLACEMENTLINEAR(#6,$,$);\n\
                 #8=IFCLINEARPLACEMENT($,#7,$);\n\
                 ENDSEC;\nEND-ISO-10303-21;\n"
            )
        };

        let start_src = make_xz(0.0);
        let mut decoder = EntityDecoder::new(&start_src);
        let placement = decoder.decode_by_id(8).expect("decode #8");
        let m_start = resolve_chain(&placement, &mut decoder).expect("start station");
        assert!((m_start[(0, 3)] - 10_001.0).abs() < 1e-9);
        assert!(m_start[(1, 3)].abs() < 1e-9 && m_start[(2, 3)].abs() < 1e-9);

        for end_station in [perimeter, 40_000.000_02] {
            let src = make_xz(end_station);
            let mut decoder = EntityDecoder::new(&src);
            let placement = decoder.decode_by_id(8).expect("decode #8");
            let m_end = resolve_chain(&placement, &mut decoder)
                .expect("closing seam station must match start");
            assert_eq!(m_end, m_start, "seam station {end_station} must match start frame");
        }

        let beyond_src = make_xz(40_000.001);
        let mut decoder = EntityDecoder::new(&beyond_src);
        let placement = decoder.decode_by_id(8).expect("decode #8");
        assert!(
            resolve_chain(&placement, &mut decoder).is_err(),
            "station beyond tolerance on extreme-aspect ellipse must be refused",
        );
    }

    #[test]
    fn line_linear_basis_normalizes_finite_ratios_outside_f32_range() {
        let make_line = |ratios: &str, magnitude: &str| {
            format!(
                "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
                 #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
                 #2=IFCDIRECTION(({ratios}));\n\
                 #3=IFCVECTOR(#2,{magnitude});\n\
                 #4=IFCLINE(#1,#3);\n\
                 #5=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.5),$,$,$,#4);\n\
                 #6=IFCAXIS2PLACEMENTLINEAR(#5,$,$);\n\
                 #7=IFCLINEARPLACEMENT($,#6,$);\n\
                 ENDSEC;\nEND-ISO-10303-21;\n"
            )
        };

        for (ratios, want_pos, want_dir) in [
            ("1.E40,0.,0.", [0.5, 0.0, 0.0], [1.0, 0.0, 0.0]),
            ("1.E200,0.,0.", [0.5, 0.0, 0.0], [1.0, 0.0, 0.0]),
            ("3.E40,4.E40,0.", [0.3, 0.4, 0.0], [0.6, 0.8, 0.0]),
        ] {
            let src = make_line(ratios, "1.");
            let mut decoder = EntityDecoder::new(&src);
            let placement = decoder.decode_by_id(7).expect("decode #7");
            let m = resolve_chain(&placement, &mut decoder)
                .unwrap_or_else(|e| panic!("IfcLine with ratios ({ratios}) must succeed: {e:?}"));
            assert!((m[(0, 3)] - want_pos[0]).abs() < 1e-9);
            assert!((m[(1, 3)] - want_pos[1]).abs() < 1e-9);
            assert!((m[(2, 3)] - want_pos[2]).abs() < 1e-9);
            assert!((m[(0, 0)] - want_dir[0]).abs() < 1e-9);
            assert!((m[(1, 0)] - want_dir[1]).abs() < 1e-9);
            assert!((m[(2, 0)] - want_dir[2]).abs() < 1e-9);
        }

        // Preserve positive-magnitude, non-zero, and finite-ratio checks.
        for (ratios, magnitude) in [
            ("1.E40,0.,0.", "0."),
            ("1.E40,0.,0.", "-1."),
            ("0.,0.,0.", "1."),
            ("1.E400,0.,0.", "1."),
        ] {
            let src = make_line(ratios, magnitude);
            let mut decoder = EntityDecoder::new(&src);
            let placement = decoder.decode_by_id(7).expect("decode #7");
            assert!(
                resolve_chain(&placement, &mut decoder).is_err(),
                "IfcLine ({ratios}, mag={magnitude}) must be refused",
            );
        }
    }

    #[test]
    fn circle_linear_basis_normalizes_finite_ratios_outside_f32_range() {
        let make_circle_2d = |ref_dir: &str| {
            format!(
                "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
                 #1=IFCCARTESIANPOINT((0.,0.));\n\
                 #2=IFCDIRECTION(({ref_dir}));\n\
                 #3=IFCAXIS2PLACEMENT2D(#1,#2);\n\
                 #4=IFCCIRCLE(#3,10.);\n\
                 #5=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#4);\n\
                 #6=IFCAXIS2PLACEMENTLINEAR(#5,$,$);\n\
                 #7=IFCLINEARPLACEMENT($,#6,$);\n\
                 ENDSEC;\nEND-ISO-10303-21;\n"
            )
        };

        for (ref_dir, want_pos, want_tan) in [
            ("1.E40,0.", [10.0, 0.0, 0.0], [0.0, 1.0, 0.0]),
            ("0.,1.E40", [0.0, 10.0, 0.0], [-1.0, 0.0, 0.0]),
            ("1.E200,0.", [10.0, 0.0, 0.0], [0.0, 1.0, 0.0]),
        ] {
            let src = make_circle_2d(ref_dir);
            let mut decoder = EntityDecoder::new(&src);
            let placement = decoder.decode_by_id(7).expect("decode #7");
            let m = resolve_chain(&placement, &mut decoder)
                .unwrap_or_else(|e| panic!("IfcCircle 2D RefDirection ({ref_dir}) must succeed: {e:?}"));
            assert!((m[(0, 3)] - want_pos[0]).abs() < 1e-9);
            assert!((m[(1, 3)] - want_pos[1]).abs() < 1e-9);
            assert!((m[(2, 3)] - want_pos[2]).abs() < 1e-9);
            assert!((m[(0, 0)] - want_tan[0]).abs() < 1e-9);
            assert!((m[(1, 0)] - want_tan[1]).abs() < 1e-9);
        }

        // Zero and non-finite planar RefDirections stay refused.
        for bad_dir in ["0.,0.", "1.E400,0."] {
            let bad_src = make_circle_2d(bad_dir);
            let mut decoder = EntityDecoder::new(&bad_src);
            let placement = decoder.decode_by_id(7).expect("decode #7");
            assert!(
                resolve_chain(&placement, &mut decoder).is_err(),
                "IfcCircle 2D RefDirection ({bad_dir}) must be refused",
            );
        }

        // Shared curve_source::circle_basis remains unchanged for other callers.
        let shared_src = make_circle_2d("1.E40,0.");
        let mut decoder = EntityDecoder::new(&shared_src);
        let circle = decoder.decode_by_id(4).expect("decode #4");
        assert!(crate::curve_source::circle_basis(&circle, &mut decoder).is_err());

        // 3D-placed IfcCircle with ratios outside f32 range also resolves.
        let src_3d = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #2=IFCDIRECTION((0.,0.,1.E40));\n\
             #3=IFCDIRECTION((1.E40,0.,0.));\n\
             #4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
             #5=IFCCIRCLE(#4,10.);\n\
             #6=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#5);\n\
             #7=IFCAXIS2PLACEMENTLINEAR(#6,$,$);\n\
             #8=IFCLINEARPLACEMENT($,#7,$);\n\
             ENDSEC;\nEND-ISO-10303-21;\n";
        let mut decoder = EntityDecoder::new(src_3d);
        let placement = decoder.decode_by_id(8).expect("decode #8");
        let m = resolve_chain(&placement, &mut decoder)
            .expect("IfcCircle 3D ratios outside f32 range must succeed");
        assert!((m[(0, 3)] - 10.0).abs() < 1e-9 && m[(1, 3)].abs() < 1e-9);
    }
}
