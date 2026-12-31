// SPDX-License-Identifier: MPL-2.0
//! #7779: malformed authored leaves refuse, rather than fabricating a curve.
use super::*;

fn sample(source: &str, id: u32) -> Result<Vec<Point3<f64>>, Refused> {
    let mut decoder = EntityDecoder::new(source);
    let curve = decoder.decode_by_id(id).unwrap();
    try_sample_curve_polyline(&curve, &mut decoder, TessellationQuality::default())
}

#[test]
fn issue_7779_line_and_polyline_preserve_valid_points() {
    for point in [
        "IFCCARTESIANPOINT((1.,2.))",
        "IFCCARTESIANPOINT((1.,2.,0.))",
    ] {
        let source = format!("#1={point};#2=IFCDIRECTION((0.,2.));#3=IFCVECTOR(#2,3.);#4=IFCLINE(#1,#3);#5=IFCCARTESIANPOINT((4.,5.,6.));#6=IFCPOLYLINE((#1,#5));");
        assert_eq!(
            sample(&source, 4).unwrap(),
            [Point3::new(1., 2., 0.), Point3::new(1., 5., 0.)]
        );
        assert_eq!(
            sample(&source, 6).unwrap(),
            [Point3::new(1., 2., 0.), Point3::new(4., 5., 6.)]
        );
    }
}

#[test]
fn issue_7779_bad_points_refuse_lines_polylines_and_cartesian_trims() {
    for point in [
        "IFCDIRECTION((1.,2.,3.))",
        "IFCCARTESIANPOINT((1.,2.,'bad'))",
        "IFCCARTESIANPOINT((1.,2.,1.E400))",
        "IFCCARTESIANPOINT((1.))",
        "IFCCARTESIANPOINT((1.,2.,3.,4.))",
    ] {
        let source = format!("#1={point};#2=IFCDIRECTION((1.,0.,0.));#3=IFCVECTOR(#2,1.);#4=IFCLINE(#1,#3);#5=IFCCARTESIANPOINT((4.,5.,6.));#6=IFCPOLYLINE((#5,#1));#7=IFCLINE(#5,#3);#8=IFCTRIMMEDCURVE(#7,(#1),(#5),.T.,.CARTESIAN.);");
        for id in [4, 6, 8] {
            assert!(sample(&source, id).is_err(), "{point}, curve {id}");
        }
    }
    let source = "#1=IFCCARTESIANPOINT((0.,0.));#2=IFCDIRECTION((1.,0.));#3=IFCVECTOR(#2,1.);#4=IFCLINE(#1,#3);#8=IFCTRIMMEDCURVE(#4,(#999),(#1),.T.,.CARTESIAN.);";
    assert!(sample(source, 8).is_err());
}

#[test]
fn issue_7779_line_does_not_replace_bad_direction_with_unit_x() {
    for direction in [
        "IFCCARTESIANPOINT((1.,0.))",
        "IFCDIRECTION((0.,0.))",
        "IFCDIRECTION((1.,0.,'bad'))",
        "IFCDIRECTION((1.,0.,1.E400))",
        "IFCDIRECTION((1.))",
        "IFCDIRECTION((1.,0.,0.,0.))",
    ] {
        let source = format!(
            "#1=IFCCARTESIANPOINT((0.,0.));#2={direction};#3=IFCVECTOR(#2,2.);#4=IFCLINE(#1,#3);"
        );
        assert!(sample(&source, 4).is_err(), "{direction}");
    }
}

#[test]
fn issue_7779_cartesian_trim_sense_and_parameter_fallback_survive() {
    let source = "#1=IFCCARTESIANPOINT((1.,2.));#2=IFCDIRECTION((1.,0.));#3=IFCVECTOR(#2,2.);#4=IFCLINE(#1,#3);#5=IFCCARTESIANPOINT((4.,5.,6.));#8=IFCTRIMMEDCURVE(#4,(#1),(#5),.F.,.CARTESIAN.);#9=IFCTRIMMEDCURVE(#4,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.)),.T.,.PARAMETER.);";
    // Trim1 starts the curve in either sense, as on an arc (#14574): this used
    // to come back reversed, and a composite edge then ran over it twice.
    assert_eq!(
        sample(source, 8).unwrap(),
        [Point3::new(1., 2., 0.), Point3::new(4., 5., 6.)]
    );
    assert_eq!(
        sample(source, 9).unwrap(),
        [Point3::new(1., 2., 0.), Point3::new(3., 2., 0.)]
    );
}

#[test]
fn standalone_ellipse_preserves_placement_and_unequal_radii_13373() {
    let source = "#1=IFCCARTESIANPOINT((3.,4.,5.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCELLIPSE(#2,4.,2.);";
    let points = sample(source, 3).unwrap();
    assert!(points.len() > 3);
    assert_eq!(points[0], Point3::new(7., 4., 5.));
    assert!(points.iter().any(|p| (p.y - 6.).abs() < 1e-12));
    for p in points {
        let r2 = ((p.x - 3.) / 4.).powi(2) + ((p.y - 4.) / 2.).powi(2);
        assert!((r2 - 1.).abs() < 1e-12 && p.z == 5.);
    }
}

#[test]
fn line_with_overflowing_direction_ratios_keeps_its_direction_a068() {
    // |(1e200, 0, 0)|² overflows: normalised raw it divided by an infinite
    // norm into a zero vector and the line collapsed onto its start point.
    let source = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCDIRECTION((1.E200,0.,0.));#3=IFCVECTOR(#2,5.);#4=IFCLINE(#1,#3);";
    assert_eq!(sample(source, 4).unwrap(), [Point3::new(0., 0., 0.), Point3::new(5., 0., 0.)]);
}

#[test]
fn line_whose_end_leaves_f64_range_refuses_a068() {
    let source = "#1=IFCCARTESIANPOINT((1.E308,0.,0.));#2=IFCDIRECTION((1.,0.,0.));#3=IFCVECTOR(#2,1.E308);#4=IFCLINE(#1,#3);";
    assert!(sample(source, 4).is_err());
}

#[test]
fn cartesian_trimmed_ellipse_draws_only_its_trimmed_arc_a068() {
    // A quarter arc from (4,0) to (0,2): falling through to the basis drew
    // the whole 360° ellipse, reaching x = -4 and y = -2.
    let source = "#10=IFCCARTESIANPOINT((0.,0.,0.));#1=IFCAXIS2PLACEMENT3D(#10,$,$);#2=IFCELLIPSE(#1,4.,2.);#3=IFCCARTESIANPOINT((4.,0.,0.));#4=IFCCARTESIANPOINT((0.,2.,0.));#5=IFCTRIMMEDCURVE(#2,(#3),(#4),.T.,.CARTESIAN.);";
    let points = sample(source, 5).unwrap();
    assert_eq!(points.first(), Some(&Point3::new(4., 0., 0.)));
    assert_eq!(points.last(), Some(&Point3::new(0., 2., 0.)));
    for p in &points {
        assert!(p.x >= -1e-9 && p.y >= -1e-9, "{p:?} leaves the first quadrant");
        let on_ellipse = (p.x / 4.).powi(2) + (p.y / 2.).powi(2);
        assert!((on_ellipse - 1.).abs() < 1e-9, "{p:?} is off the ellipse");
    }
}

#[test]
fn cartesian_trimmed_ellipse_that_cannot_be_drawn_draws_nothing_a068() {
    // A zero, negative or missing semi-axis, or a missing placement: the
    // standalone ellipse draws nothing, and trimmed it drew the chord from
    // trim to trim.
    let trims = "#3=IFCCARTESIANPOINT((4.,0.,0.));#4=IFCCARTESIANPOINT((0.,2.,0.));#5=IFCTRIMMEDCURVE(#2,(#3),(#4),.T.,.CARTESIAN.);";
    let placement = "#10=IFCCARTESIANPOINT((0.,0.,0.));#1=IFCAXIS2PLACEMENT3D(#10,$,$);";
    for ellipse in ["#2=IFCELLIPSE(#1,0.,2.);", "#2=IFCELLIPSE(#1,4.,-2.);", "#2=IFCELLIPSE(#1,$,2.);", "#2=IFCELLIPSE($,4.,2.);"] {
        let source = format!("{placement}{ellipse}{trims}");
        assert_eq!(sample(&source, 5).unwrap(), [], "{ellipse}");
    }
}

#[test]
fn shared_conic_sampler_keeps_full_and_clockwise_trimmed_profiles_distinct_14118() {
    for (curve, minor) in [("IFCCIRCLE(#1,4.)", 4.), ("IFCELLIPSE(#1,4.,2.)", 2.)] {
        let source = format!(
            "#10=IFCCARTESIANPOINT((0.,0.,0.));#1=IFCAXIS2PLACEMENT3D(#10,$,$);\
             #2={curve};#3=IFCCARTESIANPOINT((4.,0.,0.));#4=IFCCARTESIANPOINT((0.,-{minor:.1},0.));\
             #5=IFCTRIMMEDCURVE(#2,(#3),(#4),.F.,.CARTESIAN.);"
        );
        let full = sample(&source, 2).unwrap();
        let arc = sample(&source, 5).unwrap();
        assert!(full.iter().any(|p| p.x < 0. && p.y > 0.));
        assert!((full[0] - full[full.len() - 1]).norm() < 1e-12);
        assert_eq!(arc.first(), Some(&Point3::new(4., 0., 0.)));
        assert_eq!(arc.last(), Some(&Point3::new(0., -minor, 0.)));
        assert!(arc.iter().any(|p| p.x > 0. && p.y < 0.));
        assert!(arc.iter().all(|p| p.x >= -1e-12 && p.y <= 1e-12));
    }
}

/// Three basis curves off the origin and turned, in a file whose plane angle
/// unit is the degree: circle #20, ellipse #21, and line #22 whose vector is
/// 0.3048 long.
const DEGREE_CURVES: &str = "\
    #1=IFCPROJECT('p',$,$,$,$,$,$,$,#2);#2=IFCUNITASSIGNMENT((#3,#4));#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\
    #4=IFCCONVERSIONBASEDUNIT(#5,.PLANEANGLEUNIT.,'DEGREE',#6);#5=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\
    #6=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.017453292519943295),#7);#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\
    #10=IFCCARTESIANPOINT((3.,4.,5.));#11=IFCDIRECTION((0.,-1.,0.));#12=IFCDIRECTION((0.6,0.,0.8));\
    #13=IFCAXIS2PLACEMENT3D(#10,#11,#12);#14=IFCVECTOR(#12,0.3048);\
    #20=IFCCIRCLE(#13,4.);#21=IFCELLIPSE(#13,4.,2.);#22=IFCLINE(#10,#14);";

/// The point of a basis in [`DEGREE_CURVES`] at `t`, by the IFC parametrisation.
fn point_at(basis: u32, t: f64) -> [f64; 3] {
    // Local X is RefDirection, local Y is Axis x RefDirection.
    let (x, y) = match basis {
        22 => (0.3048 * t, 0.),
        _ => {
            let (sin, cos) = t.to_radians().sin_cos();
            (4. * cos, if basis == 20 { 4. } else { 2. } * sin)
        }
    };
    [3. + 0.6 * x - 0.8 * y, 4., 5. + 0.8 * x + 0.6 * y]
}

/// `basis` trimmed to `t1`..`t2`, each bound written as `forms` states: `pt`
/// is the matching point, `par` the parameter, anything else as given.
fn trimmed(
    basis: u32,
    (t1, t2): (f64, f64),
    forms: &str,
    sense: char,
    master: &str,
) -> Vec<Point3<f64>> {
    let point = |t: f64| {
        let [x, y, z] = point_at(basis, t);
        format!("IFCCARTESIANPOINT(({x:.17E},{y:.17E},{z:.17E}))")
    };
    let bound = |id: u32, t: f64| {
        forms
            .replace("pt", &format!("#{id}"))
            .replace("par", &format!("IFCPARAMETERVALUE({t:.17E})"))
    };
    let source = format!(
        "{DEGREE_CURVES}#30={};#31={};#40=IFCTRIMMEDCURVE(#{basis},({}),({}),.{sense}.,.{master}.);",
        point(t1), point(t2), bound(30, t1), bound(31, t2)
    );
    sample(&source, 40).unwrap()
}

fn assert_same(got: &[Point3<f64>], want: &[Point3<f64>], case: &str) {
    assert_eq!(got.len(), want.len(), "{case}");
    for (g, w) in got.iter().zip(want) {
        assert!((g - w).norm() < 1e-9, "{case}: {g:?} must be {w:?}");
    }
}

#[test]
fn parameter_trims_draw_what_the_matching_points_draw_14574() {
    for (basis, spans) in [
        (20, [(30., 100.), (300., 45.)]),
        (21, [(30., 100.), (300., 45.)]),
        (22, [(-2., 12.5), (12.5, -2.)]),
    ] {
        for (t1, t2) in spans {
            for sense in ['T', 'F'] {
                let case = format!("#{basis} {t1}..{t2} .{sense}.");
                let points = trimmed(basis, (t1, t2), "pt", sense, "CARTESIAN");
                assert_same(
                    &trimmed(basis, (t1, t2), "par", sense, "PARAMETER"),
                    &points,
                    &case,
                );
                // Trim1 starts the curve and Trim2 ends it, in either sense.
                assert!(
                    (points[0] - Point3::from(point_at(basis, t1))).norm() < 1e-9,
                    "{case}: {points:?}"
                );
                assert!(
                    (points[points.len() - 1] - Point3::from(point_at(basis, t2))).norm() < 1e-9,
                    "{case}"
                );
            }
        }
    }
    // The sense picks the way round: 30 to 100 degrees is a 70 degree arc, or
    // the other 290, which alone passes 200.
    let passes_200 = |sense| {
        let opposite = Point3::from(point_at(20, 200.));
        trimmed(20, (30., 100.), "par", sense, "PARAMETER")
            .iter()
            .any(|p| (p - opposite).norm() < 0.5)
    };
    assert!(!passes_200('T') && passes_200('F'));
}

#[test]
fn master_representation_picks_the_trim_when_both_forms_are_given_14574() {
    for basis in [20, 21, 22] {
        // The parameters run 10 to 60, the points stand at 20 and 50.
        let (parameters, points) = ((10., 60.), (20., 50.));
        for forms in ["#30,IFCPARAMETERVALUE(par)", "IFCPARAMETERVALUE(par),#30"] {
            let both = |master: &str| {
                let bound =
                    |id: &str, t: f64| forms.replace("par", &format!("{t:.1}")).replace("#30", id);
                let point = |t: f64| {
                    let [x, y, z] = point_at(basis, t);
                    format!("IFCCARTESIANPOINT(({x:.17E},{y:.17E},{z:.17E}))")
                };
                let source = format!(
                    "{DEGREE_CURVES}#30={};#31={};#40=IFCTRIMMEDCURVE(#{basis},({}),({}),.T.,.{master}.);",
                    point(points.0), point(points.1), bound("#30", parameters.0), bound("#31", parameters.1)
                );
                sample(&source, 40).unwrap()
            };
            let case = format!("#{basis} {forms}");
            assert_same(
                &both("CARTESIAN"),
                &trimmed(basis, points, "pt", 'T', "CARTESIAN"),
                &case,
            );
            let by_parameter = trimmed(basis, parameters, "par", 'T', "PARAMETER");
            for master in ["PARAMETER", "UNSPECIFIED"] {
                assert_same(&both(master), &by_parameter, &case);
            }
        }
    }
}

#[test]
fn a_whole_turn_in_parameters_stays_a_whole_turn_under_a_rounded_degree_factor_14574() {
    // 360 degrees at a factor of six digits ends 3e-6 rad past the start: read
    // as an angle alone, that is a sliver and not a circle.
    let rounded = DEGREE_CURVES.replace("0.017453292519943295", "0.0174533");
    for (t1, t2, sense) in [(0., 360., 'T'), (360., 0., 'F'), (360., 0., 'T'), (0., 360., 'F')] {
        let source = format!(
            "{rounded}#40=IFCTRIMMEDCURVE(#20,(IFCPARAMETERVALUE({t1:.1})),(IFCPARAMETERVALUE({t2:.1})),.{sense}.,.PARAMETER.);"
        );
        let points = sample(&source, 40).unwrap();
        let centre = Point3::new(3., 4., 5.);
        let mean = points[1..]
            .iter()
            .fold(nalgebra::Vector3::zeros(), |sum, p| sum + (p - centre))
            / (points.len() - 1) as f64;
        assert!(
            points.len() > 20 && mean.norm() < 1e-3,
            "{t1}..{t2}: {points:?}"
        );
    }
}

/// The ends of a short arc on a large circle are closer than two points may be
/// to count as apart, but their parameters differ.
#[test]
fn a_short_arc_in_parameters_is_not_a_whole_turn_14574() {
    let (radius, sweep) = (10000., 5e-7);
    for (t1, t2, sense) in [(0., sweep, 'T'), (sweep, 0., 'F'), (1., 1. + sweep, 'T'),
        // Across the zero angle.
        (std::f64::consts::TAU - 2.5e-7, 2.5e-7, 'T'), (2.5e-7, std::f64::consts::TAU - 2.5e-7, 'F')] {
        for conic in ["IFCCIRCLE(#1,10000.)", "IFCELLIPSE(#1,10000.,10000.)"] {
            let source = format!(
                "#10=IFCCARTESIANPOINT((0.,0.,0.));#1=IFCAXIS2PLACEMENT3D(#10,$,$);#2={conic};\
                 #40=IFCTRIMMEDCURVE(#2,(IFCPARAMETERVALUE({t1:.17E})),(IFCPARAMETERVALUE({t2:.17E})),.{sense}.,.PARAMETER.);"
            );
            let points = sample(&source, 40).unwrap();
            let length: f64 = points.windows(2).map(|w| (w[1] - w[0]).norm()).sum();
            assert!(
                (length - radius * sweep).abs() < 1e-6,
                "{conic} {t1}..{t2}: {length}"
            );
        }
    }
    // Against the sense the same two parameters are all but the whole circle.
    let source = "#10=IFCCARTESIANPOINT((0.,0.,0.));#1=IFCAXIS2PLACEMENT3D(#10,$,$);#2=IFCCIRCLE(#1,10000.);\
        #40=IFCTRIMMEDCURVE(#2,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(5.E-7)),.F.,.PARAMETER.);";
    assert!(sample(source, 40).unwrap().iter().any(|p| p.x < -9000.));
}

#[test]
fn a_parameter_trim_without_a_usable_basis_invents_no_ends_14574() {
    let trims =
        "#40=IFCTRIMMEDCURVE(#2,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.)),.T.,.PARAMETER.);";
    let placement = "#10=IFCCARTESIANPOINT((0.,0.,0.));#1=IFCAXIS2PLACEMENT3D(#10,$,$);";
    for conic in [
        "#2=IFCCIRCLE(#1,0.);",
        "#2=IFCCIRCLE($,4.);",
        "#2=IFCELLIPSE(#1,4.,0.);",
    ] {
        assert_eq!(
            sample(&format!("{placement}{conic}{trims}"), 40).unwrap(),
            [],
            "{conic}"
        );
    }
    for line in [
        "#2=IFCLINE(#10,#3);#3=IFCVECTOR(#4,1.);#4=IFCDIRECTION((0.,0.));",
        "#2=IFCLINE(#10,#99);",
    ] {
        assert!(
            sample(&format!("{placement}{line}{trims}"), 40).is_err(),
            "{line}"
        );
    }
}

#[test]
fn parameters_too_far_apart_for_a_sweep_refuse_the_arc_14574() {
    // Both ends are finite points of the conic, the angle between them is not.
    for (t1, t2) in [("-1.E308", "1.E308"), ("1.E308", "-1.E308")] {
        for conic in ["IFCCIRCLE(#1,4.)", "IFCELLIPSE(#1,4.,2.)"] {
            for sense in ['T', 'F'] {
                let source = format!(
                    "#10=IFCCARTESIANPOINT((0.,0.,0.));#1=IFCAXIS2PLACEMENT3D(#10,$,$);#2={conic};\
                     #40=IFCTRIMMEDCURVE(#2,(IFCPARAMETERVALUE({t1})),(IFCPARAMETERVALUE({t2})),.{sense}.,.PARAMETER.);"
                );
                let points = sample(&source, 40);
                assert!(points.is_err(), "{conic} {t1}..{t2} {sense}: {points:?}");
            }
        }
    }
}

/// The same fault one basis further: a B-spline with parameters only ran over
/// its whole knot span.
#[test]
fn a_bspline_trimmed_by_parameters_alone_keeps_to_its_subspan_14574() {
    // A straight quadratic along X over the knots 0..2, so x = 5 t.
    let curve = |trims: &str| {
        format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((5.,0.,0.));#3=IFCCARTESIANPOINT((10.,0.,0.));\
         #4=IFCCARTESIANPOINT((2.5,0.,0.));#5=IFCCARTESIANPOINT((7.5,0.,0.));\
         #11=IFCBSPLINECURVEWITHKNOTS(2,(#1,#2,#3),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,2.),.UNSPECIFIED.);\
         #40=IFCTRIMMEDCURVE(#11,{trims});"
    )
    };
    for (alone, with_points) in [
        (
            "(IFCPARAMETERVALUE(0.5)),(IFCPARAMETERVALUE(1.5)),.T.,.PARAMETER.",
            "(IFCPARAMETERVALUE(0.5),#4),(IFCPARAMETERVALUE(1.5),#5),.T.,.CARTESIAN.",
        ),
        (
            "(IFCPARAMETERVALUE(1.5)),(IFCPARAMETERVALUE(0.5)),.F.,.PARAMETER.",
            "(IFCPARAMETERVALUE(1.5),#5),(IFCPARAMETERVALUE(0.5),#4),.F.,.CARTESIAN.",
        ),
        // The points are selected and the parameters say something else, or
        // nothing: the curve keeps to its points and does not double back.
        (
            "(IFCPARAMETERVALUE(0.5)),(IFCPARAMETERVALUE(1.5)),.T.,.PARAMETER.",
            "(IFCPARAMETERVALUE(0.),#4),(IFCPARAMETERVALUE(2.),#5),.T.,.CARTESIAN.",
        ),
        (
            "(IFCPARAMETERVALUE(0.5)),(IFCPARAMETERVALUE(1.5)),.T.,.PARAMETER.",
            "(#4),(#5),.T.,.CARTESIAN.",
        ),
        (
            "(IFCPARAMETERVALUE(0.5)),(IFCPARAMETERVALUE(1.5)),.T.,.PARAMETER.",
            "(#4),(IFCPARAMETERVALUE(1.5)),.T.,.PARAMETER.",
        ),
    ] {
        let points = sample(&curve(alone), 40).unwrap();
        assert!(
            points.iter().all(|p| p.x > 2.5 - 1e-9 && p.x < 7.5 + 1e-9),
            "{points:?}"
        );
        let rises = points[0].x < points[1].x;
        assert!(
            points.windows(2).all(|w| (w[0].x < w[1].x) == rises),
            "one way only: {points:?}"
        );
        assert_near(&sample(&curve(with_points), 40).unwrap(), &points, with_points);
    }
}

/// [`assert_same`], to the precision a point is found on a curve with.
fn assert_near(got: &[Point3<f64>], want: &[Point3<f64>], case: &str) {
    assert_eq!(got.len(), want.len(), "{case}: {got:?}");
    for (g, w) in got.iter().zip(want) {
        assert!((g - w).norm() < 1e-5, "{case}: {g:?} must be {w:?}");
    }
}

/// On a closed curve one point is both the first and the last parameter.
#[test]
fn a_closed_bspline_trimmed_at_its_seam_follows_the_sense_14574() {
    // A square with the corners (0,0), (4,0), (4,4), (0,4) at 0, 1, 2, 3 and 4.
    let square = |trims: &str| {
        let master = if trims.contains("VALUE") { ".PARAMETER." } else { ".CARTESIAN." };
        let source = format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((4.,0.,0.));#3=IFCCARTESIANPOINT((4.,4.,0.));\
             #4=IFCCARTESIANPOINT((0.,4.,0.));\
             #11=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2,#3,#4,#1),.UNSPECIFIED.,.T.,.F.,(2,1,1,1,2),(0.,1.,2.,3.,4.),.UNSPECIFIED.);\
             #40=IFCTRIMMEDCURVE(#11,{trims},{master});"
        );
        let points = sample(&source, 40).unwrap();
        points.windows(2).map(|w| (w[1] - w[0]).norm()).sum::<f64>()
    };
    for (trims, length) in [
        ("(#1),(#2),.T.", 4.),
        ("(#1),(#2),.F.", 12.),
        ("(#2),(#1),.T.", 12.),
        ("(#2),(#1),.F.", 4.),
        ("(#1),(#1),.T.", 16.),
        // Over the seam, which neither point is.
        ("(#4),(#3),.T.", 12.),
        ("(#3),(#4),.F.", 12.),
        ("(#4),(#3),.F.", 4.),
        ("(#4),(#2),.T.", 8.),
        ("(IFCPARAMETERVALUE(4.)),(IFCPARAMETERVALUE(0.)),.T.", 16.),
    ] {
        let got = square(trims);
        assert!((got - length).abs() < 0.1, "{trims}: {got}, not {length}");
    }
}

/// A trim point is found in the knot span it lies in, however short that is.
#[test]
fn a_bspline_trimmed_by_points_finds_them_in_short_knot_spans_14574() {
    let source = |weights: &str| {
        let kind = if weights.is_empty() { "IFCBSPLINECURVEWITHKNOTS" } else { "IFCRATIONALBSPLINECURVEWITHKNOTS" };
        format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((0.,10.,0.));#3=IFCCARTESIANPOINT((10.,10.,0.));\
             #4=IFCCARTESIANPOINT((0.,11.,0.));\
             #11={kind}(1,(#1,#2,#3,#4),.UNSPECIFIED.,.F.,.F.,(2,1,1,2),(0.,0.001,0.002,1.),.UNSPECIFIED.{weights});\
             #40=IFCTRIMMEDCURVE(#11,(#2),(#4),.T.,.CARTESIAN.);"
        )
    };
    for weights in ["", ",(1.,2.,3.,1.)"] {
        let points = sample(&source(weights), 40).unwrap();
        let ends = [points[0], points[points.len() - 1]];
        assert_eq!(ends, [Point3::new(0., 10., 0.), Point3::new(0., 11., 0.)], "{weights}");
        // Out along y = 10 and back along the slope, not straight up from #2. The
        // even samples may cut the corner at x = 10.
        let on_a_leg = |p: &Point3<f64>| (p.y - 10.).abs() < 1e-6 || (p.y - 11. + p.x / 10.).abs() < 1e-6;
        assert!(points.iter().all(on_a_leg), "{weights}: {points:?}");
        assert!(points.iter().any(|p| p.x > 9.), "{weights}: {points:?}");
    }
}

#[test]
fn tiny_nonzero_parameter_arcs_stay_short_14574() {
    for conic in ["IFCCIRCLE(#1,1.E6)", "IFCELLIPSE(#1,2.E6,1.E6)"] {
        for (a, b, sense, full) in [
            ("0.", "5.E-10", 'T', false),
            ("5.E-10", "0.", 'F', false),
            ("0.", "0.", 'T', true),
            ("0.", "5.E-10", 'F', true),
        ] {
            let source = format!(
                "#10=IFCCARTESIANPOINT((0.,0.,0.));#1=IFCAXIS2PLACEMENT3D(#10,$,$);#2={conic};\
                 #40=IFCTRIMMEDCURVE(#2,(IFCPARAMETERVALUE({a})),(IFCPARAMETERVALUE({b})),.{sense}.,.PARAMETER.);"
            );
            let points = sample(&source, 40).unwrap();
            if full {
                assert!(points.iter().any(|p| p.x < -9e5), "{conic} {a}..{b} {sense}");
            } else {
                let length: f64 = points.windows(2).map(|w| (w[1] - w[0]).norm()).sum();
                assert!((length - 0.0005).abs() < 1e-9, "{conic} {a}..{b} {sense}: {length}");
            }
        }
    }
}

/// The two legs between #2 and #4 meet at #3. Only the knot spacing changes.
fn assert_trim_keeps_bend(knots: &str, trims: &str) {
    let source = format!(
        "#1=IFCCARTESIANPOINT((-5.,-5.,0.));#2=IFCCARTESIANPOINT((0.,0.,0.));\
         #3=IFCCARTESIANPOINT((5.,10.,0.));#4=IFCCARTESIANPOINT((10.,0.,0.));\
         #5=IFCCARTESIANPOINT((15.,-5.,0.));\
         #11=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2,#3,#4,#5),.UNSPECIFIED.,.F.,.F.,(2,1,1,1,2),({knots}),.UNSPECIFIED.);\
         #40=IFCTRIMMEDCURVE(#11,{trims});"
    );
    let points = sample(&source, 40).unwrap();
    assert!(points.iter().any(|p| p.y > 8.), "{knots} {trims}: {points:?}");
    for p in &points {
        let height = 10. - 2. * (p.x - 5.).abs();
        assert!(p.y >= -1e-6 && (p.y - height).abs() < 1e-5, "{knots} {trims}: {p:?}");
    }
}

#[test]
fn narrow_parameter_trim_keeps_interior_samples_14574() {
    for trims in [
        "(IFCPARAMETERVALUE(0.5)),(IFCPARAMETERVALUE(0.5000004)),.T.,.PARAMETER.",
        "(IFCPARAMETERVALUE(0.5000004)),(IFCPARAMETERVALUE(0.5)),.F.,.PARAMETER.",
    ] {
        assert_trim_keeps_bend("0.,0.5,0.5000002,0.5000004,1.", trims);
    }
}

#[test]
fn point_trims_near_domain_ends_keep_their_own_knots_14574() {
    for knots in [
        // Wider than the old absolute end margin, isolating endpoint snapping.
        "0.,0.0002,0.0004,0.0008,1.E6",
        "0.,2.E-10,4.E-10,8.E-10,1.",
        "0.,0.9999999992,0.9999999996,0.9999999998,1.",
    ] {
        for trims in ["(#2),(#4),.T.,.CARTESIAN.", "(#4),(#2),.F.,.CARTESIAN."] {
            assert_trim_keeps_bend(knots, trims);
        }
    }
}

#[test]
fn distinct_parameters_a_few_nanoradians_across_zero_keep_the_short_arc_14574() {
    let (a, b) = (std::f64::consts::TAU - 4e-9, 1e-9);
    for conic in ["IFCCIRCLE(#1,1.E6)", "IFCELLIPSE(#1,2.E6,1.E6)"] {
        for (from, to, sense) in [(a, b, 'T'), (b, a, 'F')] {
            let source = format!(
                "#10=IFCCARTESIANPOINT((0.,0.,0.));#1=IFCAXIS2PLACEMENT3D(#10,$,$);#2={conic};\
                 #40=IFCTRIMMEDCURVE(#2,(IFCPARAMETERVALUE({from:.17E})),(IFCPARAMETERVALUE({to:.17E})),.{sense}.,.PARAMETER.);"
            );
            let points = sample(&source, 40).unwrap();
            let length: f64 = points.windows(2).map(|w| (w[1] - w[0]).norm()).sum();
            assert!((length - 0.005).abs() < 1e-8, "{conic} {sense}: {length}");
            assert!(points.len() >= 3 && points.iter().all(|p| p.x > 999_999.));
        }
    }
}

#[test]
fn nonzero_knot_intervals_below_the_absolute_cutoff_keep_the_bend_14574() {
    let knots = "0.,0.5,0.5000000000002,0.5000000000004,1.";
    for trims in [
        "(IFCPARAMETERVALUE(0.5)),(IFCPARAMETERVALUE(0.5000000000004)),.T.,.PARAMETER.",
        "(IFCPARAMETERVALUE(0.5000000000004)),(IFCPARAMETERVALUE(0.5)),.F.,.PARAMETER.",
        "(#2),(#4),.T.,.CARTESIAN.",
        "(#4),(#2),.F.,.CARTESIAN.",
    ] {
        assert_trim_keeps_bend(knots, trims);
    }
}

#[test]
fn equal_parameters_on_an_open_spline_have_no_interior_14574() {
    let source = "#1=IFCCARTESIANPOINT((1.,2.,0.));#2=IFCCARTESIANPOINT((3.,4.,0.));\
        #11=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);\
        #40=IFCTRIMMEDCURVE(#11,(IFCPARAMETERVALUE(0.5)),(IFCPARAMETERVALUE(0.5)),.T.,.PARAMETER.);";
    assert_eq!(sample(source, 40).unwrap(), vec![Point3::new(2., 3., 0.); 2]);
}

#[test]
fn point_trim_keeps_the_first_lobe_of_a_cubic_with_competing_minima_14574() {
    // x = 1000(t-.05)(t-.48)(t-.9), y = 10(t-.05). Only .05 hits #5.
    // Refining solely around the best grid sample (.5) loses the first lobe.
    for trims in ["(#5),(#4),.T.", "(#4),(#5),.F."] {
        let source = format!(
            "#1=IFCCARTESIANPOINT((-21.6,-0.5,0.));#2=IFCCARTESIANPOINT((145.4,2.8333333333333335,0.));\
             #3=IFCCARTESIANPOINT((-164.26666666666668,6.166666666666667,0.));#4=IFCCARTESIANPOINT((49.4,9.5,0.));\
             #5=IFCCARTESIANPOINT((0.,0.,0.));\
             #11=IFCBSPLINECURVEWITHKNOTS(3,(#1,#2,#3,#4),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);\
             #40=IFCTRIMMEDCURVE(#11,{trims},.CARTESIAN.);"
        );
        let points = sample(&source, 40).unwrap();
        assert!(points.iter().any(|p| p.x > 20. && p.y < 3.), "{trims}: {points:?}");
        assert!(points.iter().all(|p| p.y >= -1e-6));
    }
}

#[test]
fn rational_point_trims_on_both_sides_of_a_simple_knot_follow_the_same_subcurve_14574() {
    // #5 and #6 are the rational curve at .5 and 2. The two spans have
    // different widths and share a knot with multiplicity below the degree.
    let source = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((3.,6.,0.));\
        #3=IFCCARTESIANPOINT((6.,0.,0.));#4=IFCCARTESIANPOINT((9.,6.,0.));\
        #5=IFCCARTESIANPOINT((2.7,4.8,0.));#6=IFCCARTESIANPOINT((5.785714285714286,3.,0.));\
        #11=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#1,#2,#3,#4),.UNSPECIFIED.,.F.,.F.,(3,1,3),(0.,1.,3.),.UNSPECIFIED.,(1.,2.,1.,1.));\
        #40=IFCTRIMMEDCURVE(#11,(#5),(#6),.T.,.CARTESIAN.);\
        #41=IFCTRIMMEDCURVE(#11,(IFCPARAMETERVALUE(0.5)),(IFCPARAMETERVALUE(2.)),.T.,.PARAMETER.);";
    let points = sample(source, 40).unwrap();
    assert!(points.len() > 2 && points.iter().all(|p| p.x > 2.69 && p.x < 5.79));
    assert_near(&points, &sample(source, 41).unwrap(), "weighted nonuniform spans");
}

#[test]
fn point_trim_reports_only_an_unfinished_search_14574() {
    use super::super::take_curve_capped;
    // Legal degree and point count. Every span's box contains #3 but
    // the curve stays on the diagonal until the last span. By contrast
    // the first parameter already hits #1 so all later spans can be pruned.
    let count = 5000;
    let spans = count - 64;
    let mut controls = ["#1", "#2"].into_iter().cycle().take(count - 1).collect::<Vec<_>>();
    controls.push("#3");
    let mults = (0..=spans).map(|i| if i == 0 || i == spans { "65" } else { "1" }).collect::<Vec<_>>();
    let knots = (0..=spans).map(|i| format!("{i}.")).collect::<Vec<_>>();
    let basis = format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((1.,1.,0.));#3=IFCCARTESIANPOINT((0.,1.,0.));\
         #11=IFCBSPLINECURVEWITHKNOTS(64,({}),.UNSPECIFIED.,.F.,.F.,({}),({}),.UNSPECIFIED.);",
        controls.join(","), mults.join(","), knots.join(",")
    );
    take_curve_capped();
    for (target, capped) in [(3, true), (1, false)] {
        let source = format!("{basis}#40=IFCTRIMMEDCURVE(#11,(#{target}),(IFCPARAMETERVALUE(0.)),.F.,.CARTESIAN.);");
        let points = sample(&source, 40).unwrap();
        assert_eq!(take_curve_capped(), capped, "target #{target}");
        assert_eq!(points.first().unwrap().y, if target == 3 { 1. } else { 0. });
        assert_eq!(points.last().unwrap(), &Point3::origin());
    }
}

/// #14262: a non-rational narrow parameter trim whose second basis stays below
/// `tol::BASIS_EPS` keeps both its endpoint and interior samples in either sense.
#[test]
fn polynomial_narrow_parameter_trim_keeps_tiny_basis_endpoints_and_interior_14262() {
    let end_knot = 2f64.powi(-34);
    let trim_end = 2f64.powi(-68);
    let end_x = 2f64.powi(-10);
    let trimmed = |trims: &str| {
        let source = format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((16777216.,0.,0.));\
             #11=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,{end_knot:.17E}),.UNSPECIFIED.);\
             #40=IFCTRIMMEDCURVE(#11,{trims});"
        );
        sample(&source, 40).unwrap()
    };
    let forward = trimmed(&format!(
        "(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE({trim_end:.17E})),.T.,.PARAMETER."
    ));
    let reverse = trimmed(&format!(
        "(IFCPARAMETERVALUE({trim_end:.17E})),(IFCPARAMETERVALUE(0.)),.F.,.PARAMETER."
    ));
    assert!(forward.len() >= 3, "missing interior samples: {forward:?}");
    assert_eq!(forward.len(), reverse.len(), "sense length mismatch");
    assert!(forward[0].x.abs() < 1e-12 && (forward.last().unwrap().x - end_x).abs() < 1e-9, "{forward:?}");
    assert!((reverse[0].x - end_x).abs() < 1e-9 && reverse.last().unwrap().x.abs() < 1e-12, "{reverse:?}");
    assert!(forward.windows(2).all(|w| w[0].x < w[1].x), "forward must rise: {forward:?}");
    assert!(reverse.windows(2).all(|w| w[0].x > w[1].x), "reverse must fall: {reverse:?}");
    for (f, r) in forward.iter().zip(reverse.iter().rev()) {
        assert!((f - r).norm() < 1e-12 && f.y == 0.0 && f.z == 0.0, "{f:?} vs {r:?}");
    }
    assert!(
        forward[1..forward.len() - 1]
            .iter()
            .any(|p| p.x > 0.2 * end_x && p.x < 0.8 * end_x),
        "no interior progression: {forward:?}"
    );
}

/// #14262 / review `PRRT_kwDOQ3UF-87J4lHg`: degree-1 knots spaced 1e-12 apart
/// keep both polygon corners across knot scales (`1e-12x`, `1x`, `100x`).
#[test]
fn degree_one_close_knots_keep_both_corners_across_scales_14262() {
    for scale in [1e-12, 1.0, 100.0] {
        let k1 = 0.31 * scale;
        let k2 = (0.31 + 1e-12) * scale;
        let source = format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((1.,0.,0.));\
             #3=IFCCARTESIANPOINT((1.,1.,0.));#4=IFCCARTESIANPOINT((2.,1.,0.));\
             #10=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2,#3,#4),.UNSPECIFIED.,.F.,.F.,(2,1,1,2),(0.,{k1:.17E},{k2:.17E},{scale:.17E}),.UNSPECIFIED.);"
        );
        let points = sample(&source, 10).unwrap();
        for want in [Point3::new(1., 0., 0.), Point3::new(1., 1., 0.)] {
            assert!(
                points.iter().any(|p| (p - want).norm() < 1e-9),
                "scale {scale:e} lost {want:?}: {points:?}"
            );
        }
    }
}
