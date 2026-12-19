// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A curved B-spline face's loops as rings in its surface's `(u, v)`: every
//! loop point inverted, rings unwrapped across the seam of a closed
//! direction onto one sheet, two rings wound round that direction joined
//! into the band between them, and poles opened into the collapsed edge.

use super::bspline_invert::{Inversion, Reach, Sampler};
use crate::math::tol;
use crate::Point3;

/// A loop point in parameter space, with the authored point it came from.
#[derive(Clone, Copy)]
pub(super) struct UvPoint {
    pub(super) u: f64,
    pub(super) v: f64,
    pub(super) xyz: Point3<f64>,
    /// At a pole, the parameter along the collapsed edge is free:
    /// `Some(true)` frees u, `Some(false)` frees v.
    pub(super) pole: Option<bool>,
    /// The edge to the next point runs along the seam of a closed direction,
    /// inside the face, rather than along an authored loop edge.
    pub(super) seam: bool,
}

impl UvPoint {
    fn get(&self, along_u: bool) -> f64 {
        if along_u { self.u } else { self.v }
    }

    fn set(&mut self, along_u: bool, t: f64) {
        if along_u { self.u = t } else { self.v = t }
    }
}

/// Every ring in parameter space, or `None` when a point is not on the
/// surface, lies on two sheets with nothing to choose between them, or the
/// face's work budget runs out.
pub(super) fn invert_rings(sampler: &Sampler, rings: &[Vec<Point3<f64>>]) -> Option<Vec<Vec<UvPoint>>> {
    let first = rings.iter().flatten().next()?.coords;
    let (lo, hi) = rings.iter().flatten().fold((first, first), |(lo, hi), p| (lo.inf(&p.coords), hi.sup(&p.coords)));
    let loops = (hi - lo).norm().max(sampler.coincident);
    let reach = Reach {
        off: loops * tol::BSPLINE_TRIM_OFF_SURFACE_REL,
        on: (loops * tol::BSPLINE_TRIM_ON_SURFACE_REL).max(sampler.coincident),
        exact: sampler.size * tol::BSPLINE_TRIM_TRUST_PREVIOUS_REL,
    };
    let (u0, u1) = sampler.u_range;
    let (v0, v1) = sampler.v_range;
    // The point each collapsed domain edge maps to, and the fixed parameter.
    let pole_points: Vec<(Point3<f64>, bool, f64)> = [
        (sampler.poles[0], (u0, v0), true, v0),
        (sampler.poles[1], (u0, v1), true, v1),
        (sampler.poles[2], (u0, v0), false, u0),
        (sampler.poles[3], (u1, v0), false, u1),
    ]
    .into_iter()
    .filter(|(is_pole, ..)| *is_pole)
    .map(|(_, (u, v), frees_u, fixed)| (sampler.point(u, v), frees_u, fixed))
    .collect();
    let mut out = Vec::with_capacity(rings.len());
    for ring in rings {
        let mut previous = None;
        let mut uv: Vec<UvPoint> = Vec::with_capacity(ring.len());
        for p in ring {
            if let Some(&(_, frees_u, fixed)) = pole_points.iter().find(|(q, _, _)| (q - p).norm() <= sampler.coincident) {
                let (u, v) = if frees_u { (u0, fixed) } else { (fixed, v0) };
                uv.push(UvPoint { u, v, xyz: *p, pole: Some(frees_u), seam: false });
                continue;
            }
            let Inversion::Found(u, v) = sampler.invert(p, previous, &reach) else { return None };
            if sampler.exhausted() {
                return None;
            }
            previous = Some((u, v));
            uv.push(UvPoint { u, v, xyz: *p, pole: None, seam: false });
        }
        out.push(uv);
    }
    Some(out)
}

/// Unwrap each ring across the seam of a closed direction so it is one
/// closed curve, join two rings wound once round it into the band between
/// them, bring the other rings onto the same sheet, then open each pole into
/// the edge between its neighbours' parameters. `None` when rings wind round
/// in another way (one alone, more than two, twice) or a ring is all poles.
pub(super) fn place_on_one_sheet(sampler: &Sampler, mut rings: Vec<Vec<UvPoint>>) -> Option<Vec<Vec<UvPoint>>> {
    let spans = (sampler.u_range.1 - sampler.u_range.0, sampler.v_range.1 - sampler.v_range.0);
    for (along_u, closed, span) in [(true, sampler.closed.0, spans.0), (false, sampler.closed.1, spans.1)] {
        if !closed {
            continue;
        }
        let mut turns = Vec::with_capacity(rings.len());
        for ring in rings.iter_mut() {
            turns.push(unwrap(ring, along_u, span)?);
        }
        let wound: Vec<usize> = (0..rings.len()).filter(|&k| turns[k] != 0).collect();
        let mut anchor = match wound[..] {
            [] => None,
            [a, b] if turns[a].abs() == 1 && turns[b].abs() == 1 => {
                start_clear_of_holes(&mut rings, a, b, turns[a], along_u, span)?;
                let band = join_band(&rings[a], turns[a], &rings[b], turns[b], along_u, span)?;
                let start = band[0].get(along_u);
                rings.remove(b);
                rings[a] = band;
                rings.swap(0, a);
                Some(start + span * 0.5)
            }
            _ => return None,
        };
        // Later rings move by whole periods to sit beside the first.
        for ring in rings.iter_mut() {
            let free: Vec<f64> = ring.iter().filter(|p| p.pole.is_none()).map(|p| p.get(along_u)).collect();
            let centre = free.iter().sum::<f64>() / free.len() as f64;
            let shift = anchor.map_or(0.0, |a| ((a - centre) / span).round() * span);
            anchor.get_or_insert(centre);
            for p in ring.iter_mut().filter(|p| p.pole.is_none()) {
                p.set(along_u, p.get(along_u) + shift);
            }
        }
    }
    for ring in rings.iter_mut() {
        if ring.iter().all(|p| p.pole.is_some()) {
            return None;
        }
        *ring = open_poles(ring);
    }
    Some(rings)
}

/// Unwrap `ring` along the closed axis (`span` its period) so consecutive
/// points are within half a period, and return how many times it winds
/// round. `None` for a ring of poles only.
fn unwrap(ring: &mut [UvPoint], along_u: bool, span: f64) -> Option<i64> {
    let mut last: Option<f64> = None;
    for p in ring.iter_mut().filter(|p| p.pole.is_none()) {
        let t = p.get(along_u);
        let shifted = last.map_or(t, |prev| t + ((prev - t) / span).round() * span);
        p.set(along_u, shifted);
        last = Some(shifted);
    }
    let mut free = ring.iter().filter(|p| p.pole.is_none()).map(|p| p.get(along_u));
    let start = free.next()?;
    let end = free.next_back().unwrap_or(start);
    let closing = start - end;
    let travel = (end - start) + closing - (closing / span).round() * span;
    let turns = (travel / span).round();
    // A wound ring with a pole has no single band to bound.
    if turns != 0.0 && ring.iter().any(|p| p.pole.is_some()) {
        return None;
    }
    Some(turns as i64)
}

/// Rotate the band's first ring `rings[a]` so the band starts (at the point
/// [`join_band`] starts from) where no other ring spans the closed axis'
/// parameter. The band's seam edges run the band's full height there, so a
/// hole across them was placed half outside the band and the even-odd fill
/// left it uncut (#14048). If every vertex is blocked, split an edge in a
/// clear interval. A fully covered period still has no legal seam (#14284).
fn start_clear_of_holes(rings: &mut [Vec<UvPoint>], a: usize, b: usize, turn_a: i64, along_u: bool, span: f64) -> Option<()> {
    let holes: Vec<(f64, f64)> = (0..rings.len())
        .filter(|&k| k != a && k != b)
        .map(|k| {
            let free = rings[k].iter().filter(|p| p.pole.is_none()).map(|p| p.get(along_u));
            free.fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), t| (lo.min(t), hi.max(t)))
        })
        .collect();
    // Strictly outside every hole's span: a seam along a hole's edge overlaps
    // it, which the triangulator refuses, so the whole trim was dropped or
    // kept by which point of the ring came first. A hole spanning a whole
    // period leaves no start clear.
    let clear = |t: f64| holes.iter().all(|&(lo, hi)| {
        let x = (t - lo).rem_euclid(span);
        x > hi - lo && x < span
    });
    let ring = &mut rings[a];
    let first = if turn_a < 0 { ring.len() - 1 } else { 0 };
    if clear(ring[first].get(along_u)) {
        return Some(());
    }
    let k = match ring.iter().position(|p| clear(p.get(along_u))) {
        Some(k) => k,
        None => {
            let s = widest_gap(&holes, span)?;
            let (i, cross) = crossing(ring, turn_a, along_u, span, s)?;
            if !clear(cross.get(along_u)) {
                return None;
            }
            ring.insert(i + 1, cross);
            i + 1
        }
    };
    let mid = if turn_a < 0 { (k + 1) % ring.len() } else { k };
    ring.rotate_left(mid);
    unwrap(ring, along_u, span).map(|_| ())
}

/// Sort the closed spans on one turn. The last interval of the preceding
/// turn can cover the origin. Starting at its furthest end also measures
/// a gap across the origin as a single interval.
fn widest_gap(holes: &[(f64, f64)], span: f64) -> Option<f64> {
    let mut intervals = Vec::with_capacity(holes.len());
    for &(lo, hi) in holes {
        let width = hi - lo;
        if !(0.0..span).contains(&width) {
            return None;
        }
        let start = lo.rem_euclid(span);
        intervals.push((start, start + width));
    }
    intervals.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    let mut end = intervals.iter().map(|p| p.1).reduce(f64::max)? - span;
    let mut widest = 0.;
    let mut seam = None;
    for (lo, hi) in intervals {
        if lo - end > widest {
            widest = lo - end;
            seam = Some(end.midpoint(lo));
        }
        end = end.max(hi);
    }
    seam
}

/// Include the closing edge by repeating the first point one turn on.
fn point_at(ring: &[UvPoint], turn: i64, along_u: bool, span: f64, k: usize) -> UvPoint {
    let mut p = ring[k % ring.len()];
    p.set(along_u, p.get(along_u) + (k / ring.len()) as f64 * turn as f64 * span);
    p
}

/// Interpolate on the authored polyline, including its 3D chord.
fn crossing(ring: &[UvPoint], turn: i64, along_u: bool, span: f64, s: f64) -> Option<(usize, UvPoint)> {
    let m = ring.len();
    let at = |k| point_at(ring, turn, along_u, span, k);
    let (i, c) = (0..m).find_map(|i| {
        let (t0, t1) = (at(i).get(along_u), at(i + 1).get(along_u));
        let n = ((t0.min(t1) - s) / span).ceil();
        let c = s + n * span;
        (c <= t0.max(t1)).then_some((i, c))
    })?;
    let (p0, p1) = (at(i), at(i + 1));
    let (t0, t1) = (p0.get(along_u), p1.get(along_u));
    let lambda = if t1 != t0 { (c - t0) / (t1 - t0) } else { 0.0 };
    let mut cross = p0;
    cross.set(along_u, c);
    cross.set(!along_u, p0.get(!along_u) + (p1.get(!along_u) - p0.get(!along_u)) * lambda);
    cross.xyz = p0.xyz + (p1.xyz - p0.xyz) * lambda;
    Some((i, cross))
}

/// The band between two rings each wound once round the closed axis, as one
/// ring: `a` from `s` to `s + span`, the seam, `b` back from `s + span` to
/// `s`, the seam again, where `s` is `a`'s first parameter. The seam points
/// are on each ring's own polyline; the two seam edges are marked, as they
/// run inside the face.
fn join_band(a: &[UvPoint], turn_a: i64, b: &[UvPoint], turn_b: i64, along_u: bool, span: f64) -> Option<Vec<UvPoint>> {
    let mut a = a.to_vec();
    if turn_a < 0 {
        a.reverse();
    }
    let s = a[0].get(along_u);
    let mut seam_end = a[0];
    seam_end.set(along_u, s + span);
    seam_end.seam = true;
    a.push(seam_end);
    let (i, cross) = crossing(b, turn_b, along_u, span, s)?;
    let c = cross.get(along_u);
    let m = b.len();
    let at = |k| point_at(b, turn_b, along_u, span, k);
    // From the crossing round `b` and back to it, then moved so it starts at
    // `s` and runs from `s + span` down to `s`.
    let mut back: Vec<UvPoint> = std::iter::once(cross).chain((i + 1..=i + m).map(at)).collect();
    let mut cross_end = cross;
    cross_end.set(along_u, c + turn_b as f64 * span);
    if (back.last()?.get(along_u) - cross_end.get(along_u)).abs() > 0.0 {
        back.push(cross_end);
    }
    let shift = s - c + if turn_b < 0 { span } else { 0.0 };
    for p in back.iter_mut() {
        p.set(along_u, p.get(along_u) + shift);
    }
    if turn_b > 0 {
        back.reverse();
    }
    a.extend(back);
    a.last_mut()?.seam = true;
    Some(a)
}

/// Each pole point becomes two: at the free parameter of the point before it
/// and of the point after it (the nearest non-pole neighbours).
fn open_poles(ring: &[UvPoint]) -> Vec<UvPoint> {
    let n = ring.len();
    let neighbour = |i: usize, step: usize| (1..n).map(|k| &ring[(i + k * step) % n]).find(|p| p.pole.is_none());
    let mut out = Vec::with_capacity(n + 4);
    for (i, p) in ring.iter().enumerate() {
        let Some(frees_u) = p.pole else {
            out.push(*p);
            continue;
        };
        for side in [neighbour(i, n - 1), neighbour(i, 1)].into_iter().flatten() {
            let mut q = *p;
            q.set(frees_u, side.get(frees_u));
            out.push(q);
        }
    }
    out
}
