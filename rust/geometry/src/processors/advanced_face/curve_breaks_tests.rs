// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A B-spline edge's samples follow the curve whatever its knot vector's
//! scale and spacing: neither a tiny parameter range nor a short knot span
//! may be chorded away silently. Both found in review of #14137 (the
//! #14115 B-spline profile work), whose profiles share this sampler.

use super::super::curves::{sample_bspline_curve_polyline, sample_bspline_edge_curve};
use super::{bend_test, chord_distance, nearest_log2, span_depths, turns_at};
use crate::{Point3, TessellationQuality};
use ifc_lite_core::EntityDecoder;

/// [`super::with_knot_breaks`] on a curve that turns at every repeated knot.
fn with_knot_breaks(grid: &[f64], knots: &[f64], degree: usize, cap: usize, bends: impl Fn(f64, f64, f64) -> bool) -> Vec<f64> {
    super::with_knot_breaks(grid, knots, degree, None, cap, |_, _| true, bends)
}

/// The curve bends off its chords at every knot and nowhere else.
fn at_knots(knots: &[f64]) -> impl Fn(f64, f64, f64) -> bool + '_ {
    move |t, _, _| knots.contains(&t)
}

fn sample(content: &str) -> Vec<Point3<f64>> {
    let mut decoder = EntityDecoder::new(content);
    let curve = decoder.decode_by_id(10).expect("the curve decodes");
    sample_bspline_curve_polyline(&curve, &mut decoder, TessellationQuality::Medium).expect("the curve reads")
}

#[test]
fn a_short_knot_span_is_not_stepped_over() {
    // Degree 1: the curve is its control polygon, a corner at every knot.
    // The uniform grid stepped from 0.2 to 0.3 over the knots 0.21 and 0.22,
    // cutting off the spike to (1.1, 1.1).
    let content = "#1=IFCCARTESIANPOINT((1.,2.,0.));\n#2=IFCCARTESIANPOINT((1.2,1.8,0.));\n\
#3=IFCCARTESIANPOINT((1.1,1.1,0.));\n#4=IFCCARTESIANPOINT((1.8,1.2,0.));\n#5=IFCCARTESIANPOINT((2.,1.,0.));\n\
#10=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2,#3,#4,#5),.UNSPECIFIED.,.F.,.F.,(2,1,1,1,2),(0.,0.2,0.21,0.22,1.));\n";
    let points = sample(content);
    for corner in [[1.0, 2.0], [1.2, 1.8], [1.1, 1.1], [1.8, 1.2], [2.0, 1.0]] {
        let corner = Point3::new(corner[0], corner[1], 0.0);
        assert!(
            points.iter().any(|p| (p - corner).norm() < 1e-9),
            "the polygon corner {corner:?} is missing from {points:?}"
        );
    }
}

#[test]
fn a_smooth_curve_keeps_its_grid() {
    // Uniform cubic: every knot span holds a grid parameter and no knot is a
    // corner, so the grid, and every sample on it, stays as it was.
    let grid: Vec<f64> = (0..=10).map(|i| i as f64 / 10.0).collect();
    let knots = [0.0, 0.0, 0.0, 0.0, 0.25, 0.5, 0.75, 1.0, 1.0, 1.0, 1.0];
    assert_eq!(with_knot_breaks(&grid, &knots, 3, 128, at_knots(&knots)), grid);
}

#[test]
fn corner_knots_and_skipped_spans_join_the_grid_within_the_cap() {
    let grid = [0.0, 0.5, 1.0];
    // Quadratic: 0.3 is a corner (multiplicity 2); 0.6..0.65 holds no grid
    // parameter, so both its ends break the grid. 0.3 takes the place of its
    // nearest grid parameter, 0.5; 0.6 and 0.65 then join beside the grid.
    let knots = [0.0, 0.0, 0.0, 0.3, 0.3, 0.6, 0.65, 1.0, 1.0, 1.0];
    assert_eq!(with_knot_breaks(&grid, &knots, 2, 128, at_knots(&knots)), vec![0.0, 0.3, 0.6, 0.65, 1.0]);
    // Past the per-edge cap the corner stands, with the ends of the span
    // 0.3..0.6 whose grid parameter it took; past that the grid alone.
    assert_eq!(with_knot_breaks(&grid, &knots, 2, 3, at_knots(&knots)), vec![0.0, 0.3, 0.6, 1.0]);
    assert_eq!(with_knot_breaks(&grid, &knots, 2, 2, at_knots(&knots)), grid.to_vec());
}

#[test]
fn a_knot_a_hair_from_its_neighbour_does_not_sample_the_origin() {
    // Degree 1 with knots 0.3 and 0.3 + 1e-12: the span between them is
    // below the evaluator's zero denominator, so every basis is 0 inside it
    // and a corner sample at 0.3 landed on the origin, far off the polygon.
    let content = "#1=IFCCARTESIANPOINT((1.,2.,0.));\n#2=IFCCARTESIANPOINT((1.2,1.8,0.));\n\
#3=IFCCARTESIANPOINT((1.1,1.1,0.));\n#4=IFCCARTESIANPOINT((1.8,1.2,0.));\n#5=IFCCARTESIANPOINT((2.,1.,0.));\n\
#10=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2,#3,#4,#5),.UNSPECIFIED.,.F.,.F.,(2,1,1,1,2),(0.,0.3,0.300000000001,0.6,1.));\n";
    let points = sample(content);
    assert!(points.iter().all(|p| p.x >= 1.0 - 1e-9), "a sample left the polygon: {points:?}");
}

#[test]
fn a_knot_span_robbed_of_its_only_sample_keeps_its_ends() {
    // The corner 0.24 takes the place of the grid's 0.25, the only sample in
    // the knot span 0.245..0.31, so that span's ends join the samples.
    let grid = [0.0, 0.25, 0.5, 0.75, 1.0];
    let knots = [0.0, 0.0, 0.0, 0.0, 0.24, 0.24, 0.24, 0.245, 0.31, 1.0, 1.0, 1.0, 1.0];
    assert_eq!(with_knot_breaks(&grid, &knots, 3, 128, at_knots(&knots)), vec![0.0, 0.24, 0.245, 0.31, 0.5, 0.75, 1.0]);
}

// #14732: how close two knots must be to count as one depended on the scale
// of the knots, above a range of 1.
#[test]
fn close_knots_merge_alike_at_any_scale() {
    for scale in [1e-3, 1.0, 100.0, 1e6] {
        let merged = |knots: &[f64], degree| {
            let knots: Vec<f64> = knots.iter().map(|knot| knot * scale).collect();
            super::distinct_knots(&knots, degree, None).into_iter().map(|(_, count)| count).collect::<Vec<_>>()
        };
        // A quadratic's corner, split by rounding.
        assert_eq!(merged(&[0.0, 0.0, 0.0, 0.5, 0.50000000002, 1.0, 1.0, 1.0], 2), [3, 2, 3], "scale {scale}");
        // A quadratic runs along a whole leg between three knots.
        let close = [0.0, 0.0, 0.0, 0.3, 0.30000000002, 0.30000000004, 1.0, 1.0, 1.0];
        assert_eq!(merged(&close, 2), [3, 1, 1, 1, 3], "scale {scale}");
        // A polyline runs along one between any two.
        assert_eq!(merged(&[0.0, 0.0, 0.5, 0.50000000002, 1.0, 1.0], 1), [2, 1, 1, 2], "scale {scale}");
        // Unclamped ends stand on their own.
        assert_eq!(merged(&[0.0, 1.0, 2.0, 3.0, 4.0, 5.0], 2), [1; 6], "scale {scale}");
    }
}

#[test]
fn a_peak_between_three_close_knots_is_kept_at_any_scale() {
    for (first, second, third, end) in [
        ("431.", "431.00000002", "431.00000004", "1000."),
        ("0.431", "0.43100000000002", "0.43100000000004", "1."),
        ("431000.", "431000.00002", "431000.00004", "1000000."),
    ] {
        let points = sample(&format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCCARTESIANPOINT((1.,0.,0.));\n#3=IFCCARTESIANPOINT((2.,1.,0.));\n\
#4=IFCCARTESIANPOINT((3.,0.,0.));\n#5=IFCCARTESIANPOINT((4.,0.,0.));\n\
#10=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2,#3,#4,#5),.UNSPECIFIED.,.F.,.F.,(2,1,1,1,2),(0.,{first},{second},{third},{end}));\n"
        ));
        for corner in [[1.0, 0.0], [2.0, 1.0], [3.0, 0.0]] {
            assert_near_any(&points, corner);
        }
    }
}

/// Heavy control points carry the curve along a whole leg within a sliver of
/// the knot range: how close two knots must be depends on the weights too, but
/// on their ratios alone.
#[test]
fn a_peak_between_heavy_points_is_kept_at_any_scale() {
    let curve = |knots: f64, weights: f64| {
        let points: String = (0..7).map(|i| format!("#{}=IFCCARTESIANPOINT(({i}.,{}.,0.));\n", i + 1, u8::from(i == 3))).collect();
        let [near, far, end] = [47.0, 47.000000004, 100.0].map(|knot| knot * knots);
        let [light, heavy] = [1.0, 1e16].map(|weight| weight * weights);
        sample(&format!(
            "{points}#10=IFCRATIONALBSPLINECURVEWITHKNOTS(3,(#1,#2,#3,#4,#5,#6,#7),.UNSPECIFIED.,.F.,.F.,(4,2,1,4),\
(0.,{near:E},{far:E},{end:E}),.UNSPECIFIED.,({light:E},{heavy:E},{light:E},{light:E},{heavy:E},{light:E},{light:E}));\n"
        ))
    };
    for (knots, weights) in [(1.0, 1.0), (1e-6, 1.0), (1e6, 1.0), (1.0, 1e-200), (1.0, 1e200)] {
        assert_near_any(&curve(knots, weights), [3.0, 1.0]);
    }

    // Four knots about a sliver of 4e-11 of the range, and what lies on it.
    let merged = |weights: &[f64]| super::distinct_knots(&[0.0, 0.0, 0.0, 0.5, 0.50000000002, 1.0, 1.0, 1.0], 2, Some(weights)).len();
    assert_eq!(merged(&[1.0, 1.0, 0.8, 1.0, 1.0]), 3, "ordinary weights");
    assert_eq!(merged(&[1.0, 1.0, 100.0, 1.0, 1.0]), 4, "a heavy point in play");
    assert_eq!(merged(&[1e9, 1.0, 1.0, 1.0, 1.0]), 3, "a heavy point elsewhere");
}

#[test]
fn a_leg_between_three_close_knots_of_a_quadratic_is_kept() {
    // The whole way from (2, 0) to (2, 1) lies between 0.3 and 0.30000000004.
    let points = sample(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCCARTESIANPOINT((1.,0.,0.));\n#3=IFCCARTESIANPOINT((2.,0.,0.));\n\
#4=IFCCARTESIANPOINT((2.,1.,0.));\n#5=IFCCARTESIANPOINT((3.,1.,0.));\n#6=IFCCARTESIANPOINT((4.,1.,0.));\n\
#10=IFCBSPLINECURVEWITHKNOTS(2,(#1,#2,#3,#4,#5,#6),.UNSPECIFIED.,.F.,.F.,(3,1,1,1,3),\
(0.,0.3,0.30000000002,0.30000000004,1.));\n",
    );
    for corner in [[2.0, 0.0], [2.0, 1.0]] {
        assert_near_any(&points, corner);
    }
}

#[test]
fn the_cap_counts_spans_not_repeated_knots() {
    // Adjacent skipped spans share their ends: 4 distinct breaks, 5 spans.
    let grid = [0.0, 0.5, 1.0];
    let knots = [0.0, 0.0, 0.0, 0.0, 0.1, 0.2, 0.3, 0.4, 1.0, 1.0, 1.0, 1.0];
    assert_eq!(with_knot_breaks(&grid, &knots, 3, 5, at_knots(&knots)), vec![0.0, 0.1, 0.2, 0.3, 0.4, 1.0]);
    assert_eq!(with_knot_breaks(&grid, &knots, 3, 4, at_knots(&knots)), grid.to_vec());
}

#[test]
fn span_depths_keep_near_whole_grid_spans_and_the_cap() {
    // The plain grid: every span the same depth, as before.
    assert_eq!(span_depths(&[0.0, 0.25, 0.5, 0.75, 1.0], 32, 4, false), vec![3; 4]);
    // A span 0.96 of a grid step keeps the grid's depth.
    assert_eq!(span_depths(&[0.0, 0.26, 0.5, 0.75, 1.0], 32, 4, true), vec![3; 4]);
    // Short spans still take a segment each; the long one gives up a level.
    // Shares 0.4, 0.4 and 7.2 of 8 round to 1 + 1 + 8 segments, over the cap.
    assert_eq!(span_depths(&[0.0, 0.05, 0.1, 1.0], 8, 2, true), vec![0, 0, 2]);
}

#[test]
fn a_straight_run_over_short_knot_spans_keeps_its_grid() {
    // The skipped spans of the test above, on a curve that does not bend
    // off its chords there: nothing to add.
    let grid = [0.0, 0.5, 1.0];
    let knots = [0.0, 0.0, 0.0, 0.0, 0.1, 0.2, 0.3, 0.4, 1.0, 1.0, 1.0, 1.0];
    assert_eq!(with_knot_breaks(&grid, &knots, 3, 128, |_, _, _| false), grid.to_vec());
}

#[test]
fn a_grid_of_only_its_ends_takes_breaks_beside_them() {
    // One seed (a two-point curve at `Lowest`) leaves no grid slot to take.
    let knots = [0.0, 0.5, 1.0];
    assert_eq!(with_knot_breaks(&[0.0, 1.0], &knots, 0, 32, at_knots(&knots)), vec![0.0, 0.5, 1.0]);
}

#[test]
fn a_bend_inside_a_short_knot_span_breaks_the_grid_at_its_ends() {
    // The curve leaves its chord only in the middle of the span 0.1..0.2,
    // which is sampled too: a span that short refines no further.
    let grid = [0.0, 0.5, 1.0];
    let knots = [0.0, 0.0, 0.0, 0.0, 0.1, 0.2, 1.0, 1.0, 1.0, 1.0];
    let bends = |t: f64, _, _| t == 0.5 * (0.1 + 0.2);
    assert_eq!(with_knot_breaks(&grid, &knots, 3, 128, bends), vec![0.0, 0.1, 0.5 * (0.1 + 0.2), 0.2, 0.5, 1.0]);
}

#[test]
fn consecutive_bend_tests_reuse_the_same_chord_endpoints() {
    let calls = std::cell::Cell::new(0);
    let at = |t: f64| {
        calls.set(calls.get() + 1);
        Point3::new(t, 0.0, 0.0)
    };
    let bends = bend_test(at, |_: &Point3<f64>, _: &Point3<f64>, _: &Point3<f64>| false);
    for t in [0.1, 0.2, 0.3] {
        assert!(!bends(t, 0.0, 0.5));
    }
    assert_eq!(calls.get(), 5, "0.0 and 0.5 once each, plus the three tested");
}

// #14341: a straight degree-one edge rejects every proposed corner.
// Counting only accepted bends let each knot trigger a full basis build.
#[test]
fn rejected_corner_probes_stay_within_the_edge_budget() {
    let grid = [0.0, 0.5, 1.0];
    let cap = 128;
    let mut knots = vec![0.0];
    knots.extend((0..=1023).map(|i| f64::from(i) / 1023.0));
    knots.push(1.0);
    let probes = std::cell::Cell::new(0);
    let kept = with_knot_breaks(&grid, &knots, 1, cap, |_, _, _| {
        probes.set(probes.get() + 1);
        false
    });
    assert_eq!(kept, grid);
    assert!(probes.get() <= cap, "{} probes for cap {cap}", probes.get());
}

#[test]
fn knots_outside_the_trim_or_on_the_grid_do_not_spend_corner_probes() {
    let grid = [0.25, 0.5, 0.75];
    let knots = [0.0, 0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.9, 1.0, 1.0];
    let kept = with_knot_breaks(&grid, &knots, 1, 3, |t, _, _| t == 0.6);
    assert_eq!(kept, [0.25, 0.6, 0.75]);
}

// #14341: the off-grid foot of a degree-one peak can take the grid
// slot of its apex. Both bends must survive when three spans fit.
#[test]
fn a_displaced_grid_knot_keeps_the_peak() {
    let grid = [0.25, 0.5, 0.75];
    let knots = [0.0, 0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.9, 1.0, 1.0];
    let peak = |t: f64| {
        let y = if t <= 0.5 { 2.0 * t } else { ((0.6 - t) * 10.0).max(0.0) };
        Point3::new(t, y, 0.0)
    };
    let bends = bend_test(peak, |p, a, b| super::chord_distance(p, a, b) > 1e-9);
    assert_eq!(with_knot_breaks(&grid, &knots, 1, 3, &bends), [0.25, 0.5, 0.6, 0.75]);

    // With only two spans, even a single off-grid candidate cannot
    // displace the apex. Fall back to the original grid.
    let tight = [0.0, 0.0, 0.5, 0.6, 1.0, 1.0];
    assert_eq!(with_knot_breaks(&grid, &tight, 1, 2, bends), grid);
}

// #14341: a cubic with corners at 0.49, 0.495 and 0.515. They take the place
// of the grid sample 0.5, which is on no knot, and the S after 0.495 passes
// through its chord's middle: it was read as a straight line.
#[test]
fn a_displaced_grid_sample_beside_a_corner_keeps_its_bend() {
    let content = "#100=IFCCARTESIANPOINT((0.0,0.0,0.));\n#101=IFCCARTESIANPOINT((0.163333333333,0.333333333333,0.));\n#102=IFCCARTESIANPOINT((0.326666666667,0.666666666667,0.));\n\
#103=IFCCARTESIANPOINT((0.49,1.0,0.));\n#104=IFCCARTESIANPOINT((0.491666666667,0.666666666667,0.));\n#105=IFCCARTESIANPOINT((0.493333333333,0.333333333333,0.));\n\
#106=IFCCARTESIANPOINT((0.495,0.0,0.));\n#107=IFCCARTESIANPOINT((0.501666666667,1.0,0.));\n#108=IFCCARTESIANPOINT((0.508333333333,-1.0,0.));\n\
#109=IFCCARTESIANPOINT((0.515,0.0,0.));\n#110=IFCCARTESIANPOINT((0.676666666667,0.0,0.));\n#111=IFCCARTESIANPOINT((0.838333333333,0.0,0.));\n\
#112=IFCCARTESIANPOINT((1.0,0.0,0.));\n\
#10=IFCBSPLINECURVEWITHKNOTS(3,(#100,#101,#102,#103,#104,#105,#106,#107,#108,#109,#110,#111,#112),\
.UNSPECIFIED.,.F.,.F.,(4,3,3,3,4),(0.,0.49,0.495,0.515,1.),.UNSPECIFIED.);\n";
    let points = sample(content);
    let peak = Point3::new(0.5, 0.28125, 0.0);
    assert!(points.iter().any(|p| (p - peak).norm() < 1e-9), "{peak:?} is missing from {points:?}");
}

// #14341: the corner 0.4 lies on the grid's chord from 0.25 to 0.5, but not
// on the chord that is left once 0.3 breaks it.
#[test]
fn a_corner_on_the_grid_chord_is_tested_again_beside_a_break() {
    let (grid, knots) = ([0.0, 0.25, 0.5, 1.0], [0.0, 0.0, 0.3, 0.4, 1.0, 1.0]);
    let bends = |t: f64, a: f64, _: f64| t == 0.3 || (t == 0.4 && a == 0.3);
    assert_eq!(with_knot_breaks(&grid, &knots, 1, 128, bends), [0.0, 0.3, 0.4, 0.5, 1.0]);
}

// #14341: a restored grid sample that does not fit the cap gives way; it used
// to take every corner with it, back to the grid alone.
#[test]
fn a_restored_sample_past_the_cap_leaves_the_corners() {
    let (grid, knots) = ([0.0, 0.5, 1.0], [0.0, 0.0, 0.4, 0.45, 1.0, 1.0]);
    let bends = |t: f64, _: f64, _: f64| [0.4, 0.45, 0.5].contains(&t);
    assert_eq!(with_knot_breaks(&grid, &knots, 1, 4, bends), [0.0, 0.4, 0.45, 0.5, 1.0]);
    assert_eq!(with_knot_breaks(&grid, &knots, 1, 3, bends), [0.0, 0.4, 0.45, 1.0]);

    // The edge sampler's own grid and cap, with 127 corners.
    let grid: Vec<f64> = (0..=16).map(|i| f64::from(i) / 16.0).collect();
    let corners: Vec<f64> = (1..=127).map(|i| (f64::from(i) + 0.1) / 128.0).collect();
    let knots: Vec<f64> = [0.0, 0.0].into_iter().chain(corners.iter().copied()).chain([1.0, 1.0]).collect();
    let bends = |t: f64, _: f64, _: f64| corners.contains(&t) || grid.contains(&t);
    let kept = with_knot_breaks(&grid, &knots, 1, 128, bends);
    assert_eq!(kept[1..kept.len() - 1], corners);
}

#[test]
fn the_corner_fallback_holds_the_cap_too() {
    // Two corners pushed beside the grid make 4 spans: within a cap of 4,
    // past a cap of 3, where the grid alone stands.
    let grid = [0.0, 0.5, 1.0];
    let knots = [0.0, 0.0, 0.1, 0.2, 1.0, 1.0];
    assert_eq!(with_knot_breaks(&grid, &knots, 1, 4, at_knots(&knots)), vec![0.0, 0.1, 0.2, 0.5, 1.0]);
    assert_eq!(with_knot_breaks(&grid, &knots, 1, 3, at_knots(&knots)), grid.to_vec());
}

#[test]
fn a_corner_on_its_chord_is_no_break() {
    // Degree 1: 0.999999 is a corner by multiplicity, but a hair from the end
    // the curve there lies on the chord to it, so only 0.3 breaks the grid.
    let grid = [0.0, 0.5, 1.0];
    let knots = [0.0, 0.0, 0.3, 1.0 - 1e-6, 1.0, 1.0];
    assert_eq!(with_knot_breaks(&grid, &knots, 1, 128, |t: f64, _, _| t == 0.3), vec![0.0, 0.3, 1.0]);
}

#[test]
fn nearest_log2_rounds_at_the_half_power_exactly() {
    assert_eq!([0.0, 0.5, 1.0, 1.41, 1.42, 2.0, 2.82, 2.83, 7.68, 8.0].map(nearest_log2), [0, 0, 0, 0, 1, 1, 1, 2, 3, 3]);
}

#[test]
fn an_overflowing_knot_range_keeps_its_grid() {
    // (-1e308, 1e308) overflows its own length, so its grid is NaN and inf.
    let grid = [f64::NAN, f64::INFINITY, f64::NAN];
    let knots = [-1e308, -1e308, 1e308, 1e308];
    let kept = with_knot_breaks(&grid, &knots, 1, 128, at_knots(&knots));
    assert!(kept.into_iter().map(f64::to_bits).eq(grid.map(f64::to_bits)));
}

#[test]
fn span_depths_do_not_overflow_on_a_huge_knot_range() {
    // `cap * length` overflowed to infinity past 1e306 or so, so every span
    // took depth 31 (a budget that overflows u32 on wasm32) and the trim
    // left the long and short spans alike. The shares are scale-free.
    let (cap, huge) = (128, span_depths(&[0.0, 1e307, 8e307], 128, 4, true));
    assert_eq!(huge, span_depths(&[0.0, 1.0, 8.0], cap, 4, true));
    assert_eq!(huge, vec![4, 6]);
    assert!(huge.iter().all(|&depth| depth <= cap.ilog2()), "{huge:?}");
}

#[test]
fn a_knot_span_robbed_of_its_only_sample_keeps_its_bending_middle() {
    // Quadratic corners at 0.499 and 0.501 around a peak at 0.5, the grid's
    // own sample there: 0.499 took its place, and the short span between the
    // corners refines no further, so the peak was chorded away.
    let grid = [0.0, 0.25, 0.5, 0.75, 1.0];
    let knots = [0.0, 0.0, 0.0, 0.499, 0.499, 0.501, 0.501, 1.0, 1.0, 1.0];
    let peak = 0.5 * (0.499 + 0.501);
    let bends = |t: f64, _, _| [0.499, peak, 0.501].contains(&t);
    assert_eq!(with_knot_breaks(&grid, &knots, 2, 128, bends), vec![0.0, 0.25, 0.499, peak, 0.501, 0.75, 1.0]);
}

#[test]
fn a_spike_between_corners_keeps_its_peak() {
    // The robbed-span case above on a real curve: a peak at (0.5, 1).
    let content = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCCARTESIANPOINT((0.2495,0.,0.));\n\
#3=IFCCARTESIANPOINT((0.499,0.,0.));\n#4=IFCCARTESIANPOINT((0.5,2.,0.));\n#5=IFCCARTESIANPOINT((0.501,0.,0.));\n\
#6=IFCCARTESIANPOINT((0.7505,0.,0.));\n#7=IFCCARTESIANPOINT((1.,0.,0.));\n\
#10=IFCBSPLINECURVEWITHKNOTS(2,(#1,#2,#3,#4,#5,#6,#7),.UNSPECIFIED.,.F.,.F.,(3,2,2,3),(0.,0.499,0.501,1.));\n";
    let points = sample(content);
    let peak = Point3::new(0.5, 1.0, 0.0);
    assert!(points.iter().any(|p| (p - peak).norm() < 1e-9), "the peak {peak:?} is missing from {points:?}");
}

#[test]
fn corners_a_hair_from_the_closing_knot_are_sampled_where_they_are() {
    // Degree 1, a spike to (1, 1) between knots 0.9999996 and 0.9999998.
    // The end clamp moved both onto 0.999999, so the spike vanished.
    let content = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCCARTESIANPOINT((1.,0.,0.));\n\
#3=IFCCARTESIANPOINT((1.,1.,0.));\n#4=IFCCARTESIANPOINT((2.,0.,0.));\n\
#10=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2,#3,#4),.UNSPECIFIED.,.F.,.F.,(2,1,1,2),(0.,0.9999996,0.9999998,1.));\n";
    let points = sample(content);
    for corner in [[1.0, 0.0], [1.0, 1.0]] {
        let corner = Point3::new(corner[0], corner[1], 0.0);
        assert!(
            points.iter().any(|p| (p - corner).norm() < 1e-9),
            "the polygon corner {corner:?} is missing from {points:?}"
        );
    }
}

fn assert_near_any(points: &[Point3<f64>], wanted: [f64; 2]) {
    let wanted = Point3::new(wanted[0], wanted[1], 0.0);
    assert!(points.iter().any(|p| (p - wanted).norm() < 1e-9), "{wanted:?} is missing from {points:?}");
}

#[test]
fn a_spike_between_corners_near_f64_max_keeps_its_peak() {
    // The spike above, its knots moved to 1e308..1.5e308: the sum of two
    // knots overflows, so a midpoint taken as (a + b) / 2 is infinite.
    let content = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCCARTESIANPOINT((0.2495,0.,0.));\n\
#3=IFCCARTESIANPOINT((0.499,0.,0.));\n#4=IFCCARTESIANPOINT((0.5,2.,0.));\n#5=IFCCARTESIANPOINT((0.501,0.,0.));\n\
#6=IFCCARTESIANPOINT((0.7505,0.,0.));\n#7=IFCCARTESIANPOINT((1.,0.,0.));\n\
#10=IFCBSPLINECURVEWITHKNOTS(2,(#1,#2,#3,#4,#5,#6,#7),.UNSPECIFIED.,.F.,.F.,(3,2,2,3),\
(1.E308,1.2495E308,1.2505E308,1.5E308));\n";
    assert_near_any(&sample(content), [0.5, 1.0]);
}

#[test]
fn a_line_on_huge_negative_knots_stays_on_its_line() {
    // Refinement midpoints of -1.5e308..-1e308 overflowed to -inf, which the
    // evaluator reads as the origin.
    let content = "#1=IFCCARTESIANPOINT((10.,10.,0.));\n#2=IFCCARTESIANPOINT((11.,10.,0.));\n\
#10=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2),.UNSPECIFIED.,.F.,.F.,(2,2),(-1.5E308,-1.E308));\n";
    let points = sample(content);
    assert!(points.len() >= 2, "{points:?}");
    for p in &points {
        assert!((p.y - 10.0).abs() < 1e-9 && (10.0 - 1e-9..=11.0 + 1e-9).contains(&p.x), "{p:?} is off the line: {points:?}");
    }
}

#[test]
fn a_knot_range_past_f64_max_refuses_the_curve() {
    // A closed unit square over knots -1e308..1e308, a range whose length
    // overflows f64: its grid was NaN and it collapsed to a point. Refused,
    // not collapsed.
    let content = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCCARTESIANPOINT((1.,0.,0.));\n\
#3=IFCCARTESIANPOINT((1.,1.,0.));\n#4=IFCCARTESIANPOINT((0.,1.,0.));\n\
#10=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2,#3,#4,#1),.UNSPECIFIED.,.T.,.F.,(2,1,1,1,2),\
(-1.E308,-5.E307,0.,5.E307,1.E308));\n";
    let mut decoder = EntityDecoder::new(content);
    let curve = decoder.decode_by_id(10).expect("the curve decodes");
    assert!(sample_bspline_curve_polyline(&curve, &mut decoder, TessellationQuality::Medium).is_err());
}

#[test]
fn a_non_finite_knot_refuses_the_curve() {
    // 1.E309 overflows f64: the lossless decoder reads it as infinity, a
    // knot no curve can be evaluated on.
    let content = "#1=IFCCARTESIANPOINT((10.,10.,0.));\n#2=IFCCARTESIANPOINT((11.,10.,0.));\n\
#10=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.E309));\n";
    let mut decoder = EntityDecoder::new(content);
    let curve = decoder.decode_by_id(10).expect("the curve decodes");
    assert!(sample_bspline_curve_polyline(&curve, &mut decoder, TessellationQuality::Medium).is_err());
}

/// One cubic Bezier span of a wave, one unit of x long: the x of its inner
/// control points and the y of all four. `flips` turns every other span over.
struct Wave {
    x: [f64; 2],
    y: [f64; 4],
    flips: bool,
}

/// Half a period per span, from crest to trough: smooth, with every span's
/// middle an inflection on the chord between its ends.
const HALF_PERIOD: Wave = Wave { x: [0.5, 0.5], y: [1.0, 1.0, -1.0, -1.0], flips: true };
/// A full period per span: smooth, and flat at every knot and every middle.
const FULL_PERIOD: Wave = Wave { x: [1.0 / 3.0, 2.0 / 3.0], y: [0.0, 1.0, -1.0, 0.0], flips: false };

impl Wave {
    fn control(&self, span: usize, i: usize) -> Point3<f64> {
        let sign = if self.flips && span % 2 == 1 { -1.0 } else { 1.0 };
        Point3::new(span as f64 + [0.0, self.x[0], self.x[1], 1.0][i], sign * self.y[i], 0.0)
    }

    fn at(&self, span: usize, u: f64) -> Point3<f64> {
        let v = 1.0 - u;
        let basis = [v * v * v, 3.0 * v * v * u, 3.0 * v * u * u, u * u * u];
        Point3::from((0..4).map(|i| self.control(span, i).coords * basis[i]).sum::<nalgebra::Vector3<f64>>())
    }

    fn content(&self, spans: usize) -> String {
        let mut points = vec![self.control(0, 0)];
        points.extend((0..spans).flat_map(|span| (1..4).map(move |i| self.control(span, i))));
        let records: String =
            points.iter().enumerate().map(|(i, p)| format!("#{}=IFCCARTESIANPOINT(({:?},{:?},0.));\n", i + 100, p.x, p.y)).collect();
        let refs: Vec<_> = (0..points.len()).map(|i| format!("#{}", i + 100)).collect();
        let knots: Vec<_> = (0..=spans).map(|i| format!("{i}.")).collect();
        let mults: Vec<_> = (0..=spans).map(|i| if i == 0 || i == spans { "4" } else { "3" }).collect();
        format!(
            "{records}#10=IFCBSPLINECURVEWITHKNOTS(3,({}),.UNSPECIFIED.,.F.,.F.,({}),({}),.UNSPECIFIED.);\n",
            refs.join(","),
            mults.join(","),
            knots.join(",")
        )
    }
}

#[test]
fn a_wave_keeps_its_curvature() {
    use TessellationQuality::{High, Low, Medium};
    // The largest error allowed is just above that of the plain grid, or of
    // following the wave where the plain grid's middles all met its axis (16
    // spans). A full period is 0.289 high, so 0.2 is well short of flat.
    for (name, wave, quality, cases) in [
        ("half", HALF_PERIOD, Medium, &[(3, 0.01), (9, 0.031), (12, 0.017), (16, 0.021), (17, 0.045), (20, 0.058), (22, 0.055), (24, 0.05)][..]),
        ("half", HALF_PERIOD, High, &[(17, 0.021), (20, 0.01), (24, 0.017), (33, 0.027), (44, 0.043)][..]),
        ("full", FULL_PERIOD, Low, &[(11, 0.041)][..]),
        ("full", FULL_PERIOD, Medium, &[(8, 0.006), (16, 0.022), (21, 0.038), (22, 0.041), (23, 0.045), (42, 0.15), (44, 0.16)][..]),
        ("full", FULL_PERIOD, High, &[(39, 0.055), (45, 0.043), (50, 0.053)][..]),
    ] {
        for &(spans, within) in cases {
            let content = wave.content(spans);
            let mut decoder = EntityDecoder::new(&content);
            let curve = decoder.decode_by_id(10).expect("the curve decodes");
            let (first, last) = (wave.at(0, 0.0), wave.at(spans - 1, 1.0));
            let mut edge = |start: Point3<f64>, end: Point3<f64>, forward: bool| {
                let mut points = sample_bspline_edge_curve(&curve, &start, forward, &mut decoder, quality).expect("the curve reads");
                points.push(end);
                points
            };
            let forward = edge(first, last, true);
            let mut reversed = edge(last, first, false);
            reversed.reverse();
            assert_eq!(forward, reversed, "{name} {quality:?}, {spans} spans: both directions share their points");
            let worst = (0..spans)
                .flat_map(|span| (0..=32).map(move |j| (span, f64::from(j) / 32.0)))
                .map(|(span, u)| {
                    let p = wave.at(span, u);
                    forward.windows(2).map(|w| chord_distance(&p, &w[0], &w[1])).fold(f64::INFINITY, f64::min)
                })
                .fold(0.0, f64::max);
            assert!(worst < within, "{name} {quality:?}, {spans} spans, {} points: {worst} off the wave", forward.len());
        }
    }
}

#[test]
fn a_grid_sample_in_a_sliver_of_a_knot_span_does_not_land_on_the_origin() {
    // Degree 1 on y = 10. The uniform grid puts a sample on the knot 5e-10,
    // whose span to 5.5e-10 is below the evaluator's zero denominator.
    let content = "#1=IFCCARTESIANPOINT((0.,10.,0.));\n#2=IFCCARTESIANPOINT((1.,10.,0.));\n\
#3=IFCCARTESIANPOINT((2.,10.,0.));\n#4=IFCCARTESIANPOINT((3.,10.,0.));\n\
#10=IFCBSPLINECURVEWITHKNOTS(1,(#1,#2,#3,#4),.UNSPECIFIED.,.F.,.F.,(2,1,1,2),(0.,5.E-10,5.5E-10,1.E-9),.UNSPECIFIED.);\n";
    let points = sample(content);
    assert!(points.len() > 2 && points.iter().all(|p| (p.y - 10.0).abs() < 1e-9), "a sample left the line: {points:?}");
}

#[test]
fn a_corner_takes_the_nearest_slot_of_an_uneven_grid() {
    // A grid that lost the samples below 0.5 still gives the corner 0.52 its
    // nearest slot, not the one an even spacing would put there.
    let grid = [0.0, 0.5, 0.625, 0.75, 0.875, 1.0];
    let knots = [0.0, 0.0, 0.52, 1.0, 1.0];
    assert_eq!(with_knot_breaks(&grid, &knots, 1, 128, at_knots(&knots)), vec![0.0, 0.52, 0.625, 0.75, 0.875, 1.0]);
}

#[test]
fn only_a_turning_control_polygon_makes_a_corner() {
    let turns = |after: [f64; 2]| {
        turns_at(&[Point3::new(0.0, 0.0, 0.0), Point3::new(2.0, 0.0, 0.0), Point3::new(after[0], after[1], 0.0)], 1)
    };
    assert!(!turns([5.0, 0.0]) && !turns([3.0, 0.001]), "a smooth joint, exact or rounded");
    assert!(turns([3.0, 0.1]) && turns([2.0, 1.0]) && turns([1.0, 0.0]), "a turn, a right angle, a cusp");
    assert!(turns([2.0, 0.0]), "a leg of no length");

    // Only the corner is told apart, by its last knot index and multiplicity.
    let (grid, knots) = ([0.0, 0.5, 1.0], [0.0, 0.0, 0.0, 0.2, 0.2, 0.45, 0.45, 1.0, 1.0, 1.0]);
    let kept = super::with_knot_breaks(&grid, &knots, 2, None, 128, |last, count| (last, count) == (6, 2), at_knots(&knots));
    assert_eq!(kept, [0.0, 0.45, 1.0]);
}
