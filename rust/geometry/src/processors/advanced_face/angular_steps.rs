// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Per-rim angular station discretization for cylindrical and revolved faces.
//!
//! Each rim keeps its own deduplicated boundary angles across the face's
//! covered span; intervals not crossed by a `follows_curve` boundary step on
//! that rim are subdivided like an arc edge of the shell (`shared_steps.rs`).

use super::{extent, places, turn, wrap, Polar, Rim, RimSteps, LONGEST_STEP, ON_AXIS_REL};
use crate::float_order::{sort_nan_last, sort_pairs_nan_last};
use crate::math::tol;
use super::super::edge_loop::BoundaryLoop;
use crate::TessellationQuality;
use std::f64::consts::TAU;

struct SpanContext<'a> {
    loops: &'a [BoundaryLoop],
    polars: &'a [Vec<Polar>],
    on_axis: f64,
    start: f64,
    span: f64,
    full_turn: bool,
    quality: TessellationQuality,
}

/// [`super::angular_rim_steps`] once every point has its place round the axis.
/// Not generic and not inlined: one copy serves every surface.
#[inline(never)]
pub(super) fn steps(
    loops: &[BoundaryLoop],
    polars: &[Vec<Polar>],
    quality: TessellationQuality,
) -> RimSteps {
    let raw = rim_angles(polars, None);
    let on_axis = polars
        .iter()
        .flatten()
        .fold(0.0, |far: f64, p| if p.radius.is_finite() { far.max(p.radius) } else { far })
        * ON_AXIS_REL;
    let all_places = places(&raw);
    let (start, span) = extent(loops, polars, &raw, &all_places, on_axis);
    let full_turn = span == TAU;
    let ctx = SpanContext { loops, polars, on_axis, start, span, full_turn, quality };

    // A rim without a point of its own takes the other's stations. With no
    // point on either, both step through every angle of the face.
    let (mut first, bare) = rim_stations(&ctx, Rim::First);
    let (mut second, both) = rim_stations(&ctx, Rim::Second);
    if first.is_empty() && second.is_empty() {
        (first, _) = build_stations(&ctx, &all_places, None);
    }
    if first.is_empty() {
        first = second.clone();
    } else if second.is_empty() {
        second = first.clone();
    }
    RimSteps { first, second, full_turn, bare: bare && !both }
}

/// The finite angles on `rim`, or of every point without one, sorted (#7674).
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn rim_angles(polars: &[Vec<Polar>], rim: Option<Rim>) -> Vec<f64> {
    let mut angles = Vec::new();
    for p in polars.iter().flatten() {
        if rim.is_none() || p.rim == rim {
            angles.extend(p.angle.filter(|a| a.is_finite()));
        }
    }
    sort_nan_last(&mut angles);
    angles
}

/// Empty when no boundary point lies on `rim`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn rim_stations(ctx: &SpanContext<'_>, rim: Rim) -> (Vec<(f64, f64)>, bool) {
    let angles = rim_angles(ctx.polars, Some(rim));
    if angles.is_empty() {
        return (Vec::new(), false);
    }
    build_stations(ctx, &places(&angles), Some(rim))
}

/// Sort by offset and keep the first of the stations that coincide.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn order(stations: &mut Vec<(f64, f64)>) {
    sort_pairs_nan_last(stations);
    stations.dedup_by(|a, b| (a.0 - b.0).abs() < tol::ANGLE_EPS);
}

/// Never empty: a full turn has a station at its origin, a part its two ends.
/// Also whether the boundary touches the rim at one point only, where a sloping
/// edge ends. No edge runs along such a rim.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn build_stations(
    ctx: &SpanContext<'_>,
    rim_places: &[(f64, f64)],
    rim: Option<Rim>,
) -> (Vec<(f64, f64)>, bool) {
    let place_angles: Vec<f64> = rim_places
        .iter()
        .map(|&(first, last)| if first <= last { first } else { last })
        .collect();
    let (origin, nodes) = span_nodes(ctx.start, ctx.span, ctx.full_turn, &place_angles);
    let curved = curved_intervals(ctx.loops, ctx.polars, ctx.on_axis, origin, rim);
    let bare = !ctx.full_turn && nodes.len() == 2 && rim_places.len() == 1;
    let mut stations = Vec::with_capacity(nodes.len());
    for pair in nodes.windows(2) {
        let ((u0, a0), (u1, _)) = (pair[0], pair[1]);
        stations.push((u0, a0));
        if !interval_contains(&curved, 0.5 * (u0 + u1)) {
            let gap = u1 - u0;
            let segs = super::super::shared_steps::gap_segments(gap, nodes.len() == 2, bare, ctx.quality)
                .max(if ctx.full_turn && nodes.len() == 2 { 3 } else { 1 });
            for k in 1..segs {
                let u = u0 + gap * (k as f64) / (segs as f64);
                stations.push((u, wrap(origin + u)));
            }
        }
    }
    if !ctx.full_turn {
        stations.extend(nodes.last());
        return (stations, bare);
    }
    for station in &mut stations {
        let w = wrap(station.1);
        let canonical = if w >= TAU { 0.0 } else { w };
        *station = (canonical, canonical);
    }
    order(&mut stations);
    if stations.len() > 2 && stations[0].0 + TAU - stations[stations.len() - 1].0 < tol::ANGLE_EPS {
        stations.pop();
    }
    (stations, bare)
}

/// Ordered `(offset, angle)` boundary stations along the face's covered span,
/// relative to the returned `origin` angle.
fn span_nodes(start: f64, span: f64, full_turn: bool, place_angles: &[f64]) -> (f64, Vec<(f64, f64)>) {
    if full_turn {
        let origin = place_angles.first().copied().unwrap_or(0.0);
        let mut nodes = vec![(0.0, origin)];
        for &a in place_angles.iter().skip(1) {
            nodes.push((a - origin, a));
        }
        nodes.push((TAU, origin));
        return (origin, nodes);
    }
    let mut interior = Vec::new();
    for &a in place_angles {
        let u = wrap(a - start);
        if u > tol::ANGLE_EPS && u < span - tol::ANGLE_EPS {
            interior.push((u, a));
        }
    }
    order(&mut interior);
    let mut nodes = vec![(0.0, start)];
    nodes.extend_from_slice(&interior);
    nodes.push((span, wrap(start + span)));
    (start, nodes)
}

/// Sorted, disjoint `[lo, hi]` offset intervals in `[0, TAU]` (relative to
/// `origin`) crossed by at least one `follows_curve` boundary step on `rim`
/// (or on any point when `rim` is `None`).
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn curved_intervals(
    loops: &[BoundaryLoop],
    polars: &[Vec<Polar>],
    on_axis: f64,
    origin: f64,
    rim: Option<Rim>,
) -> Vec<(f64, f64)> {
    let mut raw = Vec::new();
    for (points, polars) in loops.iter().zip(polars) {
        let n = points.len();
        let angle = |i: usize| {
            let p = &polars[i];
            if rim.is_some() && p.rim != rim {
                return None;
            }
            p.angle.filter(|a| a.is_finite() && p.radius > on_axis)
        };
        for i in 0..n {
            if !points[i].follows_curve {
                continue;
            }
            let (Some(a), Some(b)) = (angle(i), angle((i + 1) % n)) else {
                continue;
            };
            let d = turn(a, b);
            if d.abs() < tol::ANGLE_EPS || d.abs() >= LONGEST_STEP {
                continue;
            }
            let (from, len) = if d > 0.0 { (a, d) } else { (b, -d) };
            let u0 = wrap(from - origin);
            let u1 = u0 + len;
            if u1 <= TAU {
                raw.push((u0, u1));
            } else {
                raw.push((u0, TAU));
                raw.push((0.0, u1 - TAU));
            }
        }
    }
    // Merging takes the furthest end, so equal starts need no second key.
    sort_pairs_nan_last(&mut raw);
    let mut merged: Vec<(f64, f64)> = Vec::with_capacity(raw.len());
    for (lo, hi) in raw {
        match merged.last_mut() {
            Some((_, prev_hi)) if lo <= *prev_hi + tol::ANGLE_EPS => *prev_hi = prev_hi.max(hi),
            _ => merged.push((lo, hi)),
        }
    }
    merged
}

fn interval_contains(merged: &[(f64, f64)], x: f64) -> bool {
    let idx = merged.partition_point(|&(lo, _)| lo <= x);
    idx > 0 && x <= merged[idx - 1].1
}
