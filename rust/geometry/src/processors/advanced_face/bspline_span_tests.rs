// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The span evaluator agrees with the untrimmed grid and with its own
//! finite differences.

use super::super::bspline_plan::lower_bspline;
use crate::{Point3, TessellationQuality};
use ifc_lite_core::EntityDecoder;

/// Weights near the ends of the `f64` range, through both evaluators.
#[path = "bspline_weights_tests.rs"]
mod weights;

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
