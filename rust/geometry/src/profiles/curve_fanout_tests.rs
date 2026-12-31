// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for #2866 (unbounded file-driven recursion), specifically
//! the fan-out half: #2876 established by measurement that `MAX_CURVE_DEPTH`
//! bounds one path's LENGTH and nothing about the NUMBER of paths.

use super::*;
use ifc_lite_core::{EntityDecoder, IfcSchema};

/// A composite curve whose every segment's `ParentCurve` is that same curve,
/// so each level multiplies the work by the segment count.
fn fan_out_ifc(k: u32) -> String {
    let segs: Vec<String> = (0..k).map(|i| format!("#{}", 100 + i)).collect();
    let mut d = format!("#10=IFCCOMPOSITECURVE(({}),.F.);\n", segs.join(","));
    for i in 0..k {
        d.push_str(&format!(
            "#{}=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#10);\n",
            100 + i
        ));
    }
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
FILE_NAME('t.ifc','2024-01-01T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{d}ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// A self-referential composite curve terminates on the depth cap, and the
/// error propagates with `?` so its siblings never run.
///
/// This is worth pinning, but NOT as evidence that the cap is sufficient — it
/// only collapses the search on input where a branch actually errors. See
/// `a_wide_acyclic_dag_is_bounded_by_the_node_budget` for the input where
/// nothing errors and the cap does nothing at all.
///
/// The assertion is on the ERROR, not on elapsed time: a timing assertion
/// placed after the call cannot fire when the call never returns.
#[test]
fn a_self_referential_curve_stops_on_the_depth_cap() {
    for k in 1..=3u32 {
        let ifc = fan_out_ifc(k);
        let mut decoder = EntityDecoder::new(&ifc);
        let curve = decoder.decode_by_id(10).expect("decode #10");
        let processor = ProfileProcessor::new(IfcSchema::new());
        let err = processor
            .get_curve_points(&curve, &mut decoder, TessellationQuality::Medium)
            .expect_err("a self-referential composite curve must report the depth limit");
        assert!(
            err.to_string().contains("Curve nesting depth"),
            "k={k}: the cap must be the thing that stops it, got: {err}"
        );
    }
}

/// An ACYCLIC composite-curve DAG where every branch RESOLVES: two segments
/// per level, both pointing at the next level, terminating in a real polyline.
/// Nothing is cyclic and nothing fails, so neither a cycle guard nor the `?`
/// propagation above can see it — and the work doubles per level.
fn dag_ifc(levels: u32) -> String {
    let mut d = String::new();
    for i in 0..levels {
        let cc = 10 + i;
        let next = if i + 1 == levels { 9000 } else { 10 + i + 1 };
        let (s1, s2) = (1000 + i * 2, 1001 + i * 2);
        d.push_str(&format!("#{cc}=IFCCOMPOSITECURVE((#{s1},#{s2}),.F.);\n"));
        d.push_str(&format!("#{s1}=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#{next});\n"));
        d.push_str(&format!("#{s2}=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#{next});\n"));
    }
    d.push_str("#9000=IFCPOLYLINE((#9001,#9002));\n");
    d.push_str("#9001=IFCCARTESIANPOINT((0.,0.,0.));\n");
    d.push_str("#9002=IFCCARTESIANPOINT((1.,0.,0.));\n");
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
FILE_NAME('t.ifc','2024-01-01T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{d}ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn sample_dag(levels: u32) -> Result<Vec<Point3<f64>>> {
    let ifc = dag_ifc(levels);
    let mut decoder = EntityDecoder::new(&ifc);
    let curve = decoder.decode_by_id(10).expect("decode #10");
    ProfileProcessor::new(IfcSchema::new()).get_curve_points(
        &curve,
        &mut decoder,
        TessellationQuality::Medium,
    )
}

/// The positive control, and the reason the budget is 100k rather than small:
/// a modest DAG must still resolve completely. 8 levels is 2^8 + 1 points.
#[test]
fn a_modest_acyclic_dag_still_resolves_completely() {
    assert_eq!(sample_dag(8).expect("8 levels must resolve").len(), 257);
}

/// #2866/#2876. The bound. Under a depth cap alone this is `2^30` curve visits and a
/// `Vec<Point3>` to match — measured before the budget at 2^levels points
/// exactly (levels=20: 1,048,577 points, 473ms; every +4 levels 16x). The cap
/// of 50 does not see it: depth 30 is inside the cap, nothing is cyclic, and
/// nothing errors, so no `?` fires.
///
/// Asserted on the ERROR rather than on elapsed time. A timing assertion after
/// the call cannot fire when the call does not return, and exhausting memory
/// is the regression.
#[test]
fn a_wide_acyclic_dag_is_bounded_by_the_node_budget() {
    let err = sample_dag(30).expect_err("a 2^30 traversal must be refused, not attempted");
    assert!(
        err.to_string().contains("Curve traversal exceeded"),
        "the CURVE-VISIT budget must be what stops it -- `contains(\"exceeded\")` \
         alone would also pass on any other limit's message (CodeRabbit, #2876 \
         review). Got: {err}"
    );
}

#[test]
fn shared_curve_traverses_each_occurrence_with_its_own_sense_13373() {
    let content = "\
        #1=IFCCARTESIANPOINT((1.,2.));\
        #2=IFCCARTESIANPOINT((5.,2.));\
        #3=IFCPOLYLINE((#1,#2));\
        #4=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#3);\
        #5=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.F.,#3);\
        #6=IFCCOMPOSITECURVE((#4,#5),.F.);\
        #7=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#6);\
        #8=IFCCOMPOSITECURVE((#7,#7),.F.);";
    let mut decoder = EntityDecoder::new(content);
    let curve = decoder.decode_by_id(8).unwrap();
    let processor = ProfileProcessor::new(IfcSchema::new());
    let planar = processor.process_curve(&curve, &mut decoder).unwrap();
    let spatial = processor
        .get_curve_points(&curve, &mut decoder, TessellationQuality::Medium)
        .unwrap();
    let xs = [1., 5., 1., 5., 1.];
    assert_eq!(planar, xs.map(|x| Point2::new(x, 2.)));
    assert_eq!(spatial, xs.map(|x| Point3::new(x, 2., 0.)));
}

/// A B-spline segment charges its sampling work to the traversal budget, and
/// a profile that runs out is refused on record (#14115).
#[test]
fn bspline_sampling_spends_the_traversal_budget_14115() {
    let content = "\
        #1=IFCCARTESIANPOINT((1.,2.));\
        #2=IFCCARTESIANPOINT((1.,1.));\
        #3=IFCCARTESIANPOINT((2.,1.));\
        #4=IFCBSPLINECURVEWITHKNOTS(2,(#1,#2,#3),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.);\
        #5=IFCPOLYLINE((#1,#2,#3));";
    let mut decoder = EntityDecoder::new(content);
    let processor = ProfileProcessor::new(IfcSchema::new());
    let mut spent = |id: u32, budget: u32| {
        let curve = decoder.decode_by_id(id).unwrap();
        processor.curve_budget.set(budget);
        processor.process_curve(&curve, &mut decoder).map(|_| budget - processor.curve_budget.get())
    };
    let _ = crate::processors::take_curve_capped();
    assert_eq!(spent(5, 1).unwrap(), 1, "a polyline is one visit");
    let cost = spent(4, 100).unwrap();
    assert!(cost > 1, "the sampling must be charged on top of the visit, spent {cost}");
    assert_eq!(spent(4, cost).unwrap(), cost, "the exact budget is enough");
    assert!(!crate::processors::take_curve_capped());
    let err = spent(4, cost - 1).expect_err("one visit short");
    assert!(err.to_string().contains("Curve traversal exceeded"), "{err}");
    assert!(crate::processors::take_curve_capped(), "the refusal is reported");
}

/// Closed-loop retry charges only actual retries (bow tie never overcharges
/// after pass 5) and 3D vertical XZ closed circles resolve on pass 1 via 3D
/// area vector without spurious XY-zero retries (#14115).
#[test]
fn bspline_closed_retry_budget_and_3d_area_14115() {
    let w = std::f64::consts::FRAC_1_SQRT_2;
    let r = 0.006_f64;
    let bowtie = "        #1=IFCCARTESIANPOINT((-0.5,-0.5));#2=IFCCARTESIANPOINT((0.,0.));        #3=IFCCARTESIANPOINT((0.5,0.5));#4=IFCCARTESIANPOINT((0.,0.5));        #5=IFCCARTESIANPOINT((-0.5,0.5));#6=IFCCARTESIANPOINT((0.5,-0.5));        #7=IFCCARTESIANPOINT((0.,-0.5));        #10=IFCBSPLINECURVEWITHKNOTS(2,(#1,#2,#3,#4,#5,#2,#6,#7,#1),.UNSPECIFIED.,.T.,.F.,        (3,2,2,2,3),(0.,0.25,0.5,0.75,1.),.UNSPECIFIED.);";
    let xz_circle = format!(
        "#1=IFCCARTESIANPOINT(({r},0.,0.));#2=IFCCARTESIANPOINT(({r},0.,{r}));         #3=IFCCARTESIANPOINT((0.,0.,{r}));#4=IFCCARTESIANPOINT((-{r},0.,{r}));         #5=IFCCARTESIANPOINT((-{r},0.,0.));#6=IFCCARTESIANPOINT((-{r},0.,-{r}));         #7=IFCCARTESIANPOINT((0.,0.,-{r}));#8=IFCCARTESIANPOINT(({r},0.,-{r}));         #10=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#1,#2,#3,#4,#5,#6,#7,#8,#1),.CIRCULAR_ARC.,.T.,.F.,         (3,2,2,2,3),(0.,0.25,0.5,0.75,1.),.UNSPECIFIED.,(1.,{w:.17},1.,{w:.17},1.,{w:.17},1.,{w:.17},1.));"
    );
    let processor = ProfileProcessor::new(IfcSchema::new());
    let run = |content: &str| {
        let mut decoder = EntityDecoder::new(content);
        let curve = decoder.decode_by_id(10).unwrap();
        processor.set_tessellation_quality(crate::TessellationQuality::Lowest);
        processor.curve_budget.set(100);
        let pts = processor.process_curve(&curve, &mut decoder).unwrap();
        (pts.len(), 100 - processor.curve_budget.get())
    };
    // 1 visit + 6 curve_visits(2,9) + 4 spans + 4 actual retries (no 5th charge).
    let (bt_pts, bt_spent) = run(bowtie);
    assert_eq!(bt_pts, 5, "bow tie straight spans keep 5 ring points");
    assert_eq!(bt_spent, 15, "bow tie must charge 4 actual retries, not 5");
    // 1 visit + 6 curve_visits(2,9) + 4 spans + 4 halvings (0 retries on 3D XZ circle).
    let (xz_pts, xz_spent) = run(&xz_circle);
    assert_eq!(xz_pts, 9, "3D XZ 6 mm circle forms 8-gon on pass 1");
    assert_eq!(xz_spent, 15, "3D XZ circle must not trigger XY-zero retries");
}

/// Build a clamped uniform quadratic B-spline (`#10`) over `points` control
/// points `(i, height(i))` for profile sampling tests (#14782).
fn quad_bspline_ifc(points: usize, height: impl Fn(usize) -> f64) -> (String, Vec<Point2<f64>>) {
    let mut data = String::new();
    let mut controls = Vec::with_capacity(points);
    let mut refs = Vec::with_capacity(points);
    for i in 0..points {
        let id = 100 + i;
        let y = height(i);
        controls.push(Point2::new(i as f64, y));
        data.push_str(&format!("#{id}=IFCCARTESIANPOINT(({i}.,{y:.6}));\n"));
        refs.push(format!("#{id}"));
    }
    let spans = points - 2;
    let counts: Vec<&str> = (0..=spans).map(|i| if i == 0 || i == spans { "3" } else { "1" }).collect();
    let knots: Vec<String> = (0..=spans).map(|i| format!("{i}.")).collect();
    data.push_str(&format!(
        "#10=IFCBSPLINECURVEWITHKNOTS(2,({}),.UNSPECIFIED.,.F.,.F.,({}),({}),.UNSPECIFIED.);\n",
        refs.join(","),
        counts.join(","),
        knots.join(",")
    ));
    (data, controls)
}

/// Exact de Boor evaluation of a clamped uniform quadratic B-spline on `[0, n - 2]`.
fn eval_clamped_quad_2d(pts: &[Point2<f64>], t: f64) -> Point2<f64> {
    let n = pts.len();
    let spans = n - 2;
    let knot = |idx: usize| -> f64 {
        if idx <= 2 {
            0.0
        } else if idx >= n {
            spans as f64
        } else {
            (idx - 2) as f64
        }
    };
    let k = if t >= spans as f64 { spans - 1 } else { (t.floor() as usize).min(spans - 1) };
    let (d0, d1, d2) = (pts[k], pts[k + 1], pts[k + 2]);
    let a1 = (t - knot(k + 1)) / (knot(k + 3) - knot(k + 1));
    let a2 = (t - knot(k + 2)) / (knot(k + 4) - knot(k + 2));
    let e1 = d0 + (d1 - d0) * a1;
    let e2 = d1 + (d2 - d1) * a2;
    let b = (t - knot(k + 2)) / (knot(k + 3) - knot(k + 2));
    e1 + (e2 - e1) * b
}

fn point_to_segment_dist_2d(p: Point2<f64>, a: Point2<f64>, b: Point2<f64>) -> f64 {
    let ab = b - a;
    let len_sq = ab.norm_squared();
    let s = if len_sq > 0.0 { ((p - a).dot(&ab) / len_sq).clamp(0.0, 1.0) } else { 0.0 };
    (p - (a + ab * s)).norm()
}

/// #14782: a gentle smooth profile curve with 400 control points is sampled at
/// `Low` directly within `TessellationQuality::Low.chord_tolerance(1.0)` (not
/// just volume) while using far fewer points than its knots.
#[test]
fn gentle_long_bspline_profile_meets_low_chord_tolerance_14782() {
    let points = 400usize;
    let width = (points - 1) as f64;
    let (content, controls) = quad_bspline_ifc(points, |i| {
        4.0 * i as f64 * (width - i as f64) / (width * width)
    });
    let mut decoder = EntityDecoder::new(&content);
    let curve = decoder.decode_by_id(10).expect("decode #10");
    let processor = ProfileProcessor::new(IfcSchema::new());
    processor.active_quality.set(TessellationQuality::Low);
    processor.curve_budget.set(MAX_CURVE_NODES);

    let sampled = processor.process_curve(&curve, &mut decoder).expect("gentle 400-pt curve at Low");
    assert!(sampled.len() >= 2 && sampled.len() <= 128 + 2, "unexpected point count: {}", sampled.len());
    assert!((sampled[0] - controls[0]).norm() < 1e-9, "start mismatch: {:?}", sampled[0]);
    assert!(
        (sampled[sampled.len() - 1] - controls[points - 1]).norm() < 1e-9,
        "end mismatch: {:?}",
        sampled[sampled.len() - 1]
    );
    assert!(sampled.windows(2).all(|w| w[0].x < w[1].x), "x must advance monotonically");

    let tol_low = TessellationQuality::Low.chord_tolerance(1.0);
    let spans = points - 2;
    let mut max_err = 0.0_f64;
    for k in 0..spans {
        for sub in 0..=10 {
            let t = k as f64 + (sub as f64) * 0.1;
            let exact = eval_clamped_quad_2d(&controls, t);
            let idx = sampled
                .partition_point(|p| p.x < exact.x)
                .saturating_sub(1)
                .min(sampled.len() - 2);
            let err = point_to_segment_dist_2d(exact, sampled[idx], sampled[idx + 1]);
            max_err = max_err.max(err);
        }
    }
    assert!(
        max_err <= tol_low,
        "Low chord error {max_err:.6} exceeded tolerance {tol_low:.6} ({} pts)",
        sampled.len()
    );
}

/// #14782: adaptive sampling and halving of a long smooth wave charge the
/// profile work budget; the accepted 257-point wave succeeds accurately within
/// budget, refuses one visit short, and a wave that genuinely exhausts the
/// default `MAX_CURVE_NODES` budget is refused on record rather than flattened.
#[test]
fn smooth_wave_charges_and_refuses_when_profile_budget_exhausted_14782() {
    // 1. Preserve the accepted 257-point quadratic wave at Medium and Low,
    //    verifying exact budget charging beyond initial admission + spans and
    //    refusal when one visit short.
    let (wave_ifc, _) = quad_bspline_ifc(257, |i| (i % 2) as f64);
    let mut decoder = EntityDecoder::new(&wave_ifc);
    let curve = decoder.decode_by_id(10).expect("decode #10");
    let processor = ProfileProcessor::new(IfcSchema::new());
    let mut costs = [0u32; 2];

    for (slot_idx, quality) in [TessellationQuality::Medium, TessellationQuality::Low].into_iter().enumerate() {
        processor.active_quality.set(quality);
        let _ = crate::processors::take_curve_capped();
        processor.curve_budget.set(MAX_CURVE_NODES);
        let pts = processor.process_curve(&curve, &mut decoder).expect("257-pt wave succeeds");
        let cost = MAX_CURVE_NODES - processor.curve_budget.get();
        costs[slot_idx] = cost;

        // Accepted accurate wave: analytic area under the 257-pt wave is 127.75.
        let area: f64 = pts.windows(2).map(|w| 0.5 * (w[0].y + w[1].y) * (w[1].x - w[0].x)).sum();
        assert!((area - 127.75).abs() < 0.1, "{quality:?}: area {area}");
        // Must charge strictly beyond 1 visit + 130 initial curve_visits + 255 span blossoms.
        assert!(cost > 1 + 130 + 255, "{quality:?}: halvings must be charged, total cost {cost}");
        assert!(!crate::processors::take_curve_capped(), "{quality:?}: full budget must not cap");

        // Exact budget suffices with 0 remaining.
        processor.curve_budget.set(cost);
        let exact = processor.process_curve(&curve, &mut decoder).expect("exact budget suffices");
        assert_eq!(processor.curve_budget.get(), 0, "{quality:?}: exact budget must be spent");
        assert_eq!(exact, pts, "{quality:?}: exact budget keeps identical polyline");
        assert!(!crate::processors::take_curve_capped(), "{quality:?}: exact budget must not cap");

        // One visit short exhausts inside Path::add halving and refuses rather than flattening.
        processor.curve_budget.set(cost - 1);
        let err = processor
            .process_curve(&curve, &mut decoder)
            .expect_err("one visit short must refuse wave");
        assert!(err.to_string().contains("Curve traversal exceeded"), "{quality:?}: {err}");
        assert!(crate::processors::take_curve_capped(), "{quality:?}: refusal must record curve cap");
    }
    assert!(
        costs[0] > costs[1],
        "Medium ({}) must charge more halvings than Low ({})",
        costs[0],
        costs[1]
    );

    // 2. Exhaust the real budget at Low, below the 8192-control input cap.
    // On each interior unit wave span the middle Bezier pole of an eighth
    // is at least 1/(128 * sqrt(2)) m off its chord, above 2 mm. Four
    // split levels cost at least 6996 * 15 visits before the wave can fit.
    let (long_ifc, _) = quad_bspline_ifc(7000, |i| (i % 2) as f64);
    let mut long_decoder = EntityDecoder::new(&long_ifc);
    let long_curve = long_decoder.decode_by_id(10).expect("decode long wave");
    let default_processor = ProfileProcessor::new(IfcSchema::new());
    default_processor.set_tessellation_quality(TessellationQuality::Low);
    let _ = crate::processors::take_curve_capped();
    let err = default_processor
        .process_curve(&long_curve, &mut long_decoder)
        .expect_err("Low must refuse a wave exceeding the default curve budget");
    assert!(err.to_string().contains("Curve traversal exceeded"), "default budget: {err}");
    assert!(crate::processors::take_curve_capped(), "default budget exhaustion must record cap");
    assert_eq!(default_processor.curve_budget.get(), 0, "default budget must be exhausted");
}
