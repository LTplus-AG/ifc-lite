// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Swept-disk, revolved, and surface-curve sweep emission into `GpuParametricWriter`.

use super::sanitization::sweep_change_allowed;
use crate::gpu_parametric_wire::{
    far_world_exceeds_f32_tolerance, is_affine_invertible_f32, is_f32_finite, is_f32_pos,
    mat4_mul, mat4_to_affine3x4, rebase_affine_translation_2d, transform_aabb_finite,
    validate_profile_2d, GpuParametricWriter,
    GPU_DISK_MAX_VERTS, GPU_F32_POS_EPS, GPU_SWEEP_MAX_PTS, GPU_SWEEP_MAX_SEGS,
    GPU_SWEEP_MAX_STATIONS, GPU_SWEEP_MAX_WORK,
};
use crate::math::tol;
use crate::processors::swept::{RevolvedPlan, SurfaceCurveSweepPlan, SweptDiskPlan};
use crate::profile::Profile2D;
use nalgebra::{Matrix3, Matrix4, Point2, Point3, Vector3};

#[inline(never)]
fn validated_sweep_profile(
    mut region: Profile2D,
    bridges_caps: bool,
    axis: Option<[f32; 3]>,
) -> Option<(usize, Profile2D)> {
    // Sanitize after conversion: distinct f64 points can coincide on the wire.
    for ring in std::iter::once(&mut region.outer).chain(&mut region.holes) {
        for p in ring {
            p.x = f64::from(p.x as f32);
            p.y = f64::from(p.y as f32);
        }
    }
    let (count, _, profile) = validate_profile_2d(
        &region, GPU_SWEEP_MAX_PTS, GPU_SWEEP_MAX_PTS, false, bridges_caps,
    )?;
    if !sweep_change_allowed(&region, &profile, axis) {
        return None;
    }
    Some((count, profile))
}

#[inline(never)]
fn push_triple_f32(out: &mut Vec<f32>, x: f64, y: f64, z: f64) -> bool {
    let (fx, fy, fz) = (x as f32, y as f32, z as f32);
    if !fx.is_finite() || !fy.is_finite() || !fz.is_finite() {
        return false;
    }
    out.extend_from_slice(&[fx, fy, fz]);
    true
}

#[inline(never)]
fn pack_pts_f32(pts: &[Point3<f64>]) -> Option<Vec<f32>> {
    let mut v = Vec::with_capacity(pts.len() * 3);
    for p in pts {
        if !push_triple_f32(&mut v, p.x, p.y, p.z) {
            return None;
        }
    }
    Some(v)
}

#[inline(never)]
fn pack_vecs_f32(vecs: &[Vector3<f64>]) -> Option<Vec<f32>> {
    let mut v = Vec::with_capacity(vecs.len() * 3);
    for u in vecs {
        if !push_triple_f32(&mut v, u.x, u.y, u.z) {
            return None;
        }
    }
    Some(v)
}

#[inline(never)]
fn all_f32_finite(slices: &[&[f32]]) -> bool {
    for s in slices {
        for &v in *s {
            if !v.is_finite() {
                return false;
            }
        }
    }
    true
}

#[inline(never)]
fn norm3_f64(c: &[f32]) -> f64 {
    let (x, y, z) = (c[0] as f64, c[1] as f64, c[2] as f64);
    (x * x + y * y + z * z).sqrt()
}

#[inline(never)]
fn stations_within(a: &[f32], b: &[f32], eps: f64) -> bool {
    ((a[0] - b[0]) as f64).abs() <= eps
        && ((a[1] - b[1]) as f64).abs() <= eps
        && ((a[2] - b[2]) as f64).abs() <= eps
}

#[inline(never)]
pub(crate) fn has_distinct_f32_stations(points: &[f32], closed: bool) -> bool {
    let n = points.len() / 3;
    if n < 2 {
        return false;
    }
    for i in 0..n - 1 {
        if stations_within(&points[i * 3..i * 3 + 3], &points[(i + 1) * 3..(i + 1) * 3 + 3], tol::DIRECTION_MIN_LEN) {
            return false;
        }
    }
    if closed {
        let wrap_eps = if n >= 4 { tol::CURVE_JUNCTION_EPS } else { tol::DIRECTION_MIN_LEN };
        if stations_within(&points[(n - 1) * 3..n * 3], &points[0..3], wrap_eps) {
            return false;
        }
    }
    true
}

// A wall thinner than one rounding cell can disappear in ringPoint or after placement.
fn cell_diagonal(lo: [f64; 3], hi: [f64; 3]) -> f64 {
    let mut sum = 0.0;
    for i in 0..3 {
        let x = lo[i].abs().max(hi[i].abs()) as f32;
        let spacing = f64::from(x.next_up() - x);
        sum += spacing * spacing;
    }
    sum.sqrt()
}

// Lower bound on the smallest radial stretch, including non-orthogonal mitre axes.
// |u × v| is the product of singular values. The largest row sum of the Gram
// matrix bounds the square of the largest singular value from above.
fn radial_scale(u: Vector3<f64>, v: Vector3<f64>) -> f64 {
    let upper_sq = u.norm_squared().max(v.norm_squared()) + u.dot(&v).abs();
    u.cross(&v).norm() / upper_sq.sqrt()
}

#[inline(never)]
fn check_sweep_bounds(
    aff: &[f64; 12],
    points: &[f32],
    u_axes: &[f32],
    v_axes: &[f32],
    base_pad: f64,
    wall: Option<f64>,
) -> bool {
    let (mut mn_x, mut mn_y, mut mn_z) = (f64::INFINITY, f64::INFINITY, f64::INFINITY);
    let (mut mx_x, mut mx_y, mut mx_z) = (f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    let mut max_reach = 1.5f64;
    for ((p, u), v) in points.chunks_exact(3).zip(u_axes.chunks_exact(3)).zip(v_axes.chunks_exact(3)) {
        let (px, py, pz) = (p[0] as f64, p[1] as f64, p[2] as f64);
        mn_x = mn_x.min(px);
        mx_x = mx_x.max(px);
        mn_y = mn_y.min(py);
        mx_y = mx_y.max(py);
        mn_z = mn_z.min(pz);
        mx_z = mx_z.max(pz);
        max_reach = max_reach.max(norm3_f64(u) + norm3_f64(v));
    }
    let pad = base_pad * max_reach;
    let local_min = [mn_x - pad, mn_y - pad, mn_z - pad];
    let local_max = [mx_x + pad, mx_y + pad, mx_z + pad];
    let Some((bmin, bmax)) = transform_aabb_finite(
        aff, local_min[0], local_min[1], local_min[2], local_max[0], local_max[1], local_max[2],
    ) else {
        return false;
    };
    if far_world_exceeds_f32_tolerance(local_min, local_max) || far_world_exceeds_f32_tolerance(bmin, bmax) {
        return false;
    }
    if let Some(thickness) = wall {
        let local = cell_diagonal(local_min, local_max);
        let placed = cell_diagonal(bmin, bmax);
        let linear = Matrix3::from_fn(|i, j| f64::from(aff[4 * i + j] as f32));
        for (u, v) in u_axes.chunks_exact(3).zip(v_axes.chunks_exact(3)) {
            let u = Vector3::from_column_slice(u).map(f64::from);
            let v = Vector3::from_column_slice(v).map(f64::from);
            if !(thickness * radial_scale(u, v) > local
                && thickness * radial_scale(linear * u, linear * v) > placed)
            {
                return false;
            }
        }
    }
    true
}

#[inline(never)]
pub(super) fn emit_swept_disk(
    entity_id: u32,
    plan: SweptDiskPlan,
    base_world: &Matrix4<f64>,
    color: [f32; 4],
    writer: &mut GpuParametricWriter,
) -> bool {
    let aff = mat4_to_affine3x4(base_world);
    if !is_affine_invertible_f32(&aff)
        || !is_f32_pos(plan.radius)
        || plan.segments < 3
        || plan.segments > GPU_SWEEP_MAX_SEGS
    {
        return false;
    }
    let inner = plan.inner_radius.unwrap_or(0.0);
    if !inner.is_finite() || inner < 0.0 {
        return false;
    }
    let wall = if inner > 0.0 {
        let encoded = (plan.radius as f32) - (inner as f32);
        if !is_f32_pos(inner) || encoded <= GPU_F32_POS_EPS {
            return false;
        }
        Some((plan.radius - inner).min(f64::from(encoded)))
    } else {
        None
    };
    let runs = plan.extract_gpu_runs();
    if runs.is_empty() {
        return false;
    }
    for (points, ua, va, closed) in runs {
        let n = points.len() / 3;
        let min_pts = if closed { 3 } else { 2 };
        if n < min_pts
            || n > GPU_SWEEP_MAX_STATIONS
            || ua.len() != points.len()
            || va.len() != points.len()
            || !all_f32_finite(&[&points, &ua, &va])
            || !has_distinct_f32_stations(&points, closed)
        {
            return false;
        }
        let est_verts = n * plan.segments * if inner > 0.0 { 24 } else { 12 };
        if est_verts > GPU_DISK_MAX_VERTS || !check_sweep_bounds(&aff, &points, &ua, &va, plan.radius, wall) {
            return false;
        }
        writer.push_swept_disk(
            entity_id, color, &aff, plan.radius as f32, inner as f32, plan.segments as u32, closed,
            &points, Some(&ua), Some(&va),
        );
    }
    true
}

// The swept bounds can dwarf the cross-section. Budget f32 rounding against
// each ring's own spans, before any rounding or cancellation by the RTC offset.
#[inline(never)]
fn rebase_revolved_ring(ring: &mut [Point2<f64>], axis: &Point3<f64>) -> bool {
    if ring.is_empty() {
        return true;
    }
    let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
    for p in ring {
        p.x -= axis.x;
        p.y -= axis.y;
        for i in 0..2 {
            if !is_f32_finite(p[i]) {
                return false;
            }
            lo[i] = lo[i].min(p[i]);
            hi[i] = hi[i].max(p[i]);
        }
    }
    // Z cannot be translated out of the profile plane and can rotate into either dimension.
    for i in 0..2 {
        let magnitude = lo[i].abs().max(hi[i].abs()).max(axis.z.abs());
        if magnitude * tol::F32_HALF_ULP_REL > (hi[i] - lo[i]) * tol::F32_ULP_8 {
            return false;
        }
    }
    true
}

#[inline(never)]
pub(super) fn emit_revolved(
    entity_id: u32,
    plan: RevolvedPlan,
    base_world: &Matrix4<f64>,
    color: [f32; 4],
    writer: &mut GpuParametricWriter,
) -> bool {
    let Some((regions, pos_m, axis_loc, axis_dir, angle, full_circle, segments)) = plan.gpu_fields() else {
        return false;
    };
    if regions.is_empty()
        || segments < 3
        || segments > GPU_SWEEP_MAX_SEGS
        || !is_f32_finite(angle)
        || (!full_circle && (angle as f32).abs() <= tol::ANGLE_EPS as f32)
        || axis_dir.z.abs() > tol::CURVE_JUNCTION_EPS
    {
        return false;
    }
    let aff = mat4_to_affine3x4(&mat4_mul(base_world, &pos_m));
    // Move axis and profile together in f64. Rounding their absolute coordinates
    // independently can change the radius even when placement cancels the offset.
    let aff = rebase_affine_translation_2d(&aff, axis_loc.x, axis_loc.y);
    if !is_affine_invertible_f32(&aff) {
        return false;
    }
    let ax_loc = [0.0, 0.0, axis_loc.z as f32];
    let ax_dir = [axis_dir.x as f32, axis_dir.y as f32, axis_dir.z as f32];
    if !all_f32_finite(&[&ax_loc, &ax_dir]) {
        return false;
    }
    for mut region in regions {
        if !full_circle && region.holes.iter().any(|h| !h.is_empty()) {
            return false;
        }
        for ring in std::iter::once(&mut region.outer).chain(&mut region.holes) {
            if !rebase_revolved_ring(ring, &axis_loc) {
                return false;
            }
        }
        let Some((total_pts, region_f32)) = validated_sweep_profile(region, !full_circle, Some(ax_dir)) else {
            return false;
        };
        if total_pts * segments > GPU_SWEEP_MAX_WORK {
            return false;
        }
        let z = f64::from(ax_loc[2]);
        let mut max_r = 0.0f64;
        for p in &region_f32.outer {
            max_r = max_r.max((p.x * p.x + p.y * p.y + z * z).sqrt());
        }
        let Some((bmin, bmax)) = transform_aabb_finite(
            &aff, -max_r, -max_r, z - max_r, max_r, max_r, z + max_r,
        ) else {
            return false;
        };
        if far_world_exceeds_f32_tolerance(bmin, bmax) {
            return false;
        }
        writer.push_revolved(
            entity_id, color, &aff, ax_loc, ax_dir, angle as f32, segments as u32, full_circle, &region_f32,
        );
    }
    true
}

#[inline(never)]
pub(super) fn emit_surface_sweep(
    entity_id: u32,
    plan: SurfaceCurveSweepPlan,
    base_world: &Matrix4<f64>,
    color: [f32; 4],
    writer: &mut GpuParametricWriter,
) -> bool {
    let aff = mat4_to_affine3x4(base_world);
    if !is_affine_invertible_f32(&aff) || plan.regions.is_empty() || plan.points.len() < 2 {
        return false;
    }
    let Ok((stations, closed, perp1s, perp2s)) = plan.compute_frames() else {
        return false;
    };
    let min_pts = if closed { 3 } else { 2 };
    if stations < min_pts || stations > GPU_SWEEP_MAX_STATIONS {
        return false;
    }
    let (Some(points), Some(u_axes), Some(v_axes)) = (
        pack_pts_f32(&plan.points[..stations]),
        pack_vecs_f32(&perp1s[..stations]),
        pack_vecs_f32(&perp2s[..stations]),
    ) else {
        return false;
    };
    if !has_distinct_f32_stations(&points, closed) {
        return false;
    }
    let strips = if closed { stations } else { stations - 1 };
    for region in plan.regions {
        if region.holes.iter().any(|h| !h.is_empty()) {
            return false;
        }
        let Some((total_pts, region_f32)) = validated_sweep_profile(region, !closed, None) else {
            return false;
        };
        if total_pts * strips > GPU_SWEEP_MAX_WORK {
            return false;
        }
        let mut max_prof_r = 0.0f64;
        for p in &region_f32.outer {
            max_prof_r = max_prof_r.max((p.x * p.x + p.y * p.y).sqrt());
        }
        if !check_sweep_bounds(&aff, &points, &u_axes, &v_axes, max_prof_r, None) {
            return false;
        }
        writer.push_surface_sweep(
            entity_id, color, &aff, &region_f32, closed, &points, &u_axes, &v_axes,
        );
    }
    true
}

#[cfg(test)]
#[path = "gpu_parametric_sweep_tests.rs"]
mod tests;
