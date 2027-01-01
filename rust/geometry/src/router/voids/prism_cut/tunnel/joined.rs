// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Outlines of openings that meet: their union, and what they leave of the
//! host's own outline. The 2D booleans are the engine's.

use super::super::kit::V2;
use super::outline::{Ring, View};
use crate::bool2d::{subtract_multiple_2d_counted, union_contours_to_shapes};
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v2::point_segment_distance;
use crate::profile::Profile2D;
use crate::router::voids::geom::sort_by_value;
use nalgebra::Point2;

/// The common outline of openings that cross the same faces. Where they overlap
/// or touch, the walls between them go.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn joined(view: &View, rings: &[Ring]) -> Option<Vec<Ring>> {
    if rings.len() == 1 {
        return Some(rings.to_vec());
    }
    clear_rings(view, union_contours_to_shapes(&contours(view, rings)))
}

/// What is left of a host outline around openings that reach over its edge.
/// `None` if they cut it in two, or if it is several bodies.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn trimmed(view: &View, host: &[Ring], openings: &[Ring]) -> Option<Vec<Ring>> {
    let mut holes = contours(view, host);
    let mut bodies = (0..holes.len()).filter(|&i| crate::bool2d::compute_signed_area(&holes[i]) > 0.0);
    let (outer, None) = (bodies.next()?, bodies.next()) else { return None };
    let host = Profile2D { outer: holes.swap_remove(outer), holes };
    let (left, pieces) = subtract_multiple_2d_counted(&host, &contours(view, openings)).ok()?;
    if pieces == 1 { clear_rings(view, vec![left]) } else { None }
}

/// The rings as seen, turned to run counter-clockwise where they do about `n`.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn contours(view: &View, rings: &[Ring]) -> Vec<Vec<Point2<f64>>> {
    let mut contours = Vec::with_capacity(rings.len());
    for ring in rings {
        let mut contour = Vec::with_capacity(ring.len());
        for [x, y] in view.seen(ring) {
            contour.push(Point2::new(x, y));
        }
        if !view.turns_along() {
            contour.reverse();
        }
        contours.push(contour);
    }
    contours
}

/// The shapes back in the plane through the origin. Neighbours less than a grid
/// step apart are one corner: a crossing beside a corner that was meant to lie
/// on the edge. So are two corners where outlines touch. `None` if a corner
/// comes so close to anything else.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn clear_rings(view: &View, shapes: Vec<Profile2D>) -> Option<Vec<Ring>> {
    let near = |a: V2, b: V2| (a[0] - b[0]).hypot(a[1] - b[1]) <= SNAP_GRID;
    let mut corners: Vec<V2> = Vec::new();
    let mut ends = Vec::new();
    for Profile2D { outer, mut holes } in shapes {
        holes.push(outer);
        for contour in holes {
            let first = corners.len();
            for p in contour {
                let p = [p.x, p.y];
                if corners.len() == first || !near(corners[corners.len() - 1], p) {
                    corners.push(p);
                }
            }
            if corners.len() > first + 1 && near(corners[first], corners[corners.len() - 1]) {
                corners.pop();
            }
            ends.push(corners.len());
        }
    }
    let mut order = Vec::with_capacity(corners.len());
    for (i, p) in corners.iter().enumerate() {
        order.push((p[0], i));
    }
    sort_by_value(&mut order);
    for (n, &(x, i)) in order.iter().enumerate() {
        let earlier = order[..n].iter().rev().take_while(|c| x - c.0 <= 2.0 * SNAP_GRID);
        if let Some(met) = earlier.map(|c| corners[c.1]).find(|&p| near(p, corners[i])) {
            corners[i] = met;
        }
    }
    let [i, j] = [(view.k + 1) % 3, (view.k + 2) % 3];
    let mut lifted = Vec::with_capacity(ends.len());
    let mut first = 0;
    for end in ends {
        let ring = &corners[first..end];
        first = end;
        if ring.len() < 3 {
            return None;
        }
        let mut lift = Ring::with_capacity(ring.len());
        for (e, &a) in ring.iter().enumerate() {
            let b = ring[(e + 1) % ring.len()];
            // The edge's own two ends lie on it, and one more corner that is
            // the same as one of them. Two more could be an edge along it.
            let from = order.partition_point(|c| c.0 < a[0].min(b[0]) - 2.0 * SNAP_GRID);
            let reach = order[from..].iter().take_while(|c| c.0 <= a[0].max(b[0]) + 2.0 * SNAP_GRID);
            let mut on_it = 0;
            for p in reach.map(|c| corners[c.1]) {
                if point_segment_distance(p, a, b) <= SNAP_GRID {
                    on_it += if p == a || p == b { 1 } else { 4 };
                }
            }
            if a == b || on_it > 3 {
                return None;
            }
            let mut p = [0.0; 3];
            (p[i], p[j]) = (a[0], a[1]);
            p[view.k] = -(view.n[i] * a[0] + view.n[j] * a[1]) / view.n[view.k];
            lift.push(p);
        }
        if !view.turns_along() {
            lift.reverse();
        }
        lifted.push(lift);
    }
    (!lifted.is_empty()).then_some(lifted)
}
