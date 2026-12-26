// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The nearest place against a dense scan of the same curve (#14574).

use super::*;

fn length(v: [f64; 3]) -> f64 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

/// The curve at `t`, by the basis functions' own recurrence and the plain sum of
/// weighted points. It shares nothing with the search. Weights are taken relative
/// to the heaviest that counts at `t`, so the smallest number does not vanish.
fn at(degree: usize, points: &[Control], knots: &[f64], t: f64) -> [f64; 3] {
    let k = (degree..points.len()).rev().find(|&k| knots[k] <= t && knots[k] < knots[k + 1]).unwrap();
    fn basis(i: usize, degree: usize, knots: &[f64], t: f64, k: usize) -> f64 {
        if degree == 0 {
            return if i == k { 1.0 } else { 0.0 };
        }
        let part = |rise: f64, width: f64, i: usize| {
            if width > 0.0 { rise / width * basis(i, degree - 1, knots, t, k) } else { 0.0 }
        };
        part(t - knots[i], knots[i + degree] - knots[i], i)
            + part(knots[i + degree + 1] - t, knots[i + degree + 1] - knots[i + 1], i + 1)
    }
    let parts: Vec<_> = (k - degree..=k).map(|i| (basis(i, degree, knots, t, k), points[i])).filter(|part| part.0 > 0.0).collect();
    let heaviest = parts.iter().map(|&(_, (_, weight))| weight).fold(0.0, f64::max);
    let mut sum = [0.0; 4];
    for (part, (point, weight)) in parts {
        let share = part * (weight / heaviest);
        for c in 0..3 {
            sum[c] += share * point[c];
        }
        sum[3] += share;
    }
    [sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3]]
}

/// Degrees 1 to 6, uneven knots, weights over three decades, stretched and flat
/// shapes, and curves far from the origin. A small fixed generator, no clock.
#[test]
fn no_curve_comes_nearer_than_the_place_found() {
    let mut state = 9_u64;
    let mut random = move || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state >> 11) as f64 / (1_u64 << 53) as f64
    };
    for case in 0..240 {
        let degree = 1 + case % 6;
        let count = degree + 1 + (random() * 5.0) as usize;
        let far = if case % 5 == 0 { 1e6 } else { 0.0 };
        let narrow = if case % 3 == 0 { 0.01 } else { 10.0 };
        let mut points: Vec<Control> = (0..count)
            .map(|_| {
                let weight = if case % 2 == 0 { 1.0 } else { 10.0_f64.powf(random() * 3.0 - 1.5) };
                ([far + 10.0 * random(), far + narrow * random(), 10.0 * random()], weight)
            })
            .collect();
        let mut knots = vec![0.0; degree + 1];
        for i in degree + 1..count {
            knots.push(knots[i - 1] + 10.0_f64.powf(-3.0 * random()));
        }
        let end = knots[count - 1] + 0.01 + random();
        knots.extend(vec![end; degree + 1]);

        let on_curve = case % 4 < 2;
        let mut target = at(degree, &points, &knots, end * random());
        if !on_curve {
            target = target.map(|c| c + 10.0 * (random() - 0.5));
        }
        for (point, _) in &mut points {
            *point = std::array::from_fn(|i| point[i] - target[i]);
        }
        let spans: Vec<usize> = (degree..count).collect();
        let (t, capped) = nearest_place(degree, &points, &knots, &spans, MAX_WORK).unwrap();
        let found = length(at(degree, &points, &knots, t));
        let nearest = if on_curve {
            0.0
        } else {
            (0..=400).map(|i| length(at(degree, &points, &knots, end * f64::from(i) / 400.0))).fold(f64::INFINITY, f64::min)
        };
        let rounding = if far > 0.0 { 1e-6 } else { 1e-8 };
        assert!(!capped && found <= nearest + rounding, "case {case}: {found} but {nearest}, capped {capped}");
    }
}

/// Points on the x axis with their weights, seen from `target`.
fn line(xs: &[f64], weights: &[f64], target: f64) -> Vec<Control> {
    xs.iter().zip(weights).map(|(&x, &weight)| ([x - target, 0.0, 0.0], weight)).collect()
}

fn whole(degree: usize, points: &[Control], knots: &[f64]) -> (f64, bool) {
    let spans: Vec<usize> = (degree..points.len()).collect();
    nearest_place(degree, points, knots, &spans, MAX_WORK).unwrap()
}

/// A heavy point elsewhere on the curve leaves the light spans as they are.
#[test]
fn a_heavy_point_does_not_flatten_another_span() {
    for weights in [[1e-23, 1e-23, 1e300], [1e-300, 1e-300, 1e308], [1.0, 1.0, 1.0]] {
        let (t, capped) = whole(1, &line(&[0.0, 1.0, 2.0], &weights, 0.2), &[0.0, 0.0, 1.0, 2.0, 2.0]);
        assert!(!capped && (t - 0.2).abs() < 1e-9, "{weights:?}: {t}, capped {capped}");
    }
}

/// Nor does one far away, though it lies in the next span.
#[test]
fn a_point_far_away_does_not_blur_another_span() {
    for far in [1e3, 1e9, 1e15, 1e200, 1e307] {
        for (xs, want) in [([0.0, 1.0, far], 0.2), ([-far, 0.0, 1.0], 1.2)] {
            let (t, capped) = whole(1, &line(&xs, &[1.0; 3], 0.2), &[0.0, 0.0, 1.0, 2.0, 2.0]);
            assert!(!capped && (t - want).abs() < 1e-9, "{far}: {t}, not {want}, capped {capped}");
        }
    }
}

/// The curve passes the target on its way in from afar, and again after it.
#[test]
fn the_first_pass_counts_in_a_large_span_too() {
    for far in [1e3, 1e9] {
        let (t, capped) = whole(1, &line(&[far, 0.0, 1.0], &[1.0; 3], 0.2), &[0.0, 0.0, 1.0, 2.0, 2.0]);
        assert!(!capped && (t - (1.0 - 0.2 / far)).abs() < 1e-13, "{far}: {t}, capped {capped}");
    }
}

/// A place in a small span comes near, but only one next to far points is the
/// point itself. The small span must not decide for the large ones.
#[test]
fn an_exact_place_beside_far_points_is_not_equal_to_a_near_one() {
    for far in [1e3, 2.0_f64.powi(44), 1e18, 1e200] {
        let points = [[1.0, 0.0], [0.0, 1.0], [-far, 1.0], [0.0, 0.0], [0.0, -far]].map(|[x, y]| ([x, y, 0.0], 1.0));
        assert_eq!(whole(1, &points, &[0.0, 0.0, 1.0, 2.0, 3.0, 4.0, 4.0]), (3.0, false), "{far}");
    }
}

/// The last span crosses the target between two places only 8 apart, which is
/// nothing beside its own size but more than the distance found before.
#[test]
fn a_crossing_inside_one_place_of_a_large_span_is_found() {
    for (far, want) in [(2.0_f64.powi(20), 2.5 + 2.0_f64.powi(-19)), (2.0_f64.powi(50), 2.5 + 2.0_f64.powi(-49))] {
        let points = [[0.0, 1.0], [0.0, 2.0], [-far - 4.0, 0.0], [far - 4.0, 0.0]].map(|[x, y]| ([x, y, 0.0], 1.0));
        assert_eq!(at(1, &points, &[0.0, 0.0, 1.0, 2.0, 3.0, 3.0], want), [0.0; 3]);
        assert_eq!(whole(1, &points, &[0.0, 0.0, 1.0, 2.0, 3.0, 3.0]), (want, false), "{far}");
    }
}

/// The end of a large span is known exactly: it is near, but not the point.
#[test]
fn an_exact_crossing_beats_the_near_end_of_a_large_span() {
    let far = 2.0_f64.powi(50);
    for near in [1e-3, 1.0] {
        let points = [[0.0, near], [-far, 0.0], [far, 0.0], [0.0, near]].map(|[x, y]| ([x, y, 0.0], 1.0));
        assert_eq!(whole(1, &points, &[0.0, 0.0, 1.0, 2.0, 3.0, 3.0]), (1.5, false), "{near}");
    }
}

/// Sizes no single unit can hold, and a target beside the curve.
#[test]
fn a_small_span_is_searched_beside_a_huge_one() {
    for small in [1.0, 1e-20, 1e-300, 1e-320] {
        for beside in [0.0, 0.5] {
            for huge in [1e10, 1e307] {
                let points = [0.0, small, huge].map(|x| ([x - 0.25 * small, beside * small, 0.0], 1.0));
                let (t, capped) = whole(1, &points, &[0.0, 0.0, 1.0, 2.0, 2.0]);
                // Beside the curve many places are equally near, and the smallest
                // numbers have few digits of their own.
                assert!(!capped && (t - 0.25).abs() < 1e-3, "{small}, {beside}, {huge}: {t}, capped {capped}");
            }
        }
    }
}

/// At the middle knot the heavy outer points vanish, and the light ones lie at
/// 1 : 2 to each other however light they are, down to the smallest number.
#[test]
fn light_points_keep_their_ratio_beside_heavy_ones() {
    let knots = [0.0, 0.0, 0.0, 1.0, 2.0, 2.0, 2.0];
    let (large, least) = (2.0_f64.powi(500), f64::from_bits(1));
    let scale = 2.0_f64.powi(512);
    let weights = [(1.0, 1.0), (1e160, 1.0), (1e300, 1e-200), (large, least), (large * scale, least * scale), (f64::MAX, least)];
    for (heavy, light) in weights {
        let points = [([0.0, 0.125, 0.0], heavy), ([-2.0, 0.0, 0.0], light), ([1.0, 0.0, 0.0], 2.0 * light), ([2.0, 1.0, 0.0], heavy)];
        assert_eq!(at(2, &points, &knots, 1.0), [0.0; 3]);
        assert_eq!(whole(2, &points, &knots), (1.0, false), "{heavy}, {light}");
    }
}

/// At the knot the heavy point has a share of about 2^-32, so it counts as much as
/// the light one. Taken as one less the other share, it would count for more.
#[test]
fn a_small_share_of_a_heavy_point_is_not_rounded() {
    let (knot, far) = (2.0_f64.powi(52), 2.0_f64.powi(32) + 511.0);
    let knots = [knot - far, knot - far, knot - far, knot, knot + 1.0, knot + 1.0, knot + 1.0];
    let points = [([0.0, 0.001, 0.0], 1.0), ([-1e5, 0.0, 0.0], far), ([1e5, 0.0, 0.0], 1.0), ([0.0, 1e5, 0.0], 1.0)];
    assert_eq!(at(2, &points, &knots, knot), [0.0; 3]);
    assert_eq!(whole(2, &points, &knots), (knot, false));
}

/// Weights and knot distances over the whole range of numbers. Every target is a
/// place on the curve, and equal factors on all weights change nothing.
#[test]
fn weights_and_knots_of_mixed_size_find_the_place() {
    let mut state = 77_u64;
    let mut random = move || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state >> 11) as f64 / (1_u64 << 53) as f64
    };
    for case in 0..240 {
        let degree = 1 + case % 5;
        let count = degree + 2 + (random() * 4.0) as usize;
        let mut points: Vec<Control> = (0..count)
            .map(|_| (std::array::from_fn(|_| random() - 0.5), 2.0_f64.powf(random() * 1000.0 - 500.0)))
            .collect();
        let mut knots = vec![0.0; degree + 1];
        for i in degree + 1..count {
            // A small increment at a large knot must not create a discontinuity.
            let next = knots[i - 1] + 2.0_f64.powf(random() * 60.0 - 30.0);
            knots.push(next.max(knots[i - 1].next_up()));
        }
        let end = (knots[count - 1] + 2.0_f64.powf(random() * 60.0 - 30.0)).max(knots[count - 1].next_up());
        knots.extend(vec![end; degree + 1]);
        // A knot inside the curve, or anywhere in one of its spans.
        let k = degree + (random() * (count - degree) as f64) as usize;
        let t = if case % 2 == 0 { knots[k] } else { knots[k] + random() * (knots[k + 1] - knots[k]) };
        let target = at(degree, &points, &knots, t);
        for (point, _) in &mut points {
            *point = std::array::from_fn(|i| point[i] - target[i]);
        }
        let found = whole(degree, &points, &knots);
        let off = length(at(degree, &points, &knots, found.0));
        assert!(!found.1 && off < 1e-9, "case {case}: {off} at {found:?}, not {t}");
        for scale in [2.0_f64.powi(-500), 2.0_f64.powi(500)] {
            let scaled: Vec<Control> = points.iter().map(|&(at, weight)| (at, weight * scale)).collect();
            assert_eq!(whole(degree, &scaled, &knots), found, "case {case}, scaled by {scale}");
        }
    }
}

#[test]
fn knots_too_far_apart_to_subtract_are_searched() {
    let points = line(&[-1.0, 1.0], &[1.0; 2], 0.0);
    assert_eq!(whole(1, &points, &[-1e308, -1e308, 1e308, 1e308]), (0.0, false));
}

#[test]
fn coordinates_of_any_size_find_the_same_place() {
    for size in [1e-300, 1e-200, 1.0, 1e200, 1e307] {
        let (t, capped) = whole(1, &line(&[0.0, size], &[1.0; 2], 0.25 * size), &[0.0, 0.0, 1.0, 1.0]);
        assert!(!capped && (t - 0.25).abs() < 1e-9, "{size}: {t}, capped {capped}");
    }
}

/// Nine parameters apart, the rounded middle is not half way.
#[test]
fn a_rounded_middle_keeps_its_own_place() {
    let a = 2.0_f64.powi(50);
    assert_eq!(whole(1, &line(&[0.0, 9.0], &[1.0; 2], 5.0), &[a, a, a + 2.25, a + 2.25]), (a + 1.25, false));
}

/// The start is as near as the end, but for less than the allowance.
#[test]
fn the_first_of_equally_near_places_off_the_curve_is_kept() {
    let points = [([1.0 + 5e-10, 0.0, 0.0], 1.0), ([2.0, 1.0, 0.0], 1.0), ([1.0, 0.0, 0.0], 1.0)];
    assert_eq!(whole(1, &points, &[0.0, 0.0, 1.0, 2.0, 2.0]), (0.0, false));
}

#[test]
fn a_search_cut_short_keeps_the_nearest_end_it_saw() {
    let points = line(&[1.0, -0.5], &[1.0; 2], 0.0);
    assert_eq!(nearest_place(1, &points, &[0.0, 0.0, 1.0, 1.0], &[1], 4), Some((1.0, true)));
}

/// Work left over is never negative, and a search says so when it needs more.
#[test]
fn a_search_reports_being_cut_short_exactly_when_it_is() {
    let points = line(&[-21.6, 145.4, -164.3, 49.4], &[1.0; 4], 0.0);
    let knots = [0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0];
    let search = |work| nearest_place(3, &points, &knots, &[3], work).unwrap();
    let enough = (0..MAX_WORK).find(|&work| !search(work).1).unwrap();
    assert!((100..10_000).contains(&enough), "{enough}");
    let complete = search(MAX_WORK);
    assert!((enough..enough + 200).all(|work| search(work) == complete));
}

// #14574, PR #15179. Each interior break has multiplicity equal to the degree.
fn bezier_chain(degree: usize, start: f64, points: &[Control]) -> Option<(f64, bool)> {
    let n = (points.len() - 1) / degree;
    let mut knots = vec![start];
    for i in 0..=n {
        knots.extend(std::iter::repeat_n(start + i as f64, degree));
    }
    knots.push(start + n as f64);
    let spans: Vec<_> = (1..=n).map(|i| i * degree).collect();
    nearest_place(degree, points, &knots, &spans, MAX_WORK)
}

#[test]
fn cancellation_in_x_does_not_erase_the_y_offset() {
    let f = 2.0_f64.powi(50);
    let points = [[-f, 1.0], [f, 1.0], [0.0, 0.0]].map(|[x, y]| ([x, y, 0.0], 1.0));
    assert_eq!(bezier_chain(1, 0.0, &points), Some((2.0, false)));
}

#[test]
fn a_chord_crossing_between_adjacent_knots_is_not_a_curve_hit() {
    let k = 2.0_f64.powi(52);
    // x = 2u - 1, y = 4u(1-u). Where x vanishes, y = 1.
    let points = [[-1.0, 0.0], [0.0, 2.0], [1.0, 0.0], [1.0, -1.0], [0.0, 0.0]]
        .map(|[x, y]| ([x, y, 0.0], 1.0));
    assert_eq!(bezier_chain(2, k, &points), Some((k + 2.0, false)));
}

#[test]
fn an_unrepresentable_first_crossing_cannot_be_replaced_by_a_later_hit() {
    let k = 2.0_f64.powi(52);
    // Neither neighbour of K + 1.5 is within tolerance. Refuse this trim.
    let points = [[0.0, 0.25], [1.0, 0.0], [-1.0, 0.0], [0.0, 0.0]].map(|[x, y]| ([x, y, 0.0], 1.0));
    assert_eq!(bezier_chain(1, k, &points), None);
}

#[test]
fn a_tiny_weight_still_lifts_a_quadratic_above_its_chord() {
    let heavy = 2.0_f64.powi(512);
    let mut points = [[-1.0, 0.0], [0.0, 2.0_f64.powi(1020)], [1.0, 0.0], [1.0, -1.0], [0.0, 0.0]]
        .map(|[x, y]| ([x, y, 0.0], heavy));
    points[1].1 = 2.0_f64.powi(-511);
    assert_eq!(bezier_chain(2, 0.0, &points), Some((2.0, false)));
}

/// #14574. Compare every returned parameter against an independent Cox–de
/// Boor scan in units of the model scale so the oracle itself cannot overflow.
/// Include each distinct knot exactly, even where a short span meets a long one.
#[test]
fn dense_oracle_over_repeated_knots_weights_and_coordinate_scales() {
    let mut seed = 14574_u64;
    let mut rand = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed >> 11) as f64 / (1_u64 << 53) as f64
    };
    for case in 0..96 {
        let degree = 1 + case % 6;
        let mut knots = vec![0.0; degree + 1];
        for i in 1..=3 {
            let multiplicity = if i == 2 { degree } else { 1 + (rand() * degree as f64) as usize };
            let t = *knots.last().unwrap() + 0.25 + rand();
            knots.extend(std::iter::repeat_n(t, multiplicity));
        }
        let n = knots.len();
        knots.extend(std::iter::repeat_n(knots[n - 1] + 1.0, degree + 1));
        let spans: Vec<_> = (degree..n).filter(|&k| knots[k] < knots[k+1]).collect();
        let controls: Vec<Control> = (0..n).map(|_| {
            let w = 2.0_f64.powf(12.0 * rand() - 6.0);
            (std::array::from_fn(|_| 2.0 * rand() - 1.0), w)
        }).collect();
        let distance = |t| length(at(degree, &controls, &knots, t));
        let mut minimum = f64::INFINITY;
        for &k in &spans {
            for i in 0..=512 {
                let t = knots[k] + (knots[k+1] - knots[k]) * (f64::from(i) / 512.0);
                minimum = minimum.min(distance(t));
            }
        }
        for exponent in [-1000, 0, 1000] {
            let scale = 2.0_f64.powi(exponent);
            let scaled: Vec<_> = controls.iter().map(|&(p,w)| (p.map(|x| x * scale), w)).collect();
            let (t, capped) = nearest_place(degree, &scaled, &knots, &spans, MAX_WORK)
                .unwrap_or_else(|| panic!("case {case} at 2^{exponent} was refused"));
            let k = *spans.iter().rev().find(|&&k| knots[k] <= t).unwrap();
            let far = controls[k-degree..=k].iter().flat_map(|(p,_)| p).map(|c| c.abs()).fold(0.0, f64::max);
            let found = distance(t);
            assert!(!capped && found <= minimum * (1.0 + REL) + ABS * far,
                "case {case} at 2^{exponent}: {found} at {t}, scan {minimum}, capped {capped}");
        }
    }
}

#[test]
fn incomplete_or_discontinuous_domains_are_refused() {
    let points = line(&[-2.0, 0.0, 3.0, 4.0], &[1.0; 4], 0.0);
    let knots = [0.0, 0.0, 1.0, 1.0, 2.0, 2.0];
    assert!(nearest_place(1, &points, &knots, &[1, 3], MAX_WORK).is_none());
    let knots = [0.0, 0.0, 1.0, 1.5, 2.0, 2.0];
    assert!(nearest_place(1, &points, &knots, &[2, 3], MAX_WORK).is_none());
    assert!(nearest_place(1, &points, &knots, &[1, 2, 3, 99], MAX_WORK).is_none());
}
