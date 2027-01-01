// SPDX-License-Identifier: MPL-2.0
//! A cylindrical face with a corner that does not lie on it.
//!
//! Some files end an arc at the corners of another arc with another radius,
//! so the corner lies off the circle and off the cylinder (#14983). The flat
//! face beside it has the point as the file gives it. A round face that puts it
//! on its own radius leaves a slit there, and no finer step makes it smaller.
//!
//! Such a face takes the points of its edges as its rims, all of them from corner
//! to corner, as the flat face does. In a file whose arcs have the radius of the
//! face, those between the corners lie on it.
use super::angular::{full_turn_angle, wrap, RimSteps};
use super::edge_loop::BoundaryLoop;
use crate::math::tol;
use crate::trial_counts::{self, Fallback};
use crate::Point3;

/// The points of the lower and of the upper rim as the file's edges give them,
/// for a face whose farthest point lies off its `radius` by a length that is
/// followed. `None` leaves the rims as they are, on the radius. A point further
/// off is counted, but not on a full turn, on a rim without an edge or beside a
/// second loop: those return first.
///
/// `loops` are the face's loops in the cylinder's own frame and `authored` the
/// points of its only loop as the file gives them, `heights` those of the two
/// rims, and `metres` the length of a file unit. Every point of the loop has to
/// lie on a rim, each rim in one run with the steps that the face has there.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn take(
    loops: &[BoundaryLoop],
    authored: &[Point3<f64>],
    rims: &mut RimSteps,
    (heights, eps): ([f64; 2], f64),
    (radius, metres): (f64, f64),
) -> Option<[Vec<Point3<f64>>; 2]> {
    let [ring] = loops else {
        return None;
    };
    let n = ring.len();
    // A rim with one point only gets other steps later (`step_bare_strip`).
    if rims.full_turn || rims.bare || n != authored.len() {
        return None;
    }
    let off = |p: &Point3<f64>| (p.x.hypot(p.y) - radius).abs() * metres;
    let farthest = ring.iter().fold(0.0, |far: f64, p| far.max(off(&p.point)));
    if farthest <= tol::CORNER_ON_CYLINDER_M {
        return None;
    }
    if farthest > tol::CORNER_OFF_CYLINDER_MAX_M {
        trial_counts::note(Fallback::CornerOff);
        crate::diag::diag_debug!({ metres_off = farthest, "advanced_face: cylindrical face with a corner too far off it, kept on its radius" } else {});
        return None;
    }
    let start = rims.first.first()?.1;
    let along = |k: usize| {
        let p = &ring[k].point;
        // A point on the first generator may lie a hair before the start.
        wrap(full_turn_angle(p.y, p.x) - start + tol::ANGLE_EPS) - tol::ANGLE_EPS
    };
    let mut points = [Vec::new(), Vec::new()];
    let mut stations = [Vec::new(), Vec::new()];
    for side in 0..2 {
        let on_rim = |k: usize| (ring[k % n].point.z - heights[side]).abs() <= eps;
        let first = (0..n).find(|&k| on_rim(k) && !on_rim(k + n - 1))?;
        let mut run: Vec<usize> = (first..first + n).take_while(|&k| on_rim(k)).map(|k| k % n).collect();
        if along(run[0]) > along(run[run.len() - 1]) {
            run.reverse();
        }
        // A corner off the radius can also be turned against the one above or
        // below it. The rim then has a station of the other rim beyond the
        // corner, where the file has no point. The corner takes its place.
        let (from, to) = (along(run[0]) + tol::ANGLE_EPS, along(run[run.len() - 1]) - tol::ANGLE_EPS);
        let rim = [&rims.first, &rims.second][side];
        stations[side].push(*rim.first()?);
        stations[side].extend(rim.iter().filter(|station| station.0 > from && station.0 < to));
        stations[side].push(*rim.last()?);
        if stations[side].len() != run.len() || !run.windows(2).all(|w| along(w[0]) < along(w[1])) {
            return None;
        }
        points[side] = run.iter().map(|&k| authored[k]).collect();
    }
    // A point between the rims would stay on the radius, beside the straight
    // line between two corners.
    if points[0].len() + points[1].len() != n {
        return None;
    }
    [rims.first, rims.second] = stations;
    Some(points)
}

#[cfg(test)]
#[path = "own_corners_tests.rs"]
mod tests;
