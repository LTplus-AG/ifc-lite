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
    let (start, span) = outside_largest_gap(polars.iter().flatten().filter_map(|p| p.angle).collect());
    let on_axis = polars.iter().flatten().fold(0.0, |far: f64, p| far.max(p.radius)) * ON_AXIS_REL;
    let widest = loops
        .iter()
        .zip(&polars)
        .map(|(points, polars)| widest_run(points, polars, on_axis))
        .fold((0.0, 0.0), |widest, run| if run.1 > widest.1 { run } else { widest });
    if widest.1 > TAU - tol::ANGLE_EPS {
        // Not from where the walk began: which edge a loop names first says
        // nothing about the face.
        return (0.0, TAU);
    }
    // The points of one run all lie outside the largest gap, so a run is only
    // longer than the rest when it crosses that gap.
    let longer = widest.1 - span;
    if longer > 2.0 * tol::ANGLE_EPS || (longer > -2.0 * tol::ANGLE_EPS && takes_all(widest, start, &polars)) {
        widest
    } else {
        (start, span)
    }
}

/// Whether a run as long as the rest of the turn beside the largest gap goes
/// through every angle, but not from `start`. Then two gaps are the largest,
/// the opening and a step of the boundary as long, and the run tells them apart.
fn takes_all((begin, run): (f64, f64), start: f64, polars: &[Vec<Polar>]) -> bool {
    let reaches = |a: f64| {
        let turn = (a - begin + tol::ANGLE_EPS).rem_euclid(TAU);
        turn < run + 2.0 * tol::ANGLE_EPS
    };
    let same = (start - begin + tol::ANGLE_EPS).rem_euclid(TAU) < 2.0 * tol::ANGLE_EPS;
    !same && polars.iter().flatten().filter_map(|p| p.angle).all(reaches)
}

/// The complement of the largest gap between the angles. Robust to faces that
/// straddle an angle of 0 or pi, where a plain minimum and maximum gave 270
/// degrees for a quarter turn.
fn outside_largest_gap(mut angles: Vec<f64>) -> (f64, f64) {
    angles.sort_by(|a, b| crate::cmp_f64_nan_last(*a, *b)); // #7674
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

/// The widest angle one unbroken run of a closed loop's steps covers, with the
/// angle it begins at. A run breaks where the way round is not known: at a
/// point on the axis, at a step of [`LONGEST_STEP`], and at an edge of which
/// only the two ends are known, unless it stays at its angle (a seam).
fn widest_run(points: &BoundaryLoop, polars: &[Polar], on_axis: f64) -> (f64, f64) {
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
    let first = (0..n).find(|&i| step(i).is_none()).map_or(0, |i| i + 1);
    // Turned so far, the least and the most of it, and the angle at the least.
    let (mut at, mut least, mut most, mut begin) = (0.0, 0.0, 0.0, None);
    let mut widest = (0.0, 0.0);
    for k in 0..n {
        let i = (first + k) % n;
        let from = *begin.get_or_insert(angle(i).unwrap_or(0.0));
        match step(i) {
            Some(d) => {
                at += d;
                if at < least {
                    (least, begin) = (at, angle((i + 1) % n));
                }
                most = f64::max(most, at);
            }
            None => (at, least, most, begin) = (0.0, 0.0, 0.0, None),
        }
        if most - least > widest.1 {
            widest = (begin.unwrap_or(from), most - least);
        }
    }
    widest
}
