// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The integer key has to split edges into lines exactly as the rational one.

use super::*;
use crate::mesh_check::bits_zero_folded;

fn edges(points: &[[f32; 3]]) -> Vec<Edge> {
    let keys: Vec<_> = points.iter().map(|&p| bits_zero_folded(p)).collect();
    let mut edges = Vec::new();
    for (i, &a) in keys.iter().enumerate() {
        for &b in &keys[i + 1..] {
            if a != b {
                edges.extend([(a, b), (b, a)]);
            }
        }
    }
    edges
}

/// Whether every pair of edges agrees on both keys, and how many pairs of
/// different edges share a line that is not parallel to an axis.
fn compare(points: &[[f32; 3]]) -> usize {
    let edges = edges(points);
    let fast = Lines::of(edges.iter().map(|(a, b)| (a, b)));
    assert!(fast.unit.is_some(), "{points:?} leaves i128");
    let exact = Lines { unit: None };
    let keys: Vec<_> = edges
        .iter()
        .map(|&e| (fast.line(e), exact.line(e)))
        .collect();
    let mut shared = 0;
    for (i, (f, e)) in keys.iter().enumerate() {
        assert_eq!(f.axis(), e.axis());
        for (g, h) in &keys[i + 1..] {
            assert_eq!(f == g, e == h, "{f:?} {g:?}");
            shared += usize::from(f == g && matches!(f, Line::Lattice(..)));
        }
    }
    shared
}

#[test]
fn collinear_points_share_a_line_in_both_keys() {
    // Five points on one line, one a single f32 step beside it, one far away.
    let on = |t: f32| [1. + 3. * t, -2. + 0.5 * t, 0.25 - 7. * t];
    let mut points: Vec<_> = [0., 0.5, 1., 2., -4.].map(on).to_vec();
    points.push([4., (-1.5f32).next_up(), -6.75]);
    points.push([8192.125, 1. / 3., 0.1]);
    // Ten chords of the five points, in both directions, are on one line. Ten
    // of the eleven others are alone with their reverse. The step is an axis.
    assert_eq!(compare(&points), 20 * 19 / 2 + 10);
}

#[test]
fn random_and_noisy_coordinates_give_the_same_lines() {
    let mut state = 0x9e37_79b9_7f4a_7c15u64;
    let mut next = || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state
    };
    for round in 0..200 {
        let points: Vec<[f32; 3]> = (0..8)
            .map(|_| {
                std::array::from_fn(|_| {
                    let n = next();
                    match (round % 4, n % 5) {
                        // A small grid has many collinear triples.
                        (0, _) => (n % 4) as f32,
                        (1, _) => (n % 7) as f32 / 3.,
                        // Rounding noise beside building coordinates.
                        (2, 0) => 3.1e-14,
                        _ => ((n >> 20) as f64 / (1u64 << 31) as f64 - 4096.) as f32,
                    }
                })
            })
            .collect();
        let _ = compare(&points);
    }
}

#[test]
fn coordinates_past_the_integer_range_fall_back_to_fractions() {
    let points = [[0., 0., 0.], [1e30, 1e30, 1e-30], [2e30, 2e30, 2e-30]];
    let edges = edges(&points);
    let lines = Lines::of(edges.iter().map(|(a, b)| (a, b)));
    assert!(lines.unit.is_none());
    let first = lines.line(edges[0]);
    assert!(matches!(first, Line::Sloped(..)));
    assert!(edges.iter().all(|&e| lines.line(e) == first));
}
