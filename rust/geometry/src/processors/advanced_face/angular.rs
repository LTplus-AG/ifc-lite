// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The part of a full turn that a face on a cylinder or a surface of
//! revolution covers, from the angles of its boundary points round the axis.
//!
//! The points alone leave it open: their largest gap is the part the face
//! does not cover, unless the boundary runs across that gap. On a face that
//! goes all the way round, the largest gap is one step of its own boundary
//! (#14982). So the loops are walked too, adding up their steps.

use super::edge_loop::BoundaryLoop;
use crate::math::tol;
use crate::Point3;
use std::f64::consts::{PI, TAU};

/// A step this long says nothing about the way round it took: near half a
/// turn both ways are as short.
const LONGEST_STEP: f64 = TAU / 3.0;

/// A point this much nearer the axis than the farthest one has an angle made
/// of rounding.
const ON_AXIS_REL: f64 = 1e-6;

/// Where a boundary point is round the axis. No angle for a point on the axis.
pub(super) struct Polar {
    pub(super) radius: f64,
    /// In `[0, TAU)`.
    pub(super) angle: Option<f64>,
}

/// `atan2` in `[0, TAU)`.
pub(super) fn full_turn_angle(y: f64, x: f64) -> f64 {
    let a = y.atan2(x);
    if a < 0.0 { a + TAU } else { a }
}

/// The first angle a face covers and how far it goes on from there.
pub(super) fn angular_extent(loops: &[BoundaryLoop], polar: impl Fn(&Point3<f64>) -> Polar) -> (f64, f64) {
    let polars: Vec<Vec<Polar>> = loops.iter().map(|l| l.iter().map(|p| polar(&p.point)).collect()).collect();
    extent(loops, &polars)
}

/// [`angular_extent`] once every point has its place round the axis. Not
/// generic and not inlined: one copy serves every surface.
#[inline(never)]
fn extent(loops: &[BoundaryLoop], polars: &[Vec<Polar>]) -> (f64, f64) {
    let mut angles: Vec<f64> = polars.iter().flatten().filter_map(|p| p.angle).collect();
    angles.sort_by(|a, b| crate::cmp_f64_nan_last(*a, *b)); // #7674
    let on_axis = polars.iter().flatten().fold(0.0, |far: f64, p| far.max(p.radius)) * ON_AXIS_REL;
    let mut runs = Vec::new();
    for (points, polars) in loops.iter().zip(polars) {
        unbroken_runs(points, polars, on_axis, &mut runs);
    }
    // Each run gets its real ends before one is chosen, and nothing is as good
    // as equal in the choice: neither the order of the loops nor the edge a
    // loop names first says anything about the face.
    let places = places(&angles);
    let ends = runs.into_iter().filter_map(|run| between_places(run, &places));
    let run = ends.max_by(|a, b| a.1.total_cmp(&b.1).then(b.0.total_cmp(&a.0))).unwrap_or((0.0, 0.0));
    if run.1 == TAU {
        return run;
    }
    let takes_all = angles.iter().all(|a| (a - run.0 + tol::ANGLE_EPS).rem_euclid(TAU) < run.1 + 2.0 * tol::ANGLE_EPS);
    let (start, span) = outside_largest_gap(angles);
    // The points of one run all lie outside the largest gap, so a run is only
    // longer than the rest when it crosses that gap.
    let longer = run.1 - span;
    // As long as the rest, through every angle, but not from `start`: two gaps
    // are the largest, the opening and a step of the boundary as long, and the
    // run tells them apart.
    let same_start = (start - run.0 + tol::ANGLE_EPS).rem_euclid(TAU) < 2.0 * tol::ANGLE_EPS;
    if longer > 2.0 * tol::ANGLE_EPS || (longer > -2.0 * tol::ANGLE_EPS && takes_all && !same_start) {
        run
    } else {
        (start, span)
    }
}

/// The places the sorted `angles` lie at, each as its first and last angle:
/// points above each other differ in their last bits. A place across 0 begins
/// just below a full turn. In the order of the last angles.
fn places(angles: &[f64]) -> Vec<(f64, f64)> {
    let mut places: Vec<(f64, f64)> = Vec::new();
    for &a in angles {
        match places.last_mut() {
            Some((_, last)) if a - *last < tol::ANGLE_EPS => *last = a,
            _ => places.push((a, a)),
        }
    }
    if let [first, .., last] = places[..] {
        if first.0 + TAU - last.1 < tol::ANGLE_EPS {
            places.pop();
            places[0].0 = last.0;
        }
    }
    places
}

/// `run` from the first angle at the place it begins to the last one at the
/// place it ends, `(0, TAU)` when it comes round to where it began. The steps
/// it is added up from round differently from every first edge, so the sum only
/// tells which places these are.
fn between_places((begin, run): (f64, f64), places: &[(f64, f64)]) -> Option<(f64, f64)> {
    let n = places.len();
    let apart = |a: f64, b: f64| {
        let d = (a - b).abs();
        d.min(TAU - d)
    };
    let nearest = |angle: f64| {
        let away = |i: usize| {
            let (first, last) = places[i];
            let inside = if first <= last { first <= angle && angle <= last } else { first <= angle || angle <= last };
            if inside { 0.0 } else { apart(first, angle).min(apart(last, angle)) }
        };
        let above = places.partition_point(|place| place.1 < angle);
        [above % n, (above + n - 1) % n].into_iter().min_by(|&i, &j| away(i).total_cmp(&away(j)))
    };
    if n == 0 {
        return None;
    }
    let (from, to) = (nearest(begin)?, nearest((begin + run).rem_euclid(TAU))?);
    if run > TAU - tol::ANGLE_EPS || (from == to && run > PI) {
        return Some((0.0, TAU));
    }
    let (from, to) = (places[from].0, places[to].1);
    Some((from, if to < from { to - from + TAU } else { to - from }))
}

/// The complement of the largest gap between the sorted angles. Robust to faces that
/// straddle an angle of 0 or pi, where a plain minimum and maximum gave 270
/// degrees for a quarter turn.
fn outside_largest_gap(mut angles: Vec<f64>) -> (f64, f64) {
    angles.dedup_by(|a, b| (*a - *b).abs() < tol::ANGLE_EPS);
    let n = angles.len();
    if n < 2 {
        return (0.0, TAU);
    }
    let mut max_gap = 0.0;
    let mut max_gap_idx = 0usize;
    for i in 0..n {
        let next = if i + 1 < n { angles[i + 1] } else { angles[0] + TAU };
        let gap = next - angles[i];
        if gap > max_gap {
            max_gap = gap;
            max_gap_idx = i;
        }
    }
    let start = angles[(max_gap_idx + 1) % n];
    let end_raw = angles[max_gap_idx];
    let end = if end_raw < start { end_raw + TAU } else { end_raw };
    let span = end - start;
    if span < tol::ANGLE_EPS || span > TAU - tol::ANGLE_EPS {
        (0.0, TAU)
    } else {
        (start, span)
    }
}

/// The unbroken runs of a closed loop's steps, each as the angle it begins at
/// and how far it goes on from there. A run breaks where the way round is not known: at a
/// point on the axis, at a step of [`LONGEST_STEP`], and at an edge of which
/// only the two ends are known, unless it stays at its angle (a seam).
fn unbroken_runs(points: &BoundaryLoop, polars: &[Polar], on_axis: f64, runs: &mut Vec<(f64, f64)>) {
    let n = points.len();
    let angle = |i: usize| polars[i].angle.filter(|_| polars[i].radius > on_axis);
    let step = |i: usize| {
        let mut d = angle((i + 1) % n)? - angle(i)?;
        if d > PI {
            d -= TAU;
        } else if d < -PI {
            d += TAU;
        }
        let known = if points[i].follows_curve { LONGEST_STEP } else { tol::ANGLE_EPS };
        (d.abs() < known).then_some(d)
    };
    // From behind a break on, so that no run is cut in two.
    let first = (0..n).find(|&i| step(i).is_none()).map_or(0, |i| i + 1);
    // Turned so far, the least and the most of it, and the angle at the least.
    let mut run: Option<(f64, f64, f64, f64)> = None;
    for i in (0..n).map(|k| (first + k) % n) {
        let (Some(d), Some(from), Some(to)) = (step(i), angle(i), angle((i + 1) % n)) else {
            runs.extend(run.take().map(|(_, least, most, begin)| (begin, most - least)));
            continue;
        };
        let (at, least, most, begin) = run.unwrap_or((0.0, 0.0, 0.0, from));
        let at = at + d;
        run = Some(if at < least { (at, at, most, to) } else { (at, least, most.max(at), begin) });
    }
    runs.extend(run.map(|(_, least, most, begin)| (begin, most - least)));
}
