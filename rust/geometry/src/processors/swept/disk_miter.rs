// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::VecDeque;

use super::{tube_start_axes, Point3, Vector3, TUBE_DEDUPE_EPS};
use crate::diag::diag_warn;
use crate::math::tol::DIRECTION_MIN_LEN;

pub(super) type RingAxes = (Vector3<f64>, Vector3<f64>);

pub(super) struct MiterSections {
    pub(super) points: Vec<Point3<f64>>,
    pub(super) axes: Vec<RingAxes>,
    pub(super) closed: bool,
}

const MAX_STRETCH: f64 = 4.0;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Join {
    Forward,
    Miter,
    ShortReversal,
    Retraced,
}

fn classify(p: Point3<f64>, q: Point3<f64>, r: Point3<f64>, radius: f64) -> Join {
    let incoming = q - p;
    let outgoing = r - q;
    let before = incoming.norm();
    let after = outgoing.norm();
    let a = incoming / before;
    let b = outgoing / after;
    let cos_half = (a + b).norm() * 0.5;
    if cos_half <= DIRECTION_MIN_LEN || (r - p).norm() < TUBE_DEDUPE_EPS {
        Join::Retraced
    } else if (a - b).norm() <= DIRECTION_MIN_LEN {
        Join::Forward
    } else if cos_half < MAX_STRETCH.recip()
        && radius * MAX_STRETCH * (b - a).norm() * 0.5 >= before.min(after)
    {
        Join::ShortReversal
    } else {
        Join::Miter
    }
}

fn simplify_stations(input: &[Point3<f64>], radius: f64) -> (VecDeque<Point3<f64>>, bool) {
    let mut points: VecDeque<Point3<f64>> = VecDeque::with_capacity(input.len());
    let mut limited = 0;
    let mut omit_station = |join| {
        limited += usize::from(join == Join::ShortReversal);
        matches!(join, Join::Forward | Join::ShortReversal)
    };
    let closed = (input[0] - input[input.len() - 1]).norm() < TUBE_DEDUPE_EPS;
    for (i, &p) in input.iter().enumerate() {
        let p = if closed && i + 1 == input.len() {
            input[0]
        } else {
            p
        };
        if points
            .back()
            .is_some_and(|q| (p - q).norm() < TUBE_DEDUPE_EPS)
        {
            continue;
        }
        while points.len() > 1 {
            let n = points.len();
            if !omit_station(classify(points[n - 2], points[n - 1], p, radius)) {
                break;
            }
            points.pop_back();
        }
        points.push_back(p);
    }
    if closed {
        // Compare the duplicate endpoint with the first station, then check
        // both remaining joins next to the seam.
        if (points[0] - points[points.len() - 1]).norm() < TUBE_DEDUPE_EPS {
            points.pop_back();
        }
        while points.len() > 2 {
            let n = points.len();
            if omit_station(classify(points[n - 1], points[0], points[1], radius)) {
                points.pop_front();
            } else if omit_station(classify(points[n - 2], points[n - 1], points[0], radius)) {
                points.pop_back();
            } else {
                break;
            }
        }
    }
    if limited > 0 {
        diag_warn!({ stations = limited, "swept disk: skipped near-reversal vertices whose capped miters could not fit" } else {
            eprintln!("swept disk: skipped {limited} near-reversal vertex/vertices whose capped miters could not fit");
        });
    }
    (points, closed)
}

#[derive(Clone, Copy, Default)]
struct Joint {
    // Height of the unbounded bisector cut at radial coordinate r is
    // slope · r, using the corresponding leg's transverse plane.
    incoming_slope: Vector3<f64>,
    outgoing_slope: Vector3<f64>,
    reach: f64,
    stretch: f64,
}

impl Joint {
    fn new(a: Vector3<f64>, b: Vector3<f64>, radius: f64) -> Self {
        let Some(binormal) = a.cross(&b).try_normalize(DIRECTION_MIN_LEN) else {
            return Self::default();
        };
        let sec_half = 2.0 / (a + b).norm();
        let sin_half = (b - a).norm() * 0.5;
        let slope = sin_half * sec_half;
        let stretch = sec_half.min(MAX_STRETCH);
        Self {
            incoming_slope: -binormal.cross(&a) * slope,
            outgoing_slope: binormal.cross(&b) * slope,
            reach: radius * stretch * sin_half,
            stretch,
        }
    }
}

impl MiterSections {
    pub(super) fn build(input: &[Point3<f64>], radius: f64) -> Vec<Self> {
        let (mut points, closed) = simplify_stations(input, radius);
        let n = points.len();
        if n < 2 {
            return Vec::new();
        }
        let retraced = |a, b, c| classify(a, b, c, radius) == Join::Retraced;
        let start = usize::from(!closed);
        let end = n - usize::from(!closed);
        let mut splits: Vec<_> = (start..end)
            .filter(|&i| retraced(points[(i + n - 1) % n], points[i], points[(i + 1) % n]))
            .collect();
        if splits.is_empty() {
            return vec![Self::sweep(points.make_contiguous(), radius, closed)];
        }

        diag_warn!({ stations = splits.len(), "swept disk: capping runs at retraced joints" } else {
            eprintln!("swept disk: capping runs at {} retraced joint(s)", splits.len());
        });
        if closed && n == 2 {
            // The closed two-leg trace covers the same cylinder twice.
            return vec![Self::sweep(points.make_contiguous(), radius, false)];
        }
        if closed {
            // Start and end at the first cusp so every regular corner stays
            // joined, including the one originally at the closing station.
            let first = splits.remove(0);
            points.rotate_left(first);
            points.push_back(points[0]);
            for i in &mut splits {
                *i -= first;
            }
        }
        let points = points.make_contiguous();
        let mut start = 0;
        splits.push(points.len() - 1);
        splits
            .into_iter()
            .map(|end| {
                let run = Self::sweep(&points[start..=end], radius, false);
                start = end;
                run
            })
            .collect()
    }

    fn sweep(points: &[Point3<f64>], radius: f64, closed: bool) -> Self {
        let n = points.len();
        let leg_count = n - usize::from(!closed);
        let legs: Vec<_> = (0..leg_count)
            .map(|i| {
                let chord = points[(i + 1) % n] - points[i];
                let length = chord.norm();
                (chord / length, length)
            })
            .collect();
        let previous = |i| if i == 0 { leg_count - 1 } else { i - 1 };
        let mut joints = vec![Joint::default(); n];
        for i in usize::from(!closed)..leg_count {
            joints[i] = Joint::new(legs[previous(i)].0, legs[i].0, radius);
        }

        let mut factors = vec![1.0_f64; n];
        let mut crowded = vec![false; leg_count];
        for (i, &(_, length)) in legs.iter().enumerate() {
            let j = (i + 1) % n;
            let (a, b) = (joints[i], joints[j]);
            let total_reach = a.reach + b.reach;
            if length > total_reach {
                continue;
            }
            // Both cuts are measured on the SAME generator. The largest
            // difference over a disk is its radius times the norm of the
            // difference of the signed slopes. Parallel cuts can overlap
            // axially while staying disjoint at every radial coordinate.
            let relative_reach = radius * (a.outgoing_slope - b.incoming_slope).norm();
            if length <= relative_reach {
                // Once the cuts cross, bound both reaches independently.
                // This still holds if the next leg also limits a shared cut.
                // Preserve a shallow corner whose entire reach already fits.
                crowded[i] = true;
                let (minor, major) = if a.reach < b.reach { (i, j) } else { (j, i) };
                let available = 0.999 * length;
                let minor_reach = joints[minor].reach;
                let reserved = minor_reach.min(available * 0.5);
                if minor_reach > reserved {
                    factors[minor] = factors[minor].min(reserved / minor_reach);
                }
                factors[major] = factors[major].min((available - reserved) / joints[major].reach);
            }
        }

        let first_leg = if closed { leg_count - 1 } else { 0 };
        let initial = tube_start_axes(legs[first_leg].0);
        let mut frame = initial;
        let mut sections = Self {
            points: Vec::with_capacity(n),
            axes: Vec::with_capacity(n),
            closed,
        };
        let mut phase_stations = Vec::new();
        for (i, &point) in points.iter().enumerate() {
            let has_corner = (closed || i > 0) && i < leg_count;
            let (ring, outgoing_frame) = if has_corner {
                corner_axes(
                    legs[previous(i)].0,
                    legs[i].0,
                    frame,
                    joints[i].stretch * factors[i],
                )
            } else {
                (frame, frame)
            };
            sections.push_section(point, ring, i as f64, &mut phase_stations);

            if i < leg_count && !crowded[i] {
                let j = (i + 1) % n;
                let (direction, length) = legs[i];
                let a = joints[i].reach * factors[i];
                let b = joints[j].reach * factors[j];
                // Put an orthogonal section just past a limited cut wherever
                // there is room. The taper then ends near the joint instead
                // of continuing all the way to the next station.
                let after = a * 1.001;
                let before = length - b * 1.001;
                if after < before {
                    let mut push = |distance: f64, axes| {
                        sections.push_section(
                            point + direction * distance,
                            axes,
                            i as f64 + distance / length,
                            &mut phase_stations,
                        );
                    };
                    if factors[i] < 1.0 {
                        push(
                            after * 0.5,
                            transition_axes(outgoing_frame, ring, direction),
                        );
                        push(after, outgoing_frame);
                    }
                    if factors[j] < 1.0 {
                        let (end_ring, _) = corner_axes(
                            direction,
                            legs[j].0,
                            outgoing_frame,
                            joints[j].stretch * factors[j],
                        );
                        push(before, outgoing_frame);
                        push(
                            (before + length) * 0.5,
                            transition_axes(outgoing_frame, end_ring, direction),
                        );
                    }
                }
            }
            frame = outgoing_frame;
        }
        if closed {
            // Transport around a non-planar loop can return a rotated frame.
            // Distribute that phase continuously across the shared seam.
            let phase = frame.0.dot(&initial.1).atan2(frame.0.dot(&initial.0));
            for ((u, v), station) in sections.axes.iter_mut().zip(phase_stations).skip(1) {
                let (sin, cos) = (-phase * station / n as f64).sin_cos();
                (*u, *v) = (*u * cos + *v * sin, *v * cos - *u * sin);
            }
        }
        sections
    }

    fn push_section(
        &mut self,
        point: Point3<f64>,
        axes: RingAxes,
        station: f64,
        phases: &mut Vec<f64>,
    ) {
        self.points.push(point);
        self.axes.push(axes);
        if self.closed {
            phases.push(station);
        }
    }
}

/// Reach the full radial section halfway through the taper. Retaining half
/// the miter's axial displacement at this ring keeps the cuts ordered along
/// each generator while the ring becomes orthogonal to the leg.
fn transition_axes(frame: RingAxes, ring: RingAxes, tangent: Vector3<f64>) -> RingAxes {
    let add_half_reach = |radial, cut: Vector3<f64>| radial + tangent * (0.5 * cut.dot(&tangent));
    (
        add_half_reach(frame.0, ring.0),
        add_half_reach(frame.1, ring.1),
    )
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
