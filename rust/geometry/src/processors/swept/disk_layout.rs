// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Legs, cuts and station rings of one mitred swept-disk run.

use super::{corner_axes, phase_axes, taper, transport_arc, tube_start_axes};
use super::{Joint, Leg, RingAxes, Station};

/// The legs, cuts and station rings of one run.
pub(super) struct Layout {
    pub(super) legs: Vec<Leg>,
    joints: Vec<Joint>,
    /// The frame arriving at and leaving each station.
    frames: Vec<(RingAxes, RingAxes)>,
    /// Phase turned by each station; entry `legs.len()` closes a loop.
    turns: Vec<f64>,
    factors: Vec<f64>,
    crowded: Vec<bool>,
    pub(super) rings: Vec<RingAxes>,
}

impl Layout {
    pub(super) fn new(points: &[Station], radius: f64, closed: bool) -> Self {
        let n = points.len();
        let leg_count = n - usize::from(!closed);
        let legs: Vec<_> = (0..leg_count).map(|i| Leg::new(points[i], points[(i + 1) % n])).collect();
        let previous = |i: usize| (i + leg_count - 1) % leg_count;
        let mut joints = vec![Joint::default(); n];
        for i in usize::from(!closed)..leg_count {
            joints[i] = Joint::new(legs[previous(i)].incoming, legs[i].outgoing, radius);
        }
        let (frames, phase) = transport(&legs, &joints, closed);
        let turns = distribute_phase(phase, &legs, &joints);
        let twists: Vec<_> = turns.windows(2).map(|t| t[1] - t[0]).collect();
        let (factors, crowded) = taper::limit_cuts(&legs, &joints, radius, &twists);
        let rings = frames
            .iter()
            .enumerate()
            .map(|(i, &(incoming, _))| {
                let joint = joints[i];
                let axes = if joint.stretch > 0.0 {
                    let (a, b) = (legs[previous(i)].incoming, legs[i].outgoing);
                    corner_axes(a, b, incoming, joint.stretch * factors[i]).0
                } else {
                    incoming
                };
                phase_axes(axes, turns[i])
            })
            .collect();
        Self { legs, joints, frames, turns, factors, crowded, rings }
    }

    /// How leg `i` restores its section between its end cuts, if it must.
    pub(super) fn cuts(&self, i: usize, radius: f64) -> Option<taper::LegCuts> {
        let leg = *self.legs.get(i)?;
        let ends = [i, (i + 1) % self.rings.len()];
        let twist = self.turns[i + 1] - self.turns[i];
        let limited = ends.map(|k| self.joints[k].capped || self.factors[k] < 1.0);
        if leg.curved {
            // An arc chord next to a limited corner tapers between the
            // projections of its end rings, measured along the chord.
            let reach = |(u, v): RingAxes| radius * u.dot(&leg.direction).hypot(v.dot(&leg.direction));
            let corner = ends.iter().any(|&k| self.joints[k].stretch > 0.0 && self.factors[k] < 1.0);
            return corner.then(|| taper::LegCuts {
                ends: ends.map(|k| taper::EndCut {
                    axes: self.rings[k],
                    frame: self.rings[k],
                    reach: reach(self.rings[k]),
                    limited: true,
                }),
                crowded: true,
                twist,
            });
        }
        if twist.abs() <= taper::MAX_TWIST && !limited.contains(&true) {
            return None;
        }
        Some(taper::LegCuts {
            ends: [0, 1].map(|end| taper::EndCut {
                axes: self.rings[ends[end]],
                frame: phase_axes(self.frames[i].1, self.turns[i + end]),
                reach: self.joints[ends[end]].reach * self.factors[ends[end]],
                limited: limited[end],
            }),
            crowded: self.crowded[i],
            twist,
        })
    }
}

/// Carry the start frame along the legs: the frame arriving at and leaving
/// each station, and for a closed loop the phase that turns the frame
/// returning to the seam back onto the first.
fn transport(legs: &[Leg], joints: &[Joint], closed: bool) -> (Vec<(RingAxes, RingAxes)>, f64) {
    let leg_count = legs.len();
    let previous = |i: usize| (i + leg_count - 1) % leg_count;
    let initial = tube_start_axes(if closed { legs[leg_count - 1].incoming } else { legs[0].outgoing });
    let mut frame = initial;
    let frames = joints
        .iter()
        .enumerate()
        .map(|(i, joint)| {
            let incoming = frame;
            if joint.stretch > 0.0 {
                (_, frame) = corner_axes(legs[previous(i)].incoming, legs[i].outgoing, frame, joint.stretch);
            }
            let outgoing = frame;
            if let Some(leg) = legs.get(i).filter(|leg| leg.curved) {
                frame = transport_arc(leg.outgoing, leg.incoming, frame);
            }
            (incoming, outgoing)
        })
        .collect();
    let phase = if closed { -frame.0.dot(&initial.1).atan2(frame.0.dot(&initial.0)) } else { 0.0 };
    (frames, phase)
}

/// Spread a closed loop's phase over the length the legs keep clear of their
/// cuts, so legs whose sections may be limited barely twist. Returns the
/// turn at each station, the last one at the seam again.
fn distribute_phase(phase: f64, legs: &[Leg], joints: &[Joint]) -> Vec<f64> {
    let clear: Vec<_> = (0..legs.len())
        .map(|i| (legs[i].length - joints[i].reach - joints[(i + 1) % joints.len()].reach).max(0.0))
        .collect();
    let weights = if clear.iter().sum::<f64>() > 0.0 {
        clear
    } else {
        legs.iter().map(|leg| leg.length).collect()
    };
    let total: f64 = weights.iter().sum();
    let mut walked = 0.0;
    let mut turns = vec![0.0];
    for weight in weights {
        walked += weight;
        turns.push(phase * walked / total);
    }
    turns
}
