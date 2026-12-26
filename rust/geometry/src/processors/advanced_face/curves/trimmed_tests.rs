// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where a point trim lies on its B-spline (#14574).

use super::super::super::bspline_budget::take_curve_capped;
use super::*;

fn curve(degree: usize, points: &[[f64; 2]], knots: Vec<f64>) -> BSplineCurve {
    let control_points = points.iter().map(|p| Point3::new(p[0], p[1], 0.0)).collect();
    BSplineCurve { degree, control_points, weights: None, knots }
}

/// C(t) = (1000 (t - 0.05) (t - 0.48) (t - 0.9), 10 (t - 0.05)): one span that
/// comes near the origin three times and passes through it at 0.05 only. The
/// nearest of its eight grid points is the one at 0.5.
fn three_dips() -> BSplineCurve {
    let points = [[-21.6, -0.5], [145.4, 17.0 / 6.0], [-164.0 - 4.0 / 15.0, 37.0 / 6.0], [49.4, 9.5]];
    curve(3, &points, vec![0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0])
}

#[test]
fn a_point_on_the_curve_beats_a_nearer_grid_point() {
    let parsed = three_dips();
    for t in [0.05, 0.3, 0.48, 0.9] {
        let found = nearest_parameter(&parsed, &parsed.at(t)).unwrap();
        assert!((found - t).abs() < 1e-9, "{t}: {found}");
    }
}

/// Each curve comes near these points several times. A dense scan must not find a
/// nearer place: weights, further spans and points off the curve.
#[test]
fn no_other_pass_of_the_curve_is_nearer() {
    let mut weighted = three_dips();
    weighted.weights = Some(vec![1.0, 0.3, 2.5, 1.0]);
    let winding = [[0.0, 0.0], [40.0, 1.0], [-40.0, 2.0], [40.0, 3.0], [-40.0, 4.0], [40.0, 5.0], [0.0, 6.0]];
    let spans = curve(3, &winding, vec![0.0, 0.0, 0.0, 0.0, 0.1, 2.0, 2.5, 4.0, 4.0, 4.0, 4.0]);
    for parsed in [three_dips(), weighted, spans] {
        let (lo, hi) = parsed.domain();
        let scan: Vec<_> = (0..=2000).map(|i| parsed.at(lo + (hi - lo) * f64::from(i) / 2000.0)).collect();
        for (x, y) in (-5..=5).flat_map(|x| (-1..=10).map(move |y| (f64::from(x) * 6.0, f64::from(y)))) {
            let p = Point3::new(x, y, 0.0);
            let found = (parsed.at(nearest_parameter(&parsed, &p).unwrap()) - p).norm();
            let nearest = scan.iter().map(|q| (q - p).norm()).fold(f64::INFINITY, f64::min);
            assert!(found <= nearest + 1e-6, "{p:?}: {found} but {nearest}");
        }
    }
}

#[test]
fn a_trim_from_a_point_keeps_the_whole_way_to_its_end() {
    let source = "#1=IFCCARTESIANPOINT((-21.6,-0.5,0.));#2=IFCCARTESIANPOINT((145.4,2.8333333333333335,0.));\
                  #3=IFCCARTESIANPOINT((-164.26666666666668,6.166666666666667,0.));#4=IFCCARTESIANPOINT((49.4,9.5,0.));\
                  #5=IFCCARTESIANPOINT((0.,0.,0.));\
                  #11=IFCBSPLINECURVEWITHKNOTS(3,(#1,#2,#3,#4),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);\
                  #40=IFCTRIMMEDCURVE(#11,(#5),(#4),.T.,.CARTESIAN.);";
    let mut decoder = EntityDecoder::new(source);
    let basis = decoder.decode_by_id(11).unwrap();
    let ends = (TrimBound::Point([0.0; 3]), TrimBound::Point([49.4, 9.5, 0.0]));
    let points = sample_bspline_trimmed(&basis, ends, true, &mut decoder, TessellationQuality::Medium)
        .unwrap_or_else(|_| panic!("the basis reads"));
    assert_eq!(points[0], Point3::origin());
    assert!(points.iter().any(|p| p.x > 10.0 && p.y > 0.0 && p.y < 3.0), "{points:?}");
}

/// The bottom lies in the last grid interval of the first span, and the second
/// span turns straight back towards the point.
#[test]
fn a_corner_does_not_hide_the_place_just_before_it() {
    let parsed = curve(1, &[[0.0, 0.0], [10.0, 0.0], [0.0, 1.0]], vec![0.0, 0.0, 1.0, 2.0, 2.0]);
    let found = nearest_parameter(&parsed, &Point3::new(9.5, 0.0, 0.0)).unwrap();
    assert!((found - 0.95).abs() < 1e-12, "{found}");
    // A knot is returned exactly.
    assert_eq!(nearest_parameter(&parsed, &Point3::new(10.0, 0.0, 0.0)).unwrap(), 1.0);
}

/// Every control box holds both points, so no span can be left out unseen. The
/// curve comes to the origin near its start, which settles that search however
/// long it is. The short curve never reaches the other point, keeping about the
/// same distance over most of its length; the long one ends there.
#[test]
fn only_an_unfinished_search_reports_a_cap() {
    for (count, x, unfinished) in [(65_usize, 0.0, false), (65, 1.0, false), (8192, 0.0, false), (8192, 1.0, true)] {
        let points: Vec<_> = (0..count).map(|i| [if i % 2 == 0 { -1.0 } else { 1.0 }, 0.0]).collect();
        let spans = count - 64;
        let mut knots = vec![0.0; 64];
        knots.extend((0..=spans).map(|k| k as f64));
        knots.extend([spans as f64; 64]);
        let parsed = curve(64, &points, knots);
        take_curve_capped();
        let result = nearest_parameter(&parsed, &Point3::new(x, 0.0, 0.0));
        assert_eq!(result.is_err(), unfinished);
        assert_eq!(take_curve_capped(), unfinished, "{count} control points, x = {x}");
    }
}

/// The same through a whole trim, as a file gives it.
#[test]
fn an_unfinished_trim_reports_a_cap() {
    for (count, unfinished) in [(65, false), (8192, true)] {
        let refs: Vec<_> = (0..count).map(|i| if i % 2 == 0 { "#1" } else { "#2" }).collect();
        let spans = count - 64;
        let mults: Vec<_> = (0..=spans).map(|k| if k == 0 || k == spans { "65" } else { "1" }).collect();
        let knots: Vec<_> = (0..=spans).map(|k| format!("{k}.")).collect();
        let source = format!(
            "#1=IFCCARTESIANPOINT((-1.,0.,0.));#2=IFCCARTESIANPOINT((1.,0.,0.));\
             #11=IFCBSPLINECURVEWITHKNOTS(64,({}),.UNSPECIFIED.,.F.,.F.,({}),({}),.UNSPECIFIED.);",
            refs.join(","), mults.join(","), knots.join(",")
        );
        let mut decoder = EntityDecoder::new(&source);
        let basis = decoder.decode_by_id(11).unwrap();
        let ends = (TrimBound::Point([0.0; 3]), TrimBound::Point([1.0, 0.0, 0.0]));
        take_curve_capped();
        let result = sample_bspline_trimmed(&basis, ends, true, &mut decoder, TessellationQuality::Medium);
        assert_eq!(result.is_err(), unfinished);
        if let Ok(points) = result { assert!(points.len() >= 2); }
        assert_eq!(take_curve_capped(), unfinished, "{count} control points");
    }
}

/// One knot more than the points need: the last span has too few points.
#[test]
fn spare_knots_are_searched_without_a_missing_point() {
    let parsed = curve(2, &[[0.0, 0.0], [1.0, 0.0], [2.0, 0.0]], vec![0.0, 0.0, 0.0, 1.0, 2.0, 2.0, 2.0]);
    let p = Point3::new(2.0, 0.0, 0.0);
    let found = (parsed.at(nearest_parameter(&parsed, &p).unwrap()) - p).norm();
    let nearest = (0..=2000).map(|i| (parsed.at(f64::from(i) / 1000.0) - p).norm()).fold(f64::INFINITY, f64::min);
    assert!(found <= nearest + 1e-6, "{found} but {nearest}");
}

/// The curve starts sideways to the point, or all but, and then passes it: the
/// slope at the start says nothing about how near it comes.
#[test]
fn a_level_start_does_not_hide_the_place_after_it() {
    for lift in [0.0, 2.0_f64.powi(-32), -2.0_f64.powi(-32)] {
        let points = [[0.0, 0.0], [0.5, lift], [-255.0, 256.0]];
        let parsed = curve(2, &points, vec![0.0, 0.0, 0.0, 1.0, 1.0, 1.0]);
        let found = nearest_parameter(&parsed, &parsed.at(1.0 / 256.0)).unwrap();
        assert!((found - 1.0 / 256.0).abs() < 1e-9, "{lift}: {found}");
    }
}

#[test]
fn weights_of_any_size_find_the_same_place() {
    for (weight, end) in [1e-300, 1.0, 1e308].into_iter().flat_map(|w| [(w, 2.0), (w, 0.25)]) {
        let mut parsed = curve(1, &[[0.0, 0.0], [1.0, 0.0]], vec![0.0, 0.0, end, end]);
        parsed.weights = Some(vec![weight; 2]);
        let found = nearest_parameter(&parsed, &Point3::new(0.1, 0.0, 0.0)).unwrap();
        assert!((found - 0.1 * end).abs() < 1e-9, "{weight} to {end}: {found}");
    }
}

/// Parameters so large that only a few fit between two knots.
#[test]
fn the_last_parameter_before_a_knot_counts() {
    let start = 2.0_f64.powi(50);
    let parsed = curve(1, &[[0.0, 0.0], [8.0, 0.0]], vec![start, start, start + 2.0, start + 2.0]);
    assert_eq!(nearest_parameter(&parsed, &Point3::new(7.0, 0.0, 0.0)).unwrap(), start + 1.75);
}

/// The evaluator the samples come from agrees on the place: at the knot in the
/// middle only the two light points are left.
#[test]
fn a_point_between_light_control_points_is_found_beside_heavy_ones() {
    let points = [[2.0, 0.125], [0.0, 0.0], [3.0, 0.0], [4.0, 1.0]];
    let mut parsed = curve(2, &points, vec![0.0, 0.0, 0.0, 1.0, 2.0, 2.0, 2.0]);
    parsed.weights = Some(vec![1e160, 1.0, 2.0, 1e160]);
    let p = Point3::new(2.0, 0.0, 0.0);
    assert!((parsed.at(1.0) - p).norm() < 1e-12);
    assert_eq!(nearest_parameter(&parsed, &p).unwrap(), 1.0);
}

#[test]
fn points_too_far_apart_to_subtract_are_searched() {
    let parsed = curve(1, &[[-1e308, 0.0], [1e308, 0.0]], vec![0.0, 0.0, 1.0, 1.0]);
    for (x, t) in [(1e308, 1.0), (-1e308, 0.0), (0.0, 0.5)] {
        assert_eq!(nearest_parameter(&parsed, &Point3::new(x, 0.0, 0.0)).unwrap(), t);
    }
}

/// At the knot in the middle the two points beside the origin count equally. Only
/// the search is checked: `at` leaves out shares below `BASIS_EPS`.
#[test]
fn a_small_share_of_a_heavy_point_is_not_rounded() {
    let (knot, far) = (2.0_f64.powi(52), 2.0_f64.powi(32) + 511.0);
    let points = [[0.0, 0.001], [-1e5, 0.0], [1e5, 0.0], [0.0, 1e5]];
    let mut parsed = curve(2, &points, vec![knot - far, knot - far, knot - far, knot, knot + 1.0, knot + 1.0, knot + 1.0]);
    parsed.weights = Some(vec![1.0, far, 1.0, 1.0]);
    assert_eq!(nearest_parameter(&parsed, &Point3::origin()).unwrap(), knot);
}

#[test]
fn unsafe_scaling_and_unrepresentable_trims_are_refused() {
    let q = f64::from_bits(1);
    let parsed = curve(1, &[[0.0, 0.0], [4.0 * q, 0.0], [1e308, 0.0]], vec![0.0, 0.0, 1.0, 2.0, 2.0]);
    assert!(nearest_parameter(&parsed, &Point3::new(q, 0.0, 0.0)).is_err());

    let source = "#1=IFCCARTESIANPOINT((0.,0.25,0.));#2=IFCCARTESIANPOINT((1.,0.,0.));\
                  #3=IFCCARTESIANPOINT((-1.,0.,0.));#4=IFCCARTESIANPOINT((0.,0.,0.));\
                  #11=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2,#3,#4),.UNSPECIFIED.,.F.,.F.,(2,1,1,2),\
                  (4503599627370496.,4503599627370497.,4503599627370498.,4503599627370499.),.UNSPECIFIED.);";
    let mut decoder = EntityDecoder::new(source);
    let basis = decoder.decode_by_id(11).unwrap();
    let ends = (TrimBound::Point([0.0; 3]), TrimBound::Point([1.0, 0.0, 0.0]));
    assert!(sample_bspline_trimmed(&basis, ends, true, &mut decoder, TessellationQuality::Medium).is_err());
}
