// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{tube_start_axes, Point3, Vector3, TUBE_DEDUPE_EPS};
use crate::math::tol::DIRECTION_MIN_LEN;

pub(super) type RingAxes = (Vector3<f64>, Vector3<f64>);

pub(super) struct MiterSections {
    pub(super) points: Vec<Point3<f64>>,
    pub(super) axes: Vec<RingAxes>,
    pub(super) closed: bool,
}

pub(super) enum Unmiterable {
    Retraced,
    ShortReversal,
}

impl MiterSections {
    pub(super) fn build(points: &[Point3<f64>], radius: f64) -> Result<Self, Unmiterable> {
        let mut points = points.to_vec();
        points.dedup_by(|a, b| (*a - *b).norm() < TUBE_DEDUPE_EPS);
        let closed =
            points.len() > 2 && (points[0] - points[points.len() - 1]).norm() < TUBE_DEDUPE_EPS;
        if closed {
            // Put the closing leg on the same centre as the shared seam ring.
            let last = points.len() - 1;
            points[last] = points[0];
        }
        let legs: Vec<_> = points
            .windows(2)
            .map(|pair| {
                let chord = pair[1] - pair[0];
                let length = chord.norm();
                (chord / length, length)
            })
            .collect();
        let leg_count = legs.len();
        if leg_count == 0 {
            return Err(Unmiterable::Retraced);
        }

        // IFC permits limiting near-reversal miters. Even the limited miter
        // must fit: a tiny backwards leg between arcs (e.g. test-2026 #641)
        // would otherwise be compressed almost flat by the cut budget.
        const MAX_STRETCH: f64 = 4.0;
        let mut short_reversal = false;
        let first_corner = usize::from(!closed);
        let previous = |i| if i == 0 { leg_count - 1 } else { i - 1 };
        let mut miters = vec![(1.0, 0.0); points.len()];
        for i in first_corner..leg_count {
            let (a, before_len) = legs[previous(i)];
            let (b, after_len) = legs[i];
            let cos_half = (a + b).norm() * 0.5;
            let sin_half = (b - a).norm() * 0.5;
            if cos_half <= DIRECTION_MIN_LEN {
                // A retraced leg has no bisector plane or valid swept joint.
                return Err(Unmiterable::Retraced);
            }
            let required_stretch = cos_half.recip();
            let stretch = required_stretch.min(MAX_STRETCH);
            let axial = radius * stretch * sin_half;
            short_reversal |= required_stretch > MAX_STRETCH && axial >= before_len.min(after_len);
            miters[i] = (stretch, axial);
        }
        if short_reversal {
            return Err(Unmiterable::ShortReversal);
        }

        let first_tangent = legs[previous(first_corner)].0;
        let initial = tube_start_axes(first_tangent);
        let mut frame = initial;
        let mut axes = Vec::with_capacity(points.len());
        if !closed {
            axes.push(frame);
        }

        let leg_budget = |i: usize| {
            let end = if closed && i + 1 == leg_count {
                0
            } else {
                i + 1
            };
            let span = miters[i].1 + miters[end].1;
            // Two tilted cuts must stay in order on the leg's inner wall.
            (0.99 * legs[i].1 / span).min(1.0)
        };
        for i in first_corner..leg_count {
            let before = previous(i);
            let stretch = miters[i].0 * leg_budget(before).min(leg_budget(i));
            let (ring, next_frame) = corner_axes(legs[before].0, legs[i].0, frame, stretch);
            axes.push(ring);
            frame = next_frame;
        }
        if closed {
            points.pop();
            // Transport around a non-planar loop can return a rotated frame.
            // Distribute that phase over the loop so there is no jump at the seam.
            let phase = frame.0.dot(&initial.1).atan2(frame.0.dot(&initial.0));
            let count = axes.len() as f64;
            for (i, (u, v)) in axes.iter_mut().enumerate().skip(1) {
                let (sin, cos) = (-phase * i as f64 / count).sin_cos();
                (*u, *v) = (*u * cos + *v * sin, *v * cos - *u * sin);
            }
        } else {
            axes.push(frame);
        }
        Ok(Self {
            points,
            axes,
            closed,
        })
    }
}

fn corner_axes(
    incoming: Vector3<f64>,
    outgoing: Vector3<f64>,
    frame: RingAxes,
    stretch: f64,
) -> (RingAxes, RingAxes) {
    let turn = incoming.cross(&outgoing);
    let Some(binormal) = turn.try_normalize(DIRECTION_MIN_LEN) else {
        return (frame, frame);
    };
    let incoming_radial = binormal.cross(&incoming);
    let outgoing_radial = binormal.cross(&outgoing);
    // Project the incoming disk onto the bisector plane along the leg.
    // The bend axis stays fixed. In the bend plane the shared ring stretches
    // by sec(turn/2), so its projection along either leg is the same disk.
    let miter_radial = (outgoing - incoming).normalize() * stretch;

    let map =
        |v: Vector3<f64>, radial| binormal * v.dot(&binormal) + radial * v.dot(&incoming_radial);
    (
        (map(frame.0, miter_radial), map(frame.1, miter_radial)),
        (map(frame.0, outgoing_radial), map(frame.1, outgoing_radial)),
    )
}
