// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Halving one span of a B-spline edge's samples until its chord follows it,
//! plus shared curve-search helpers kept out-of-line on `wasm32`.

use super::curve_breaks::chord_distance;
use super::curves::{finite_point, BSplineCurve};
use crate::math::tol;
use crate::Point3;

/// Chord tolerance and angular turn threshold for curve refinement.
#[derive(Clone, Copy)]
pub(super) struct ChordRule {
    pub(super) tolerance: f64,
    pub(super) turn_ratio: f64,
}

impl ChordRule {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn off_chord(self, p: &Point3<f64>, a: &Point3<f64>, b: &Point3<f64>) -> bool {
        let sagitta = chord_distance(p, a, b);
        sagitta > self.tolerance && sagitta > self.turn_ratio * (b - a).norm()
    }
}

/// First index in sorted `samples` with `sample >= x`. Shared so `wasm32`
/// emits one binary search rather than per-closure copies.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn lower_bound(samples: &[f64], x: f64) -> usize {
    samples.partition_point(|&t| t < x)
}

/// First index in sorted `samples` with `sample > x`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn upper_bound(samples: &[f64], x: f64) -> usize {
    samples.partition_point(|&t| t <= x)
}

/// Emit the right end of each accepted chord in increasing parameter order.
/// Depth is bounded by log2(MAX_BSPLINE_EDGE_SEGMENTS * density), at most
/// nine subdivisions on a path. No file references are followed here.
/// `mid` is the span's middle sample when its parent already evaluated it.
///
/// A middle on the chord is not yet a straight span: an S has one too. The
/// curve's distance from the chord is a polynomial of its degree between two
/// knots, 0 at both ends, so `degree - 1` probes on the chord settle it. That
/// many are taken up to degree 5, and never more than four.
/// Across a knot no number does; there the quarters and one point off every
/// halving, which a periodic curve cannot all put on its axis, are tested.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn refine_span(
    curve: &BSplineCurve,
    lo: (f64, Point3<f64>),
    hi: (f64, Point3<f64>),
    mid: Option<(f64, Point3<f64>)>,
    depth: u32,
    rule: ChordRule,
    emit: &mut impl FnMut(f64, Point3<f64>),
) {
    if depth > 0 {
        let probe = |t: f64| (t, curve.at(t));
        let off = |p: &(f64, Point3<f64>)| rule.off_chord(&p.1, &lo.1, &hi.1);
        let mid = mid.unwrap_or_else(|| probe(f64::midpoint(lo.0, hi.0)));
        let (mut left, mut right) = (None, None);
        let mut split = off(&mid);
        // With one level left the halves could not follow the bend.
        if !split && depth > 1 {
            let next = upper_bound(&curve.knots, lo.0);
            let across = curve.knots.get(next).is_some_and(|&k| k < hi.0);
            let more = if across { 3 } else { curve.degree.saturating_sub(2) };
            if more > 0 {
                left = Some(probe(f64::midpoint(lo.0, mid.0)));
                split = left.as_ref().is_some_and(off);
            }
            if more > 1 && !split {
                right = Some(probe(f64::midpoint(mid.0, hi.0)));
                split = right.as_ref().is_some_and(off);
            }
            if more > 2 && !split {
                split = off(&probe(lo.0 + 0.382 * (hi.0 - lo.0)));
            }
        }
        if split {
            refine_span(curve, lo, mid, left, depth - 1, rule, emit);
            refine_span(curve, mid, hi, right, depth - 1, rule, emit);
            return;
        }
    }
    emit(hi.0, hi.1);
}

/// Closed-loop floor: exact `tol::SAMPLE_COINCIDENT_SQ.sqrt()` (`1e-6` m).
const CLOSED_FLOOR: f64 = 1e-6;

pub(super) fn projected(pole: &[f64; 4]) -> Point3<f64> {
    let [x, y, z, w] = *pole;
    Point3::new(x / w, y / w, z / w)
}

pub(super) fn pole_at(poles: &[f64], offset: usize) -> Point3<f64> {
    poles
        .as_chunks::<4>()
        .0
        .get(offset / 4)
        .map_or(Point3::new(f64::NAN, f64::NAN, f64::NAN), projected)
}

pub(super) fn dist_sq(a: &Point3<f64>, b: &Point3<f64>) -> f64 {
    let (dx, dy, dz) = (a.x - b.x, a.y - b.y, a.z - b.z);
    dx * dx + dy * dy + dz * dz
}

fn vec_len(x: f64, y: f64, z: f64) -> f64 {
    (x * x + y * y + z * z).sqrt()
}

fn unit_dir(far: &Point3<f64>, start: &Point3<f64>, len: f64) -> ([f64; 3], bool) {
    if len > 0.0 && len.is_finite() {
        ([(far.x - start.x) / len, (far.y - start.y) / len, (far.z - start.z) / len], true)
    } else {
        ([0.0; 3], false)
    }
}

fn off_line_dist(p: &Point3<f64>, origin: &Point3<f64>, u: &[f64; 3], has_dir: bool) -> f64 {
    let (dx, dy, dz) = (p.x - origin.x, p.y - origin.y, p.z - origin.z);
    if has_dir {
        vec_len(dy * u[2] - dz * u[1], dz * u[0] - dx * u[2], dx * u[1] - dy * u[0])
    } else {
        vec_len(dx, dy, dz)
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn max_pole_off_line(poles: &[f64], origin: &Point3<f64>, u: &[f64; 3], has_dir: bool) -> f64 {
    let mut pole_off = 0.0_f64;
    for pole in poles.as_chunks::<4>().0 {
        let d = off_line_dist(&projected(pole), origin, u, has_dir);
        if !d.is_finite() {
            return f64::INFINITY;
        }
        if d > pole_off {
            pole_off = d;
        }
    }
    pole_off
}

/// Validate that every packed homogeneous pole projects to a finite point,
/// return `(start, end, closed)`, and tighten `tolerance` from the closed
/// loop's minor-axis pole span so shallow/thin loops resolve on pass 1.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn prepare_poles(
    poles: &[f64],
    tolerance: &mut f64,
    closed_rel: f64,
) -> Option<(Point3<f64>, Point3<f64>, bool)> {
    let chunks = poles.as_chunks::<4>().0;
    let start = projected(chunks.first()?);
    let (mut end, mut far, mut len) = (start, start, 0.0_f64);
    for pole in chunks {
        let pt = projected(pole);
        if !finite_point(&pt) {
            return None;
        }
        let d = vec_len(pt.x - start.x, pt.y - start.y, pt.z - start.z);
        if d > len {
            (far, len) = (pt, d);
        }
        end = pt;
    }
    let closed = dist_sq(&end, &start) < tol::SAMPLE_COINCIDENT_SQ;
    if closed {
        let (u, has_dir) = unit_dir(&far, &start, len);
        let minor = max_pole_off_line(poles, &start, &u, has_dir);
        if minor.is_finite() && minor >= CLOSED_FLOOR {
            let m = minor * closed_rel;
            let cap = if m > CLOSED_FLOOR { m } else { CLOSED_FLOOR };
            if cap < *tolerance {
                *tolerance = cap;
            }
        }
    }
    Some((start, end, closed))
}

/// Next tolerance for a closed sample ring when it is collinear, has near-zero
/// cancelling 3D area, or self-intersects while coarse (`len <= 64`); `None`
/// once `retries_left == 0`, the ring is valid, or it cannot improve past
/// `tolerance`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn closed_retry_tolerance(
    points: &[Point3<f64>],
    poles: &[f64],
    start: &Point3<f64>,
    tolerance: f64,
    closed_rel: f64,
    retries_left: u8,
) -> Option<f64> {
    if retries_left == 0 {
        return None;
    }
    let (first, rest) = points.split_first()?;
    let (mut a0, mut a1, mut a2) = (first.x - start.x, first.y - start.y, first.z - start.z);
    let (mut far, mut len) = (*start, 0.0_f64);
    let d0 = vec_len(a0, a1, a2);
    if d0 > len {
        (far, len) = (*first, d0);
    }
    let (mut ax, mut ay, mut az) = (0.0_f64, 0.0_f64, 0.0_f64);
    for pt in rest {
        let (b0, b1, b2) = (pt.x - start.x, pt.y - start.y, pt.z - start.z);
        let d = vec_len(b0, b1, b2);
        if d > len {
            (far, len) = (*pt, d);
        }
        ax += a1 * b2 - a2 * b1;
        ay += a2 * b0 - a0 * b2;
        az += a0 * b1 - a1 * b0;
        (a0, a1, a2) = (b0, b1, b2);
    }
    let (u, has_dir) = unit_dir(&far, start, len);
    let area_vec = [ax, ay, az];
    let twice_area = vec_len(ax, ay, az);
    let lf = len * CLOSED_FLOOR;
    let min_area = if lf > tol::SAMPLE_COINCIDENT_SQ { lf } else { tol::SAMPLE_COINCIDENT_SQ };
    let area_ok = twice_area.is_finite() && twice_area >= min_area;
    let mut off_ok = false;
    if area_ok {
        for pt in points {
            let d = off_line_dist(pt, start, &u, has_dir);
            if !d.is_finite() || d >= CLOSED_FLOOR {
                off_ok = true;
                break;
            }
        }
    }
    let next_tol = if area_ok && off_ok {
        if !has_self_intersection(points, start, &area_vec) {
            return None;
        }
        let t = tolerance * 0.125;
        if t > CLOSED_FLOOR { t } else { CLOSED_FLOOR }
    } else {
        let pole_off = max_pole_off_line(poles, start, &u, has_dir);
        if !pole_off.is_finite() || pole_off < CLOSED_FLOOR {
            return None;
        }
        let a = pole_off * closed_rel;
        let b = tolerance * 0.25;
        let t = if a < b { a } else { b };
        if t > CLOSED_FLOOR { t } else { CLOSED_FLOOR }
    };
    (next_tol < tolerance).then_some(next_tol)
}

/// Bounded O(n²) crossing check on coarse closed rings (`points.len() <= 64`)
/// projected onto the 2 axes orthogonal to `area_vec`'s dominant component.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn has_self_intersection(points: &[Point3<f64>], start: &Point3<f64>, area_vec: &[f64; 3]) -> bool {
    let n = points.len();
    if !(5..=64).contains(&n) {
        return false;
    }
    let (ax, ay, az) = (area_vec[0].abs(), area_vec[1].abs(), area_vec[2].abs());
    let drop = if ax >= ay && ax >= az { 0u8 } else if ay >= az { 1 } else { 2 };
    let proj = |p: &Point3<f64>| {
        let (dx, dy, dz) = (p.x - start.x, p.y - start.y, p.z - start.z);
        match drop {
            0 => [dy, dz],
            1 => [dz, dx],
            _ => [dx, dy],
        }
    };
    let m = n - 1;
    let Some(p0) = points.first() else { return false };
    let mut a = proj(p0);
    let mut i = 0;
    while i + 2 < m {
        let (Some(pb), Some(pc0)) = (points.get(i + 1), points.get(i + 2)) else { break };
        let b = proj(pb);
        let mut c = proj(pc0);
        let end = if i == 0 { m - 1 } else { m };
        let mut j = i + 2;
        while j < end {
            let Some(pd) = points.get(j + 1) else { break };
            let d = proj(pd);
            if segs_intersect(a, b, c, d) {
                return true;
            }
            c = d;
            j += 1;
        }
        a = b;
        i += 1;
    }
    false
}

fn spans_overlap(a0: f64, a1: f64, b0: f64, b1: f64) -> bool {
    let (lo_a, hi_a) = if a0 <= a1 { (a0, a1) } else { (a1, a0) };
    let (lo_b, hi_b) = if b0 <= b1 { (b0, b1) } else { (b1, b0) };
    hi_a >= lo_b && hi_b >= lo_a
}

fn cross2(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn hit_end(o: f64, p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> bool {
    o == 0.0 && spans_overlap(a[0], b[0], p[0], p[0]) && spans_overlap(a[1], b[1], p[1], p[1])
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn segs_intersect(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> bool {
    if !spans_overlap(a[0], b[0], c[0], d[0]) || !spans_overlap(a[1], b[1], c[1], d[1]) {
        return false;
    }
    let (o1, o2) = (cross2(a, b, c), cross2(a, b, d));
    let (o3, o4) = (cross2(c, d, a), cross2(c, d, b));
    if ((o1 > 0.0 && o2 < 0.0) || (o1 < 0.0 && o2 > 0.0))
        && ((o3 > 0.0 && o4 < 0.0) || (o3 < 0.0 && o4 > 0.0))
    {
        return true;
    }
    hit_end(o1, c, a, b) || hit_end(o2, d, a, b) || hit_end(o3, a, c, d) || hit_end(o4, b, c, d)
}
