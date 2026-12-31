// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A slab with both enclosed void formers and shafts through it (#14136). The
//! formers are taken out of the cut as cavities; the shafts must come out as
//! they do in the slab without those formers.
//!
//! Every expected volume is the slab less the authored shafts and formers. For
//! a round shaft that is the area of the polygon it is divided into.

#[allow(dead_code)] // Shared with the tests of single openings.
#[path = "common/enclosed_slab.rs"]
mod enclosed_slab;
use enclosed_slab::*;
use ifc_lite_processing::{ProcessingResult, TessellationQuality};
use std::collections::BTreeSet;

const FORMER_HEIGHT: f64 = THICKNESS - 2.0 * GAP;
const RADIUS: f64 = 0.06;

/// Corners of the polygon a round shaft became, read off the slab's top edge.
fn corners(result: &ProcessingResult, [x, y]: [f64; 2], radius: f64) -> usize {
    let mut found = BTreeSet::new();
    for mesh in result.meshes.iter().filter(|m| m.express_id == HOST) {
        for p in mesh.positions.chunks_exact(3) {
            let [px, py, pz] = [0, 1, 2].map(|k| f64::from(p[k]) + mesh.origin[k]);
            let on_rim = ((px - x).hypot(py - y) - radius).abs() < 1.0e-4;
            if on_rim && (pz - THICKNESS).abs() < 1.0e-4 {
                found.insert([px - x, py - y].map(|v| (v * 1.0e3).round() as i64));
            }
        }
    }
    found.len()
}

/// Plan area of an opening as the slab was cut by it.
fn plan_area(result: &ProcessingResult, plan: &Plan) -> f64 {
    match *plan {
        Plan::Rect { size: [w, h], .. } => w * h,
        Plan::Round { at, radius } => {
            let n = corners(result, at, radius) as f64;
            assert!(n >= 8.0, "a round shaft at {at:?} has {n} corners");
            0.5 * n * radius * radius * (std::f64::consts::TAU / n).sin()
        }
    }
}

fn shafts_volume(result: &ProcessingResult, shafts: &[Plan]) -> f64 {
    shafts.iter().map(|shaft| plan_area(result, shaft)).sum::<f64>() * THICKNESS
}

/// `[x, y, side]` of square void formers.
fn formers(squares: &[[f64; 3]]) -> Vec<Plan> {
    squares.iter().map(|&[x, y, side]| Plan::Rect { at: [x, y], size: [side, side] }).collect()
}

/// `count` shafts on a grid of 250 mm, clear of the L's missing corner and of
/// the square formers `[x, y, side]`.
fn grid(count: usize, round: bool, clear_of: &[[f64; 3]]) -> Vec<Plan> {
    let at = |i: usize| 0.25 * (i as f64 - 7.0);
    let free = |[x, y]: [f64; 2]| {
        (x < 1.1 || y < 1.1) && clear_of.iter().all(|[fx, fy, side]| (x - fx).abs().max((y - fy).abs()) > side / 2.0 + 0.1)
    };
    let shafts: Vec<Plan> = (0..225)
        .map(|i| [at(i % 15), at(i / 15)])
        .filter(|&at| free(at))
        .take(count)
        .map(|at| match round {
            true => Plan::Round { at, radius: RADIUS },
            false => Plan::Rect { at, size: [2.0 * RADIUS, 2.0 * RADIUS] },
        })
        .collect();
    assert_eq!(shafts.len(), count);
    shafts
}

/// The shafts are cut with one plan of them all, which taking the former out
/// must not cost them. `processed` checks that the slab is closed.
#[test]
fn a_former_among_many_shafts_changes_nothing_else_14136() {
    const FORMER: [f64; 3] = [0.0, 0.0, 0.5];
    let whole = outline_area(Body::LShaped) * THICKNESS;
    for (round, what) in [(true, "round shafts"), (false, "square shafts")] {
        let shafts = grid(151, round, &[FORMER]);
        let model = with_shafts(&slab(Body::LShaped, FORMER[2]), &shafts);

        let without = processed(&without_the_middle_opening(&model), what);
        let expected = whole - shafts_volume(&without, &shafts);
        assert_volume(&format!("{what} without the former"), &without, expected);

        let with = processed(&model, what);
        assert_volume(what, &with, expected - 0.25 * FORMER_HEIGHT);
        let faces = [&with, &without].map(|result| face_area(result, 2));
        assert!((faces[0] - faces[1]).abs() < 1.0e-4, "{what}: face area with and without the former {faces:?}");
    }
}

/// Four formers, a square shaft 5 mm beside one of them and a round one 30 mm
/// beside it, outside the box around its polygon at any turn. The BREP slab has no
/// profile to plan the shafts in, and every other opening is cut one by one.
#[test]
fn several_formers_and_a_shaft_close_to_one_14136() {
    let squares = [[0.0, 0.0, 0.5], [1.0, 0.0, 0.3], [0.0, -1.0, 0.3], [-1.0, 1.0, 0.3]];
    let enclosed = squares.iter().map(|[_, _, side]| side * side).sum::<f64>() * FORMER_HEIGHT;
    let close = [
        Plan::Rect { at: [0.255 + 0.05, 0.0], size: [0.1, 0.1] },
        Plan::Round { at: [-0.28 - RADIUS, 0.0], radius: RADIUS },
    ];
    for (body, count, what) in [
        (Body::LShaped, 100, "L-shaped slab"),
        (Body::Brep, 8, "BREP slab"),
        (Body::BrepReversed, 8, "BREP slab facing inward"),
    ] {
        let mut shafts = grid(count, true, &squares);
        shafts.extend(close);
        let model = with_formers(&with_shafts(&slab(body, squares[0][2]), &shafts), &formers(&squares[1..]));
        let result = processed(&model, what);
        let expected = outline_area(body) * THICKNESS - shafts_volume(&result, &shafts) - enclosed;
        assert_volume(what, &result, expected);
    }
}

/// Free formers and shafts beside ones that touch or cross each other or the
/// outline of the slab.
#[test]
fn formers_and_shafts_that_touch_among_others_that_do_not_14136() {
    let squares = [
        [0.0, 0.0, 0.5],
        [1.0, 0.0, 0.3],
        // Side by side, together narrower than the slab is thick: a wider pair
        // is cut through, as a single opening of that width was.
        [0.0, -1.0, 0.15],
        [0.15, -1.0, 0.15],
        // Against the first shaft.
        [-1.0, 0.0, 0.3],
        // Against the side of the slab.
        [1.85, -1.0, 0.3],
    ];
    let enclosed = squares.iter().map(|[_, _, side]| side * side).sum::<f64>() * FORMER_HEIGHT;
    let rect = |x: f64, y: f64, w: f64, h: f64| Plan::Rect { at: [x, y], size: [w, h] };
    let shafts = [
        rect(-0.75, 0.0, 0.2, 0.2),
        // Half outside the slab.
        rect(-2.0, 1.0, 0.4, 0.4),
        // Side by side.
        rect(-1.2, -1.5, 0.2, 0.2),
        rect(-1.0, -1.5, 0.2, 0.2),
        // Across each other.
        rect(1.5, 0.8, 0.2, 0.2),
        rect(1.6, 0.9, 0.2, 0.2),
        Plan::Round { at: [0.5, 1.5], radius: 0.1 },
    ];
    let counted_twice = (0.2 * 0.4 + 0.1 * 0.1) * THICKNESS;
    for (body, what) in [
        (Body::LShaped, "L-shaped slab"),
        (Body::Brep, "BREP slab"),
        (Body::BrepReversed, "BREP slab facing inward"),
    ] {
        let model = with_formers(&with_shafts(&slab(body, squares[0][2]), &shafts), &formers(&squares[1..]));
        let result = processed(&model, what);
        let expected = outline_area(body) * THICKNESS - shafts_volume(&result, &shafts) + counted_twice - enclosed;
        assert_volume(what, &result, expected);
    }
}

/// At low quality these three shafts alone leave the BREP slab open. A cavity cannot be told
/// from a solid in an open slab, so there the former is cut with the shafts,
/// and that cut comes out closed.
#[test]
fn a_former_among_shafts_that_leave_the_slab_open_is_cut_with_them_14136() {
    const SIDE: f64 = 0.2;
    let shafts = [[-1.5, -0.9], [-1.2, -0.9], [-0.9, -0.6]].map(|at| Plan::Round { at, radius: RADIUS });
    let what = "BREP slab with three shafts";
    let model = with_shafts(&slab(Body::Brep, SIDE), &shafts);
    let result = processed_at(TessellationQuality::Low, &model, what);
    let expected = outline_area(Body::Brep) * THICKNESS - shafts_volume(&result, &shafts) - SIDE * SIDE * FORMER_HEIGHT;
    assert_volume(what, &result, expected);
}

/// Shafts 50 mm from each other and from the inner corner of the L.
#[test]
fn shafts_beside_an_enclosed_opening_are_cut_exactly_14136() {
    let shafts = [
        [-1.2, -1.2, 0.4, 0.4],
        [-0.75, -1.2, 0.4, 0.4],
        [1.7, -1.0, 0.4, 0.6],
        [1.0, 1.0, 0.3, 0.3],
        [-1.5, 1.6, 0.6, 0.5],
    ]
    .map(|[x, y, w, h]| Plan::Rect { at: [x, y], size: [w, h] });
    let result = processed(&with_shafts(&slab(Body::LShaped, 0.5), &shafts), "L-shaped slab with shafts");
    let through = shafts_volume(&result, &shafts);
    let expected = outline_area(Body::LShaped) * THICKNESS - through - 0.25 * FORMER_HEIGHT;
    assert_volume("L-shaped slab with shafts", &result, expected);
    let expected = 2.0 * (outline_area(Body::LShaped) - through / THICKNESS);
    let faces = face_area(&result, 2);
    assert!((faces - expected).abs() < 1.0e-3, "L-shaped slab with shafts: face area {faces}, expected {expected}");
}
