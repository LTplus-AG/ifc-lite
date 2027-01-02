// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The span evaluator agrees with the untrimmed grid and with its own
//! finite differences.

use super::super::bspline_plan::lower_bspline;
use crate::{Point3, TessellationQuality};
use ifc_lite_core::EntityDecoder;

/// A cubic x quadratic patch on non-uniform knots with an interior double
/// knot, rational with uneven weights when `rational`.
fn patch(rational: bool) -> super::super::bspline_plan::BSplinePlan {
    let mut source = String::new();
    let mut rows = Vec::new();
    let mut weights = Vec::new();
    let mut id = 100;
    for i in 0..6 {
        let mut row = Vec::new();
        let mut w = Vec::new();
        for j in 0..4 {
            let z = ((i * 7 + j * 3) % 5) as f64 * 0.3;
            source.push_str(&format!("#{id}=IFCCARTESIANPOINT(({:?},{:?},{z:?}));\n", i as f64, j as f64 * 1.5));
            row.push(format!("#{id}"));
            w.push(format!("{:?}", 0.5 + ((i + 2 * j) % 3) as f64 * 0.4));
            id += 1;
        }
        rows.push(format!("({})", row.join(",")));
        weights.push(format!("({})", w.join(",")));
    }
    let kind = if rational { "IFCRATIONALBSPLINESURFACEWITHKNOTS" } else { "IFCBSPLINESURFACEWITHKNOTS" };
    let tail = if rational { format!(",({})", weights.join(",")) } else { String::new() };
    source.push_str(&format!(
        "#10={kind}(3,2,({}),.UNSPECIFIED.,.F.,.F.,.F.,(4,2,4),(3,1,3),(0.,0.4,2.),(-1.,0.25,1.),.UNSPECIFIED.{tail});\n",
        rows.join(",")
    ));
    let mut decoder = EntityDecoder::new(&source);
    let surface = decoder.decode_by_id(10).unwrap();
    let weights = rational.then(|| super::super::parse_rational_weights(&surface).unwrap());
    lower_bspline(&surface, &mut decoder, weights, TessellationQuality::Medium, (0.0, 0.0, 0.0)).unwrap()
}

#[test]
fn span_evaluator_matches_the_tessellation_evaluator_and_its_differences() {
    for rational in [false, true] {
        let plan = patch(rational);
        let net = plan.net().unwrap();
        let (u0, u1, v0, v1) = plan.domain().unwrap();
        // The untrimmed grid's vertices, away from its last row and column
        // (held inside the domain's end by the tessellation evaluator).
        let (nu, nv) = plan.segments();
        let (positions, _) = plan.clone().evaluate().unwrap();
        for i in 0..nu {
            for j in 0..nv {
                let (u, v) = (u0 + (u1 - u0) * (i as f64 / nu as f64), v0 + (v1 - v0) * (j as f64 / nv as f64));
                let jet = net.jet(u, v);
                let k = (i * (nv + 1) + j) * 3;
                let grid = Point3::new(positions[k] as f64, positions[k + 1] as f64, positions[k + 2] as f64);
                assert!((jet.point - grid).norm() < 1e-5, "rational={rational} ({u}, {v}): {:?} vs grid {grid:?}", jet.point);
            }
        }
        for a in 0..=10 {
            for b in 0..=10 {
                let u = u0 + (u1 - u0) * a as f64 / 10.0;
                let v = v0 + (v1 - v0) * b as f64 / 10.0;
                let jet = net.jet(u, v);
                let h = 1e-6;
                let (uh, vh) = (if u + h <= u1 { h } else { -h }, if v + h <= v1 { h } else { -h });
                let su = (net.jet(u + uh, v).point - jet.point) / uh;
                let sv = (net.jet(u, v + vh).point - jet.point) / vh;
                // A one-sided difference beside the double knot reads the
                // other span's slope; the cubic is C1 there, so it agrees.
                assert!((su - jet.su).norm() < 1e-4 * (1.0 + su.norm()), "rational={rational} Su at ({u}, {v}): {su:?} vs {:?}", jet.su);
                assert!((sv - jet.sv).norm() < 1e-4 * (1.0 + sv.norm()), "rational={rational} Sv at ({u}, {v}): {sv:?} vs {:?}", jet.sv);
            }
        }
        // The domain's end is the last span's end, not the origin.
        let end = net.jet(u1, v1).point;
        let near = net.jet(u1 - 1e-9, v1 - 1e-9).point;
        assert!((end - near).norm() < 1e-6, "rational={rational}: end {end:?}, just inside {near:?}");
    }
}

/// #14225: extreme weight ratios and domains on the span surface evaluator
/// (points and both first partials).
#[test]
fn span_evaluator_handles_extreme_rational_weights_14225() {
    use super::SpanSurface;

    let v_knots = [0.0, 0.0, 1.0, 1.0];

    // Degree-2 strip along u with a double interior knot at u = 1.
    let strip_cps: Vec<Vec<Point3<f64>>> = [(0.0, 0.0), (1.0, 1.0), (2.0, 0.0), (3.0, 1.0), (4.0, 0.0)]
        .into_iter()
        .map(|(x, y)| vec![Point3::new(x, y, 0.0), Point3::new(x, y, 1.0)])
        .collect();
    let strip_u_knots = [0.0, 0.0, 0.0, 1.0, 1.0, 2.0, 2.0, 2.0];

    // Case 2: far weight f64::MAX at u = 1 must give (2, 0, z), not NaN.
    let w_far_max: Vec<Vec<f64>> = [1.0, 2.0, 1.0, f64::MAX, 1.0].into_iter().map(|w| vec![w, w]).collect();
    let s_far_max = SpanSurface {
        degrees: (2, 1),
        control_points: &strip_cps,
        columns: 2,
        knots: (&strip_u_knots, &v_knots),
        weights: Some(&w_far_max),
    };
    let pt = s_far_max.grid(&[1.0], &[0.0])[0];
    assert!((pt - Point3::new(2.0, 0.0, 0.0)).norm() < 1e-12, "far f64::MAX at u=1: {pt:?}");
    let jet = s_far_max.jet(1.0, 0.0);
    assert!((jet.point - Point3::new(2.0, 0.0, 0.0)).norm() < 1e-12, "jet far f64::MAX: {:?}", jet.point);

    // Case 3: weights 1e-120 with 1e100 on the fourth row at u = 1 -> su.x = 2e220.
    let w_huge_ratio: Vec<Vec<f64>> = [1e-120, 1e-120, 1e-120, 1e100, 1e-120].into_iter().map(|w| vec![w, w]).collect();
    let s_huge_ratio = SpanSurface {
        degrees: (2, 1),
        control_points: &strip_cps,
        columns: 2,
        knots: (&strip_u_knots, &v_knots),
        weights: Some(&w_huge_ratio),
    };
    let jet = s_huge_ratio.jet(1.0, 0.0);
    assert!((jet.point - Point3::new(2.0, 0.0, 0.0)).norm() < 1e-12, "case 3 point: {:?}", jet.point);
    assert!((jet.su.x - 2e220).abs() / 2e220 < 1e-12, "case 3 su.x: {:?}", jet.su);

    // Case 4: bilinear unit square, weights [[1e-290, 1e-290], [1e-290, 1e50]], u = v = 1e-170.
    let square = vec![
        vec![Point3::new(0.0, 0.0, 0.0), Point3::new(0.0, 1.0, 0.0)],
        vec![Point3::new(1.0, 0.0, 0.0), Point3::new(1.0, 1.0, 0.0)],
    ];
    let w_sq = vec![vec![1e-290, 1e-290], vec![1e-290, 1e50]];
    let s_sq = SpanSurface {
        degrees: (1, 1),
        control_points: &square,
        columns: 2,
        knots: (&v_knots, &v_knots),
        weights: Some(&w_sq),
    };
    let pt = s_sq.jet(1e-170, 1e-170).point;
    assert!((pt - Point3::new(0.5, 0.5, 0.0)).norm() < 1e-12, "case 4 point: {pt:?}");

    // Case 5: u-row weights 1e-300 and 1e10, u domain [0, 1e160], point (0, 0.5) -> su.x ~ 1e150.
    let wide_knots = [0.0, 0.0, 1e160, 1e160];
    let w_u = vec![vec![1e-300, 1e-300], vec![1e10, 1e10]];
    let s_u = SpanSurface {
        degrees: (1, 1),
        control_points: &square,
        columns: 2,
        knots: (&wide_knots, &v_knots),
        weights: Some(&w_u),
    };
    let jet_u = s_u.jet(0.0, 0.5);
    assert!((jet_u.su.x - 1e150).abs() / 1e150 < 1e-12, "case 5 su.x: {:?}", jet_u.su);

    // Transposed case 5: v-col weights 1e-300 and 1e10, v domain [0, 1e160], point (0.5, 0) -> sv.y ~ 1e150.
    let w_v = vec![vec![1e-300, 1e10], vec![1e-300, 1e10]];
    let s_v = SpanSurface {
        degrees: (1, 1),
        control_points: &square,
        columns: 2,
        knots: (&v_knots, &wide_knots),
        weights: Some(&w_v),
    };
    let jet_v = s_v.jet(0.5, 0.0);
    assert!((jet_v.sv.y - 1e150).abs() / 1e150 < 1e-12, "case 5 transposed sv.y: {:?}", jet_v.sv);

    // Case 6: all weights 1, width 1e-10, U over [0, 1e-160] -> su.x = 1e150.
    let narrow_square = vec![
        vec![Point3::new(0.0, 0.0, 0.0), Point3::new(0.0, 1.0, 0.0)],
        vec![Point3::new(1e-10, 0.0, 0.0), Point3::new(1e-10, 1.0, 0.0)],
    ];
    let tiny_knots = [0.0, 0.0, 1e-160, 1e-160];
    let w_ones = vec![vec![1.0, 1.0], vec![1.0, 1.0]];
    let s_narrow = SpanSurface {
        degrees: (1, 1),
        control_points: &narrow_square,
        columns: 2,
        knots: (&tiny_knots, &v_knots),
        weights: Some(&w_ones),
    };
    let jet_narrow = s_narrow.jet(0.5e-160, 0.5);
    assert!((jet_narrow.su.x - 1e150).abs() / 1e150 < 1e-12, "case 6 su.x: {:?}", jet_narrow.su);

    // Uniform scaling of all rational patch weights preserves points and partials.
    let base = patch(true);
    let base_net = base.net().unwrap();
    let base_jet = base_net.jet(0.7, 0.1);
    for scale in [2f64.powi(1023), 1e307, 1e-300] {
        let scaled_w: Vec<Vec<f64>> = base_net
            .weights
            .unwrap()
            .iter()
            .map(|row| row.iter().map(|&w| w * scale).collect())
            .collect();
        let scaled_net = SpanSurface { weights: Some(&scaled_w), ..base_net };
        let jet = scaled_net.jet(0.7, 0.1);
        assert!((jet.point - base_jet.point).norm() < 1e-12, "scale {scale:e} point: {:?}", jet.point);
        assert!((jet.su - base_jet.su).norm() < 1e-11, "scale {scale:e} su: {:?}", jet.su);
        assert!((jet.sv - base_jet.sv).norm() < 1e-11, "scale {scale:e} sv: {:?}", jet.sv);
    }
}

/// #14225: a huge-weight control with zero offset from `point` along an axis
/// must not set a shared shift that underflows a small-weight nonzero tangent
/// contribution on that axis.
#[test]
fn zero_offset_huge_weight_keeps_nonzero_tangent_14225() {
    use super::SpanSurface;

    let knots = [0.0, 0.0, 1.0, 1.0];
    let cps = vec![
        vec![Point3::new(0.0, 0.0, 0.0), Point3::new(0.0, 2.0, 0.0)],
        vec![Point3::new(0.0, 1.0, 0.0), Point3::new(1e-6, 1.0, 0.0)],
    ];
    let weights = vec![vec![2e-10, 2e-10], vec![1e308, 2e-10]];
    let surf = SpanSurface {
        degrees: (1, 1),
        control_points: &cps,
        columns: 2,
        knots: (&knots, &knots),
        weights: Some(&weights),
    };
    let jet = surf.jet(0.0, 0.5);
    assert!((jet.point - Point3::new(0.0, 1.0, 0.0)).norm() < 1e-12, "point: {:?}", jet.point);
    assert!(jet.su.x.is_finite(), "su.x must be finite: {:?}", jet.su);
    assert!((jet.su.x - 5e-7).abs() / 5e-7 < 1e-12, "su.x: {:?}", jet.su);
}

/// #14225: scaling rational span weights must retain headroom
/// (`sum(|term|) <= 1`) so control coordinates near `f64::MAX` do not overflow
/// before division.
#[test]
fn rational_span_point_keeps_coordinate_headroom_14225() {
    use super::SpanSurface;

    let knots = [0.0, 0.0, 1.0, 1.0];
    let cps = vec![
        vec![Point3::new(1e308, 0.0, 0.0), Point3::new(1e308, 1.0, 0.0)],
        vec![Point3::new(1e308, 0.0, 1.0), Point3::new(1e308, 1.0, 1.0)],
    ];
    let weights = vec![vec![1.0, 1.0], vec![1.0, 1.0]];
    let surf = SpanSurface {
        degrees: (1, 1),
        control_points: &cps,
        columns: 2,
        knots: (&knots, &knots),
        weights: Some(&weights),
    };
    let pt = surf.grid(&[0.5], &[0.5])[0];
    assert!(pt.x.is_finite() && (pt.x - 1e308).abs() / 1e308 < 1e-12, "grid pt: {pt:?}");
    assert!((pt.y - 0.5).abs() < 1e-12 && (pt.z - 0.5).abs() < 1e-12, "grid pt: {pt:?}");
    let jet = surf.jet(0.5, 0.5);
    assert!(jet.point.x.is_finite() && (jet.point.x - 1e308).abs() / 1e308 < 1e-12, "jet pt: {:?}", jet.point);
}

/// #14225: the small row's normalized weight rounds to zero, but its x
/// contribution at the midpoint is 1 / (1e-300 + 1e30).
#[test]
fn span_keeps_large_coordinates_on_tiny_relative_weights_14225() {
    let knots = [0.0, 0.0, 1.0, 1.0];
    let cps = [
        vec![Point3::new(1e300, 0.0, 0.0), Point3::new(1e300, 0.0, 1.0)],
        vec![Point3::new(0.0, 1e300, 0.0), Point3::new(0.0, 1e300, 1.0)],
    ];
    let weights = [vec![1e-300; 2], vec![1e30; 2]];
    let surf = super::SpanSurface {
        degrees: (1, 1),
        control_points: &cps,
        columns: 2,
        knots: (&knots, &knots),
        weights: Some(&weights),
    };
    let jet = surf.jet(0.5, 0.5);
    for point in [surf.grid(&[0.5], &[0.5])[0], jet.point] {
        assert!((point.x / 1e-30 - 1.0).abs() < 1e-12, "x: {point:?}");
        assert!((point.y / 1e300 - 1.0).abs() < 1e-12, "y: {point:?}");
        assert!((point.z - 0.5).abs() < 1e-12, "z: {point:?}");
    }
    assert!((jet.su.x / 4e-30 + 1.0).abs() < 1e-12, "su: {:?}", jet.su);
}

/// #14225: each corner tangent is the opposite endpoint difference times
/// the weight ratio 1/4. Only the difference exceeds the finite f64 range.
#[test]
fn span_partials_keep_finite_slopes_across_opposite_extremes_14225() {
    let knots = [0.0, 0.0, 1.0, 1.0];
    let cps = [
        vec![Point3::new(1e308, 1e308, 0.0), Point3::new(1e308, -1e308, 0.0)],
        vec![Point3::new(-1e308, 1e308, 0.0), Point3::new(-1e308, -1e308, 0.0)],
    ];
    let weights = [vec![4.0, 1.0], vec![1.0, 1.0]];
    let surf = super::SpanSurface {
        degrees: (1, 1),
        control_points: &cps,
        columns: 2,
        knots: (&knots, &knots),
        weights: Some(&weights),
    };
    let jet = surf.jet(0.0, 0.0);
    assert_eq!(jet.point, cps[0][0]);
    assert!((jet.su.x / 5e307 + 1.0).abs() < 1e-12, "su: {:?}", jet.su);
    assert!((jet.sv.y / 5e307 + 1.0).abs() < 1e-12, "sv: {:?}", jet.sv);
    assert_eq!((jet.su.y, jet.sv.x), (0.0, 0.0));
}
