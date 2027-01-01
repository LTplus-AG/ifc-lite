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

fn normalize_partition(mut groups: Vec<(usize, Vec<u32>)>) -> Vec<(usize, Vec<u32>)> {
    for (_, members) in &mut groups {
        members.sort_unstable();
    }
    groups.sort_unstable();
    groups
}

fn exact_partition(edges: &[Edge]) -> Vec<(usize, Vec<u32>)> {
    let exact = Lines { unit: None };
    let mut keys: Vec<(Line, Vec<u32>)> = Vec::new();
    for (idx, &edge) in edges.iter().enumerate() {
        let key = exact.line(edge);
        if let Some((_, members)) = keys.iter_mut().find(|(k, _)| *k == key) {
            members.push(idx as u32);
        } else {
            keys.push((key, vec![idx as u32]));
        }
    }
    normalize_partition(keys.into_iter().map(|(k, m)| (k.axis(), m)).collect())
}

#[test]
fn group_matches_exact_rational_partition() {
    let on = |t: f32| [1. + 3. * t, -2. + 0.5 * t, 0.25 - 7. * t];
    let mut points: Vec<_> = [0., 0.5, 1., 2., -4.].map(on).to_vec();
    points.push([4., (-1.5f32).next_up(), -6.75]);
    points.push([8192.125, 1. / 3., 0.1]);
    // Axis-aligned chords along X, Y, and Z.
    points.push([0., 0., 0.]);
    points.push([5., 0., 0.]);
    points.push([0., 5., 0.]);
    points.push([0., 0., 5.]);
    let edges = edges(&points);
    assert_eq!(normalize_partition(group(&edges)), exact_partition(&edges));
}

#[test]
fn group_rational_handles_outlier_and_colliding_fingerprints() {
    let mut test_edges: Vec<Edge> = Vec::new();
    // 64 distinct sloped lines whose exact BigRational slope and intercept all
    // round to the same f64 values, forcing one equal-fingerprint run in group_rational.
    let mut expected_fp = None;
    for k in 1..=64u32 {
        let a = bits_zero_folded([(k as f32) * 1e-30, 1.0, 0.0]);
        let b = bits_zero_folded([1e30, 2.0, 0.0]);
        let fp = sloped_fingerprint(0, &sloped(0, [1, 2], (a, b)));
        assert_eq!(*expected_fp.get_or_insert(fp), fp);
        test_edges.push((a, b));
        test_edges.push((b, a));
    }
    // Normal-scale collinear pair and axis-aligned edge alongside the wide-scale outlier run.
    let p0 = bits_zero_folded([0.0, 0.0, 0.0]);
    let p1 = bits_zero_folded([1.0, 2.0, 3.0]);
    let p2 = bits_zero_folded([2.0, 4.0, 6.0]);
    let p3 = bits_zero_folded([3.0, 6.0, 9.0]);
    let a0 = bits_zero_folded([1.0, 2.0, 0.0]);
    let a1 = bits_zero_folded([1.0, 2.0, 5.0]);
    test_edges.extend([(p0, p1), (p2, p3), (a0, a1), (a1, a0)]);

    assert_eq!(normalize_partition(group(&test_edges)), exact_partition(&test_edges));
}
