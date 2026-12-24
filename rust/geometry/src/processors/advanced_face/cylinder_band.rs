// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A face on a cylinder between two circles round its axis, drawn from the
//! points of its own edges, so that it meets the faces beside it (#14983).

use crate::math::tol;
use crate::Point3;
use std::f64::consts::{PI, TAU};

/// A loop point on the cylinder.
pub(super) struct SurfacePoint {
    pub(super) xyz: Point3<f64>,
    pub(super) radius: f64,
    /// Round the axis, in `[0, TAU)`.
    pub(super) angle: f64,
    /// Along the axis.
    pub(super) height: f64,
    /// As `BoundaryPoint::follows_curve`.
    pub(super) follows_curve: bool,
}

/// Points this close, as a part of the band's height, are at one height. Every
/// point is drawn where it is, so this only tells the two edges apart.
const LEVEL_REL: f64 = 1e-3;
/// Points of the two edges this close, as a part of the shortest step, are
/// above each other. The digits a file is written with set them apart.
const COLUMN_REL: f64 = 1e-2;
/// A point this little short of a full turn is one at the start.
const FULL_TURN_SLACK: f64 = 1e-3;
/// An edge known by its ends only that turns more than this is no arc drawn
/// coarsely but a curve that was not read: the band would be flat there.
const LONGEST_UNREAD_TURN: f64 = PI / 12.0;

/// Positions and triangles, two for each step of the edges, outside out.
///
/// `None` for a face that is not a band over `span` from `start` whose lower
/// and upper edge have their points at the same angles.
pub(super) fn band(loops: &[Vec<SurfacePoint>], radius: f64, (start, span): (f64, f64)) -> Option<(Vec<Point3<f64>>, Vec<u32>)> {
    let points = || loops.iter().flatten();
    let (low, high) = points().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), p| (lo.min(p.height), hi.max(p.height)));
    let level_eps = (high - low) * LEVEL_REL;
    if level_eps <= 0.0 || !points().all(|p| (p.radius - radius).abs() <= radius * tol::EXTRUSION_FACE_OFF_SURFACE_REL) {
        return None;
    }
    let full = span == TAU;
    // The angle from `start`, and the level: 0 for the lower edge, 1 for the upper.
    let place = |p: &SurfacePoint| {
        let mut turn = (p.angle - start).rem_euclid(TAU);
        if turn > if full { TAU - FULL_TURN_SLACK } else { span + tol::ANGLE_EPS } {
            turn -= TAU;
        }
        let level = if p.height - low <= level_eps { 0 } else if high - p.height <= level_eps { 1 } else { return None };
        (full || turn >= -tol::ANGLE_EPS).then_some((turn, level))
    };
    let mut edges: [Vec<(f64, Point3<f64>)>; 2] = [Vec::new(), Vec::new()];
    for p in points() {
        let (turn, level) = place(p)?;
        edges[level].push((turn, p.xyz));
    }
    for edge in &mut edges {
        edge.sort_by(|a, b| a.0.total_cmp(&b.0));
        edge.dedup_by(|b, a| b.0 - a.0 <= tol::ANGLE_EPS);
    }
    let [lower, upper] = edges;
    let n = lower.len();
    if n != upper.len() || n < if full { 3 } else { 2 } {
        return None;
    }
    let shortest = lower.windows(2).map(|w| w[1].0 - w[0].0).fold(TAU + lower[0].0 - lower[n - 1].0, f64::min);
    let column_eps = shortest * COLUMN_REL;
    if lower.iter().zip(&upper).any(|(a, b)| (a.0 - b.0).abs() > column_eps) {
        return None;
    }
    let column = |turn: f64| lower.partition_point(|c| c.0 < turn - 1.5 * column_eps).min(n - 1);
    // The loops have to run along every step of both edges once, and up and
    // down only at the band's ends or, once round, at a seam.
    let steps = if full { n } else { n - 1 };
    let mut walked = [vec![false; steps], vec![false; steps]];
    for ring in loops {
        for (i, p) in ring.iter().enumerate() {
            let ((from, level), (to, next_level)) = (place(p)?, place(&ring[(i + 1) % ring.len()])?);
            let (a, b) = (column(from), column(to));
            if level != next_level {
                if a != b || !(full || a == 0 || a == n - 1) {
                    return None;
                }
            } else if a != b {
                let step = match a.abs_diff(b) {
                    1 => a.min(b),
                    d if full && d == n - 1 => n - 1,
                    _ => return None,
                };
                let turn = (from - to).abs();
                if std::mem::replace(&mut walked[level][step], true) || !(p.follows_curve || turn.min(TAU - turn) <= LONGEST_UNREAD_TURN) {
                    return None;
                }
            }
        }
    }
    if !walked.iter().flatten().all(|&w| w) {
        return None;
    }
    let mut indices = Vec::with_capacity(steps * 6);
    for a in 0..steps {
        let b = (a + 1) % n;
        indices.extend([a, b, n + b, a, n + b, n + a].map(|i| i as u32));
    }
    Some((lower.into_iter().chain(upper).map(|(_, p)| p).collect(), indices))
}
