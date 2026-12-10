// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Host-side f32/f64 validation helpers mirroring `@ifc-lite/renderer/gpu-tessellation` packers
//! so no item admitted into `IFGP` is ever rejected by downstream TS packers.

use crate::gpu_parametric_wire::GpuParametricKind;
use crate::profile::Profile2D;
use nalgebra::{Matrix4, Point2};

/// GPU shader contour/work caps matching `@ifc-lite/renderer/gpu-tessellation`.
pub(crate) const GPU_MAX_POLY_VERTS: usize = 192;
pub(crate) const GPU_MAX_HOLES: usize = 16;
pub(crate) const GPU_SWEEP_MAX_PTS: usize = 64;
pub(crate) const GPU_SWEEP_MAX_SEGS: usize = 256;
pub(crate) const GPU_SWEEP_MAX_STATIONS: usize = 512;
pub(crate) const GPU_SWEEP_MAX_WORK: usize = 16_384;
pub(crate) const GPU_DISK_MAX_VERTS: usize = 65_536;

#[inline(never)]
pub(crate) fn is_f32_finite(x: f64) -> bool {
    x.is_finite() && (x as f32).is_finite()
}

#[inline(never)]
pub(crate) fn is_f32_pos(x: f64) -> bool {
    is_f32_finite(x) && (x as f32) > 1e-12
}

#[inline(never)]
pub(crate) fn is_f32_non_neg(x: f64) -> bool {
    is_f32_finite(x) && (x as f32) >= 0.0
}

#[inline(never)]
pub(crate) fn mat4_to_affine3x4(m: &Matrix4<f64>) -> [f64; 12] {
    [
        m[(0, 0)], m[(0, 1)], m[(0, 2)], m[(0, 3)],
        m[(1, 0)], m[(1, 1)], m[(1, 2)], m[(1, 3)],
        m[(2, 0)], m[(2, 1)], m[(2, 2)], m[(2, 3)],
    ]
}

#[inline(never)]
fn cross32_finite(ax: f32, ay: f32, az: f32, bx: f32, by: f32, bz: f32) -> Option<[f32; 3]> {
    let (p0, p1, p2, p3, p4, p5) = (ay * bz, az * by, az * bx, ax * bz, ax * by, ay * bx);
    let (x, y, z) = (p0 - p1, p2 - p3, p4 - p5);
    for v in [p0, p1, p2, p3, p4, p5, x, y, z] {
        if !v.is_finite() {
            return None;
        }
    }
    Some([x, y, z])
}

/// Mirror `isF32AffineInvertible` in `pack-helpers.ts` so GPU packers never reject admitted transforms.
#[inline(never)]
pub(crate) fn is_affine_invertible_f32(m: &[f64; 12]) -> bool {
    for &v in m {
        if !is_f32_finite(v) {
            return false;
        }
    }
    let (m0, m1, m2) = (m[0] as f32, m[1] as f32, m[2] as f32);
    let (m4, m5, m6) = (m[4] as f32, m[5] as f32, m[6] as f32);
    let (m8, m9, m10) = (m[8] as f32, m[9] as f32, m[10] as f32);
    let (Some(c0), Some(_), Some(_)) = (
        cross32_finite(m1, m5, m9, m2, m6, m10),
        cross32_finite(m2, m6, m10, m0, m4, m8),
        cross32_finite(m0, m4, m8, m1, m5, m9),
    ) else {
        return false;
    };
    let (d0, d1, d2) = (m0 * c0[0], m4 * c0[1], m8 * c0[2]);
    let (s01, s12, s02) = (d0 + d1, d1 + d2, d0 + d2);
    let det32 = s01 + d2;
    let det64 = (m0 as f64) * ((m5 as f64) * (m10 as f64) - (m6 as f64) * (m9 as f64))
        - (m1 as f64) * ((m4 as f64) * (m10 as f64) - (m6 as f64) * (m8 as f64))
        + (m2 as f64) * ((m4 as f64) * (m9 as f64) - (m5 as f64) * (m8 as f64));
    for v in [d0, d1, d2, s01, s12, s02, det32] {
        if !v.is_finite() {
            return false;
        }
    }
    det32.abs() > 1e-24 && det64.abs() > 1e-24 && det32.signum() == (det64.signum() as f32)
}

#[inline(never)]
pub(crate) fn rebase_affine_translation_2d(m: &[f64; 12], cx: f64, cy: f64) -> [f64; 12] {
    [
        m[0], m[1], m[2], m[3] + m[0] * cx + m[1] * cy,
        m[4], m[5], m[6], m[7] + m[4] * cx + m[5] * cy,
        m[8], m[9], m[10], m[11] + m[8] * cx + m[9] * cy,
    ]
}

#[inline(never)]
pub(crate) fn eval_placed_f32(m: &[f64; 12], x: f64, y: f64, z: f64) -> [f32; 3] {
    let m32 = m.map(|v| v as f32);
    let (x32, y32, z32) = (x as f32, y as f32, z as f32);
    let ax = |r: usize| -> f32 {
        let t_lo = (m[r + 3] - (m32[r + 3] as f64)) as f32;
        (((m32[r] * x32 + m32[r + 1] * y32) + m32[r + 2] * z32) + t_lo) + m32[r + 3]
    };
    [ax(0), ax(4), ax(8)]
}

#[inline(never)]
pub(crate) fn transform_aabb_finite(
    m: &[f64; 12],
    min_x: f64,
    min_y: f64,
    min_z: f64,
    max_x: f64,
    max_y: f64,
    max_z: f64,
) -> Option<([f64; 3], [f64; 3])> {
    let mut bmin = [f64::INFINITY; 3];
    let mut bmax = [f64::NEG_INFINITY; 3];
    for c in 0..8 {
        let x = if (c & 1) != 0 { max_x } else { min_x };
        let y = if (c & 2) != 0 { max_y } else { min_y };
        let z = if (c & 4) != 0 { max_z } else { min_z };
        for r in 0..3 {
            let v = m[r * 4] * x + m[r * 4 + 1] * y + m[r * 4 + 2] * z + m[r * 4 + 3];
            if !is_f32_finite(v) {
                return None;
            }
            bmin[r] = bmin[r].min(v);
            bmax[r] = bmax[r].max(v);
        }
    }
    Some((bmin, bmax))
}

#[inline(never)]
pub(crate) fn far_world_exceeds_f32_tolerance(bmin: [f64; 3], bmax: [f64; 3]) -> bool {
    let min_ext = (bmax[0] - bmin[0]).min(bmax[1] - bmin[1]).min(bmax[2] - bmin[2]);
    if !(min_ext > 0.0) {
        return false;
    }
    let mut max_abs = 0.0f64;
    for i in 0..3 {
        max_abs = max_abs.max(bmin[i].abs()).max(bmax[i].abs());
    }
    // Conservative 1.05x safety margin so TS ERR_SCALE expansion never flips the check.
    max_abs * 1.1920928955078125e-7 * 1.05 > min_ext * 0.01
}

#[inline(never)]
pub(crate) fn is_placed_box_non_degenerate_in_f32(
    m: &[f64; 12],
    min_x: f64,
    max_x: f64,
    min_y: f64,
    max_y: f64,
    depth: f64,
) -> bool {
    let (cx, cy, z_mid) = ((min_x + max_x) * 0.5, (min_y + max_y) * 0.5, depth * 0.5);
    let (px0, px1) = (eval_placed_f32(m, min_x, cy, z_mid), eval_placed_f32(m, max_x, cy, z_mid));
    let (py0, py1) = (eval_placed_f32(m, cx, min_y, z_mid), eval_placed_f32(m, cx, max_y, z_mid));
    let (pz0, pz1) = (eval_placed_f32(m, cx, cy, 0.0), eval_placed_f32(m, cx, cy, depth));
    let ex = [(px1[0] - px0[0]) as f64, (px1[1] - px0[1]) as f64, (px1[2] - px0[2]) as f64];
    let ey = [(py1[0] - py0[0]) as f64, (py1[1] - py0[1]) as f64, (py1[2] - py0[2]) as f64];
    let ez = [(pz1[0] - pz0[0]) as f64, (pz1[1] - pz0[1]) as f64, (pz1[2] - pz0[2]) as f64];
    let vol = ex[0] * (ey[1] * ez[2] - ey[2] * ez[1])
        - ex[1] * (ey[0] * ez[2] - ey[2] * ez[0])
        + ex[2] * (ey[0] * ez[1] - ey[1] * ez[0]);
    vol.abs() > 0.0
}

#[inline(never)]
pub(crate) fn is_placed_parametric_non_degenerate_in_f32(
    m: &[f64; 12],
    hx: f64,
    hy: f64,
    depth: f64,
    kind: GpuParametricKind,
    p: &[f32; 8],
) -> bool {
    let Some((bmin, bmax)) = transform_aabb_finite(m, -hx, -hy, 0.0, hx, hy, depth) else {
        return false;
    };
    if far_world_exceeds_f32_tolerance(bmin, bmax)
        || !is_placed_box_non_degenerate_in_f32(m, -hx, hx, -hy, hy, depth)
    {
        return false;
    }
    let z_mid = depth * 0.5;
    match kind {
        GpuParametricKind::CircleHollow => {
            let r_out = p[0];
            let r_in = r_out - p[1];
            eval_placed_f32(m, r_out as f64, 0.0, z_mid) != eval_placed_f32(m, r_in as f64, 0.0, z_mid)
        }
        GpuParametricKind::RectangleHollow => {
            let t = p[2];
            eval_placed_f32(m, hx, 0.0, z_mid) != eval_placed_f32(m, ((hx as f32) - t) as f64, 0.0, z_mid)
                && eval_placed_f32(m, 0.0, hy, z_mid) != eval_placed_f32(m, 0.0, ((hy as f32) - t) as f64, z_mid)
        }
        _ => true,
    }
}

#[inline(never)]
fn sanitize_ring_2d(raw: &[Point2<f64>]) -> Vec<Point2<f64>> {
    if raw.len() < 3 {
        return Vec::new();
    }
    let (mut mn_x, mut mn_y, mut mx_x, mut mx_y) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for p in raw {
        if !is_f32_finite(p.x) || !is_f32_finite(p.y) {
            return Vec::new();
        }
        mn_x = mn_x.min(p.x);
        mx_x = mx_x.max(p.x);
        mn_y = mn_y.min(p.y);
        mx_y = mx_y.max(p.y);
    }
    let span = (mx_x - mn_x).max(mx_y - mn_y).max(1e-6);
    let dup_sq = (span * 1e-6) * (span * 1e-6);
    let mut dedup: Vec<Point2<f64>> = Vec::with_capacity(raw.len());
    for &p in raw {
        if let Some(&prev) = dedup.last() {
            let (dx, dy) = (p.x - prev.x, p.y - prev.y);
            if dx * dx + dy * dy <= dup_sq {
                continue;
            }
        }
        dedup.push(p);
    }
    while dedup.len() >= 3 {
        let last = *dedup.last().unwrap();
        let (dx, dy) = (last.x - dedup[0].x, last.y - dedup[0].y);
        if dx * dx + dy * dy <= dup_sq {
            dedup.pop();
        } else {
            break;
        }
    }
    let m = dedup.len();
    if m < 3 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(m);
    for i in 0..m {
        let a = dedup[(i + m - 1) % m];
        let b = dedup[i];
        let c = dedup[(i + 1) % m];
        let (e1x, e1y, e2x, e2y) = (b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y);
        let (l1, l2) = (e1x.hypot(e1y), e2x.hypot(e2y));
        if l1 > 0.0 && l2 > 0.0 && (e1x * e2y - e1y * e2x).abs() <= 1e-6 * l1 * l2 && e1x * e2x + e1y * e2y > 0.0 {
            continue;
        }
        out.push(b);
    }
    if out.len() >= 3 { out } else { dedup }
}

#[inline(never)]
fn ring_area2_f64(pts: &[Point2<f64>]) -> f64 {
    let mut area2 = 0.0f64;
    for i in 0..pts.len() {
        let a = pts[i];
        let b = pts[(i + 1) % pts.len()];
        area2 += a.x * b.y - b.x * a.y;
    }
    area2
}

#[inline(never)]
fn ring_bounds(pts: &[Point2<f64>]) -> [f64; 4] {
    let (mut mn_x, mut mn_y, mut mx_x, mut mx_y) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for p in pts {
        mn_x = mn_x.min(p.x);
        mx_x = mx_x.max(p.x);
        mn_y = mn_y.min(p.y);
        mx_y = mx_y.max(p.y);
    }
    [mn_x, mn_y, mx_x, mx_y]
}

#[inline(never)]
fn has_non_degenerate_ring_area_f32(pts: &[Point2<f64>], cx: f64, cy: f64) -> bool {
    let n = pts.len();
    if n < 3 {
        return false;
    }
    let (mut mn_x, mut mn_y, mut mx_x, mut mx_y) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    let mut area2 = 0.0f64;
    for i in 0..n {
        let (xi, yi) = ((pts[i].x - cx) as f32 as f64, (pts[i].y - cy) as f32 as f64);
        let j = (i + 1) % n;
        let (xj, yj) = ((pts[j].x - cx) as f32 as f64, (pts[j].y - cy) as f32 as f64);
        if !xi.is_finite() || !yi.is_finite() {
            return false;
        }
        mn_x = mn_x.min(xi);
        mx_x = mx_x.max(xi);
        mn_y = mn_y.min(yi);
        mx_y = mx_y.max(yi);
        area2 += xi * yj - xj * yi;
    }
    let span = (mx_x - mn_x).max(mx_y - mn_y);
    span > 0.0 && area2.abs() > (span * span * 1e-6).max(1e-24)
}

#[inline(never)]
fn is_hole_strictly_inside_outer(hole: &[Point2<f64>], outer: &[Point2<f64>], ob: [f64; 4]) -> bool {
    let span = (ob[2] - ob[0]).max(ob[3] - ob[1]);
    let eps = (span * 1e-7).max(1e-12);
    let eps_sq = eps * eps;
    let n = outer.len();
    for pt in hole {
        if pt.x <= ob[0] + eps || pt.x >= ob[2] - eps || pt.y <= ob[1] + eps || pt.y >= ob[3] - eps {
            return false;
        }
        let mut inside = false;
        for i in 0..n {
            let a = outer[i];
            let b = outer[(i + 1) % n];
            let (dx, dy) = (b.x - a.x, b.y - a.y);
            let len_sq = dx * dx + dy * dy;
            if len_sq > 0.0 {
                let t = (((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len_sq).clamp(0.0, 1.0);
                let (rx, ry) = (pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
                if rx * rx + ry * ry <= eps_sq {
                    return false;
                }
            }
            if (a.y > pt.y) != (b.y > pt.y) && pt.x < a.x + ((pt.y - a.y) * (b.x - a.x)) / (b.y - a.y) {
                inside = !inside;
            }
        }
        if !inside {
            return false;
        }
    }
    ring_area2_f64(hole).abs() < ring_area2_f64(outer).abs()
}

/// Validate contour vertex limits, non-degenerate rebased/raw f32 areas, and strict hole containment
/// matching `pack-extrusions.ts` and `pack-sweeps.ts`. Returns `(total_sanitized_pts, outer_bounds)`.
#[inline(never)]
pub(crate) fn validate_profile_2d(
    profile: &Profile2D,
    max_total_pts: usize,
    max_bridged_pts: usize,
    rebase_to_midpoint: bool,
    bridges_caps: bool,
) -> Option<(usize, [f64; 4])> {
    if profile.outer.len() < 3 || profile.holes.len() > GPU_MAX_HOLES {
        return None;
    }
    let outer = sanitize_ring_2d(&profile.outer);
    if outer.len() < 3 || outer.len() > max_total_pts {
        return None;
    }
    let ob = ring_bounds(&outer);
    let (cx, cy) = if rebase_to_midpoint {
        ((ob[0] + ob[2]) * 0.5, (ob[1] + ob[3]) * 0.5)
    } else {
        (0.0, 0.0)
    };
    if !has_non_degenerate_ring_area_f32(&outer, cx, cy) {
        return None;
    }
    let mut total_pts = outer.len();
    let mut valid_holes = 0usize;
    for raw_h in &profile.holes {
        if raw_h.is_empty() {
            continue;
        }
        let cleaned = sanitize_ring_2d(raw_h);
        let next_holes = valid_holes + 1;
        let next_pts = total_pts + cleaned.len();
        let next_bridged = next_pts + if bridges_caps { 2 * next_holes } else { 0 };
        if cleaned.len() < 3
            || next_holes > GPU_MAX_HOLES
            || next_pts > max_total_pts
            || next_bridged > max_bridged_pts
            || !has_non_degenerate_ring_area_f32(&cleaned, cx, cy)
            || !is_hole_strictly_inside_outer(&cleaned, &outer, ob)
        {
            return None;
        }
        total_pts = next_pts;
        valid_holes = next_holes;
    }
    Some((total_pts, ob))
}
