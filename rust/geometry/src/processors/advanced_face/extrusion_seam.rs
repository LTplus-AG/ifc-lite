// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The seam of a closed swept curve. A loop point maps to a `u` in one
//! period, so a ring crossing the seam jumps by a period and is unwrapped
//! there. A face bounded by two rings wound once round the curve in opposite
//! directions (the side of a full cylinder) is a band, which no region of
//! `(u, w)` is until it is cut along a seam both rings cross.

use super::UwPoint;
use crate::Point2;

/// The rings unwrapped across the seam and moved by whole periods into one
/// region of `(u, w)`. A band becomes one ring cut along the seam; None for
/// any other wound rings, or a hole the cut would cross.
pub(super) fn unwrap(mut rings: Vec<Vec<UwPoint>>, period: f64, coincident: f64) -> Option<Vec<Vec<UwPoint>>> {
    let mut wound = Vec::new();
    for (i, ring) in rings.iter_mut().enumerate() {
        match unwrap_ring(ring, period) {
            0 => {}
            turns => wound.push((i, turns)),
        }
    }
    match wound[..] {
        [] => {
            let mut anchor: Option<f64> = None;
            for ring in &mut rings {
                let centre = centre(ring);
                let shift = anchor.map_or(0.0, |a| ((a - centre) / period).round() * period);
                anchor.get_or_insert(centre);
                shift_ring(ring, shift);
            }
            Some(rings)
        }
        [(a, ta), (b, tb)] if ta.abs() == 1 && tb.abs() == 1 => {
            let (second, first) = (rings.remove(b), rings.remove(a));
            let band = cut_band(first, ta, second, tb, period, coincident)?;
            let (lo, hi) = band.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), p| (lo.min(p.uw.x), hi.max(p.uw.x)));
            for hole in &mut rings {
                let laps = ((centre(hole) - lo) / period).floor();
                shift_ring(hole, -laps * period);
                if hole.iter().any(|p| p.uw.x < lo - coincident || p.uw.x > hi + coincident) {
                    return None;
                }
            }
            rings.insert(0, band);
            Some(rings)
        }
        _ => None,
    }
}

/// `x` moved by whole periods into `[-period / 2, period / 2]`.
fn wrap(x: f64, period: f64) -> f64 {
    x - (x / period).round() * period
}

fn centre(ring: &[UwPoint]) -> f64 {
    ring.iter().map(|p| p.uw.x).sum::<f64>() / ring.len().max(1) as f64
}

fn shift_ring(ring: &mut [UwPoint], shift: f64) {
    for p in ring {
        p.uw.x += shift;
    }
}

/// Unwrap a ring's `u` from its first point on, and return how many times
/// the closed ring winds round the curve (signed).
fn unwrap_ring(ring: &mut [UwPoint], period: f64) -> i64 {
    for k in 1..ring.len() {
        ring[k].uw.x = ring[k - 1].uw.x + wrap(ring[k].uw.x - ring[k - 1].uw.x, period);
    }
    let (Some(first), Some(last)) = (ring.first(), ring.last()) else { return 0 };
    let travel = last.uw.x - first.uw.x + wrap(first.uw.x - last.uw.x, period);
    (travel / period).round() as i64
}

/// The band between two wound rings as one ring: the first ring from the
/// seam round to the seam one period on, then the second ring back. The seam
/// is a vertex of the first ring that the second has at the same `u`, so the
/// loop edges stay whole; failing that it is the first ring's first vertex,
/// inserted into the second ring.
fn cut_band(mut a: Vec<UwPoint>, ta: i64, mut b: Vec<UwPoint>, tb: i64, period: f64, coincident: f64) -> Option<Vec<UwPoint>> {
    // Rings wound the same way bound the band from one side each only when
    // one of them is read backwards.
    if ta == tb {
        b.reverse();
    }
    let shared = a.iter().enumerate().find_map(|(i, p)| b.iter().position(|q| wrap(q.uw.x - p.uw.x, period).abs() <= coincident).map(|j| (i, j)));
    let (i, j) = match shared {
        Some(pair) => pair,
        None => (0, insert_at(&mut b, a[0].uw.x, period)?),
    };
    a.rotate_left(i);
    b.rotate_left(j);
    let start = a[0].uw.x;
    let mut ring = Vec::with_capacity(a.len() + b.len() + 2);
    lay(&mut ring, &a, start, period);
    let turned = ring[ring.len() - 1].uw.x;
    lay(&mut ring, &b, turned, period);
    Some(ring)
}

/// Push `ring` unwrapped from `start`, closed by a copy of its first point.
fn lay(out: &mut Vec<UwPoint>, ring: &[UwPoint], start: f64, period: f64) {
    let (mut u, mut prev) = (start, ring[0].uw.x);
    for p in ring.iter().chain(std::iter::once(&ring[0])) {
        u += wrap(p.uw.x - prev, period);
        prev = p.uw.x;
        out.push(UwPoint { uw: Point2::new(u, p.uw.y), xyz: p.xyz });
    }
}

/// Insert into a wound ring the point where it crosses `u` (modulo the
/// period), and return its index.
fn insert_at(ring: &mut Vec<UwPoint>, u: f64, period: f64) -> Option<usize> {
    let n = ring.len();
    let (k, t) = (0..n).find_map(|k| {
        let (p, q) = (ring[k].uw, ring[(k + 1) % n].uw);
        let (step, offset) = (wrap(q.x - p.x, period), wrap(u - p.x, period));
        let t = offset / step;
        (step != 0.0 && (0.0..1.0).contains(&t)).then_some((k, t))
    })?;
    let (p, q) = (ring[k], ring[(k + 1) % n]);
    let w = p.uw.y + (q.uw.y - p.uw.y) * t;
    ring.insert(k + 1, UwPoint { uw: Point2::new(u, w), xyz: p.xyz + (q.xyz - p.xyz) * t });
    Some(k + 1)
}
