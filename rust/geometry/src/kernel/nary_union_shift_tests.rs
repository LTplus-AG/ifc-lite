// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14824: which corner moves make a union of openings unusable.

use super::*;
use nalgebra::{Point3, Vector3};

/// Outward-wound box from `min` to `max`.
fn boxed(min: [f64; 3], max: [f64; 3]) -> Mesh {
    let c = |i: usize| {
        Point3::new([min[0], max[0]][i & 1], [min[1], max[1]][(i >> 1) & 1], [min[2], max[2]][i >> 2])
    };
    let mut m = Mesh::new();
    for f in [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] {
        let base = m.vertex_count() as u32;
        for i in f {
            m.add_vertex(c(i), Vector3::z());
        }
        m.add_triangle(base, base + 1, base + 2);
        m.add_triangle(base, base + 2, base + 3);
    }
    m
}

/// Two overlapping boxes whose lower faces lie `steps` grid steps apart, `y` from the
/// origin. Reconciling them moves the corners of one by exactly that much.
fn pair(y: f64, steps: f64) -> [Mesh; 2] {
    let boxes = [
        boxed([0.0, y, 0.0], [2.0, y + 1.0, 1.0]),
        boxed([1.0, y + steps * SNAP_GRID, 0.25], [3.0, y + 1.5, 0.75]),
    ];
    let lowest = |m: &Mesh| m.positions.chunks_exact(3).map(|p| f64::from(p[1])).fold(f64::INFINITY, f64::min);
    assert_eq!(lowest(&boxes[1]) - lowest(&boxes[0]), steps * SNAP_GRID, "f32 cannot hold {steps} steps at {y} m");
    boxes
}

fn usable(y: f64, steps: f64) -> bool {
    let [a, b] = pair(y, steps);
    let [ab, ba] = [[&a, &b], [&b, &a]].map(|order| {
        let union = union_many_unshifted(&order);
        assert!(union.as_ref().is_none_or(|m| survives_consolidation_closed(m)), "a usable union is closed");
        // The other callers keep the union, however far a corner moved.
        assert!(survives_consolidation_closed(&union_many(&order)));
        union.is_some()
    });
    assert_eq!(ab, ba, "the order of the openings must not decide");
    ab
}

#[test]
fn a_union_that_moves_a_corner_beyond_rounding_is_unusable_14824() {
    // One metre out an f32 step is far below the grid, so the limit is two grid steps.
    assert!(usable(1.0, 1.0));
    assert!(usable(1.0, 2.0));
    assert!(!usable(1.0, 3.0));
    assert!(!usable(1.0, 8.0));
}

#[test]
fn the_allowed_move_grows_with_the_distance_from_the_origin_14824() {
    // 200 m out it is five grid steps.
    assert!(usable(200.0, 5.0));
    assert!(!usable(200.0, 6.0));
    // From 512 m on, one f32 step is four grid steps, more than the limit near the origin.
    // Two of them are as far as a corner is ever moved, and still rounding.
    assert!(usable(600.0, 4.0));
    assert!(usable(600.0, 8.0));
}

#[test]
fn another_order_is_tried_when_the_first_moves_a_corner_too_far_14824() {
    // Lower faces 2, 0 and 4 grid steps up: aligned in this order, a corner moves by more
    // than two steps, although the union closes. Starting with the last box it does not.
    let at = |x: [f64; 2], steps: f64, top: f64| boxed([x[0], 1.0 + steps * SNAP_GRID, 1.0], [x[1], top, 2.0]);
    let boxes = [at([0.0, 2.0], 2.0, 2.0), at([1.0, 3.0], 0.0, 2.5), at([1.5, 4.0], 4.0, 1.5)];
    let order = [&boxes[0], &boxes[1], &boxes[2]];
    assert!(survives_consolidation_closed(&attempt(&order, true, false).expect("no limit")));
    assert!(attempt(&order, true, true).is_none(), "the first order must need the retry");
    assert!(union_many_unshifted(&order).is_some_and(|m| survives_consolidation_closed(&m)));
}
