// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A window through a curved wall that is drawn as flat facets. The window
//! crosses the more facets, the finer the arc is, and each gets its own cut.

use super::{rectangle, X, Z};
use crate::support::{Case, Closure, Expected};
use std::f64::consts::{FRAC_1_SQRT_2, FRAC_PI_2};

/// A quarter circle, 0.3 m thick, 3 m high.
const INNER: f64 = 5.0;
const OUTER: f64 = 5.3;
const HEIGHT: f64 = 3.0;
/// The window: 1.0 m wide, across the middle of the arc, from 0.9 to 2.1 m.
const HALF_WIDTH: f64 = 0.5;
const SILL: f64 = 0.9;
const WINDOW_HEIGHT: f64 = 1.2;

/// One side of the wall in plan: the corners of `facets` chords of a quarter
/// circle, from the x axis to the y axis.
fn chain(radius: f64, facets: usize) -> Vec<[f64; 2]> {
    let angle = |i: usize| FRAC_PI_2 * i as f64 / facets as f64;
    (0..=facets)
        .map(|i| [radius * angle(i).cos(), radius * angle(i).sin()])
        .collect()
}

/// The part of one side that lies in the window's width.
#[derive(Debug, Default)]
struct Crossed {
    /// Between the chain and the arc's centre, over the width.
    area: f64,
    length: f64,
    facets: usize,
    /// Distance from the centre line's foot at the window's two edges, added.
    edges: f64,
}

/// Seen along the window, a chord is a straight line over the width `u`, so
/// the area below it is a trapezoid.
fn crossed(chain: &[[f64; 2]]) -> Crossed {
    let seen: Vec<_> = chain
        .iter()
        .map(|p| [(p[1] - p[0]) * FRAC_1_SQRT_2, (p[0] + p[1]) * FRAC_1_SQRT_2])
        .collect();
    let mut sum = Crossed::default();
    for pair in seen.windows(2) {
        let ([u0, d0], [u1, d1]) = (pair[0], pair[1]);
        let (from, to) = (u0.max(-HALF_WIDTH), u1.min(HALF_WIDTH));
        if from >= to {
            continue;
        }
        let depth = |u: f64| d0 + (d1 - d0) * (u - u0) / (u1 - u0);
        sum.area += (depth(from) + depth(to)) / 2.0 * (to - from);
        sum.length += (to - from).hypot(depth(to) - depth(from));
        sum.facets += 1;
        for edge in [-HALF_WIDTH, HALF_WIDTH] {
            if from == edge || to == edge {
                sum.edges += depth(edge);
            }
        }
    }
    sum
}

fn expected(facets: usize) -> Expected {
    let n = facets as f64;
    // Each facet is a trapezoid between two chords.
    let plan = n / 2.0 * (FRAC_PI_2 / n).sin() * (OUTER * OUTER - INNER * INNER);
    let chords = 2.0 * n * (FRAC_PI_2 / n / 2.0).sin() * (OUTER + INNER);
    let (inner, outer) = (
        crossed(&chain(INNER, facets)),
        crossed(&chain(OUTER, facets)),
    );
    let taken = outer.area - inner.area;
    let whole_wall = 2.0 * plan + HEIGHT * (chords + 2.0 * (OUTER - INNER));
    let mouths = WINDOW_HEIGHT * (inner.length + outer.length);
    let reveal = 2.0 * taken + WINDOW_HEIGHT * (outer.edges - inner.edges);
    // A facet crossed from side to side falls into two rectangles, 2 more
    // triangles. The two the window's edges stand on become eight-cornered,
    // 4 more each. Sill and lintel have k + 1 corners on either side.
    let cut = |side: &Crossed| 2 * (side.facets - 2) + 2 * 4;
    Expected {
        volume: plan * HEIGHT - taken * WINDOW_HEIGHT,
        area: whole_wall - mouths + reveal,
        bounds: ([0.0; 3], [OUTER, OUTER, HEIGHT]),
        min_triangles: 8 * facets
            + 4
            + cut(&inner)
            + cut(&outer)
            + 2 * (inner.facets + outer.facets)
            + 4,
        euler: 0,
        closure: Closure::Manifold,
        detail: Default::default(),
    }
}

fn window(facets: usize) -> Case {
    Case::new(
        format!("window in an arc wall of {facets} facets"),
        Some(expected(facets)),
        move |model, placement| {
            let mut plan = chain(OUTER, facets);
            plan.extend(chain(INNER, facets).into_iter().rev());
            let body = model.prism(([0.0; 3], Z, X), &plan, HEIGHT);
            let host = model.product("IFCWALL", placement, body);
            // The window's plan, its X along the middle radius of the arc.
            let radius = [FRAC_1_SQRT_2, FRAC_1_SQRT_2, 0.0];
            let hole = rectangle([4.5, -HALF_WIDTH], [5.8, HALF_WIDTH]);
            let cutter = model.prism(([0.0, 0.0, SILL], Z, radius), &hole, WINDOW_HEIGHT);
            model.opening(host, placement, cutter);
            host
        },
    )
}

fn facets_8() -> Case {
    window(8)
}

fn facets_32() -> Case {
    window(32)
}

fn facets_128() -> Case {
    window(128)
}

/// The formulas on a fine arc, against the smooth one: a ring sector of
/// pi/4 (R2 - r2), and circle segments over the window's width.
#[test]
fn fine_facets_approach_the_smooth_arc() {
    let under = |r: f64| {
        HALF_WIDTH * (r * r - HALF_WIDTH * HALF_WIDTH).sqrt() + r * r * (HALF_WIDTH / r).asin()
    };
    let ring = FRAC_PI_2 / 2.0 * (OUTER * OUTER - INNER * INNER);
    let smooth = ring * HEIGHT - (under(OUTER) - under(INNER)) * WINDOW_HEIGHT;
    let fine = expected(4096);
    assert!(
        (fine.volume - smooth).abs() < 1e-6,
        "{} against {smooth}",
        fine.volume
    );
}

crate::support::cases!(facets_8, facets_32, facets_128);
