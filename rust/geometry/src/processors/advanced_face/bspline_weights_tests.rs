// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Rational surfaces at weights near the ends of the `f64` range, through
//! both evaluators (#14225).

use super::super::super::bspline::tessellate_bspline_surface;
use super::super::super::bspline_invert::Sampler;
use super::super::super::bspline_plan::{lower_bspline, BSplinePlan};
use super::super::super::bspline_span::SpanSurface;
use super::super::super::parse_rational_weights;
use crate::{Point3, TessellationQuality};
use ifc_lite_core::EntityDecoder;

const TOP: f64 = f64::MAX;

fn close(got: f64, want: f64) -> bool {
    (got - want).abs() <= 1e-9 * want.abs().max(1.0)
}

/// A quarter cylinder of radius 1 and height 1, `u` round the arc, with these
/// weights on its three rows, read from its entity.
fn quarter_cylinder(weights: [f64; 3]) -> BSplinePlan {
    let row = |w: f64| format!("({w:.17E},{w:.17E})");
    let content = format!(
        "#1=IFCCARTESIANPOINT((1.,0.,0.));\n#2=IFCCARTESIANPOINT((1.,0.,1.));\n#3=IFCCARTESIANPOINT((1.,1.,0.));\n\
#4=IFCCARTESIANPOINT((1.,1.,1.));\n#5=IFCCARTESIANPOINT((0.,1.,0.));\n#6=IFCCARTESIANPOINT((0.,1.,1.));\n\
#10=IFCRATIONALBSPLINESURFACEWITHKNOTS(2,1,((#1,#2),(#3,#4),(#5,#6)),.UNSPECIFIED.,.F.,.F.,.F.,(3,3),(2,2),(0.,1.),(0.,1.),\
.UNSPECIFIED.,({},{},{}));\n",
        row(weights[0]), row(weights[1]), row(weights[2])
    );
    let mut decoder = EntityDecoder::new(&content);
    let surface = decoder.decode_by_id(10).expect("the surface decodes");
    let weights = parse_rational_weights(&surface).expect("the weights read");
    lower_bspline(&surface, &mut decoder, Some(weights), TessellationQuality::Medium, (0.0, 0.0, 0.0)).expect("the surface reads")
}

/// Weights scaled by one factor describe the same cylinder: the untrimmed
/// grid, the trim evaluator's points and its partials agree at any factor.
#[test]
fn scaled_surface_weights_draw_the_same_cylinder_14225() {
    let h = std::f64::consts::FRAC_1_SQRT_2;
    let plain = quarter_cylinder([1.0, h, 1.0]);
    let (want, _) = plain.clone().evaluate().unwrap();
    assert!(want.chunks_exact(3).all(|p| (p[0].hypot(p[1]) - 1.0).abs() < 1e-5));
    let at = [0.0, 0.01, 0.3, 0.5, 0.99, 1.0];
    for scale in [2f64.powi(1023), 1e307, TOP, 1e-12, 1e-300, 1e-307, 5e-324 * 1e12] {
        let scaled = quarter_cylinder([scale, h * scale, scale]);
        let (got, _) = scaled.clone().evaluate().unwrap();
        for (k, (a, b)) in got.iter().zip(&want).enumerate() {
            assert!((a - b).abs() < 1e-6, "scale {scale:e}, grid value {k}: {a} is not {b}");
        }
        let (net, plain) = (scaled.net().unwrap(), plain.net().unwrap());
        let points = Sampler::new(&scaled).expect("the surface samples").grid(&at, &at);
        for (i, &u) in at.iter().enumerate() {
            for (j, &v) in at.iter().enumerate() {
                let (got, want) = (net.jet(u, v), plain.jet(u, v));
                let off = (got.point - want.point).norm() + (got.su - want.su).norm() + (got.sv - want.sv).norm();
                assert!(off < 1e-10, "scale {scale:e} at ({u}, {v}): off by {off:e}");
                assert_eq!(points[i * at.len() + j], got.point, "scale {scale:e}: the grid has another point");
            }
        }
    }
}

/// One tiny weight alone at an edge is its denominator. The floor on the sum
/// left that edge undivided, at the origin.
#[test]
fn a_tiny_edge_weight_keeps_the_surface_edge_14225() {
    let (points, _) = quarter_cylinder([1e-12, 1.0, 1.0]).evaluate().unwrap();
    assert!(points[0] == 1.0 && points[1] == 0.0, "the first edge left its controls: {:?}", &points[..3]);
}

/// A surface whose rows run along u and repeat over v in [0, 1].
struct Strip {
    controls: Vec<Vec<Point3<f64>>>,
    weights: Vec<Vec<f64>>,
    knots: Vec<f64>,
    degree: usize,
}

const V_KNOTS: [f64; 4] = [0.0, 0.0, 1.0, 1.0];

impl Strip {
    fn new(degree: usize, points: &[(f64, f64)], weights: &[f64], knots: &[f64]) -> Self {
        Self {
            controls: points.iter().map(|&(x, y)| vec![Point3::new(x, y, 0.0), Point3::new(x, y, 1.0)]).collect(),
            weights: weights.iter().map(|&w| vec![w; 2]).collect(),
            knots: knots.to_vec(),
            degree,
        }
    }

    fn net(&self) -> SpanSurface<'_> {
        SpanSurface {
            degrees: (self.degree, 1),
            control_points: &self.controls,
            columns: 2,
            knots: (&self.knots, &V_KNOTS),
            weights: Some(&self.weights),
        }
    }

    /// The untrimmed grid's point at `k / segments` of the u range, v = 0.
    fn drawn(&self, k: usize, segments: usize) -> (f64, f64) {
        let (positions, _) =
            tessellate_bspline_surface(self.degree, 1, &self.controls, &self.knots, &V_KNOTS, Some(&self.weights), segments, 1).unwrap();
        let p = &positions[k * 2 * 3..];
        (f64::from(p[0]), f64::from(p[1]))
    }
}

const FIVE: [(f64, f64); 5] = [(0.0, 0.0), (1.0, 1.0), (2.0, 0.0), (3.0, 1.0), (4.0, 0.0)];
const TWO_SPANS: [f64; 8] = [0.0, 0.0, 0.0, 1.0, 1.0, 2.0, 2.0, 2.0];

/// Every weight at the top of the range: rounding took the sum of the weights
/// past it where the point's own sums stayed finite, and the point to the origin.
#[test]
fn a_weight_sum_past_the_range_does_not_draw_the_origin_14225() {
    let points = [(0.0, 0.0), (0.5, 0.75), (0.75, 0.25)];
    let strip = |weight: f64| Strip::new(2, &points, &[weight; 3], &[0.0, 0.0, 0.0, 1.0, 1.0, 1.0]);
    let (top, plain) = (strip(TOP), strip(1.0));
    for k in 0..=200 {
        let u = k as f64 / 200.0;
        let (got, want) = (top.net().jet(u, 0.0).point, plain.net().jet(u, 0.0).point);
        assert!((got - want).norm() < 1e-12, "at {u}: {got:?} is not {want:?}");
        let ((x, y), (wx, wy)) = (top.drawn(k, 200), plain.drawn(k, 200));
        assert!((x - wx).abs() < 1e-6 && (y - wy).abs() < 1e-6, "drawn at {u}: ({x}, {y}) is not ({wx}, {wy})");
    }
}

/// A huge weight in another span, or whose basis value is 0 here, has no say:
/// one scale for the whole surface flattened the first, and infinity times a
/// zero basis value made the second NaN (#14225, attempts 1 and 2).
#[test]
fn a_huge_weight_elsewhere_has_no_say_14225() {
    for far in [1e300, TOP] {
        let strip = Strip::new(2, &FIVE, &[1.0, 2.0, 1.0, far, 1.0], &TWO_SPANS);
        for (u, k, (x, y)) in [(0.5, 1, (1.0, 2.0 / 3.0)), (1.0, 2, (2.0, 0.0))] {
            let point = strip.net().jet(u, 0.0).point;
            assert!(close(point.x, x) && close(point.y, y), "far weight {far:e} at {u}: {point:?}");
            let (dx, dy) = strip.drawn(k, 4);
            assert!((dx - x).abs() < 1e-6 && (dy - y).abs() < 1e-6, "far weight {far:e} at {u}, drawn: ({dx}, {dy})");
        }
    }
}

/// The partials have a largest term of their own, far from the point's: where
/// `main` was right they stay (#14225, attempts 2 and 3 and the whole-surface
/// scale), and where the point needs the second sum they are right too.
#[test]
fn partials_keep_their_own_scale_14225() {
    let su = |strip: &Strip, u: f64| {
        let jet = strip.net().jet(u, 0.5);
        assert!(jet.point.iter().chain(&jet.su).chain(&jet.sv).all(|c| c.is_finite()), "{:?} {:?} {:?}", jet.point, jet.su, jet.sv);
        jet.su.x
    };
    // d(N w)/du at the second span's start is 2 w: su = 2 w3 / w2 (P3 - P2).
    for (small, big, want) in [(1e-120, 1e100, 2e220), (1e-250, 1e50, 2e300), (1e-300, 1e-10, 2e290)] {
        let got = su(&Strip::new(2, &FIVE, &[small, small, small, big, small], &TWO_SPANS), 1.0);
        assert!(close(got / want, 1.0), "weights {small:e} and {big:e}: su.x {got:e}, not {want:e}");
    }
    // A long range makes the derivative small, a short one large.
    for (weights, range, width, want) in [
        ([1e-300, 1e10], 1e160, 1.0, 1e150),
        ([1e-300, 1e135], 1e280, 1.0, 1e155),
        ([1.0, 1.0], 1e-160, 1e-10, 1e150),
        ([1e-250, 1e-250], 1e-160, 1e-10, 1e150),
        ([TOP, TOP], 1e-160, 1e-10, 1e150),
        ([TOP, TOP], 1e300, 1.0, 1e-300),
    ] {
        let got = su(&Strip::new(1, &[(0.0, 0.0), (width, 0.0)], &weights, &[0.0, 0.0, range, range]), 0.0);
        assert!(close(got / want, 1.0), "weights {weights:?} over {range:e}: su.x {got:e}, not {want:e}");
    }
}

/// The same partials along v, by transposing the net.
#[test]
fn partials_along_v_keep_their_own_scale_14225() {
    for (weights, range, want) in [([1e-300, 1e10], 1e160, 1e150), ([TOP, TOP], 1e-160, 1e160)] {
        let controls: Vec<Vec<Point3<f64>>> =
            [0.0, 1.0].iter().map(|&y| vec![Point3::new(0.0, y, 0.0), Point3::new(1.0, y, 0.0)]).collect();
        let rows = vec![weights.to_vec(); 2];
        let net = SpanSurface {
            degrees: (1, 1),
            control_points: &controls,
            columns: 2,
            knots: (&V_KNOTS, &[0.0, 0.0, range, range]),
            weights: Some(&rows),
        };
        let jet = net.jet(0.5, 0.0);
        assert!(close(jet.point.x, 0.0) && close(jet.point.y, 0.5), "weights {weights:?}: {:?}", jet.point);
        assert!(close(jet.sv.x / want, 1.0), "weights {weights:?} over {range:e}: sv.x {:e}, not {want:e}", jet.sv.x);
    }
}

/// The second sum is the evaluator's own over a wider exponent: at ordinary
/// weights it has the same bits, point and partials, and so it cannot be worse
/// where `f64` was enough.
#[test]
fn the_second_sum_is_the_first_wherever_that_holds_14225() {
    let net = Strip::new(2, &FIVE, &[0.7, 1.3, 1e-9, 41.0, 0.1], &TWO_SPANS);
    let scaled = |scale: f64| Strip::new(2, &FIVE, &[0.7, 1.3, 1e-9, 41.0, 0.1].map(|w: f64| w * scale), &TWO_SPANS);
    // Exact powers of two: every rounding stays, only the exponents move. The
    // tiny sum is below the evaluator's floor, the huge one overflows.
    let (tiny, huge) = (scaled(2f64.powi(-900)), scaled(2f64.powi(1018)));
    for k in 0..=40 {
        let (u, v) = (f64::from(k) / 20.0, f64::from(k * 7 % 41) / 40.0);
        let want = net.net().jet(u, v);
        for (name, strip) in [("tiny", &tiny), ("huge", &huge)] {
            let got = strip.net().jet(u, v);
            assert!((got.point, got.su, got.sv) == (want.point, want.su, want.sv), "{name} weights at ({u}, {v}): {:?} is not {:?}", got.point, want.point);
        }
    }
}

/// Bits a scale or an origin for the control points lost: two large ones
/// that cancel beside a small one, and a small derivative beside the largest.
#[test]
fn small_terms_beside_large_ones_stay_14225() {
    let far = 2f64.powi(54);
    let controls = vec![
        vec![Point3::new(-far, 0.0, 0.0), Point3::new(far, 1.0, 0.0)],
        vec![Point3::new(1.0, 0.0, 1.0), Point3::new(1.0, 1.0, 1.0)],
    ];
    let weights = vec![vec![2f64.powi(-700); 2]; 2];
    let net = SpanSurface { degrees: (1, 1), control_points: &controls, columns: 2, knots: (&V_KNOTS, &V_KNOTS), weights: Some(&weights) };
    assert_eq!(net.jet(0.5, 0.5).point, Point3::new(0.5, 0.5, 0.5));

    let range = f64::MIN_POSITIVE;
    let strip = Strip::new(1, &[(0.0, 0.0), (1.0, 0.0)], &[2f64.powi(1023), 2f64.powi(-50)], &[0.0, 0.0, range, range]);
    assert_eq!(strip.net().jet(0.0, 0.0).su.x, 2f64.powi(-51));
}

/// Four products of 1e-290 decide this point; three factors of the last are
/// past the range on the way (#14225, attempt 3 gave the origin).
#[test]
fn a_heavy_corner_at_a_tiny_parameter_14225() {
    let controls: Vec<Vec<Point3<f64>>> =
        [0.0, 1.0].iter().map(|&x| vec![Point3::new(x, 0.0, 0.0), Point3::new(x, 1.0, 0.0)]).collect();
    let weights = vec![vec![1e-290, 1e-290], vec![1e-290, 1e50]];
    let net = SpanSurface { degrees: (1, 1), control_points: &controls, columns: 2, knots: (&V_KNOTS, &V_KNOTS), weights: Some(&weights) };
    let point = net.jet(1e-170, 1e-170).point;
    assert!(close(point.x, 0.5) && close(point.y, 0.5), "{point:?}");
}

/// #14733: a control point whose basis value is tiny decides where its weight
/// is huge. The untrimmed grid's last row lies a millionth inside the domain,
/// so its first basis value is 1e-12, below the cutoff that left it out: the
/// row was drawn at the wrong end. The trim evaluator never had a cutoff.
#[test]
fn a_heavy_point_counts_however_small_its_basis_14733() {
    let strip = Strip::new(2, &[(0.0, 0.0), (1.0, 1.0), (2.0, 0.0)], &[1e20, 1.0, 1.0], &[0.0, 0.0, 0.0, 1.0, 1.0, 1.0]);
    let point = strip.net().jet(1.0 - 1e-6, 0.0).point;
    assert!(point.x.abs() < 1e-6 && point.y.abs() < 1e-6, "{point:?}");
    let (x, y) = strip.drawn(4, 4);
    assert!(x.abs() < 1e-6 && y.abs() < 1e-6, "the last row is drawn at ({x}, {y})");
}
