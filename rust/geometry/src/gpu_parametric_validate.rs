// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Host-side f32/f64 validation helpers mirroring `@ifc-lite/renderer/gpu-tessellation` packers
//! so no item admitted into `IFGP` is ever rejected by downstream TS packers.

use crate::gpu_parametric_wire::GpuParametricKind;
use crate::math::tol;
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

/// f32 positive dimension floor (`tol::DIRECTION_MIN_LEN` = 1e-12 in f32).
pub(crate) const GPU_F32_POS_EPS: f32 = tol::DIRECTION_MIN_LEN as f32;
const GPU_DET_EPS_F64: f64 = tol::DIRECTION_MIN_LEN * tol::DIRECTION_MIN_LEN;
const GPU_DET_EPS_F32: f32 = GPU_DET_EPS_F64 as f32;

#[inline(never)]
pub(crate) fn is_f32_finite(x: f64) -> bool {
    x.is_finite() && (x as f32).is_finite()
}

#[inline(never)]
pub(crate) fn is_f32_pos(x: f64) -> bool {
    is_f32_finite(x) && (x as f32) > GPU_F32_POS_EPS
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
    det32.abs() > GPU_DET_EPS_F32 && det64.abs() > GPU_DET_EPS_F64 && det32.signum() == (det64.signum() as f32)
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
    let (x32, y32, z32) = (x as f32, y as f32, z as f32);
    let mut out = [0.0f32; 3];
    for (o, row) in out.iter_mut().zip(m.chunks_exact(4)) {
        let t_hi = row[3] as f32;
        let t_lo = (row[3] - (t_hi as f64)) as f32;
        *o = ((((row[0] as f32) * x32 + (row[1] as f32) * y32) + (row[2] as f32) * z32) + t_lo) + t_hi;
    }
    out
}

#[inline(never)]
pub(crate) fn transform_aabb_finite(
    m: &[f64; 12],
    min_x: f64, min_y: f64, min_z: f64,
    max_x: f64, max_y: f64, max_z: f64,
) -> Option<([f64; 3], [f64; 3])> {
    for c in [min_x, min_y, min_z, max_x, max_y, max_z] {
        if !is_f32_finite(c) {
            return None;
        }
    }
    let xs = [min_x, max_x];
    let ys = [min_y, max_y];
    let zs = [min_z, max_z];
    let mut bmin = [f64::INFINITY; 3];
    let mut bmax = [f64::NEG_INFINITY; 3];
    for &x in &xs {
        for &y in &ys {
            for &z in &zs {
                for ((mn, mx), row) in bmin.iter_mut().zip(bmax.iter_mut()).zip(m.chunks_exact(4)) {
                    let v = row[0] * x + row[1] * y + row[2] * z + row[3];
                    if !is_f32_finite(v) {
                        return None;
                    }
                    *mn = mn.min(v);
                    *mx = mx.max(v);
                }
            }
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
    for (&mn, &mx) in bmin.iter().zip(bmax.iter()) {
        max_abs = max_abs.max(mn.abs()).max(mx.abs());
    }
    // Conservative 1.05x safety margin so TS ERR_SCALE expansion never flips the check.
    max_abs * tol::F32_ULP_REL * 1.05 > min_ext * 0.01
}

#[inline(never)]
pub(crate) fn is_placed_box_non_degenerate_in_f32(
    m: &[f64; 12], min_x: f64, max_x: f64, min_y: f64, max_y: f64, depth: f64,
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
    m: &[f64; 12], hx: f64, hy: f64, depth: f64, kind: GpuParametricKind, p: &[f32; 8],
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
fn sanitize_ring_2d(raw: &[Point2<f64>], verify_wire: bool) -> Vec<Point2<f64>> {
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
    let span = (mx_x - mn_x).max(mx_y - mn_y).max(tol::CURVE_JUNCTION_EPS);
    let dup_sq = (span * tol::CURVE_JUNCTION_EPS) * (span * tol::CURVE_JUNCTION_EPS);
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
        let Some(&last) = dedup.last() else { break; };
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
    // Allow for Math.hypot vs sqrt rounding at the renderer's turn threshold.
    let turn_eps = tol::CURVE_JUNCTION_EPS * if verify_wire { 1.0 + 16.0 * f64::EPSILON } else { 1.0 };
    let mut out = Vec::with_capacity(m);
    for i in 0..m {
        let a = dedup[if i == 0 { m - 1 } else { i - 1 }];
        let b = dedup[i];
        let c = dedup[if i + 1 == m { 0 } else { i + 1 }];
        let (e1x, e1y, e2x, e2y) = (b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y);
        let l1 = (e1x * e1x + e1y * e1y).sqrt();
        let l2 = (e2x * e2x + e2y * e2y).sqrt();
        if l1 > 0.0 && l2 > 0.0 && (e1x * e2y - e1y * e2x).abs() <= turn_eps * l1 * l2 && e1x * e2x + e1y * e2y > 0.0 {
            continue;
        }
        out.push(b);
    }
    if verify_wire || out.len() >= 3 { out } else { dedup }
}

pub(crate) fn stable_wire_ring(ring: &[Point2<f64>]) -> bool {
    sanitize_ring_2d(ring, true).len() == ring.len()
}

#[inline(never)]
fn ring_area2_f64(pts: &[Point2<f64>]) -> f64 {
    let Some(&last) = pts.last() else { return 0.0; };
    let mut prev = last;
    let mut area2 = 0.0f64;
    for &cur in pts {
        area2 += prev.x * cur.y - cur.x * prev.y;
        prev = cur;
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
    let Some(&last) = pts.last() else { return false; };
    if pts.len() < 3 {
        return false;
    }
    let (mut mn_x, mut mn_y, mut mx_x, mut mx_y) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    let mut px = ((last.x - cx) as f32) as f64;
    let mut py = ((last.y - cy) as f32) as f64;
    let mut area2 = 0.0f64;
    for &pt in pts {
        let (qx, qy) = (((pt.x - cx) as f32) as f64, ((pt.y - cy) as f32) as f64);
        if !qx.is_finite() || !qy.is_finite() {
            return false;
        }
        mn_x = mn_x.min(qx);
        mx_x = mx_x.max(qx);
        mn_y = mn_y.min(qy);
        mx_y = mx_y.max(qy);
        area2 += px * qy - qx * py;
        px = qx;
        py = qy;
    }
    let span = (mx_x - mn_x).max(mx_y - mn_y);
    span > 0.0 && area2.abs() > (span * span * tol::CURVE_JUNCTION_EPS).max(GPU_DET_EPS_F64)
}

#[inline(never)]
fn is_hole_strictly_inside_outer(hole: &[Point2<f64>], outer: &[Point2<f64>], ob: [f64; 4]) -> bool {
    let Some(&last) = outer.last() else { return false; };
    let span = (ob[2] - ob[0]).max(ob[3] - ob[1]);
    let eps = (span * tol::SURFACE_BOUNDARY_JOIN_EPS).max(tol::DIRECTION_MIN_LEN);
    let eps_sq = eps * eps;
    for pt in hole {
        if pt.x <= ob[0] + eps || pt.x >= ob[2] - eps || pt.y <= ob[1] + eps || pt.y >= ob[3] - eps {
            return false;
        }
        let mut inside = false;
        let mut a = last;
        for &b in outer {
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
            a = b;
        }
        if !inside {
            return false;
        }
    }
    ring_area2_f64(hole).abs() < ring_area2_f64(outer).abs()
}

/// Validate contour vertex limits, non-degenerate rebased/raw f32 areas, and strict hole containment
/// matching `pack-extrusions.ts` and `pack-sweeps.ts`. Return the exact rings counted for the budget.
#[inline(never)]
pub(crate) fn validate_profile_2d(
    profile: &Profile2D,
    max_total_pts: usize,
    max_bridged_pts: usize,
    rebase_to_midpoint: bool,
    bridges_caps: bool,
) -> Option<(usize, [f64; 4], Profile2D)> {
    if profile.outer.len() < 3 || profile.holes.len() > GPU_MAX_HOLES {
        return None;
    }
    let outer = sanitize_ring_2d(&profile.outer, false);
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
    let mut holes = Vec::with_capacity(profile.holes.len());
    for raw_h in &profile.holes {
        if raw_h.is_empty() {
            continue;
        }
        let cleaned = sanitize_ring_2d(raw_h, false);
        let next_holes = holes.len() + 1;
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
        holes.push(cleaned);
    }
    Some((total_pts, ob, Profile2D { outer, holes }))
}
