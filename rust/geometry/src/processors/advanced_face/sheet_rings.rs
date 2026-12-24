// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The loops of a face laid out flat in the parameters of its surface.
//!
//! A parameter that comes back after one turn makes a loop jump, or run round
//! the surface and never close. Loops are unrolled point to point; two loops
//! round the surface are joined by a cut between two of their points into the
//! outline of the band between them; one loop round it is joined to the pole
//! it encloses. No point is moved and none is added on an edge, so the
//! outline is still made of the points the neighbouring faces have.

use super::bounds::{segment_distance_2d, segments_cross};
use super::conics::arc_segments;
use crate::math::v2::{point_in_ring_by, signed_area_by};
use crate::math::tol;
use crate::{Point2, Point3, TessellationQuality};
use std::f64::consts::TAU;

/// Most points of one loop tried as an end of the cut that opens a band.
const MAX_CUTS: usize = 64;

/// A loop point: where it lies in the parameters, and the point itself.
#[derive(Debug, Clone, Copy)]
pub(super) struct SheetPoint {
    pub(super) uv: [f64; 2],
    pub(super) xyz: Point3<f64>,
    /// On the axis, where every `u` is the same point.
    pub(super) pole: bool,
}

/// Where the surface closes to a point on the axis.
#[derive(Debug, Clone, Copy)]
pub(super) struct Pole {
    pub(super) v: f64,
    pub(super) xyz: Point3<f64>,
}

pub(super) struct Domain {
    pub(super) period: [Option<f64>; 2],
    /// Below and above along `v`.
    pub(super) poles: [Option<Pole>; 2],
    /// A face lies to the left of its loops in `(u, v)`, else to the right.
    pub(super) ccw: bool,
    pub(super) quality: TessellationQuality,
}

type Ring = Vec<SheetPoint>;

/// The loops as closed rings on one sheet, the region being what an odd
/// number of them encloses. `None` when they bound none.
pub(super) fn place(rings: Vec<Ring>, domain: &Domain) -> Option<Vec<Ring>> {
    let mut wound: Vec<(Ring, [i64; 2])> = Vec::new();
    let mut closed: Vec<Ring> = Vec::new();
    for mut ring in rings {
        if ring.iter().any(|p| p.pole) {
            closed.push(open_poles(ring, domain)?);
            continue;
        }
        match [0, 1].map(|axis| unroll(&mut ring, axis, domain.period[axis])) {
            [0, 0] => closed.push(ring),
            turns => wound.push((ring, turns)),
        }
    }
    let band = match wound.len() {
        0 => {
            let largest = (0..closed.len()).max_by(|&a, &b| area(&closed[a]).abs().total_cmp(&area(&closed[b]).abs()))?;
            closed.swap(0, largest);
            let middle = [0, 1].map(|axis| middle(&closed[0], axis));
            for ring in &mut closed[1..] {
                for axis in 0..2 {
                    if let Some(period) = domain.period[axis] {
                        let turns = ((middle[axis] - self::middle(ring, axis)) / period).round();
                        shift(ring, axis, turns * period);
                    }
                }
            }
            return Some(closed);
        }
        1 => {
            let (ring, turns) = wound.pop()?;
            let pole = pole_beside(turns, domain)?;
            let round = ring.iter().map(|p| SheetPoint { uv: [p.uv[0], pole.v], xyz: pole.xyz, pole: true }).collect();
            join(ring, round, 0, TAU * turns[0].signum() as f64, &closed)?
        }
        2 => {
            let (second, first) = (wound.pop()?, wound.pop()?);
            let axis = usize::from(first.1[0] == 0);
            let one_turn = |turns: [i64; 2]| turns[axis].abs() == 1 && turns[1 - axis] == 0;
            if !(one_turn(first.1) && one_turn(second.1)) {
                return None;
            }
            let period = domain.period[axis]?;
            let ((a, turns_a), (mut b, turns_b)) = (first, second);
            if turns_a[axis] != turns_b[axis] {
                b.reverse();
            }
            if let Some(across) = domain.period[1 - axis] {
                // On a surface closed both ways the band lies on the side of
                // the first loop its direction gives.
                let ahead = ((turns_a[axis] > 0) == domain.ccw) != (axis == 1);
                let gap = middle(&b, 1 - axis) - middle(&a, 1 - axis);
                let wanted = if ahead { gap.rem_euclid(across) } else { gap.rem_euclid(across) - across };
                shift(&mut b, 1 - axis, wanted - gap);
            }
            join(a, b, axis, period * turns_a[axis].signum() as f64, &closed)?
        }
        _ => return None,
    };
    let outline: Vec<[f64; 2]> = band.iter().map(|p| p.uv).collect();
    for hole in &mut closed {
        into(hole, &outline, domain)?;
    }
    closed.insert(0, band);
    Some(closed)
}

/// The parameter rectangle the loops span, a loop round the surface spanning
/// all of that parameter.
pub(super) fn spanned(rings: &[Ring], domain: &Domain) -> [[f64; 2]; 2] {
    let mut span = [[f64::INFINITY, f64::NEG_INFINITY]; 2];
    for ring in rings.iter().filter(|ring| !ring.is_empty()) {
        let mut ring = ring.clone();
        for axis in 0..2 {
            let period = domain.period[axis];
            let turns = unroll(&mut ring, axis, period);
            if span[axis][0].is_finite() {
                let at = middle(&ring, axis);
                shift(&mut ring, axis, near(at, span[axis][0].midpoint(span[axis][1]), period) - at);
            }
            for p in &ring {
                span[axis] = [span[axis][0].min(p.uv[axis]), span[axis][1].max(p.uv[axis])];
            }
            if let Some(period) = period {
                if turns != 0 || span[axis][1] - span[axis][0] > period {
                    span[axis][1] = span[axis][0] + period;
                }
            }
        }
    }
    span
}

fn area(ring: &[SheetPoint]) -> f64 {
    signed_area_by(ring.len(), |k| ring[k].uv)
}

/// The middle of the ring's extent along `axis`.
fn middle(ring: &[SheetPoint], axis: usize) -> f64 {
    let (low, high) = ring
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), p| (low.min(p.uv[axis]), high.max(p.uv[axis])));
    low.midpoint(high)
}

fn shift(ring: &mut [SheetPoint], axis: usize, by: f64) {
    ring.iter_mut().for_each(|p| p.uv[axis] += by);
}

/// `t` moved by whole periods to lie nearest to `to`.
fn near(t: f64, to: f64, period: Option<f64>) -> f64 {
    period.map_or(t, |period| t + ((to - t) / period).round() * period)
}

/// Unroll an open run of points along `axis`, each beside the one before.
fn unroll_run(run: &mut [SheetPoint], axis: usize, period: Option<f64>) {
    for k in 1..run.len() {
        run[k].uv[axis] = near(run[k].uv[axis], run[k - 1].uv[axis], period);
    }
}

/// Unroll a ring along `axis`; how often it runs round, signed.
fn unroll(ring: &mut [SheetPoint], axis: usize, period: Option<f64>) -> i64 {
    let Some(turn) = period else { return 0 };
    unroll_run(ring, axis, period);
    let (first, last) = (ring[0].uv[axis], ring[ring.len() - 1].uv[axis]);
    ((near(first, last, period) - first) / turn).round() as i64
}

/// A ring through a pole: the pole is one point but a whole line of the
/// parameters, so the ring runs along it from the `u` it arrives at to the `u`
/// it leaves at, on the side the face lies.
fn open_poles(mut ring: Ring, domain: &Domain) -> Option<Ring> {
    let start = ring.iter().position(|p| p.pole)?;
    ring.rotate_left(start);
    // The runs between the poles, each with the pole before it.
    let mut runs: Vec<(Pole, Ring)> = Vec::new();
    for point in ring {
        if point.pole {
            let pole = domain.poles.iter().flatten().min_by(|a, b| {
                (a.xyz - point.xyz).norm().total_cmp(&(b.xyz - point.xyz).norm())
            })?;
            if runs.last().is_none_or(|(_, run)| !run.is_empty()) {
                runs.push((Pole { v: pole.v, xyz: point.xyz }, Vec::new()));
            }
        } else {
            runs.last_mut()?.1.push(point);
        }
    }
    if runs.last().is_some_and(|(_, run)| run.is_empty()) {
        runs.pop();
    }
    for k in 0..runs.len() {
        let arrival = k.checked_sub(1).and_then(|before| runs[before].1.last()).map(|p| p.uv[0]);
        let (pole, run) = &mut runs[k];
        let top = domain.poles[1].is_some_and(|above| above.v == pole.v);
        unroll_run(run, 0, Some(TAU));
        if let Some(arrival) = arrival {
            // Along the upper pole a ring round a face to its left runs back.
            let on = if top == domain.ccw { -1.0 } else { 1.0 };
            let turn = ((run[0].uv[0] - arrival) * on).rem_euclid(TAU);
            let turn = if turn <= tol::ANGLE_EPS { TAU } else { turn };
            let by = arrival + on * turn - run[0].uv[0];
            shift(run, 0, by);
        }
    }
    let mut out = Vec::new();
    for (k, (pole, run)) in runs.iter().enumerate() {
        let before = &runs[(k + runs.len() - 1) % runs.len()].1;
        let (from, to) = (before[before.len() - 1].uv[0], run[0].uv[0]);
        let n = arc_segments((to - from).abs(), domain.quality);
        out.extend((0..=n).map(|i| {
            let u = from + (to - from) * i as f64 / n as f64;
            SheetPoint { uv: [u, pole.v], xyz: pole.xyz, pole: true }
        }));
        out.extend_from_slice(run);
    }
    Some(out)
}

/// The pole a face bounded by one loop round the axis closes on.
fn pole_beside(turns: [i64; 2], domain: &Domain) -> Option<Pole> {
    if turns[0].abs() != 1 || turns[1] != 0 {
        return None;
    }
    match domain.poles {
        [Some(pole), None] | [None, Some(pole)] => Some(pole),
        poles => poles[usize::from((turns[0] > 0) == domain.ccw)],
    }
}

/// The outline of the band between `a` and `b`, both unrolled one `turn` along
/// `axis`: round `a`, across, back round `b`, and across again. The cut runs
/// between two loop points and one turn on it is the same line, so it closes
/// on itself. `None` when every cut tried meets a loop.
fn join(a: Ring, b: Ring, axis: usize, turn: f64, holes: &[Ring]) -> Option<Ring> {
    let stride = a.len().div_ceil(MAX_CUTS);
    let mut cuts: Vec<(f64, usize, usize)> = (0..a.len())
        .step_by(stride)
        .filter_map(|i| {
            let gap = |q: &SheetPoint| (near(q.uv[axis], a[i].uv[axis], Some(turn.abs())) - a[i].uv[axis]).abs();
            let nearest = (0..b.len()).map(|j| (gap(&b[j]), j)).min_by(|x, y| x.0.total_cmp(&y.0))?;
            Some((nearest.0, i, nearest.1))
        })
        .collect();
    cuts.sort_by(|x, y| x.0.total_cmp(&y.0));
    let to2 = |uv: [f64; 2]| Point2::new(uv[0], uv[1]);
    let clear = |&(_, i, j): &(f64, usize, usize)| {
        let from = a[i].uv;
        let mut to = b[j].uv;
        to[axis] = near(to[axis], from[axis], Some(turn.abs()));
        let (from, to) = (to2(from), to2(to));
        let mut rings = [&a, &b].into_iter().chain(holes).enumerate();
        rings.all(|(which, ring)| {
            // A loop round the surface ends one turn on, not at its start.
            let wound = which < 2;
            (0..ring.len()).all(|k| {
                let (p, mut q) = (ring[k].uv, ring[(k + 1) % ring.len()].uv);
                if wound && k + 1 == ring.len() {
                    q[axis] += turn;
                }
                let lap = ((from[axis] - p[axis]) / turn.abs()).round() * turn.abs();
                [-1.0, 0.0, 1.0].iter().all(|laps| {
                    let mut across = [0.0; 2];
                    across[axis] = lap + laps * turn.abs();
                    let (p, q) = (to2([p[0] + across[0], p[1] + across[1]]), to2([q[0] + across[0], q[1] + across[1]]));
                    let touches = !wound && segment_distance_2d(&p, from, to) <= tol::PARAM_EPS * turn.abs();
                    !touches && !segments_cross(&from, &to, &p, &q)
                })
            })
        })
    };
    let &(_, i, j) = cuts.iter().find(|cut| clear(cut))?;
    let run = |ring: Ring, start: usize, at: f64| {
        let by = at - ring[start].uv[axis];
        let n = ring.len();
        (0..=n)
            .map(|k| {
                let mut p = ring[(start + k) % n];
                p.uv[axis] += by + ((start + k) / n) as f64 * turn;
                p
            })
            .collect::<Ring>()
    };
    let from = a[i].uv[axis];
    let to = near(b[j].uv[axis], from, Some(turn.abs()));
    let mut band = run(a, i, from);
    band.extend(run(b, j, to).into_iter().rev());
    Some(band)
}

/// Move `hole` by whole periods into `outline`.
fn into(hole: &mut Ring, outline: &[[f64; 2]], domain: &Domain) -> Option<()> {
    let at: [f64; 2] = [0, 1].map(|axis| middle(hole, axis));
    let (low, high) = outline.iter().fold(([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]), |(low, high), p| {
        ([low[0].min(p[0]), low[1].min(p[1])], [high[0].max(p[0]), high[1].max(p[1])])
    });
    let laps = |axis: usize| {
        let period = domain.period[axis];
        let nearest = near(at[axis], low[axis].midpoint(high[axis]), period) - at[axis];
        [0.0, -1.0, 1.0].map(|lap| nearest + lap * period.unwrap_or(0.0))
    };
    let (across, along) = (laps(0), laps(1));
    let first = hole.first()?.uv;
    let (du, dv) = along.into_iter().flat_map(|dv| across.map(|du| (du, dv))).find(|(du, dv)| {
        point_in_ring_by([first[0] + du, first[1] + dv], outline.len(), |k| outline[k])
    })?;
    shift(hole, 0, du);
    shift(hole, 1, dv);
    Some(())
}
