// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{simplify_2d_collinear, weld_near_coincident_2d_tracked, Welded};
use nalgebra::Point2;

fn square() -> Vec<Point2<f64>> {
    vec![
        Point2::new(0.0, 0.0),
        Point2::new(2.0, 0.0),
        Point2::new(2.0, 2.0),
        Point2::new(0.0, 2.0),
    ]
}

fn collinear_ring(n: usize) -> Vec<Point2<f64>> {
    (0..n).map(|i| Point2::new(i as f64, 0.0)).collect()
}

#[test]
fn issue_6537_canonical_ring_simplifier_preserves_corners_and_order() {
    let corners = square();
    assert_eq!(simplify_2d_collinear(&corners), corners);
    let mut with_phantom = corners.clone();
    with_phantom.insert(1, Point2::new(1.0, 0.0));
    assert_eq!(simplify_2d_collinear(&with_phantom), corners);
    // The existing sequential sweep retains the last two collinear vertices.
    // Counter instrumentation must not change this degenerate-ring result.
    let line = collinear_ring(6);
    assert_eq!(simplify_2d_collinear(&line), line[4..]);
    for n in 0..4 {
        assert_eq!(simplify_2d_collinear(&corners[..n]), corners[..n]);
    }
}

#[cfg(feature = "opening-perf-trace")]
mod work_counters {
    use super::*;
    use crate::opening_perf_trace::take;

    #[cfg(feature = "opening-perf-trace")]
    #[test]
    fn issue_6537_short_rings_record_calls_without_search_work() {
        let ring = square();
        for n in 0..4 {
            take();
            assert_eq!(simplify_2d_collinear(&ring[..n]), ring[..n]);
            let c = take();
            assert_eq!(c.ring_simplifier_calls, 1);
            assert_eq!(c.ring_simplifier_input_vertices, n as u64);
            assert_eq!(c.ring_simplifier_sweeps, 0);
            assert_eq!(c.ring_simplifier_live_vertex_visits, 0);
            assert_eq!(c.ring_simplifier_prev_probes, 0);
            assert_eq!(c.ring_simplifier_next_probes, 0);
            assert_eq!(c.ring_simplifier_removals, 0);
            assert_eq!(c.ring_simplifier_max_prev_probe_distance, 0);
            assert_eq!(c.ring_simplifier_max_next_probe_distance, 0);
        }
    }

    #[cfg(feature = "opening-perf-trace")]
    #[test]
    fn issue_6537_live_square_visits_probe_both_adjacent_neighbours() {
        take();
        let ring = square();
        assert_eq!(simplify_2d_collinear(&ring), ring);
        let c = take();
        assert_eq!(c.ring_simplifier_calls, 1);
        assert_eq!(c.ring_simplifier_input_vertices, 4);
        assert_eq!(c.ring_simplifier_sweeps, 1);
        assert_eq!(c.ring_simplifier_live_vertex_visits, 4);
        assert_eq!(c.ring_simplifier_prev_probes, 4);
        assert_eq!(c.ring_simplifier_next_probes, 4);
        assert_eq!(c.ring_simplifier_removals, 0);
        assert_eq!(c.ring_simplifier_max_prev_probe_distance, 1);
        assert_eq!(c.ring_simplifier_max_next_probe_distance, 1);
    }

    #[cfg(feature = "opening-perf-trace")]
    #[test]
    fn issue_6537_collinear_ring_counts_actual_quadratic_neighbour_probes() {
        for n in [4, 6, 32, 64] {
            take();
            let ring = collinear_ring(n);
            assert_eq!(simplify_2d_collinear(&ring), ring[n - 2..]);
            let c = take();
            let n = n as u64;
            assert_eq!(c.ring_simplifier_calls, 1);
            assert_eq!(c.ring_simplifier_input_vertices, n);
            assert_eq!(c.ring_simplifier_sweeps, 2);
            assert_eq!(c.ring_simplifier_live_vertex_visits, n + 2);
            assert_eq!(c.ring_simplifier_removals, n - 2);
            // First sweep: prev distances 1..n-1, then 1; next distances
            // 1 repeated n-1 times, then n-1. The two surviving vertices
            // each probe distances 1 and n-1 on the final unchanged sweep.
            assert_eq!(c.ring_simplifier_prev_probes, n * (n - 1) / 2 + n + 1);
            assert_eq!(c.ring_simplifier_next_probes, 3 * n - 2);
            assert_eq!(c.ring_simplifier_max_prev_probe_distance, n - 1);
            assert_eq!(c.ring_simplifier_max_next_probe_distance, n - 1);
            assert!(c.ring_simplifier_prev_probes >= c.ring_simplifier_live_vertex_visits);
            assert!(c.ring_simplifier_next_probes >= c.ring_simplifier_live_vertex_visits);
        }
    }

    #[cfg(feature = "opening-perf-trace")]
    #[test]
    fn issue_6537_clean_ring_counts_post_weld_vertices() {
        take();
        let ring = [[0.0, 0.0], [0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0]];
        assert_eq!(
            super::super::clean_ring(&ring, 4.0, 1.0),
            Some(square()),
        );
        let c = take();
        assert_eq!(c.ring_simplifier_calls, 1);
        assert_eq!(c.ring_simplifier_input_vertices, 4);
        assert_eq!(c.ring_simplifier_live_vertex_visits, 4);
        assert_eq!(c.ring_simplifier_prev_probes + c.ring_simplifier_next_probes, 8);
        assert_eq!(c.ring_simplifier_removals, 0);
    }

    #[cfg(feature = "opening-perf-trace")]
    #[test]
    fn issue_6537_job_totals_add_work_but_take_maximum_search_distance() {
        take();
        let corners = square();
        let line = collinear_ring(6);
        assert_eq!(simplify_2d_collinear(&line), line[4..]);
        assert_eq!(simplify_2d_collinear(&corners), corners);
        assert_eq!(simplify_2d_collinear(&corners[..3]), corners[..3]);
        let c = take();
        assert_eq!(c.ring_simplifier_calls, 3);
        assert_eq!(c.ring_simplifier_input_vertices, 13);
        assert_eq!(c.ring_simplifier_sweeps, 3);
        assert_eq!(c.ring_simplifier_live_vertex_visits, 12);
        assert_eq!(c.ring_simplifier_prev_probes, 26);
        assert_eq!(c.ring_simplifier_next_probes, 20);
        assert_eq!(c.ring_simplifier_removals, 4);
        assert_eq!(c.ring_simplifier_max_prev_probe_distance, 5);
        assert_eq!(c.ring_simplifier_max_next_probe_distance, 5);
    }
}

/// #8190: the weld reports what it merged from beyond the conform's reach,
/// and only that. `a` is 150 um after the first corner and is recorded;
/// `b`, 50 um after the third, is within `CONFORM_TOL` and is not; the last
/// vertex, 200 um before the first, is recorded as coming before it.
#[test]
fn tracked_weld_reports_only_merges_from_beyond_the_conform_tolerance() {
    let p = nalgebra::Point2::new;
    // A 4 m ring, so the weld runs at its 244 um cap.
    let corners = [p(0.0, 0.0), p(4.0, 0.0), p(4.0, 4.0), p(0.0, 4.0)];
    let (a, b, last) = (p(1.5e-4, 0.0), p(4.0, 4.0 + 5.0e-5), p(0.0, 2.0e-4));
    let ring = [corners[0], a, corners[1], corners[2], b, corners[3], last];
    let (kept, welded) = weld_near_coincident_2d_tracked(&ring);
    assert_eq!(kept, corners);
    assert_eq!(
        welded,
        [
            Welded { kept: corners[0], dropped: a, before: false },
            Welded { kept: corners[0], dropped: last, before: true },
        ]
    );
}

/// #8190 review: the closing merge takes the last kept vertex, and what was
/// merged onto it goes with it: `d1` and `d2` then hang off the first vertex,
/// ahead of it. The restore puts all three back in ring order.
#[test]
fn tracked_weld_re_anchors_what_was_merged_onto_a_last_vertex_the_closing_merge_takes() {
    let p = nalgebra::Point2::new;
    let corners = [p(0.0, 0.0), p(4.0, 0.0), p(4.0, 4.0), p(0.0, 4.0)];
    let (last, d1, d2) = (p(-2.0e-4, 0.0), p(-2.0e-4, 1.5e-4), p(-3.5e-4, 1.5e-4));
    let ring = [corners[0], corners[1], corners[2], corners[3], last, d1, d2];
    let (kept, welded) = weld_near_coincident_2d_tracked(&ring);
    assert_eq!(kept, corners);
    let ahead = |dropped| Welded { kept: corners[0], dropped, before: true };
    assert_eq!(welded, [ahead(d2), ahead(d1), ahead(last)]);
}

/// #8190 review: `d` is merged onto `last` from within `CONFORM_TOL`, and the
/// closing merge then takes `last`. `d` is beyond the tolerance of the first
/// vertex, its neighbour now, and is recorded against it; `last` is not.
#[test]
fn tracked_weld_judges_a_merge_against_the_neighbour_the_closing_merge_leaves_it() {
    let p = nalgebra::Point2::new;
    let (first, last, d) = (p(0.0, 0.0), p(-9.0e-5, -9.0e-5), p(-1.7e-4, -1.8e-4));
    let ring = [first, p(4.0, 0.0), p(4.0, 4.0), p(-4.0, 4.0), p(-4.0, -1.0), last, d];
    let (kept, welded) = weld_near_coincident_2d_tracked(&ring);
    assert_eq!(kept, ring[..5]);
    assert_eq!(welded, [Welded { kept: first, dropped: d, before: true }]);
}

/// #15450: a mitre from (8, 0) to (8 - 1/128, 0.25) crosses the cap's diagonal
/// 244 um short of the corner it ends at. The corner stays, wherever the ring
/// starts and whichever way it runs: the two caps of a wall run opposite ways.
#[test]
fn a_crossing_beside_a_corner_is_merged_onto_the_corner_15450() {
    let p = |x: f32, y: f32| nalgebra::Point2::new(f64::from(x), f64::from(y));
    let (crossing, corner) = (p(7.992_195, 0.249_756_1), p(7.992_187_5, 0.25));
    let mut ring = vec![p(0.0, 0.0), p(8.0, 0.0), crossing, corner, p(0.0, 0.25)];
    for direction in ["along", "against"] {
        for start in 0..ring.len() {
            let (kept, welded) = weld_near_coincident_2d_tracked(&ring);
            assert_eq!(kept.len(), 4, "{direction}, start {start}: {kept:?}");
            assert!(kept.contains(&corner), "{direction}, start {start}: kept {kept:?}");
            let [gone] = welded[..] else { panic!("one merge, got {welded:?}") };
            assert_eq!((gone.kept, gone.dropped), (corner, crossing));
            ring.rotate_left(1);
        }
        ring.reverse();
    }
}

/// #15450 control: two real corners 200 um apart. Neither is a point of the
/// other's edge, so the vertex met first stays, as before.
#[test]
fn of_two_real_corners_the_weld_still_keeps_the_first_15450() {
    let p = nalgebra::Point2::new;
    let (first, second) = (p(4.0, 0.0), p(4.0 + 1.5e-4, 1.5e-4));
    let ring = [p(0.0, 0.0), first, second, p(4.0, 4.0), p(0.0, 4.0)];
    let (kept, welded) = weld_near_coincident_2d_tracked(&ring);
    assert_eq!(kept, [ring[0], first, ring[3], ring[4]]);
    assert_eq!(welded, [Welded { kept: first, dropped: second, before: false }]);
}

/// #15450 control: how far off the edge a point may be to count as a point of it.
/// Within one step of the kernel's grid the corner stays; two steps off, the
/// vertex met first stays, as before.
#[test]
fn a_vertex_off_the_edge_by_more_than_a_grid_step_is_no_crossing_15450() {
    let p = nalgebra::Point2::new;
    let (step, corner) = (1.0 / 65_536.0, p(4.0, 0.0));
    for (off, takes_over) in [(step / 2.0, true), (step * 2.0, false)] {
        let near = p(4.0 - 2.0e-4, -off);
        let ring = [p(0.0, 0.0), near, corner, p(4.0, 4.0), p(0.0, 4.0)];
        let (kept, _) = weld_near_coincident_2d_tracked(&ring);
        let stays = if takes_over { corner } else { near };
        assert_eq!(kept, [ring[0], stays, ring[3], ring[4]], "{off} m off the edge");
    }
}

/// A NaN coordinate makes the shoelace area NaN, and every `<` against NaN is
/// false: the gate used to call such a ring a valid, non-noise region.
#[test]
fn a_ring_with_a_non_finite_area_is_noise() {
    use super::ring_is_noise;
    let p = nalgebra::Point2::new;
    for bad in [f64::NAN, f64::INFINITY] {
        let ring = [p(0.0, 0.0), p(1.0, 0.0), p(0.0, bad)];
        assert!(ring_is_noise(&ring, 10.0, 1.0), "{bad} coordinate");
    }
    // Control: the same finite triangle is a real region.
    assert!(!ring_is_noise(&[p(0.0, 0.0), p(1.0, 0.0), p(0.0, 1.0)], 10.0, 1.0));
}

/// `floor_pow2(x)` is the largest power of two not above `x`, subnormals
/// included: reading only the exponent field gave 2^-1023 for every one.
#[test]
fn floor_pow2_is_exact_and_never_above_its_input() {
    use super::floor_pow2;
    let smallest = f64::from_bits(1);
    assert_eq!(floor_pow2(smallest), smallest);
    assert_eq!(floor_pow2(f64::from_bits(0b1011)), f64::from_bits(0b1000));
    let largest_subnormal = f64::MIN_POSITIVE - smallest;
    assert_eq!(floor_pow2(largest_subnormal), f64::MIN_POSITIVE / 2.0);
    let normal = [
        (f64::MIN_POSITIVE, f64::MIN_POSITIVE),
        (0.75, 0.5),
        (1.0, 1.0),
        (3.0, 2.0),
        (4096.5, 4096.0),
        (1.0e7, 8_388_608.0),
        (f64::MAX, f64::from_bits(2046 << 52)),
    ];
    for (x, expected) in normal {
        assert_eq!(floor_pow2(x), expected, "{x:e}");
    }
    for x in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        assert_eq!(floor_pow2(x), 0.0, "{x}");
    }
}
