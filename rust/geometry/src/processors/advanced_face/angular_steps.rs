// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Per-rim angular station discretization for cylindrical and revolved faces.
//!
//! Each rim keeps its own deduplicated boundary angles across the face's
//! covered span; intervals not crossed by a `follows_curve` boundary step on
//! that rim are subdivided at `tol::EDGE_SEGMENT_ANGLE`.

use super::{extent, places, Polar, Rim, RimSteps, LONGEST_STEP, ON_AXIS_REL};
use crate::math::tol;
use super::super::edge_loop::BoundaryLoop;
use crate::{scale_segments, TessellationQuality};
use std::f64::consts::{PI, TAU};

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
    let mut raw: Vec<f64> = polars
        .iter()
        .flatten()
        .filter_map(|p| p.angle.filter(|a| a.is_finite()))
        .collect();
    raw.sort_by(|a, b| crate::cmp_f64_nan_last(*a, *b)); // #7674
    let on_axis = polars
        .iter()
        .flatten()
        .fold(0.0, |far: f64, p| if p.radius.is_finite() { far.max(p.radius) } else { far })
        * ON_AXIS_REL;
    let all_places = places(&raw);
    let (start, span) = extent(loops, polars, &raw, &all_places, on_axis);
    let full_turn = span == TAU;
    let ctx = SpanContext { loops, polars, on_axis, start, span, full_turn, quality };

    let first_opt = rim_stations(&ctx, Rim::First);
    let second_opt = rim_stations(&ctx, Rim::Second);
    let (first, second) = match (first_opt, second_opt) {
        (Some(first), Some(second)) => (first, second),
        (Some(first), None) => (first.clone(), first),
        (None, Some(second)) => (second.clone(), second),
        (None, None) => {
            let fallback = build_stations(&ctx, &all_places, None);
            (fallback.clone(), fallback)
        }
    };
    RimSteps { first, second, full_turn }
}

fn rim_stations(ctx: &SpanContext<'_>, rim: Rim) -> Option<Vec<(f64, f64)>> {
    let mut rim_raw: Vec<f64> = ctx
        .polars
        .iter()
        .flatten()
        .filter(|p| p.rim == Some(rim))
        .filter_map(|p| p.angle.filter(|a| a.is_finite()))
        .collect();
    if rim_raw.is_empty() {
        return None;
    }
    rim_raw.sort_by(|a, b| crate::cmp_f64_nan_last(*a, *b)); // #7674
    let rim_places = places(&rim_raw);
    Some(build_stations(ctx, &rim_places, Some(rim)))
}

fn build_stations(
    ctx: &SpanContext<'_>,
    rim_places: &[(f64, f64)],
    rim: Option<Rim>,
) -> Vec<(f64, f64)> {
    let place_angles: Vec<f64> = rim_places
        .iter()
        .map(|&(first, last)| if first <= last { first } else { last })
        .collect();
    let (origin, nodes) = span_nodes(ctx.start, ctx.span, ctx.full_turn, &place_angles);
    let curved = curved_intervals(ctx.loops, ctx.polars, ctx.on_axis, origin, rim);
    let mut stations = Vec::with_capacity(nodes.len());
    for pair in nodes.windows(2) {
        let ((u0, a0), (u1, _)) = (pair[0], pair[1]);
        stations.push((u0, a0));
        if !interval_contains(&curved, 0.5 * (u0 + u1)) {
            let gap = u1 - u0;
            let segs = scale_segments(
                (gap / tol::EDGE_SEGMENT_ANGLE).ceil() as usize,
                1,
                32,
                ctx.quality,
            )
            .max(if ctx.full_turn && nodes.len() == 2 { 3 } else { 1 });
            for k in 1..segs {
                let u = u0 + gap * (k as f64) / (segs as f64);
                stations.push((u, (origin + u).rem_euclid(TAU)));
            }
        }
    }
    if ctx.full_turn {
        let mut ring: Vec<(f64, f64)> = stations
            .into_iter()
            .map(|(_, a)| {
                let w = a.rem_euclid(TAU);
                let canonical = if w >= TAU { 0.0 } else { w };
                (canonical, canonical)
            })
            .collect();
        ring.sort_by(|a, b| crate::cmp_f64_nan_last(a.0, b.0));
        ring.dedup_by(|a, b| (a.0 - b.0).abs() < tol::ANGLE_EPS);
        if ring.len() > 2 && ring[0].0 + TAU - ring[ring.len() - 1].0 < tol::ANGLE_EPS {
            ring.pop();
        }
        ring
    } else {
        if let Some(&last) = nodes.last() {
            stations.push(last);
        }
        stations
    }
}

/// Ordered `(offset, angle)` boundary stations along the face's covered span,
/// relative to the returned `origin` angle.
fn span_nodes(start: f64, span: f64, full_turn: bool, place_angles: &[f64]) -> (f64, Vec<(f64, f64)>) {
    if full_turn {
        if place_angles.len() >= 2 {
            let origin = place_angles[0];
            let mut nodes = Vec::with_capacity(place_angles.len() + 1);
            nodes.push((0.0, origin));
            for &a in &place_angles[1..] {
                nodes.push((a - origin, a));
            }
            nodes.push((TAU, origin));
            (origin, nodes)
        } else {
            let origin = place_angles.first().copied().unwrap_or(0.0);
            (origin, vec![(0.0, origin), (TAU, origin)])
        }
    } else {
        let end = (start + span).rem_euclid(TAU);
        let mut interior: Vec<(f64, f64)> = place_angles
            .iter()
            .filter_map(|&a| {
                let u = (a - start).rem_euclid(TAU);
                (u > tol::ANGLE_EPS && u < span - tol::ANGLE_EPS).then_some((u, a))
            })
            .collect();
        interior.sort_by(|a, b| crate::cmp_f64_nan_last(a.0, b.0));
        interior.dedup_by(|a, b| (a.0 - b.0).abs() < tol::ANGLE_EPS);
        let mut nodes = Vec::with_capacity(interior.len() + 2);
        nodes.push((0.0, start));
        nodes.extend(interior);
        nodes.push((span, end));
        (start, nodes)
    }
}

/// Sorted, disjoint `[lo, hi]` offset intervals in `[0, TAU]` (relative to
/// `origin`) crossed by at least one `follows_curve` boundary step on `rim`
/// (or on any point when `rim` is `None`).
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
            let mut d = b - a;
            if d > PI {
                d -= TAU;
            } else if d < -PI {
                d += TAU;
            }
            if d.abs() < tol::ANGLE_EPS || d.abs() >= LONGEST_STEP {
                continue;
            }
            let (from, len) = if d > 0.0 { (a, d) } else { (b, -d) };
            let u0 = (from - origin).rem_euclid(TAU);
            let u1 = u0 + len;
            if u1 <= TAU {
                raw.push((u0, u1));
            } else {
                raw.push((u0, TAU));
                raw.push((0.0, u1 - TAU));
            }
        }
    }
    raw.sort_by(|a, b| {
        crate::cmp_f64_nan_last(a.0, b.0).then_with(|| crate::cmp_f64_nan_last(a.1, b.1))
    });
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
