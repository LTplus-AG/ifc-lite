// SPDX-License-Identifier: MPL-2.0

//! Local limits for swept-disk miter cuts that would cross on a leg.

use super::{Joint, Leg, MiterSections, Point3, RingAxes, Vector3};
use std::collections::VecDeque;

/// The cut ring at one end of a leg.
pub(super) struct EndCut {
    pub(super) axes: RingAxes,
    /// The full transverse section on this leg next to the cut.
    pub(super) frame: RingAxes,
    /// How far the cut ring reaches along the leg from its station.
    pub(super) reach: f64,
    pub(super) limited: bool,
}

/// The cuts at both ends of one leg, and how the leg joins them.
pub(super) struct LegCuts {
    pub(super) ends: [EndCut; 2],
    pub(super) crowded: bool,
    /// Turn of the end frame about the leg, from a closed loop's phase.
    pub(super) twist: f64,
}

/// Largest turn of a full section between two rings of a twisted leg. The
/// mesh strip narrows to cos(turn/2) of the radius halfway between them.
pub(super) const MAX_TWIST: f64 = std::f64::consts::FRAC_PI_6;

impl MiterSections {
    /// Restore the section between the cuts of a leg. Each limited
    /// cut is extruded along the leg to a transverse plane with the same
    /// projected contour, so the outer wall and the bore change size only
    /// between transverse planes, where every slice scales one polygon for
    /// both. A crowded leg tapers from one projected cut to the other; any
    /// other leg returns to the full section a short margin past the cut,
    /// and turns between full sections in steps of at most [`MAX_TWIST`].
    pub(super) fn recover_leg(
        &mut self,
        start: Point3<f64>,
        leg: Leg,
        cuts: LegCuts,
        radius: f64,
        circle: &[(f64, f64)],
    ) {
        let LegCuts { ends: [a, b], crowded, twist } = cuts;
        let Leg { direction: tangent, length, .. } = leg;
        let gap = length - a.reach - b.reach;
        if crowded && gap <= 0.0 {
            // An arc chord whose smooth end alone fills it has no room.
            return;
        }
        let project = |(u, v): RingAxes| (u - tangent * u.dot(&tangent), v - tangent * v.dot(&tangent));
        let margin = |reach: f64| {
            if crowded {
                0.25 * gap
            } else {
                (0.1 * reach).max(0.05 * radius).min(0.125 * gap)
            }
        };
        let twisted = !crowded && gap > 0.0 && twist.abs() > MAX_TWIST;
        let mut sections = Vec::with_capacity(4);
        if crowded || a.limited {
            let m = margin(a.reach);
            sections.push((a.reach + m, project(a.axes)));
            if !crowded {
                sections.push((a.reach + 2.0 * m, a.frame));
            }
        } else if twisted {
            sections.push((a.reach + margin(a.reach), a.frame));
        }
        let mut tail = Vec::with_capacity(2);
        if crowded || b.limited {
            let m = margin(b.reach);
            if !crowded {
                tail.push((length - b.reach - 2.0 * m, b.frame));
            }
            tail.push((length - b.reach - m, project(b.axes)));
        } else if twisted {
            tail.push((length - b.reach - margin(b.reach), b.frame));
        }
        if let (true, Some(&(x0, _)), Some(&(x1, _))) = (twisted, sections.last(), tail.first()) {
            let steps = (twist.abs() / MAX_TWIST).ceil();
            for k in 1..steps as usize {
                let s = k as f64 / steps;
                sections.push((x0 + (x1 - x0) * s, super::phase_axes(a.frame, twist * s)));
            }
        }
        sections.extend(tail);
        let mut previous: Option<(f64, RingAxes)> = None;
        for (x, axes) in sections {
            if let Some(from) = previous {
                let mut budget = MAX_TAPER_RINGS;
                self.refine_taper((start, tangent), from, (x, axes), circle, MAX_TAPER_DEPTH, &mut budget);
            }
            self.push(start + tangent * x, axes);
            previous = Some((x, axes));
        }
    }

    /// Split the taper between two transverse sections at their midpoint
    /// until the mesh strips of every step nest: each slice of a step's two
    /// triangles per quad then winds positively about the leg, so the bore,
    /// the same polygon scaled, stays inside the outer wall. Steps converge
    /// geometrically on a flat section, so the depth is generous and a ring
    /// budget bounds the total.
    fn refine_taper(
        &mut self,
        (start, tangent): (Point3<f64>, Vector3<f64>),
        (x0, from): (f64, RingAxes),
        (x1, to): (f64, RingAxes),
        circle: &[(f64, f64)],
        depth: u32,
        budget: &mut u32,
    ) {
        if depth == 0 || *budget == 0 || strips_nest(from, to, tangent, circle) {
            return;
        }
        // A blend that no longer winds about the leg cannot be split into
        // nesting steps.
        let mid = (0.5 * (x0 + x1), ((from.0 + to.0) * 0.5, (from.1 + to.1) * 0.5));
        if !strips_nest(mid.1, mid.1, tangent, circle) {
            return;
        }
        *budget -= 1;
        self.refine_taper((start, tangent), (x0, from), mid, circle, depth - 1, budget);
        self.push(start + tangent * mid.0, mid.1);
        self.refine_taper((start, tangent), mid, (x1, to), circle, depth - 1, budget);
    }
}

const MAX_TAPER_DEPTH: u32 = 16;
const MAX_TAPER_RINGS: u32 = 64;

/// Whether the strip from transverse ring `a` to ring `b` (axes about the
/// same leg axis) winds positively in every slice. The mesh joins `a_j` to
/// `b_(j+1)`, so a slice runs through `(1-t)a_j + t b_j` and
/// `(1-t)a_j + t b_(j+1)`; both windings are linear in `t` after factoring.
pub(super) fn strips_nest(a: RingAxes, b: RingAxes, axis: Vector3<f64>, circle: &[(f64, f64)]) -> bool {
    let at = |(u, v): RingAxes, j: usize| {
        let (cos, sin) = circle[j % circle.len()];
        u * cos + v * sin
    };
    let wind = |p: Vector3<f64>, q: Vector3<f64>| p.cross(&q).dot(&axis);
    (0..circle.len()).all(|j| {
        let (a0, a1, b0, b1) = (at(a, j), at(a, j + 1), at(b, j), at(b, j + 1));
        wind(a0, a1) > 0.0 && wind(b0, b1) > 0.0 && wind(a0, b1 - b0) > 0.0 && wind(a0 - a1, b1) > 0.0
    })
}

/// Reduce miter cuts until no generator of any leg runs backwards: the
/// stretch factor of each joint, and which straight legs are crowded (their
/// cut envelopes were limited to fit). Factors only decrease, so a leg is
/// rechecked when a cut it shares moves, and the loop reaches a fixed point.
pub(super) fn limit_cuts(
    legs: &[Leg],
    joints: &[Joint],
    radius: f64,
    twists: &[f64],
) -> (Vec<f64>, Vec<bool>) {
    let n = joints.len();
    let mut factors = vec![1.0_f64; n];
    let mut crowded = vec![false; legs.len()];
    let mut pending: VecDeque<_> = (0..legs.len()).collect();
    while let Some(i) = pending.pop_front() {
        let limits = if legs[i].curved {
            curved_limits(i, legs, joints, &factors, radius)
        } else if crowded[i] {
            Vec::new()
        } else {
            let limits = straight_limits(i, legs, joints, &factors, radius, twists[i]);
            crowded[i] = !limits.is_empty();
            limits
        };
        for (k, factor) in limits {
            if factor < factors[k] {
                factors[k] = factor;
                let before = (k + legs.len() - 1) % legs.len();
                for leg in [k, before] {
                    if leg != i && leg < legs.len() && (leg == k || k > 0 || legs.len() == n) {
                        pending.push_back(leg);
                    }
                }
            }
        }
    }
    (factors, crowded)
}

/// Limits for the cuts at both ends of straight leg `i`, empty when they fit.
fn straight_limits(
    i: usize,
    legs: &[Leg],
    joints: &[Joint],
    factors: &[f64],
    radius: f64,
    twist: f64,
) -> Vec<(usize, f64)> {
    let j = (i + 1) % joints.len();
    let (a, b) = (joints[i], joints[j]);
    let Leg { direction: tangent, length, .. } = legs[i];
    let (reach_a, reach_b) = (a.reach * factors[i], b.reach * factors[j]);
    let available = 0.95 * length;
    if reach_a + reach_b < available {
        return Vec::new();
    }
    // Full projected disks can share generators even if their axial
    // envelopes overlap. A closed loop's phase turns the end ring about
    // the leg, so compare the end cut at both turns as well as untwisted.
    // Limited cuts have different projected contours, so use their
    // independent envelopes instead.
    if !a.capped && !b.capped && factors[i] == 1.0 && factors[j] == 1.0 {
        let slope = b.incoming_slope;
        let reach = [0.0, twist, -twist]
            .map(|turn: f64| {
                let (sin, cos) = turn.sin_cos();
                let turned = slope * cos + tangent.cross(&slope) * sin;
                (a.outgoing_slope - turned).norm()
            })
            .into_iter()
            .fold(0.0, f64::max)
            * radius;
        if reach < length {
            return Vec::new();
        }
    }
    // Bound both envelopes independently. A shallow cut keeps its reach
    // when it fits in half the leg.
    let (minor, major) = if reach_a < reach_b { (i, j) } else { (j, i) };
    let reserved = (joints[minor].reach * factors[minor]).min(available * 0.5);
    [(minor, reserved), (major, available - reserved)]
        .into_iter()
        .filter(|&(k, budget)| joints[k].reach * factors[k] > budget)
        .map(|(k, budget)| (k, budget / joints[k].reach))
        .collect()
}

/// Limits for an authored corner at either end of arc chord `i`. The chord
/// keeps its sections normal to the arc's own tangents, so each end ring's
/// reach along the chord is measured from its axes: radius x |(u.c, v.c)|.
/// A smooth end keeps its ring; corners share the rest of the chord.
fn curved_limits(i: usize, legs: &[Leg], joints: &[Joint], factors: &[f64], radius: f64) -> Vec<(usize, f64)> {
    let leg = legs[i];
    let chord = leg.direction;
    // (binormal.c, bisector.c, stretch) of the corner cut at joint k.
    let corner = |k: usize| {
        let joint = joints[k];
        (joint.stretch > 0.0).then(|| {
            let (a, b) = (legs[(k + legs.len() - 1) % legs.len()].incoming, legs[k].outgoing);
            let binormal = a.cross(&b).normalize();
            (binormal.dot(&chord), (b - a).normalize().dot(&chord), joint.stretch)
        })
    };
    let ends = [(i, leg.outgoing), ((i + 1) % joints.len(), leg.incoming)];
    let extent = |(k, tangent): (usize, Vector3<f64>)| match corner(k) {
        Some((across, along, stretch)) => radius * across.hypot(along * stretch * factors[k]),
        None => radius * tangent.cross(&chord).norm(),
    };
    let available = 0.95 * leg.length;
    if extent(ends[0]) + extent(ends[1]) < available {
        return Vec::new();
    }
    let smooth: f64 = ends.into_iter().filter(|&(k, _)| corner(k).is_none()).map(extent).sum();
    let corners: Vec<_> = ends.into_iter().filter_map(|(k, _)| corner(k).map(|c| (k, c))).collect();
    let share = (available - smooth).max(0.0) / corners.len() as f64 / radius;
    corners
        .into_iter()
        .map(|(k, (across, along, stretch))| {
            let room = share * share - across * across;
            let factor = if room > 0.0 { room.sqrt() / (along.abs() * stretch) } else { 0.0 };
            (k, factor.min(1.0))
        })
        .collect()
}
