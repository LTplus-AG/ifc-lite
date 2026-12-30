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
    let segment = |p: &Point3<f64>, a: &Point3<f64>, b: &Point3<f64>| {
        let ab = b - a;
        let s = ((p - a).dot(&ab) / ab.norm_squared()).clamp(0.0, 1.0);
        (p - (a + ab * s)).norm()
    };
    let (t0, t1) = parsed.domain();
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
/// it) stops at the deterministic cap, scaled by quality.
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
        assert_eq!(pts.len(), cap, "{quality:?}: start + {} interior samples, cap {cap}", pts.len() - 1);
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

fn weighted_arc([a, b, c]: [f64; 3]) -> String {
    format!(
        "#1=IFCCARTESIANPOINT((3.,0.,0.));\n#2=IFCCARTESIANPOINT((3.,3.,0.));\n#3=IFCCARTESIANPOINT((0.,3.,0.));\n\
#10=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#1,#2,#3),.CIRCULAR_ARC.,.F.,.F.,(3,3),(0.,1.),\
.UNSPECIFIED.,({a:.17E},{b:.17E},{c:.17E}));\n"
    )
}

fn sample_arc_polyline(content: &str) -> Vec<Point3<f64>> {
    let mut decoder = EntityDecoder::new(content);
    let curve = decoder.decode_by_id(10).unwrap();
    sample_bspline_curve_polyline(&curve, &mut decoder, TessellationQuality::Medium).unwrap()
}

/// #14225: a NURBS curve is unchanged when every weight is scaled by one
/// factor. Weights near f64::MAX overflowed the weighted sums to NaN. A power
/// of two scales exactly, so those samples keep their bits.
#[test]
fn scaled_weights_draw_the_same_arc_14225() {
    let h = std::f64::consts::FRAC_1_SQRT_2;
    let plain = sample_arc_polyline(&weighted_arc([1.0, h, 1.0]));
    assert!(plain.len() > 4);
    for scale in [2f64.powi(1023), 2f64.powi(-1000), 1e307, f64::MAX, 1e-307] {
        let points = sample_arc_polyline(&weighted_arc([scale, h * scale, scale]));
        assert_eq!(points.len(), plain.len(), "scale {scale:e}: {points:?}");
        for (p, q) in points.iter().zip(&plain) {
            assert!((p - q).norm() < 1e-12, "scale {scale:e}: {p:?} is not {q:?}");
        }
        if scale.to_bits().trailing_zeros() >= 52 {
            assert_eq!(points, plain, "a power-of-two scale is exact");
        }
    }
}

/// #14225: scaling per point must keep a tiny weight alive where it stands
/// alone, without overflowing where huge weights are active.
#[test]
fn a_vanishing_weight_ratio_keeps_its_end_point_14225() {
    let points = sample_arc_polyline(&weighted_arc([1e308, 1e308, 1e-308]));
    let end = points.last().expect("the curve samples");
    assert!((end - Point3::new(0.0, 3.0, 0.0)).norm() < 1e-9, "{points:?}");
    assert!(points.iter().all(|p| p.coords.norm().is_finite()), "{points:?}");
}

/// #14225: a cubic with weights `[1, 1e308, 1e308, 1]` and 1000-unit controls
/// produced NaN at every interior sample on main.
#[test]
fn cubic_with_huge_interior_weights_keeps_its_curve_14225() {
    let content = "\
#1=IFCCARTESIANPOINT((-1000.,0.,0.));\n\
#2=IFCCARTESIANPOINT((-1000.,-1000.,0.));\n\
#3=IFCCARTESIANPOINT((1000.,-1000.,0.));\n\
#4=IFCCARTESIANPOINT((1000.,0.,0.));\n\
#10=IFCRATIONALBSPLINECURVEWITHKNOTS(3,(#1,#2,#3,#4),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.,(1.,1.E308,1.E308,1.));\n";
    let points = sample_arc_polyline(content);
    assert!(points.len() > 2, "must keep interior samples: {points:?}");
    assert!(points.iter().all(|p| p.coords.iter().all(|c| c.is_finite())), "{points:?}");
    assert!(points.iter().any(|p| p.y < -500.0), "curve must bulge below y = -500: {points:?}");
}
