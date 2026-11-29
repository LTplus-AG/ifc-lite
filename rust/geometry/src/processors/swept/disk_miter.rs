// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::VecDeque;

use crate::profiles::indexed_3d::ArcTangents;

#[path = "disk_layout.rs"]
mod layout;
#[path = "disk_taper.rs"]
mod taper;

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

#[derive(Clone, Copy)]
struct Station {
    point: Point3<f64>,
    arcs: ArcTangents,
}

#[derive(Clone, Copy)]
struct Leg {
    direction: Vector3<f64>,
    length: f64,
    outgoing: Vector3<f64>,
    incoming: Vector3<f64>,
    curved: bool,
}

impl Leg {
    fn new(start: Station, end: Station) -> Self {
        let chord = end.point - start.point;
        let length = chord.norm();
        let direction = chord / length;
        let arc = start.arcs.outgoing.zip(end.arcs.incoming);
        let (outgoing, incoming) = arc.unwrap_or((direction, direction));
        Self { direction, length, outgoing, incoming, curved: arc.is_some() }
    }
}

fn simplify_stations(input: &[Point3<f64>], radius: f64, arcs: &[ArcTangents]) -> (VecDeque<Station>, bool) {
    let mut stations: VecDeque<Station> = VecDeque::with_capacity(input.len());
    let mut limited = 0;
    let mut omit_station = |a: Station, b: Station, c: Station| {
        if b.arcs.incoming.is_some() || b.arcs.outgoing.is_some() {
            return false;
        }
        let join = classify(a.point, b.point, c.point, radius);
        limited += usize::from(join == Join::ShortReversal);
        matches!(join, Join::Forward | Join::ShortReversal)
    };
    let closed = (input[0] - input[input.len() - 1]).norm() < TUBE_DEDUPE_EPS;
    for (i, &point) in input.iter().enumerate() {
        let point = if closed && i + 1 == input.len() { input[0] } else { point };
        let next = Station { point, arcs: arcs.get(i).copied().unwrap_or_default() };
        if stations.back().is_some_and(|q| (point - q.point).norm() < TUBE_DEDUPE_EPS) {
            continue;
        }
        while stations.len() > 1 {
            let n = stations.len();
            if !omit_station(stations[n - 2], stations[n - 1], next) {
                break;
            }
            stations.pop_back();
        }
        stations.push_back(next);
    }
    if closed {
        // Compare the duplicate endpoint with the first station, then check
        // both remaining joins next to the seam.
        if (stations[0].point - stations[stations.len() - 1].point).norm() < TUBE_DEDUPE_EPS {
            let seam = stations.pop_back().unwrap();
            stations[0].arcs.incoming = seam.arcs.incoming;
        }
        while stations.len() > 2 {
            let n = stations.len();
            if omit_station(stations[n - 1], stations[0], stations[1]) {
                stations.pop_front();
            } else if omit_station(stations[n - 2], stations[n - 1], stations[0]) {
                stations.pop_back();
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
    (stations, closed)
}

#[derive(Clone, Copy, Default)]
struct Joint {
    // Height of the unbounded bisector cut at radial coordinate r is
    // slope · r, using the corresponding leg's transverse plane.
    incoming_slope: Vector3<f64>,
    outgoing_slope: Vector3<f64>,
    reach: f64,
    stretch: f64,
    capped: bool,
}

impl Joint {
    fn new(a: Vector3<f64>, b: Vector3<f64>, radius: f64) -> Self {
        let Some(binormal) = a.cross(&b).try_normalize(DIRECTION_MIN_LEN) else {
            return Self::default();
        };
        let sec_half = 2.0 / (a + b).norm();
        let sin_half = (b - a).norm() * 0.5;
        let stretch = sec_half.min(MAX_STRETCH);
        Self {
            incoming_slope: -binormal.cross(&a) * (sin_half * stretch),
            outgoing_slope: binormal.cross(&b) * (sin_half * stretch),
            reach: radius * stretch * sin_half,
            stretch,
            capped: stretch < sec_half,
        }
    }
}

impl MiterSections {
    pub(super) fn build(
        input: &[Point3<f64>],
        radius: f64,
        arcs: &[ArcTangents],
        segments: usize,
    ) -> Vec<Self> {
        let (mut points, closed) = simplify_stations(input, radius, arcs);
        let n = points.len();
        if n < 2 {
            return Vec::new();
        }
        let retraced = |a: Station, b: Station, c: Station| {
            let (before, after) = (Leg::new(a, b), Leg::new(b, c));
            (before.incoming + after.outgoing).norm() <= DIRECTION_MIN_LEN
                || (!before.curved && !after.curved && (c.point - a.point).norm() < TUBE_DEDUPE_EPS)
        };
        let start = usize::from(!closed);
        let end = n - usize::from(!closed);
        let mut splits: Vec<_> = (start..end)
            .filter(|&i| retraced(points[(i + n - 1) % n], points[i], points[(i + 1) % n]))
            .collect();
        if splits.is_empty() {
            return vec![Self::sweep(points.make_contiguous(), radius, closed, segments)];
        }

        diag_warn!({ stations = splits.len(), "swept disk: capping runs at retraced joints" } else {
            eprintln!("swept disk: capping runs at {} retraced joint(s)", splits.len());
        });
        if closed && n == 2 {
            // The closed two-leg trace covers the same cylinder twice.
            return vec![Self::sweep(points.make_contiguous(), radius, false, segments)];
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
                let run = Self::sweep(&points[start..=end], radius, false, segments);
                start = end;
                run
            })
            .collect()
    }

    fn sweep(points: &[Station], radius: f64, closed: bool, segments: usize) -> Self {
        let layout = layout::Layout::new(points, radius, closed);
        let circle = super::mesh::unit_circle(segments);
        let mut sections = Self {
            points: Vec::with_capacity(points.len()),
            axes: Vec::with_capacity(points.len()),
            closed,
        };
        for (i, station) in points.iter().enumerate() {
            sections.push(station.point, layout.rings[i]);
            if let Some(cuts) = layout.cuts(i, radius) {
                sections.recover_leg(station.point, layout.legs[i], cuts, radius, &circle);
            }
        }
        sections
    }

    fn push(&mut self, point: Point3<f64>, axes: RingAxes) {
        self.points.push(point);
        self.axes.push(axes);
    }
}

fn phase_axes((u, v): RingAxes, phase: f64) -> RingAxes {
    if phase == 0.0 {
        return (u, v);
    }
    let (sin, cos) = phase.sin_cos();
    (u * cos + v * sin, v * cos - u * sin)
}

fn transport_arc(start: Vector3<f64>, end: Vector3<f64>, frame: RingAxes) -> RingAxes {
    corner_axes(start, end, frame, 1.0).1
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
