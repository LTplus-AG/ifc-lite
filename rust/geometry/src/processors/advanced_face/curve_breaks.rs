// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Knots a B-spline edge's uniform sample grid must not step over, and how
//! deep each resulting span may be refined.

use std::cell::Cell;

use super::curve_refine::{lower_bound, upper_bound};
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
pub(super) fn with_knot_breaks(
    grid: &[f64],
    knots: &[f64],
    degree: usize,
    cap: usize,
    corner: impl Fn(usize, usize) -> bool,
    bends: impl Fn(f64, f64, f64) -> bool,
) -> (Vec<f64>, bool) {
    with_knot_breaks_impl(grid, knots, degree, cap, &corner, &bends)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn with_knot_breaks_impl(
    grid: &[f64],
    knots: &[f64],
    degree: usize,
    cap: usize,
    corner: &dyn Fn(usize, usize) -> bool,
    bends: &dyn Fn(f64, f64, f64) -> bool,
) -> (Vec<f64>, bool) {
    let (Some(&lo), Some(&hi)) = (grid.first(), grid.last()) else { return (grid.to_vec(), true) };
    // An overflowing knot range (a NaN or infinite grid end) has no order
    // to break the grid in.
    if !(lo.is_finite() && hi.is_finite() && lo < hi) {
        return (grid.to_vec(), true);
    }
    let distinct = distinct_knots(knots);
    // A rejected bend costs a full curve evaluation too. Check the budget
    // before probing so long straight runs cannot make this scan quadratic.
    let mut corners = Vec::new();
    let mut probe = false;
    loop {
        let (mut seen, mut end) = (0usize, 0usize);
        for &(t, count) in &distinct {
            end += count;
            if count < degree { continue; }
            let Some((a, b)) = chord(t, grid) else { continue };
            if !corner(end - 1, count) { continue; }
            if !probe {
                seen += 1;
                if seen > cap { return (grid.to_vec(), true); }
            } else if bends(t, a, b) {
                corners.push(t);
                if corners.len() >= cap { return (grid.to_vec(), true); }
            }
        }
        if probe || seen == 0 { break; }
        probe = true;
    }
    let (mut breaks, spans_capped) = skipped_span_ends(&distinct, grid, cap, bends);
    breaks.extend_from_slice(&corners);
    if breaks.is_empty() {
        return (grid.to_vec(), spans_capped);
    }
    if let Some(settled) = settle(grid, breaks, &distinct, cap, bends) {
        return (settled, spans_capped);
    }
    // Over the cap: the corners, which a chord cuts worst, plus the ends
    // of any span a corner empties.
    let fallback = settle(grid, corners, &distinct, cap, bends).unwrap_or_else(|| grid.to_vec());
    (fallback, true)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn push_if_bends(t: f64, prefix_len: usize, merged: &mut Vec<f64>, bends: &dyn Fn(f64, f64, f64) -> bool) {
    if merged.get(..prefix_len).and_then(|s| chord(t, s)).is_some_and(|(a, b)| bends(t, a, b)) {
        merged.push(t);
    }
}

/// `grid` with `breaks` joined ([`take_grid_slots`]), plus the bending ends
/// and middle of any knot span that held a grid parameter and lost it to
/// them (taking a slot robs at most one span): too short to refine, such a
/// span would chord whatever the lost sample caught. `None` past `cap` spans.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn settle(
    grid: &[f64],
    breaks: Vec<f64>,
    distinct: &[(f64, usize)],
    cap: usize,
    bends: &dyn Fn(f64, f64, f64) -> bool,
) -> Option<Vec<f64>> {
    let mut merged = take_grid_slots(grid, breaks, cap)?;
    let (lo, hi) = (*grid.first()?, *grid.last()?);
    let original_len = merged.len();
    // Test every displaced grid point against its replacement chord before
    // restoring robbed spans: a displaced interior sample can catch a bend
    // that the robbed span's ends and midpoint miss. Only displaced slots
    // trigger an evaluation.
    for &t in grid {
        push_if_bends(t, original_len, &mut merged, bends);
    }
    for (&(k0, _), &(k1, _)) in distinct.iter().zip(distinct.get(1..).unwrap_or(&[])) {
        let (a, b) = (k0.max(lo), k1.min(hi));
        if holds(grid, a, b) && !holds(merged.get(..original_len).unwrap_or(&[]), a, b) {
            // Test against the same sorted prefix throughout this pass.
            push_if_bends(a, original_len, &mut merged, bends);
            push_if_bends(b, original_len, &mut merged, bends);
            push_if_bends(f64::midpoint(a, b), original_len, &mut merged, bends);
        }
    }

    order(&mut merged);
    (merged.len().saturating_sub(1) <= cap).then_some(merged)
}

// Share the crate's NaN-last, -0.0 == +0.0 float ordering.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn order(points: &mut Vec<f64>) {
    crate::stable_sort_by(points, |a, b| crate::cmp_f64_nan_last(*a, *b));
    points.dedup();
}

/// The chord strictly containing `t`. Grid points and trimmed-out knots
/// need no probe.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn chord(t: f64, samples: &[f64]) -> Option<(f64, f64)> {
    let i = lower_bound(samples, t);
    let (prev, cur) = (*i.checked_sub(1).and_then(|j| samples.get(j))?, *samples.get(i)?);
    (cur != t).then_some((prev, cur))
}

/// Whether increasing `samples` hold a parameter strictly between `a` and `b`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn holds(samples: &[f64], a: f64, b: f64) -> bool {
    samples.get(upper_bound(samples, a)).is_some_and(|&t| t < b)
}

/// `grid` with `breaks` (strictly inside it) joined, increasing: each takes
/// the place of its nearest interior grid parameter while that one is still
/// the grid's, else joins beside it. `None` past `cap` spans.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn take_grid_slots(grid: &[f64], mut breaks: Vec<f64>, cap: usize) -> Option<Vec<f64>> {
    order(&mut breaks);
    // Every break is a sample besides both ends.
    if breaks.len() + 1 > cap {
        return None;
    }
    // A grid of only its two ends (one seed at `Lowest`) has no slot.
    let (mut merged, last) = (grid.to_vec(), grid.len().saturating_sub(2));
    // `near` never decreases over the sorted breaks, so only the slot the
    // previous break took can be taken already (0 is never a slot).
    let mut taken = 0;
    for knot in breaks {
        // An end is no slot: a break nearer to one than to its neighbour joins.
        let after = lower_bound(grid, knot);
        let (Some(&prev), Some(&cur)) = (after.checked_sub(1).and_then(|j| grid.get(j)), grid.get(after)) else {
            merged.push(knot);
            continue;
        };
        let (left, right) = (knot - prev, cur - knot);
        let near = if right < left || (right == left && after <= last) { after } else { after - 1 };
        if (1..=last).contains(&near) && near != taken {
            if let Some(slot) = merged.get_mut(near) { *slot = knot; }
            taken = near;
        } else {
            merged.push(knot);
        }
    }
    order(&mut merged);
    Some(merged)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn cached_point(slot: &Cell<Option<(f64, Point3<f64>)>>, s: f64, at: &dyn Fn(f64) -> Point3<f64>) -> Point3<f64> {
    if let Some((key, p)) = slot.get() {
        if key == s { return p; }
    }
    let p = at(s);
    slot.set(Some((s, p)));
    p
}

/// Consecutive probes share chord endpoints. Cache just the last point in
/// each role so memory stays constant even on a curve with thousands of knots.
pub(super) fn bend_test(
    at: impl Fn(f64) -> Point3<f64>,
    off_chord: impl Fn(&Point3<f64>, &Point3<f64>, &Point3<f64>) -> bool,
) -> impl Fn(f64, f64, f64) -> bool {
    let cache = [const { Cell::new(None) }; 3];
    move |t, a, b| off_chord(&cached_point(&cache[0], t, &at), &cached_point(&cache[1], a, &at), &cached_point(&cache[2], b, &at))
}

/// Distance from `p` to the segment `a`-`b`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn chord_distance(p: &Point3<f64>, a: &Point3<f64>, b: &Point3<f64>) -> f64 {
    let (abx, aby, abz) = (b.x - a.x, b.y - a.y, b.z - a.z);
    let len_sq = abx * abx + aby * aby + abz * abz;
    let s = if len_sq > 0.0 {
        let t = ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / len_sq;
        if t < 0.0 { 0.0 } else if t > 1.0 { 1.0 } else { t }
    } else {
        0.0
    };
    let (dx, dy, dz) = (p.x - (a.x + abx * s), p.y - (a.y + aby * s), p.z - (a.z + abz * s));
    (dx * dx + dy * dy + dz * dz).sqrt()
}

/// Distinct knot values with their multiplicities. Only exact equality
/// repeats a knot, matching the evaluator's `denominator == 0.0` rule (#14262):
/// any positive knot difference is an evaluable span checked independently of
/// knot scale.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn distinct_knots(knots: &[f64]) -> Vec<(f64, usize)> {
    let mut distinct: Vec<(f64, usize)> = Vec::new();
    for &knot in knots {
        match distinct.last_mut() {
            Some((value, multiplicity)) if knot == *value => *multiplicity += 1,
            _ => distinct.push((knot, 1)),
        }
    }
    distinct
}

/// Whether the curve's control polygon turns at its point `i`, by more than
/// authoring noise. At a knot of multiplicity `degree` the curve passes
/// through a control point along both its legs, whatever the weights.
#[cfg_attr(target_arch = "wasm32", inline(never))]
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

fn skipped_span(k0: f64, k1: f64, lo: f64, hi: f64, long: f64, samples: &[f64]) -> Option<(f64, f64, f64, f64)> {
    let (a, b) = (k0.max(lo), k1.min(hi));
    if b <= a || k1 - k0 >= long {
        return None;
    }
    let i = upper_bound(samples, a);
    let (before, after) = (*i.checked_sub(1).and_then(|j| samples.get(j))?, *samples.get(i)?);
    (after >= b && (before, after) != (a, b)).then_some((a, b, before, after))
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
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn skipped_span_ends(
    distinct: &[(f64, usize)],
    samples: &[f64],
    cap: usize,
    bends: &dyn Fn(f64, f64, f64) -> bool,
) -> (Vec<f64>, bool) {
    let (Some(&lo), Some(&hi)) = (samples.first(), samples.last()) else { return (Vec::new(), false) };
    let long = (hi - lo) / samples.len().saturating_sub(1) as f64 / 4.0;
    // Check the budget before evaluating the curve without duplicating the loop.
    let mut ends = Vec::new();
    let mut probe = false;
    loop {
        let mut seen = 0usize;
        for (&(k0, _), &(k1, _)) in distinct.iter().zip(distinct.get(1..).unwrap_or(&[])) {
            let Some((a, b, before, after)) = skipped_span(k0, k1, lo, hi, long, samples) else { continue };
            if !probe {
                seen += 1;
                if seen > cap { return (Vec::new(), true); }
            } else {
                let mid = f64::midpoint(a, b);
                let bent_mid = bends(mid, before, after);
                if bent_mid || bends(a, before, after) || bends(b, before, after) {
                    // The emitted chord now joins a and b. A dip on the old grid
                    // chord can lie far from this one and get no refinement budget.
                    if a > lo { ends.push(a); }
                    if mid > a && mid < b && (bent_mid || bends(mid, a, b)) { ends.push(mid); }
                    if b < hi { ends.push(b); }
                }
            }
        }
        if probe || seen == 0 { break; }
        probe = true;
    }
    (ends, false)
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
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn span_depths(breaks: &[f64], cap: usize, seeds: usize, knotted: bool) -> Vec<u32> {
    let spans = breaks.len().saturating_sub(1);
    if !knotted {
        return vec![(cap / seeds).max(1).ilog2(); spans];
    }
    let range = breaks.last().copied().unwrap_or(0.0) - breaks.first().copied().unwrap_or(0.0);
    let length = |i: usize| breaks.get(i + 1).copied().unwrap_or(0.0) - breaks.get(i).copied().unwrap_or(0.0);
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
        let (mut deepest, mut best_depth, mut best_len) = (0, depths.first().copied().unwrap_or(0), length(0));
        for (i, &d) in depths.iter().enumerate().skip(1) {
            if d > best_depth || (d == best_depth && length(i) <= best_len) {
                (deepest, best_depth, best_len) = (i, d, length(i));
            }
        }
        if best_depth == 0 { break; }
        if let Some(slot) = depths.get_mut(deepest) { *slot = best_depth - 1; }
        total -= 1 << (best_depth - 1);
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
