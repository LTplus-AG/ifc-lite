// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::VecDeque;

use crate::profiles::indexed_3d::ArcTangents;

#[path = "disk_gaps.rs"]
mod gaps;
#[path = "disk_layout.rs"]
mod layout;
#[path = "disk_taper.rs"]
mod taper;

use super::{tube_start_axes, Point3, Vector3, TUBE_DEDUPE_EPS};
use crate::diag::{diag_debug, diag_warn};
use crate::math::tol::DIRECTION_MIN_LEN;

pub(super) type RingAxes = (Vector3<f64>, Vector3<f64>);

pub(super) struct MiterSections {
    pub(super) points: Vec<Point3<f64>>,
    pub(super) axes: Vec<RingAxes>,
    pub(super) closed: bool,
}

/// The furthest a mitre stretches a section, shared with the surface-curve
/// sweep's corner mitres.
pub(crate) const MAX_STRETCH: f64 = 4.0;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Join {
    Forward,
    Miter,
    ShortReversal,
    Retraced,
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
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
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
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
    let closed = (input[0] - input[input.len() - 1]).norm() < TUBE_DEDUPE_EPS;
    let tol = TUBE_DEDUPE_EPS.max(gaps::MAX_GAP * radius);
    let mut has_gap = false;
    let mut prev_raw: Option<Point3<f64>> = None;
    let mut simplified = VecDeque::with_capacity(input.len());
    for (i, &raw) in input.iter().enumerate() {
        if let Some(prev) = prev_raw {
            let d = (raw - prev).norm();
            has_gap |= d >= TUBE_DEDUPE_EPS && d < tol;
        }
        prev_raw = Some(raw);
        simplified.push_back(Station {
            point: if closed && i + 1 == input.len() { input[0] } else { raw },
            arcs: arcs.get(i).copied().unwrap_or_default(),
        });
    }
    skip_stations_in_place(&mut simplified, closed, radius, !has_gap);
    if has_gap && simplified.len() > 2 {
        if simplified.len() > 2 + usize::from(closed) {
            gaps::close_gaps(&mut simplified, closed, radius, tol);
        }
        if closed {
            let first = simplified[0];
            simplified.push_back(first);
        }
        skip_stations_in_place(&mut simplified, closed, radius, true);
    }
    (simplified, closed)
}

/// Drop collinear stations and near-reversal corners whose capped miter
/// cannot fit in the shorter leg. An arc keeps its own stations, but a
/// near-reversal corner at an arc end is skipped like any other: limiting
/// it instead narrows its ring until the section of the short leg and of
/// the arc chord collapses. The leg that replaces a skipped station is a
/// straight chord. A closed `stations` repeats its first station at the end.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn skip_stations_in_place(stations: &mut VecDeque<Station>, closed: bool, radius: f64, drop_short_reversals: bool) {
    let mut limited = 0;
    let mut omit_station = |a: Station, b: Station, c: Station| {
        let join = classify(a.point, b.point, c.point, radius);
        if join != Join::ShortReversal && (b.arcs.incoming.is_some() || b.arcs.outgoing.is_some()) {
            return false;
        }
        if join == Join::ShortReversal && !drop_short_reversals {
            return false;
        }
        limited += usize::from(join == Join::ShortReversal);
        matches!(join, Join::Forward | Join::ShortReversal)
    };
    let raw = stations.make_contiguous();
    let mut w = 0usize;
    for r in 0..raw.len() {
        let mut next = raw[r];
        if w > 0 && (next.point - raw[w - 1].point).norm() < TUBE_DEDUPE_EPS {
            continue;
        }
        while w > 1 {
            if !omit_station(raw[w - 2], raw[w - 1], next) {
                break;
            }
            w -= 1;
            raw[w - 1].arcs.outgoing = None;
            next.arcs.incoming = None;
        }
        raw[w] = next;
        w += 1;
    }
    stations.truncate(w);
    if closed {
        // Compare the duplicate endpoint with the first station, then check
        // both remaining joins next to the seam.
        if (stations[0].point - stations[stations.len() - 1].point).norm() < TUBE_DEDUPE_EPS {
            // Only the repeated end matches the first station here. `directrix_is_sweepable`
            // guarantees a distinct point, and `Join::Retraced` keeps the station between them,
            // so at least two stations remain.
            let seam = stations.pop_back().unwrap();
            stations[0].arcs.incoming = seam.arcs.incoming;
        }
        while stations.len() > 2 {
            let n = stations.len();
            let (before, after) = if omit_station(stations[n - 1], stations[0], stations[1]) {
                stations.pop_front();
                (n - 2, 0)
            } else if omit_station(stations[n - 2], stations[n - 1], stations[0]) {
                stations.pop_back();
                (n - 2, 0)
            } else {
                break;
            };
            stations[before].arcs.outgoing = None;
            stations[after].arcs.incoming = None;
        }
    }
    if limited > 0 {
        // Routine on stirrups and hairpins, so a debug note rather than a warning.
        diag_debug!({ stations = limited, "swept disk: skipped near-reversal vertices whose capped miters could not fit" } else {
            #[cfg(feature = "debug_geometry")]
            eprintln!("swept disk: skipped {limited} near-reversal vertex/vertices whose capped miters could not fit");
        });
    }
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
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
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
    #[inline(never)]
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

    /// Sweep one run. A run whose generators do not all advance, or whose
    /// wall strips fold about their leg, is swept again with its arc
    /// tangents dropped, so every near-reversal station is skipped and every
    /// sample is mitred like a polyline corner.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn sweep(points: &[Station], radius: f64, closed: bool, segments: usize) -> Self {
        let circle = super::mesh::unit_circle(segments);
        let run = Self::sweep_stations(points, radius, closed, &circle);
        let has_arcs = points.iter().any(|s| s.arcs.incoming.is_some() || s.arcs.outgoing.is_some());
        if !has_arcs || run.is_sound(radius, &circle) {
            return run;
        }
        diag_warn!({ stations = points.len(), "swept disk: run folds, sweeping it without arc tangents" } else {
            eprintln!("swept disk: a run of {} stations folds, sweeping it without arc tangents", points.len());
        });
        let mut stations = VecDeque::with_capacity(points.len() + usize::from(closed));
        for s in points.iter().chain(closed.then(|| &points[0])) {
            stations.push_back(Station { point: s.point, arcs: ArcTangents::default() });
        }
        skip_stations_in_place(&mut stations, closed, radius, true);
        if stations.len() < 2 + usize::from(closed) {
            return run;
        }
        Self::sweep_stations(stations.make_contiguous(), radius, closed, &circle)
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn sweep_stations(points: &[Station], radius: f64, closed: bool, circle: &[(f64, f64)]) -> Self {
        let layout = layout::Layout::new(points, radius, closed);
        let mut sections = Self {
            points: Vec::with_capacity(points.len()),
            axes: Vec::with_capacity(points.len()),
            closed,
        };
        for (i, station) in points.iter().enumerate() {
            sections.push(station.point, layout.rings[i]);
            if let Some(cuts) = layout.cuts(i, radius) {
                sections.recover_leg(station.point, layout.legs[i], cuts, radius, circle);
            }
        }
        sections
    }

    /// Whether every generator of the outer wall advances along its strip,
    /// every slice of every strip winds positively about the strip's axis,
    /// and every wall triangle faces away from that axis. The bore scales
    /// the same rings about the same points, so all three hold for it too.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn is_sound(&self, radius: f64, circle: &[(f64, f64)]) -> bool {
        let n = self.points.len();
        (0..n - usize::from(!self.closed)).all(|k| {
            let next = (k + 1) % n;
            let step = self.points[next] - self.points[k];
            let Some(axis) = step.try_normalize(DIRECTION_MIN_LEN) else {
                return false;
            };
            let at = |i: usize, j: usize| {
                let ((u, v), (cos, sin)) = (self.axes[i], circle[j % circle.len()]);
                (u * cos + v * sin) * radius
            };
            let advances = |j: usize| step.norm() + (at(next, j) - at(k, j)).dot(&axis) > 0.0;
            // Positions relative to `points[k]`, wound as the mesh strip.
            let faces_out = |p: Vector3<f64>, q: Vector3<f64>, r: Vector3<f64>| {
                let centroid = (p + q + r) / 3.0;
                (q - p).cross(&(r - p)).dot(&(centroid - axis * centroid.dot(&axis))) >= 0.0
            };
            let outward = |j: usize| {
                let (a0, a1, b0, b1) = (at(k, j), at(k, j + 1), step + at(next, j), step + at(next, j + 1));
                faces_out(a0, b1, b0) && faces_out(a0, a1, b1)
            };
            (0..circle.len()).all(|j| advances(j) && outward(j))
                && taper::strips_nest(self.axes[k], self.axes[next], axis, circle)
        })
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

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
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
