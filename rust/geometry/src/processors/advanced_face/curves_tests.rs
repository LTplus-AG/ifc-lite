// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression coverage for the #4901 B-spline curve degree bound. Split out
//! per the house pattern (`stream_meta.rs`) rather than inlined, so
//! `curves.rs` stays under the module-size ratchet.

use super::super::bspline_budget::MAX_BSPLINE_EDGE_SEGMENTS;
use super::*;
use ifc_lite_core::EntityDecoder;
use std::time::{Duration, Instant};

/// `IfcBSplineCurveWithKnots(degree, (points...), .UNSPECIFIED., .F., .F.,
/// (mults...), (knots...))` — 3 control points, so a legitimate degree is 2.
fn curve_content(degree: usize) -> String {
    format!(
        r#"
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCCARTESIANPOINT((1.,1.,0.));
#3=IFCCARTESIANPOINT((2.,0.,0.));
#10=IFCBSPLINECURVEWITHKNOTS({degree},(#1,#2,#3),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.));
"#
    )
}

/// Baseline: a legitimate degree-2, 3-control-point curve still samples
/// interior points, proving the #4901 bound doesn't touch real output.
#[test]
fn legitimate_bspline_curve_still_samples() {
    let content = curve_content(2);
    let mut decoder = EntityDecoder::new(&content);
    let curve = decoder.decode_by_id(10).unwrap();
    let start = Point3::new(0.0, 0.0, 0.0);
    let pts = sample_bspline_edge_curve(
        &curve,
        &start,
        true,
        &mut decoder,
        TessellationQuality::Medium,
    )
    .unwrap();
    assert!(
        pts.len() > 1,
        "a real B-spline edge must sample interior points, got {pts:?}"
    );
}

/// #4901: a file-supplied `Degree` far past any practical NURBS must degrade
/// to the single start vertex FAST, not spend seconds in the (formerly
/// non-memoized, exponential) Cox-de Boor recursion.
#[test]
fn pathological_curve_degree_fails_fast_not_hangs() {
    let content = curve_content(999_999);
    let mut decoder = EntityDecoder::new(&content);
    let curve = decoder.decode_by_id(10).unwrap();
    let start = Point3::new(0.0, 0.0, 0.0);

    let begin = Instant::now();
    let pts = sample_bspline_edge_curve(
        &curve,
        &start,
        true,
        &mut decoder,
        TessellationQuality::Medium,
    )
    .unwrap();
    let elapsed = begin.elapsed();

    assert_eq!(
        pts,
        vec![start],
        "a degree past MAX_BSPLINE_DEGREE must degrade to the start vertex"
    );
    assert!(
        elapsed < Duration::from_secs(2),
        "pathological curve degree must fail within the deterministic bound, took {elapsed:?}"
    );
}

/// #4901 review: degree exactly ONE past the bound (65, `MAX_BSPLINE_DEGREE`
/// is 64) must reject too, not just an absurd degree — pins the boundary,
/// not just "some huge number works".
#[test]
fn degree_one_past_the_bound_is_rejected() {
    let content = curve_content(65);
    let mut decoder = EntityDecoder::new(&content);
    let curve = decoder.decode_by_id(10).unwrap();
    let start = Point3::new(0.0, 0.0, 0.0);

    let pts = sample_bspline_edge_curve(
        &curve,
        &start,
        true,
        &mut decoder,
        TessellationQuality::Medium,
    )
    .unwrap();
    assert_eq!(
        pts,
        vec![start],
        "degree 65 (MAX_BSPLINE_DEGREE + 1) must be rejected"
    );
}

/// The charge counts the lowest basis level too: `degree + 1` levels. Without
/// it these are 3 and 66.
#[test]
fn curve_visits_count_every_basis_level() {
    use super::super::bspline_budget::curve_visits;
    assert_eq!((curve_visits(2, 3), curve_visits(3, 100)), (4, 82));
}

/// Huge weights: at the unclamped start of this curve only their sum
/// overflowed, and the edge began at NaN. Equal weights draw the plain curve.
#[test]
fn equal_weights_at_the_end_of_the_f64_range_change_nothing() {
    let curve = |weight: &str| {
        sample_knot_curve(&format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCCARTESIANPOINT((1.,-1.,0.));\n#3=IFCCARTESIANPOINT((2.,0.,0.));\n\
#10=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#1,#2,#3),.UNSPECIFIED.,.F.,.F.,(2,1,3),(0.,0.1,0.4),.UNSPECIFIED.,\
({weight},{weight},{weight}));\n"
        ))
    };
    let plain = curve("1.");
    assert!(plain.len() > 4, "{plain:?}");
    for weight in ["1.7976931348623157E308", "1.E307", "1.E-12", "1.E-300", "3.E-320", "5.E-324"] {
        let points = curve(weight);
        assert_eq!(points.len(), plain.len(), "{weight}: {points:?}");
        assert!(points.iter().zip(&plain).all(|(p, q)| (p - q).norm() < 1e-9), "{weight}: {points:?}");
    }
}

/// #14225: a huge weight in one span leaves the ratios in the other alone.
#[test]
fn a_huge_weight_in_the_next_span_changes_nothing_14225() {
    let points: String = (0..5).map(|i| format!("#{}=IFCCARTESIANPOINT(({i}.,{}.,0.));\n", i + 1, i % 2)).collect();
    for (light, heavy) in [(1.0, 1e300), (1.0, f64::MAX), (1e-150, 1e300)] {
        let content = format!(
            "{points}#10=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#1,#2,#3,#4,#5),.UNSPECIFIED.,.F.,.F.,(3,2,3),(0.,1.,2.),\
.UNSPECIFIED.,({light:E},{:E},{light:E},{heavy:E},{light:E}));\n",
            2.0 * light
        );
        let mut decoder = EntityDecoder::new(&content);
        let curve = decoder.decode_by_id(10).expect("the curve decodes");
        let parsed = parse_bspline_curve(&curve, &mut decoder).ok().flatten().expect("the curve reads");
        for (t, x, y) in [(0.5, 1.0, 2.0 / 3.0), (1.0, 2.0, 0.0)] {
            let point = parsed.at(t);
            assert!((point - Point3::new(x, y, 0.0)).norm() < 1e-12, "weights {light:e} and {heavy:e} at {t}: {point:?}");
        }
    }
}

/// #14733: a control point was left out where its basis value is tiny, however
/// large its weight.
#[test]
fn a_heavy_control_point_counts_at_a_tiny_basis_value_14733() {
    let row = [Point3::origin(), Point3::new(1.0, 2.0, 3.0)];
    for (t, light, heavy) in [
        (1e-11, 1.0, 1e20),
        (1e-11, 1e-20, 1.0),
        (1e-11, 1e-300, 1e-280),
        (1e-11, 1e280, 1e300),
        (1e-11, 1.0, 1e12),
        (1e-11, 1.0, 160.0),
        (1e-11, 1.0, 1.0),
        // Every product is below 1e-200, one with a large weight.
        (1e-300, 1e-210, 1e90),
        (1e-300, 1e-215, 1e90),
        (1e-300, 1e-205, 1e90),
    ] {
        // Its share is w t / (1 - t + w t).
        let ratio = heavy / light;
        let expected = row[1] * (ratio * t / (1.0 - t + ratio * t));
        let point = evaluate_bspline_curve(t, 1, &row, Some(&[light, heavy]), &[0.0, 0.0, 1.0, 1.0]);
        assert!((point - expected).norm() < 1e-14, "weights {light:e} and {heavy:e} at {t:e}: {point:?}, expected {expected:?}");
    }
}

/// Coordinates near the end of the f64 range: a scale on ordinary weights
/// overflowed their sum.
#[test]
fn huge_coordinates_with_ordinary_weights_do_not_overflow() {
    let row = [Point3::new(1e308, 0.0, 0.0), Point3::new(1.2e308, 0.0, 0.0)];
    let point = evaluate_bspline_curve(0.5, 1, &row, Some(&[1.0, 1.0]), &[0.0, 0.0, 1.0, 1.0]);
    assert!((point.x / 1.1e308 - 1.0).abs() < 1e-12, "{point:?}");
}

/// Ordinary weights give every bit of the plain sum.
#[test]
fn ordinary_weights_keep_every_bit_of_the_plain_sum_14225() {
    let row = [Point3::new(0.1, 0.7, 0.3), Point3::new(1.3, 2.1, -0.4), Point3::new(2.9, -0.2, 0.9)];
    for weights in [[1.0, 0.707, 1.0], [3.0, 1e-3, 40.0]] {
        for step in 0..=50 {
            let t = f64::from(step) / 50.0;
            let point = evaluate_bspline_curve(t, 2, &row, Some(&weights), &[0.0, 0.0, 0.0, 1.0, 1.0, 1.0]);
            // The basis values, one coordinate at a time.
            let units = [Point3::new(1.0, 0.0, 0.0), Point3::new(0.0, 1.0, 0.0), Point3::new(0.0, 0.0, 1.0)];
            let basis = evaluate_bspline_curve(t, 2, &units, None, &[0.0, 0.0, 0.0, 1.0, 1.0, 1.0]);
            let (mut sum, mut total) = ([0.0; 3], 0.0);
            for i in 0..3 {
                let weighted = basis[i] * weights[i];
                total += weighted;
                for (axis, value) in sum.iter_mut().enumerate() {
                    *value += weighted * row[i][axis];
                }
            }
            assert_eq!([point.x, point.y, point.z], sum.map(|value| value / total), "weights {weights:?} at {t}");
        }
    }
}

/// A weight far lighter than the others still holds the curve's end, where it
/// is alone.
#[test]
fn a_light_weight_beside_a_huge_one_keeps_its_end() {
    for weights in ["(1.E308,1.,1.E-20)", "(1.E308,1.,1.E-10)", "(1.7976931348623157E308,1.,5.E-324)"] {
        let points = sample_knot_curve(&format!(
            "#1=IFCCARTESIANPOINT((1.,1.,0.));\n#2=IFCCARTESIANPOINT((2.,2.,0.));\n#3=IFCCARTESIANPOINT((3.1,1.3,0.));\n\
#10=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#1,#2,#3),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.,{weights});\n"
        ));
        let end = points.last().expect("the curve has points");
        assert!((end - Point3::new(3.1, 1.3, 0.0)).norm() < 1e-12, "{weights}: {points:?}");
        assert!(points.iter().all(|p| p.x > 1.0 - 1e-9 && p.y > 1.0 - 1e-9), "{weights}: {points:?}");
    }
}

/// #4901 review: a `ControlPointsList` naming ONE MILLION points must be
/// rejected before any of them is decoded — none of the referenced entities
/// exist in this file at all, so a version of this check that ran AFTER
/// decoding (or that decoded even one of them) would hit an unresolved-
/// reference error instead of the typed degree/point-count rejection,
/// proving the raw (undecoded) list length is what trips it.
#[test]
fn one_million_control_points_rejected_before_decode() {
    let refs: String = (1..=1_000_000)
        .map(|i| format!("#{i}"))
        .collect::<Vec<_>>()
        .join(",");
    let content =
        format!("#10=IFCBSPLINECURVEWITHKNOTS(2,({refs}),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.));\n");
    let mut decoder = EntityDecoder::new(&content);
    let curve = decoder.decode_by_id(10).unwrap();
    let start = Point3::new(0.0, 0.0, 0.0);

    let begin = Instant::now();
    let pts = sample_bspline_edge_curve(
        &curve,
        &start,
        true,
        &mut decoder,
        TessellationQuality::Medium,
    )
    .unwrap();
    let elapsed = begin.elapsed();

    assert_eq!(
        pts,
        vec![start],
        "a control-point list past MAX_BSPLINE_CURVE_CONTROL_POINTS must be rejected"
    );
    assert!(
        elapsed < Duration::from_secs(2),
        "a million-reference list must be rejected fast (before any decode attempt), took {elapsed:?}"
    );
}

/// A degree-2 rational curve over (0,0,0), (1,1,0), (2,0,0) with `weights`
/// written as the WeightsData attribute (index 8).
fn rational_content(weights: &str) -> String {
    format!(
        r#"
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCCARTESIANPOINT((1.,1.,0.));
#3=IFCCARTESIANPOINT((2.,0.,0.));
#10=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#1,#2,#3),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.,{weights});
"#
    )
}

/// #7750: the rational curve was sampled unweighted. With weights (1,2,1) the
/// conic's midpoint is (P0 + 2*2*P1 + P2) / (1 + 4 + 1) = (1, 2/3), not the
/// plain B-spline's (1, 1/2).
#[test]
fn rational_curve_is_sampled_with_its_weights_7750() {
    let content = rational_content("(1.,2.,1.)");
    let mut decoder = EntityDecoder::new(&content);
    let curve = decoder.decode_by_id(10).unwrap();
    let parsed = parse_bspline_curve(&curve, &mut decoder)
        .ok()
        .flatten()
        .expect("readable rational curve");
    let mid = parsed.at(0.5);
    assert!(
        (mid - Point3::new(1.0, 2.0 / 3.0, 0.0)).norm() < 1e-12,
        "midpoint {mid:?}"
    );
    // The clamped ends are interpolated either way.
    assert!((parsed.at(0.0) - Point3::new(0.0, 0.0, 0.0)).norm() < 1e-12);
    assert!((parsed.at(1.0) - Point3::new(2.0, 0.0, 0.0)).norm() < 1e-12);

    // Every sampled point lies on the weighted curve, which the unweighted
    // parabola fails.
    let pts =
        sample_bspline_curve_polyline(&curve, &mut decoder, TessellationQuality::Medium).unwrap();
    assert!(pts.len() > 4);
    for p in &pts {
        // Rational Bezier with weights (1,w,1) over (0,0),(1,1),(2,0):
        // x = (2 w t (1-t) + 2 t^2) / d, y = 2 w t (1-t) / d,
        // d = (1-t)^2 + 2 w t (1-t) + t^2. Find t from x, compare y.
        let w = 2.0;
        let t = (0..=100_000)
            .map(|i| i as f64 / 100_000.0)
            .min_by(|a, b| {
                let fx = |t: f64| {
                    let d = (1.0 - t).powi(2) + 2.0 * w * t * (1.0 - t) + t * t;
                    (2.0 * w * t * (1.0 - t) + 2.0 * t * t) / d
                };
                (fx(*a) - p.x).abs().total_cmp(&(fx(*b) - p.x).abs())
            })
            .unwrap();
        let d = (1.0 - t).powi(2) + 2.0 * w * t * (1.0 - t) + t * t;
        let y = 2.0 * w * t * (1.0 - t) / d;
        assert!(
            (p.y - y).abs() < 1e-4,
            "{p:?} is off the weighted curve (y {y})"
        );
    }
}

/// WeightsData is mandatory, finite and positive, one per control point
/// (the surface rule, #7687): anything else refuses the curve rather than
/// sampling it unweighted.
#[test]
fn malformed_rational_weights_refuse_the_curve_7750() {
    for weights in [
        "(1.,2.)",
        "(1.,2.,1.,1.)",
        "(1.,0.,1.)",
        "(1.,-2.,1.)",
        "(1.,$,1.)",
        "(1.,1.E999,1.)",
        "$",
    ] {
        let content = rational_content(weights);
        let mut decoder = EntityDecoder::new(&content);
        let curve = decoder.decode_by_id(10).unwrap();
        assert!(
            parse_bspline_curve(&curve, &mut decoder).is_err(),
            "weights {weights} must refuse the curve"
        );
    }
}

/// The plain curve has no weights and must not start refusing for lack of them.
#[test]
fn plain_curve_needs_no_weights_7750() {
    let content = curve_content(2);
    let mut decoder = EntityDecoder::new(&content);
    let curve = decoder.decode_by_id(10).unwrap();
    assert!(matches!(
        parse_bspline_curve(&curve, &mut decoder),
        Ok(Some(_))
    ));
}

/// Review of #7803: a NURBS is invariant under a uniform weight scale, and
/// the weights are only required to be > 0. The quarter circle (weights 1,
/// sqrt(2)/2, 1) must stay on the unit circle with every weight scaled by
/// 1e-12; a fixed 1e-10 floor on the weight sum skipped the division and
/// drew the curve shrunk to the origin.
#[test]
fn uniformly_tiny_weights_draw_the_same_curve_7750() {
    let h = std::f64::consts::FRAC_1_SQRT_2;
    for scale in [1.0, 1e-12] {
        let content = format!(
            "#1=IFCCARTESIANPOINT((1.,0.,0.));\n#2=IFCCARTESIANPOINT((1.,1.,0.));\n\
             #3=IFCCARTESIANPOINT((0.,1.,0.));\n\
             #10=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#1,#2,#3),.CIRCULARARC.,.F.,.F.,(3,3),(0.,1.),\
             .UNSPECIFIED.,({scale:.17E},{:.17E},{scale:.17E}));\n",
            h * scale
        );
        let mut decoder = EntityDecoder::new(&content);
        let curve = decoder.decode_by_id(10).unwrap();
        let parsed = parse_bspline_curve(&curve, &mut decoder)
            .ok()
            .flatten()
            .expect("readable");
        for i in 0..=100 {
            let p = parsed.at(i as f64 / 100.0);
            assert!(
                (p.coords.norm() - 1.0).abs() < 1e-14,
                "scale {scale:e}: {p:?} is off the unit circle"
            );
        }
    }
}

// #7779: an unreadable control/vertex point cannot become a zero coordinate.
#[test]
fn issue_7779_curve_and_vertex_leaf_admission() {
    for record in [
        "IFCCARTESIANPOINT((1.,2.))",
        "IFCCARTESIANPOINT((1.,2.,0.))",
    ] {
        let content = format!("#1=IFCCARTESIANPOINT((0.,0.,0.));#2={record};#3=IFCVERTEXPOINT(#2);#10=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);");
        let mut decoder = EntityDecoder::new(&content);
        let vertex = decoder.decode_by_id(3).unwrap();
        assert_eq!(
            extract_vertex_coords(&vertex, &mut decoder),
            Some(Point3::new(1., 2., 0.))
        );
        let curve = decoder.decode_by_id(10).unwrap();
        let parsed = parse_bspline_curve(&curve, &mut decoder)
            .ok()
            .flatten()
            .unwrap();
        assert_eq!(
            parsed.control_points,
            [Point3::new(0., 0., 0.), Point3::new(1., 2., 0.)]
        );
        assert_eq!(decoder.refused_records(), 0);
    }
    for record in [
        "IFCDIRECTION((1.,2.,3.))",
        "IFCCARTESIANPOINT((1.,2.,'bad'))",
        "IFCCARTESIANPOINT((1.,2.,1.E400))",
        "IFCCARTESIANPOINT((1.))",
        "IFCCARTESIANPOINT((1.,2.,3.,4.))",
        "IFCCARTESIANPOINT((IFCLENGTHMEASURE(1.),2.))",
    ] {
        let content = format!("#1=IFCCARTESIANPOINT((0.,0.,0.));#2={record};#3=IFCVERTEXPOINT(#2);#10=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);");
        let mut decoder = EntityDecoder::new(&content);
        let vertex = decoder.decode_by_id(3).unwrap();
        assert!(
            extract_vertex_coords(&vertex, &mut decoder).is_none(),
            "{record}"
        );
        let curve = decoder.decode_by_id(10).unwrap();
        assert!(
            parse_bspline_curve(&curve, &mut decoder).is_err(),
            "{record}"
        );
        assert_eq!(decoder.refused_record_ids(), [2]);
    }
}

/// The outer rim of the buildingSMART Annex E basin
/// (`basin-advanced-brep.ifc` #540): a closed periodic cubic over 7 control
/// points (4 distinct), about 305 mm across, in a millimetre file. Control
/// points are multiplied by `scale`.
fn basin_rim_content(scale: f64) -> String {
    let p = |x: f64, y: f64| format!("({:.15E},{:.15E})", x * scale, y * scale);
    let (a, b, c, d) = (p(457.685108750143, 177.051077752302), p(0.0, 314.739310246865),
        p(-457.685108750141, 177.051077752299), p(0.0, -318.77998625438));
    format!(
        "#1=IFCCARTESIANPOINT({a});\n#2=IFCCARTESIANPOINT({b});\n#3=IFCCARTESIANPOINT({c});\n\
         #4=IFCCARTESIANPOINT({d});\n\
         #10=IFCBSPLINECURVEWITHKNOTS(3,(#1,#2,#3,#4,#1,#2,#3),.UNSPECIFIED.,.T.,.T.,\
         (1,1,1,1,1,1,1,1,1,1,1),(-7.,-6.,-5.,-4.,-3.,-2.,-1.,0.,1.,2.,3.),.UNSPECIFIED.);\n\
         #20=IFCPROJECT('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,$,#21);\n\
         #21=IFCUNITASSIGNMENT((#22));\n\
         #22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n"
    )
}

/// The rim sampled as one closed edge, forward or reversed: the start vertex
/// plus interior samples, with the start appended to close the loop.
fn sample_rim(content: &str, forward: bool, quality: TessellationQuality) -> (Vec<Point3<f64>>, BSplineCurve) {
    let mut decoder = EntityDecoder::new(content);
    let curve = decoder.decode_by_id(10).unwrap();
    let parsed = parse_bspline_curve(&curve, &mut decoder).unwrap().unwrap();
    let start = parsed.at(parsed.domain().0);
    let mut pts = sample_bspline_edge_curve(&curve, &start, forward, &mut decoder, quality).unwrap();
    pts.push(start);
    (pts, parsed)
}

/// Largest distance from the curve (densely evaluated) to the closed polyline.
fn worst_chord_deviation(pts: &[Point3<f64>], parsed: &BSplineCurve) -> f64 {
    worst_chord_deviation_over(pts, parsed, parsed.domain())
}

fn worst_chord_deviation_over(pts: &[Point3<f64>], parsed: &BSplineCurve, (t0, t1): (f64, f64)) -> f64 {
    let segment = |p: &Point3<f64>, a: &Point3<f64>, b: &Point3<f64>| {
        let ab = b - a;
        let s = ((p - a).dot(&ab) / ab.norm_squared()).clamp(0.0, 1.0);
        (p - (a + ab * s)).norm()
    };
    (0..=20_000)
        .map(|i| parsed.at(t0 + (t1 - t0) * i as f64 / 20_000.0))
        .map(|p| pts.windows(2).map(|w| segment(&p, &w[0], &w[1])).fold(f64::INFINITY, f64::min))
        .fold(0.0, f64::max)
}

/// Largest shortfall of the closed polyline's x/y extent against the curve's.
fn extent_shortfall(pts: &[Point3<f64>], parsed: &BSplineCurve) -> f64 {
    let (t0, t1) = parsed.domain();
    let dense: Vec<_> = (0..=20_000).map(|i| parsed.at(t0 + (t1 - t0) * i as f64 / 20_000.0)).collect();
    let extent = |pts: &[Point3<f64>], axis: usize| {
        let values = pts.iter().map(|p| p[axis]);
        (values.clone().fold(f64::INFINITY, f64::min), values.fold(f64::NEG_INFINITY, f64::max))
    };
    (0..2)
        .map(|axis| {
            let ((lo, hi), (c_lo, c_hi)) = (extent(pts, axis), extent(&dense, axis));
            (lo - c_lo).max(c_hi - hi)
        })
        .fold(0.0, f64::max)
}

/// A B-spline edge took a fixed 4..16 segments whatever its size, so the
/// basin's 915 mm-wide rim became a 14-gon (8.9 mm worst chord) and every face
/// trimmed by it shrank by the sagitta: 8.8 mm of bbox against IfcOpenShell.
/// Chords now split while they miss 0.5 mm and turn more than a circle edge's
/// 12 degree step: 44 segments, extent within 0.4 mm, worst chord 3.0 mm (a
/// 12 degree step on the rim's flattest, about 550 mm radius, side).
#[test]
fn bspline_rim_edge_follows_the_curve() {
    let content = basin_rim_content(1.0);
    let (pts, parsed) = sample_rim(&content, true, TessellationQuality::Medium);
    let (shortfall, worst) = (extent_shortfall(&pts, &parsed), worst_chord_deviation(&pts, &parsed));
    let segments = pts.len() - 1;
    assert!(shortfall < 1.0, "{segments} segments: extent {shortfall} mm short of the curve");
    assert!(worst < 3.5, "{segments} segments: worst chord deviation {worst} mm");
    // Finer quality halves the step and quarters the tolerance.
    let (fine, _) = sample_rim(&content, true, TessellationQuality::High);
    let fine_worst = worst_chord_deviation(&fine, &parsed);
    assert!(fine_worst < worst / 3.0, "High: worst chord deviation {fine_worst} mm against Medium {worst} mm");
}

/// Two faces walk a shared edge in opposite senses; both must see the same
/// points, or the trimmed faces open a crack along it.
#[test]
fn reversed_bspline_edge_has_the_same_points() {
    let content = basin_rim_content(1.0);
    let (forward, _) = sample_rim(&content, true, TessellationQuality::Medium);
    let (mut reversed, _) = sample_rim(&content, false, TessellationQuality::Medium);
    reversed.reverse();
    assert_eq!(forward, reversed);
}

/// A curve that keeps turning (a cubic spiral, eight control points a turn
/// for eight turns, a kilometre across, so the chord tolerance never stops
/// it) stops at the deterministic cap, scaled by quality, and uses at least
/// seven eighths of it.
#[test]
fn bspline_edge_refinement_is_capped() {
    let mut content = String::new();
    for i in 0..64 {
        let (angle, radius) = (i as f64 * std::f64::consts::TAU / 8.0, 1000.0 * (1.0 + i as f64 / 8.0));
        content.push_str(&format!("#{}=IFCCARTESIANPOINT(({:.6},{:.6},0.));\n", i + 1, radius * angle.cos(), radius * angle.sin()));
    }
    let refs: Vec<String> = (1..=64).map(|i| format!("#{i}")).collect();
    let knots: Vec<String> = (0..61).map(|i| format!("{i}.")).collect();
    let mults: Vec<&str> = (0..61).map(|i| if i == 0 || i == 60 { "4" } else { "1" }).collect();
    content.push_str(&format!(
        "#100=IFCBSPLINECURVEWITHKNOTS(3,({}),.UNSPECIFIED.,.F.,.F.,({}),({}),.UNSPECIFIED.);\n",
        refs.join(","),
        mults.join(","),
        knots.join(",")
    ));
    for quality in [TessellationQuality::Medium, TessellationQuality::Highest] {
        let mut decoder = EntityDecoder::new(&content);
        let curve = decoder.decode_by_id(100).unwrap();
        let start = Point3::new(1000.0, 0.0, 0.0);
        let pts = sample_bspline_edge_curve(&curve, &start, true, &mut decoder, quality).unwrap();
        let cap = (MAX_BSPLINE_EDGE_SEGMENTS as f64 * quality.density_factor()) as usize;
        let samples = pts.len();
        assert!(samples <= cap && samples * 8 >= cap * 7, "{quality:?}: start + {} interior samples, cap {cap}", samples - 1);
    }
}

/// A long gentle edge (60 degrees of a 10 m circle in a mm file, a 6-segment
/// grid of 10 degree chords) keeps its grid although each chord misses 0.5 mm
/// by far: it already turns less than a circle edge's 12 degree step.
#[test]
fn gentle_bspline_edge_keeps_its_grid() {
    let (r, half) = (10_000.0_f64, std::f64::consts::PI / 6.0);
    let content = format!(
        "#1=IFCCARTESIANPOINT(({r:.6},0.,0.));\n#2=IFCCARTESIANPOINT(({r:.6},{:.6},0.));\n\
         #3=IFCCARTESIANPOINT(({:.6},{:.6},0.));\n\
         #10=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#1,#2,#3),.CIRCULARARC.,.F.,.F.,(3,3),(0.,1.),\
         .UNSPECIFIED.,(1.,{:.17E},1.));\n\
         #20=IFCPROJECT('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,$,#21);\n\
         #21=IFCUNITASSIGNMENT((#22));\n\
         #22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n",
        r * half.tan(),
        r * (2.0 * half).cos(),
        r * (2.0 * half).sin(),
        half.cos()
    );
    let mut decoder = EntityDecoder::new(&content);
    let curve = decoder.decode_by_id(10).unwrap();
    let start = Point3::new(r, 0.0, 0.0);
    let pts = sample_bspline_edge_curve(&curve, &start, true, &mut decoder, TessellationQuality::Medium).unwrap();
    assert_eq!(pts.len(), 6, "start + 5 interior samples of the 6-segment grid");
    // High doubles the grid (5 degree chords) and halves the step to 6.
    let pts = sample_bspline_edge_curve(&curve, &start, true, &mut decoder, TessellationQuality::High).unwrap();
    assert_eq!(pts.len(), 12, "High: start + 11 interior samples of the 12-segment grid");
}

/// A curve whose grid chords already meet the tolerance keeps the grid: a
/// straight cubic (collinear control points) takes exactly its 4..16 grid.
#[test]
fn straight_bspline_edge_keeps_its_grid() {
    let content = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCCARTESIANPOINT((1.,0.,0.));\n\
         #3=IFCCARTESIANPOINT((2.,0.,0.));\n#4=IFCCARTESIANPOINT((3.,0.,0.));\n\
         #10=IFCBSPLINECURVEWITHKNOTS(3,(#1,#2,#3,#4),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);\n";
    let mut decoder = EntityDecoder::new(content);
    let curve = decoder.decode_by_id(10).unwrap();
    let start = Point3::new(0.0, 0.0, 0.0);
    let pts = sample_bspline_edge_curve(&curve, &start, true, &mut decoder, TessellationQuality::Medium).unwrap();
    assert_eq!(pts.len(), 8, "start + 7 interior samples of the 8-segment grid");
}

#[test]
fn shifted_knots_keep_the_same_quadratic_and_reject_bad_members_13373() {
    // A producer may insert a field before the knot data. The original
    // float reader truncates a fractional degree to 2. An integer-only
    // reader would default to 3 and reject this three-point curve.
    let source = curve_content(2).replace("(2,(#1", "(2.5,(#1");
    for prefix in ["", "$,"] {
        let content = source.replace("(3,3)", &format!("{prefix}(3,3)"));
        let mut decoder = EntityDecoder::new(&content);
        let curve = decoder.decode_by_id(10).unwrap();
        let parsed = parse_bspline_curve(&curve, &mut decoder).unwrap().unwrap();
        assert_eq!(parsed.at(0.5), Point3::new(1., 0.5, 0.));
        let broken = content.replace("(3,3)", "(3,$)");
        let mut decoder = EntityDecoder::new(&broken);
        let curve = decoder.decode_by_id(10).unwrap();
        assert!(parse_bspline_curve(&curve, &mut decoder).is_err());
    }
}

// #14115, #14341. Exercise the existing sampler entry point even when the
// knot-break module is absent in the production revert.
fn sample_knot_curve(content: &str) -> Vec<Point3<f64>> {
    let mut decoder = EntityDecoder::new(content);
    let curve = decoder.decode_by_id(10).expect("the curve decodes");
    sample_bspline_curve_polyline(&curve, &mut decoder, TessellationQuality::Medium).expect("the curve reads")
}

#[test]
fn a_tiny_knot_range_still_samples_the_arc() {
    // A rational quarter circle of radius 1 about (2, 2), from (1, 2) to
    // (2, 1), over the knot range [0, 1e-6]. The end margin covered that
    // whole range, so every interior sample collapsed onto the start and the
    // arc came out as its chord.
    let content = "#1=IFCCARTESIANPOINT((1.,2.,0.));\n#2=IFCCARTESIANPOINT((1.,1.,0.));\n\
#3=IFCCARTESIANPOINT((2.,1.,0.));\n\
#10=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#1,#2,#3),.CIRCULAR_ARC.,.F.,.F.,(3,3),(0.,0.000001),\
.PIECEWISE_BEZIER_KNOTS.,(1.,0.707106781186548,1.));\n";
    let points = sample_knot_curve(content);
    assert!(points.len() > 4, "the arc must keep interior samples: {points:?}");
    for p in &points {
        let radius = (p - Point3::new(2.0, 2.0, 0.0)).norm();
        assert!((radius - 1.0).abs() < 1e-9, "{p:?} is off the arc (radius {radius})");
    }
}

#[test]
fn collapsed_knot_intervals_do_not_pull_a_line_to_the_origin() {
    // The last three interior knots coalesce. The midpoint from 0.3 to
    // their representative falls in a span narrower than BASIS_EPS.
    let points = sample_knot_curve(
        "#1=IFCCARTESIANPOINT((1.,10.,0.));
#2=IFCCARTESIANPOINT((2.,10.,0.));
#3=IFCCARTESIANPOINT((3.,10.,0.));
#4=IFCCARTESIANPOINT((4.,10.,0.));
#5=IFCCARTESIANPOINT((5.,10.,0.));
#6=IFCCARTESIANPOINT((6.,10.,0.));
#10=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2,#3,#4,#5,#6),.UNSPECIFIED.,.F.,.F.,
(2,1,1,1,1,2),(0.,0.3,0.30000000011,0.30000000019,0.30000000027,1.));",
    );
    assert!(points.len() >= 2 && points.iter().all(|p| (p.y - 10.0).abs() < 1e-9), "{points:?}");
}

#[test]
fn a_dip_on_the_grid_chord_survives_between_raised_knots() {
    // The grid sees y=0 at 0.5 and 0.5625. The short quadratic Bezier
    // between the two raised knots has y=(1 - 2 + 1)/4 at its midpoint.
    let points = sample_knot_curve(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCCARTESIANPOINT((0.25,0.,0.));
#3=IFCCARTESIANPOINT((0.5,0.,0.));
#4=IFCCARTESIANPOINT((0.5005,0.5,0.));
#5=IFCCARTESIANPOINT((0.501,1.,0.));
#6=IFCCARTESIANPOINT((0.5015,-1.,0.));
#7=IFCCARTESIANPOINT((0.502,1.,0.));
#8=IFCCARTESIANPOINT((0.53225,0.5,0.));
#9=IFCCARTESIANPOINT((0.5625,0.,0.));
#11=IFCCARTESIANPOINT((0.78125,0.,0.));
#12=IFCCARTESIANPOINT((1.,0.,0.));
#10=IFCBSPLINECURVEWITHKNOTS(2,(#1,#2,#3,#4,#5,#6,#7,#8,#9,#11,#12),.UNSPECIFIED.,.F.,.F.,
(3,2,2,2,2,3),(0.,0.5,0.501,0.502,0.5625,1.));",
    );
    for (x, y) in [(0.501, 1.0), (0.5015, 0.0), (0.502, 1.0)] {
        assert!(points.iter().any(|p| (p.x - x).abs() < 1e-9 && (p.y - y).abs() < 1e-9), "{points:?}");
    }
}

#[test]
fn closing_knots_survive_cancellation_in_the_grid_range() {
    // -1e16 + (1 - -1e16) rounds to zero, before either corner.
    let points = sample_knot_curve(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCCARTESIANPOINT((1.,1.,0.));
#3=IFCCARTESIANPOINT((2.,1.,0.));
#4=IFCCARTESIANPOINT((3.,0.,0.));
#10=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2,#3,#4),.UNSPECIFIED.,.F.,.F.,(2,1,1,2),(-1.E16,0.5,0.75,1.));",
    );
    for x in [1.0, 2.0] {
        assert!(points.iter().any(|p| (p.x - x).abs() < 1e-9 && (p.y - 1.0).abs() < 1e-9), "{points:?}");
    }
}

/// A clamped cubic over `points` on the knots 0, 1, 2, ..., each inner one
/// `multiplicity` times.
fn cubic(points: &[[f64; 2]], multiplicity: usize) -> BSplineCurve {
    let spans = (points.len() - 4) / multiplicity + 1;
    let records: String =
        points.iter().enumerate().map(|(i, [x, y])| format!("#{}=IFCCARTESIANPOINT(({x:?},{y:?},0.));\n", i + 100)).collect();
    let refs: Vec<_> = (0..points.len()).map(|i| format!("#{}", i + 100)).collect();
    let knots: Vec<_> = (0..=spans).map(|i| format!("{i}.")).collect();
    let content = format!(
        "{records}#10=IFCBSPLINECURVEWITHKNOTS(3,({}),.UNSPECIFIED.,.F.,.F.,(4,{}4),({}),.UNSPECIFIED.);\n",
        refs.join(","),
        format!("{multiplicity},").repeat(spans - 1),
        knots.join(",")
    );
    let mut decoder = EntityDecoder::new(&content);
    let curve = decoder.decode_by_id(10).unwrap();
    parse_bspline_curve(&curve, &mut decoder).unwrap().unwrap()
}

/// The sampled edge over `trim`, both ends included.
fn sample_trimmed(curve: &BSplineCurve, trim: (f64, f64), forward: bool) -> Vec<Point3<f64>> {
    let ends = if forward { trim } else { (trim.1, trim.0) };
    let quality = TessellationQuality::Medium;
    let tolerance = quality.chord_tolerance(1.0);
    let mut points = sample_between(curve, &curve.at(ends.0), forward, Some(trim), quality, &ChordFit::edge(quality, tolerance), &mut Vec::new());
    points.push(curve.at(ends.1));
    points
}

/// 43 control points alternating between y = 1 and -1, over 40 knot spans.
fn alternating() -> BSplineCurve {
    let points: Vec<_> = (0..43).map(|i| [f64::from(i), if i % 2 == 0 { 1.0 } else { -1.0 }]).collect();
    cubic(&points, 1)
}

/// Its knot spans, each over two finest steps long, keep the uniform samples:
/// broken at its knots, the budget left some of them two segments, 0.21 off.
#[test]
fn a_smooth_curve_of_many_spans_keeps_its_uniform_samples() {
    let curve = alternating();
    let worst = worst_chord_deviation(&sample_trimmed(&curve, curve.domain(), true), &curve);
    assert!(worst < 0.09, "{worst} off the curve");
}

/// A trim that ends inside a knot span leaves a short piece of it, but not a
/// short span: the grid stays, and the edge as fine as without the trim.
#[test]
fn a_knot_span_cut_by_a_trim_is_not_a_short_one() {
    // Smooth, a full period of a wave per knot span, 22 of them.
    let mut wave = vec![[0.0, 0.0]];
    wave.extend((0..22).map(f64::from).flat_map(|x| [[x + 1.0 / 3.0, 1.0], [x + 2.0 / 3.0, -1.0], [x + 1.0, 0.0]]));
    for (curve, trim, within) in [(alternating(), (0.8, 39.2), 0.045), (cubic(&wave, 3), (0.9, 21.7), 0.04)] {
        let forward = sample_trimmed(&curve, trim, true);
        let mut reversed = sample_trimmed(&curve, trim, false);
        reversed.reverse();
        assert_eq!(forward, reversed, "both directions share their points");
        let worst = worst_chord_deviation_over(&forward, &curve, trim);
        assert!(worst < within, "{worst} off the curve, {} points", forward.len());
    }
}

/// A rational quarter circle of radius 3 about the origin, from (3, 0) to
/// (0, 3), over the knot range [0, `range`].
fn quarter_arc(range: f64) -> String {
    format!(
        "#1=IFCCARTESIANPOINT((3.,0.,0.));\n#2=IFCCARTESIANPOINT((3.,3.,0.));\n#3=IFCCARTESIANPOINT((0.,3.,0.));\n\
#10=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#1,#2,#3),.CIRCULAR_ARC.,.F.,.F.,(3,3),(0.,{range:.17E}),\
.UNSPECIFIED.,(1.,{:.17E},1.));\n",
        std::f64::consts::FRAC_1_SQRT_2
    )
}

/// #14262: every basis was 0 inside a knot span under 1e-10, so a curve whose
/// whole range is that short collapsed to the origin.
#[test]
fn a_knot_range_under_the_old_denominator_floor_samples_the_arc_14262() {
    let plain = sample_knot_curve(&quarter_arc(1.0));
    for range in [1e-9, 1e-11, 2f64.powi(-40), 1e-200] {
        let points = sample_knot_curve(&quarter_arc(range));
        assert_eq!(points.len(), plain.len(), "range {range:e}: {points:?}");
        for (p, q) in points.iter().zip(&plain) {
            assert!((p - q).norm() < 1e-11, "range {range:e}: {p:?} is not {q:?}");
        }
    }
}

/// #14262: knots a fixed 1e-10 apart counted as one, so a polygon on a
/// shorter range had no corner knots to sample.
#[test]
fn a_tiny_knot_range_keeps_its_corners_14262() {
    let polygon = |s: f64| {
        sample_knot_curve(&format!(
            "#1=IFCCARTESIANPOINT((1.,2.,0.));\n#2=IFCCARTESIANPOINT((1.2,1.8,0.));\n\
#3=IFCCARTESIANPOINT((1.1,1.1,0.));\n#4=IFCCARTESIANPOINT((1.8,1.2,0.));\n#5=IFCCARTESIANPOINT((2.,1.,0.));\n\
#10=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2,#3,#4,#5),.UNSPECIFIED.,.F.,.F.,(2,1,1,1,2),(0.,{:.17E},{:.17E},{:.17E},{s:.17E}));\n",
            0.2 * s, 0.21 * s, 0.22 * s
        ))
    };
    for range in [1.0, 1e-9, 1e-12] {
        let points = polygon(range);
        for (x, y) in [(1.0, 2.0), (1.2, 1.8), (1.1, 1.1), (1.8, 1.2), (2.0, 1.0)] {
            let corner = Point3::new(x, y, 0.0);
            assert!(points.iter().any(|p| (p - corner).norm() < 1e-9), "range {range:e} lost {corner:?}: {points:?}");
        }
    }
}

/// #14262: a trim to half of a tiny knot range is still half the curve; the
/// fixed minimum span read it as empty and sampled the whole curve.
#[test]
fn a_trim_on_a_tiny_knot_range_is_kept_14262() {
    let range = 1e-12;
    let content = quarter_arc(range);
    let mut decoder = EntityDecoder::new(&content);
    let curve = decoder.decode_by_id(10).unwrap();
    let start = Point3::new(3.0, 0.0, 0.0);
    let trim = Some((0.0, range / 2.0));
    let points = sample_bspline_edge_curve_range(&curve, &start, true, trim, &mut decoder, TessellationQuality::Medium).unwrap();
    assert!(points.len() > 2, "{points:?}");
    // The arc's middle parameter is its 45 degree point.
    assert!(points.iter().all(|p| p.y <= p.x + 1e-9), "a sample left the trim: {points:?}");
}
