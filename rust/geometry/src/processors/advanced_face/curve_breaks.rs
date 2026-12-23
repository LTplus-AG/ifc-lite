// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Knots a B-spline edge's uniform sample grid must not step over, and how
//! deep each resulting span may be refined.

use std::cell::Cell;

use crate::math::tol;
use crate::Point3;

/// `grid` (increasing, both ends of the sampled span) plus the knots strictly
/// inside it that the grid would otherwise step over:
///
/// - every knot where the curve turns a corner (multiplicity >= degree and
///   `corner(last, count)`, told the knot's last index and multiplicity): a
///   chord across it cuts the corner. Smooth joints are left to refinement;
/// - both ends of a short knot span that holds no sample, which the grid
///   would chord whole, and its middle too when that bends.
///
/// Each is kept only where the curve `bends` off the chord between the
/// samples around it (`bends(t, a, b)`, the refinement's own test): a knot
/// on a straight run, or a hair from a sample, adds nothing. Each kept knot
/// takes the place of its nearest interior grid parameter when that one is
/// still the grid's, instead of joining beside it. A knot span that loses
/// its grid parameter that way gets its ends and middle, where they bend.
/// A curve with no bending corner and no bending knot span missing a grid
/// parameter keeps its grid unchanged.
/// More than `cap` candidate corners fall back to the grid before evaluation.
/// More than `cap` spans fall back to the corners (with the spans they
/// rob), and past that to the grid alone: the per-edge work bound holds.
/// That can leave detail out: an edge lives with it, a profile takes it up
/// again (`profile_curve`).
pub(super) fn with_knot_breaks(
    grid: &[f64],
    knots: &[f64],
    degree: usize,
    weights: Option<&[f64]>,
    cap: usize,
    corner: impl Fn(usize, usize) -> bool,
    bends: impl Fn(f64, f64, f64) -> bool,
) -> Vec<f64> {
    let (lo, hi) = (grid[0], grid[grid.len() - 1]);
    // An overflowing knot range (a NaN or infinite grid end) has no order
    // to break the grid in.
    if !(lo.is_finite() && hi.is_finite() && lo < hi) {
        return grid.to_vec();
    }
    let distinct = distinct_knots(knots, degree, weights);
    // A rejected bend costs a full curve evaluation too. Check the budget
    // before probing so long straight runs cannot make this scan quadratic.
    let ends = distinct.iter().scan(0, |end, &(_, count)| {
        *end += count;
        Some(*end)
    });
    let candidates = distinct.iter().zip(ends).filter_map(|(&(t, count), end)| {
        let (a, b) = chord(t, grid).filter(|_| count >= degree && corner(end - 1, count))?;
        Some((t, a, b))
    });
    if candidates.clone().nth(cap).is_some() {
        return grid.to_vec();
    }
    let (mut corners, mut flat) = (Vec::new(), Vec::new());
    for (knot, a, b) in candidates {
        if bends(knot, a, b) {
            corners.push(knot);
            if corners.len() >= cap {
                return grid.to_vec();
            }
        } else {
            flat.push(knot);
        }
    }
    let mut breaks = skipped_span_ends(&distinct, grid, cap, &bends);
    breaks.extend_from_slice(&corners);
    if breaks.is_empty() {
        return grid.to_vec();
    }
    settle(grid, breaks, &flat, &distinct, cap, &bends)
        // Over the cap: the corners, which a chord cuts worst, plus the ends
        // of any span a corner empties.
        .or_else(|| settle(grid, corners, &flat, &distinct, cap, &bends))
        .unwrap_or_else(|| grid.to_vec())
}

/// `grid` with `breaks` joined ([`take_grid_slots`]), plus what bends off the
/// chords that leaves: a grid parameter that lost its place, a corner that lay
/// on a chord of the grid (`flat`), and the ends and middle of any knot span
/// that held a grid parameter and lost it (taking a slot robs at most one
/// span): too short to refine, such a span would chord whatever the lost
/// sample caught. A grid parameter on no knot and a flat corner give way when
/// they do not fit `cap` with the rest. `None` past `cap` spans.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn settle(
    grid: &[f64],
    breaks: Vec<f64>,
    flat: &[f64],
    distinct: &[(f64, usize)],
    cap: usize,
    bends: &impl Fn(f64, f64, f64) -> bool,
) -> Option<Vec<f64>> {
    let mut merged = take_grid_slots(grid, breaks, cap)?;
    let (lo, hi) = (grid[0], grid[grid.len() - 1]);
    let original_len = merged.len();
    // A displaced grid point may have been the only sample on a bend beside
    // the break that took its place, and a break bends the chord a flat corner
    // lay on. Parameters still sampled have no chord and cost no evaluation.
    let mut restored = Vec::new();
    for (i, &t) in grid.iter().chain(flat).enumerate() {
        if chord(t, &merged[..original_len]).is_some_and(|(a, b)| bends(t, a, b)) {
            let on_knot = distinct.binary_search_by(|&(knot, _)| crate::cmp_f64_nan_last(knot, t)).is_ok();
            let to = if i < grid.len() && on_knot { &mut merged } else { &mut restored };
            to.push(t);
        }
    }
    for pair in distinct.windows(2) {
        let (a, b) = (pair[0].0.max(lo), pair[1].0.min(hi));
        if holds(grid, a, b) && !holds(&merged[..original_len], a, b) {
            // Test against the same sorted prefix throughout this pass.
            for t in [a, b, f64::midpoint(a, b)] {
                if chord(t, &merged[..original_len]).is_some_and(|(a, b)| bends(t, a, b)) {
                    merged.push(t);
                }
            }
        }
    }

    order(&mut merged);
    if !restored.is_empty() {
        restored.extend_from_slice(&merged);
        order(&mut restored);
        if restored.len() - 1 <= cap {
            return Some(restored);
        }
    }
    (merged.len() - 1 <= cap).then_some(merged)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn order(points: &mut Vec<f64>) {
    points.sort_by(|a, b| crate::cmp_f64_nan_last(*a, *b));
    points.dedup();
}

/// The chord strictly containing `t`. Grid points and trimmed-out knots
/// need no probe.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn chord(t: f64, samples: &[f64]) -> Option<(f64, f64)> {
    let i = samples.partition_point(|&s| s < t);
    (0 < i && i < samples.len() && samples[i] != t).then(|| (samples[i - 1], samples[i]))
}

/// Whether increasing `samples` hold a parameter strictly between `a` and `b`.
fn holds(samples: &[f64], a: f64, b: f64) -> bool {
    samples.get(samples.partition_point(|&t| t <= a)).is_some_and(|&t| t < b)
}

/// `grid` with `breaks` (strictly inside it) joined, increasing: each takes
/// the place of its nearest interior grid parameter while that one is still
/// the grid's, else joins beside it. `None` past `cap` spans.
fn take_grid_slots(grid: &[f64], mut breaks: Vec<f64>, cap: usize) -> Option<Vec<f64>> {
    order(&mut breaks);
    // Every break is a sample besides both ends.
    if breaks.len() + 1 > cap {
        return None;
    }
    // A grid of only its two ends (one seed at `Lowest`) has no slot.
    let (mut merged, last) = (grid.to_vec(), grid.len() - 2);
    // `near` never decreases over the sorted breaks, so only the slot the
    // previous break took can be taken already (0 is never a slot).
    let mut taken = 0;
    for knot in breaks {
        // An end is no slot: a break nearer to one than to its neighbour joins.
        let after = grid.partition_point(|&t| t < knot);
        let (left, right) = (knot - grid[after - 1], grid[after] - knot);
        let near = if right < left || (right == left && after <= last) { after } else { after - 1 };
        if (1..=last).contains(&near) && near != taken {
            merged[near] = knot;
            taken = near;
        } else {
            merged.push(knot);
        }
    }
    order(&mut merged);
    Some(merged)
}

/// Consecutive probes share chord endpoints. Cache just the last point in
/// each role so memory stays constant even on a curve with thousands of knots.
pub(super) fn bend_test(
    at: impl Fn(f64) -> Point3<f64>,
    off_chord: impl Fn(&Point3<f64>, &Point3<f64>, &Point3<f64>) -> bool,
) -> impl Fn(f64, f64, f64) -> bool {
    let cache = [const { Cell::new(None) }; 3];
    move |t, a, b| {
        let point = |i: usize, s: f64| {
            if let Some((key, p)) = cache[i].get() {
                if key == s {
                    return p;
                }
            }
            let p = at(s);
            cache[i].set(Some((s, p)));
            p
        };
        off_chord(&point(0, t), &point(1, a), &point(2, b))
    }
}

/// Distance from `p` to the segment `a`-`b`.
pub(super) fn chord_distance(p: &Point3<f64>, a: &Point3<f64>, b: &Point3<f64>) -> f64 {
    let ab = b - a;
    let len_sq = ab.norm_squared();
    let s = if len_sq > 0.0 { ((p - a).dot(&ab) / len_sq).clamp(0.0, 1.0) } else { 0.0 };
    (p - (a + ab * s)).norm()
}

/// Distinct knot values with their multiplicities. Knots a [`hair`] apart are
/// one knot, valued at the last of them: a corner split into a sliver of a
/// span is still one corner.
fn distinct_knots(knots: &[f64], degree: usize, weights: Option<&[f64]>) -> Vec<(f64, usize)> {
    let mut distinct: Vec<(f64, usize)> = Vec::new();
    for (i, &knot) in knots.iter().enumerate() {
        match distinct.last_mut() {
            Some((value, multiplicity)) if knot == *value || hair(knots, degree, weights, i) => {
                *value = knot;
                *multiplicity += 1;
            }
            _ => distinct.push((knot, 1)),
        }
    }
    distinct
}

/// Whether knot `i` lies so close to the one before it that the curve hardly
/// moves between them. It runs along each leg of its control polygon over
/// `degree + 1` consecutive knots, so a gap within [`tol::KNOT_MERGE_EPS`] of
/// all such stretches around it holds that share of the legs. Weights speed
/// that up by at most the ratio between those of the `degree + 1` control
/// points in play there. A distance taken from the whole knot range merged a
/// peak between three close knots, and a fixed one depended on the scale of
/// the knots (#14262, #14732).
fn hair(knots: &[f64], degree: usize, weights: Option<&[f64]>, i: usize) -> bool {
    let first = i.saturating_sub(degree + 1);
    let near = weights.and_then(|weights| weights.get(first..i.min(weights.len()))).unwrap_or(&[]);
    let (least, most) = near.iter().fold((f64::INFINITY, 0.0), |(least, most): (f64, f64), &w| (least.min(w), most.max(w)));
    let gap = (knots[i] - knots[i - 1]).abs() * (most / least).max(1.0);
    let mut stretches = (i.saturating_sub(degree)..i).filter_map(|j| Some(knots.get(j + degree)? - knots[j]));
    degree > 0 && stretches.all(|stretch| gap < tol::KNOT_MERGE_EPS * stretch)
}

/// Whether the curve's control polygon turns at its point `i`, by more than
/// authoring noise. At a knot of multiplicity `degree` the curve passes
/// through a control point along both its legs, whatever the weights.
pub(super) fn turns_at(points: &[Point3<f64>], i: usize) -> bool {
    /// A hundredth of a circle edge's segment.
    const NOISE: f64 = 0.01 * tol::EDGE_SEGMENT_ANGLE;
    let (Some(before), Some(at), Some(after)) = (i.checked_sub(1).and_then(|h| points.get(h)), points.get(i), points.get(i + 1))
    else {
        return true;
    };
    let (leg, next) = (at - before, after - at);
    let along = leg.dot(&next);
    // A leg of no length has no direction: count it as a turn.
    !(along > 0.0 && leg.cross(&next).norm() <= NOISE * along)
}

/// Both ends, strictly inside the sampled span, of every knot span that is
/// shorter than a quarter of a grid step, holds no parameter of `samples`
/// (increasing, both span ends) and is not bounded by two of them, kept where
/// the curve `bends` off the chord between the samples around the span at
/// either end or its middle, and that middle too when it bends. A longer span
/// holds one of the refinement's own probes of the grid span over it, and
/// stays long where the sampled span cuts it: a trim end inside a smooth span
/// is no detail to break the grid for. Each test costs curve evaluations, so
/// more than `cap` such spans give none: the grid stands there, as past
/// the cap.
fn skipped_span_ends(
    distinct: &[(f64, usize)],
    samples: &[f64],
    cap: usize,
    bends: &impl Fn(f64, f64, f64) -> bool,
) -> Vec<f64> {
    let (lo, hi) = (samples[0], samples[samples.len() - 1]);
    let long = (hi - lo) / (samples.len() - 1) as f64 / 4.0;
    // Check the budget before evaluating the curve. Keep only a cursor
    // into the knots instead of allocating four parameters per skipped span.
    let spans = distinct.windows(2).filter_map(|pair| {
        let (a, b) = (pair[0].0.max(lo), pair[1].0.min(hi));
        if b <= a || pair[1].0 - pair[0].0 >= long {
            return None;
        }
        let i = samples.partition_point(|&t| t <= a);
        let (before, after) = (samples[i - 1], samples[i]);
        (after >= b && (before, after) != (a, b)).then_some((a, b, before, after))
    });
    if spans.clone().nth(cap).is_some() {
        return Vec::new();
    }
    let mut ends = Vec::new();
    for (a, b, before, after) in spans {
        let mid = f64::midpoint(a, b);
        let bent_mid = bends(mid, before, after);
        if bent_mid || bends(a, before, after) || bends(b, before, after) {
            // The emitted chord now joins a and b. A dip on the old grid
            // chord can lie far from this one and get no refinement budget.
            if a > lo {
                ends.push(a);
            }
            if mid > a && mid < b && (bent_mid || bends(mid, a, b)) {
                ends.push(mid);
            }
            if b < hi {
                ends.push(b);
            }
        }
    }
    ends
}

/// How many times each span between consecutive `breaks` may be halved so
/// the whole curve stays within `cap` segments. The plain grid of `seeds`
/// equal spans gives every span the same depth, as it always has. Once knots
/// break the grid, each span gets about the share of `cap` its length is of
/// the range (to the nearest power of two, at most `cap`), so short spans
/// between knots do not lower the depth of the long ones. While that
/// overruns `cap`, the deepest span, shortest first, gives up a level.
/// `breaks` holds at most `cap + 1` values ([`with_knot_breaks`]), so the
/// cap is always reachable.
pub(super) fn span_depths(breaks: &[f64], cap: usize, seeds: usize, knotted: bool) -> Vec<u32> {
    let spans = breaks.len() - 1;
    if !knotted {
        return vec![(cap / seeds).max(1).ilog2(); spans];
    }
    let range = breaks[spans] - breaks[0];
    let length = |i: usize| breaks[i + 1] - breaks[i];
    let most = cap.max(1).ilog2();
    let mut depths = Vec::with_capacity(spans);
    let mut total = 0usize;
    for i in 0..spans {
        // Divide first: multiplying a huge knot span by the cap can overflow.
        let depth = nearest_log2(cap as f64 * (length(i) / range)).min(most);
        depths.push(depth);
        total += 1 << depth;
    }
    while total > cap {
        let mut deepest = 0;
        for i in 1..spans {
            if depths[i] > depths[deepest]
                || (depths[i] == depths[deepest] && length(i) <= length(deepest))
            {
                deepest = i;
            }
        }
        if depths[deepest] == 0 {
            break;
        }
        depths[deepest] -= 1;
        total -= 1 << depths[deepest];
    }
    depths
}

/// The nearest whole `log2(share)`, at least 0, from exact comparisons:
/// `log2` itself may round differently across platforms (native libm and
/// wasm), which would make the sampling platform-dependent. `log2(share)`
/// reaches `depth + 0.5` exactly when `share^2 >= 2^(2 depth + 1)`.
fn nearest_log2(share: f64) -> u32 {
    let mut depth = 0;
    while depth < 31 && share * share >= (1u64 << (2 * depth + 1)) as f64 {
        depth += 1;
    }
    depth
}

#[cfg(test)]
#[path = "curve_breaks_tests.rs"]
mod tests;
