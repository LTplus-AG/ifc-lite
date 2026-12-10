// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Swept-disk, revolved, and surface-curve sweep emission into `GpuParametricWriter`.

use crate::gpu_parametric_wire::{
    far_world_exceeds_f32_tolerance, is_affine_invertible_f32, is_f32_finite, is_f32_pos,
    mat4_to_affine3x4, transform_aabb_finite, validate_profile_2d, GpuParametricWriter,
    GPU_DISK_MAX_VERTS, GPU_SWEEP_MAX_PTS, GPU_SWEEP_MAX_SEGS, GPU_SWEEP_MAX_STATIONS,
    GPU_SWEEP_MAX_WORK,
};
use crate::processors::swept::{RevolvedPlan, SurfaceCurveSweepPlan, SweptDiskPlan};
use crate::profile::Profile2D;
use nalgebra::{Matrix4, Point2};

fn round_profile_f32(region: &Profile2D) -> Profile2D {
    Profile2D {
        outer: region.outer.iter().map(|p| Point2::new((p.x as f32) as f64, (p.y as f32) as f64)).collect(),
        holes: region
            .holes
            .iter()
            .map(|h| h.iter().map(|p| Point2::new((p.x as f32) as f64, (p.y as f32) as f64)).collect())
            .collect(),
    }
}

fn pack_vec3_f32(iter: impl Iterator<Item = [f64; 3]>, cap: usize) -> Option<Vec<f32>> {
    let mut v = Vec::with_capacity(cap * 3);
    for [x, y, z] in iter {
        let (fx, fy, fz) = (x as f32, y as f32, z as f32);
        if !fx.is_finite() || !fy.is_finite() || !fz.is_finite() {
            return None;
        }
        v.extend_from_slice(&[fx, fy, fz]);
    }
    Some(v)
}

fn check_sweep_bounds(
    aff: &[f64; 12],
    points: &[f32],
    u_axes: &[f32],
    v_axes: &[f32],
    base_pad: f64,
) -> bool {
    let n = points.len() / 3;
    let (mut mn_x, mut mn_y, mut mn_z) = (f64::INFINITY, f64::INFINITY, f64::INFINITY);
    let (mut mx_x, mut mx_y, mut mx_z) = (f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    let mut max_reach = 1.5f64;
    for j in 0..n {
        let (px, py, pz) = (points[j * 3] as f64, points[j * 3 + 1] as f64, points[j * 3 + 2] as f64);
        mn_x = mn_x.min(px);
        mx_x = mx_x.max(px);
        mn_y = mn_y.min(py);
        mx_y = mx_y.max(py);
        mn_z = mn_z.min(pz);
        mx_z = mx_z.max(pz);
        let u_len = (u_axes[j * 3] as f64)
            .hypot(u_axes[j * 3 + 1] as f64)
            .hypot(u_axes[j * 3 + 2] as f64);
        let v_len = (v_axes[j * 3] as f64)
            .hypot(v_axes[j * 3 + 1] as f64)
            .hypot(v_axes[j * 3 + 2] as f64);
        max_reach = max_reach.max(u_len + v_len);
    }
    let pad = base_pad * max_reach;
    let Some((bmin, bmax)) = transform_aabb_finite(aff, mn_x - pad, mn_y - pad, mn_z - pad, mx_x + pad, mx_y + pad, mx_z + pad) else {
        return false;
    };
    !far_world_exceeds_f32_tolerance(bmin, bmax)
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
    if inner < 0.0
        || (inner > 0.0 && (!is_f32_pos(inner) || ((plan.radius as f32) - (inner as f32)) <= 1e-12))
    {
        return false;
    }
    let runs = plan.extract_gpu_runs();
    if runs.is_empty() {
        return false;
    }
    for (points, u_axes, v_axes, closed) in runs {
        let (Some(ua), Some(va)) = (u_axes, v_axes) else {
            return false;
        };
        let n = points.len() / 3;
        let min_pts = if closed { 3 } else { 2 };
        if n < min_pts
            || n > GPU_SWEEP_MAX_STATIONS
            || ua.len() != points.len()
            || va.len() != points.len()
            || !points.iter().chain(ua.iter()).chain(va.iter()).all(|v| v.is_finite())
        {
            return false;
        }
        let est_verts = n * plan.segments * if inner > 0.0 { 24 } else { 12 };
        if est_verts > GPU_DISK_MAX_VERTS || !check_sweep_bounds(&aff, &points, &ua, &va, plan.radius) {
            return false;
        }
        writer.push_swept_disk(
            entity_id, color, &aff, plan.radius as f32, inner as f32, plan.segments as u32, closed,
            &points, Some(&ua), Some(&va),
        );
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
        || (!full_circle && (angle as f32).abs() <= 1e-6)
        || axis_dir.z.abs() > 1e-6
    {
        return false;
    }
    let aff = mat4_to_affine3x4(&(base_world * pos_m));
    if !is_affine_invertible_f32(&aff) {
        return false;
    }
    let ax_loc = [axis_loc.x as f32, axis_loc.y as f32, axis_loc.z as f32];
    let ax_dir = [axis_dir.x as f32, axis_dir.y as f32, axis_dir.z as f32];
    if !ax_loc.iter().all(|v| v.is_finite()) || !ax_dir.iter().all(|v| v.is_finite()) {
        return false;
    }
    for region in &regions {
        let region_f32 = round_profile_f32(region);
        if !full_circle && region_f32.holes.iter().any(|h| !h.is_empty()) {
            return false;
        }
        let Some((total_pts, _)) = validate_profile_2d(
            &region_f32,
            GPU_SWEEP_MAX_PTS,
            GPU_SWEEP_MAX_PTS,
            false,
            !full_circle,
        ) else {
            return false;
        };
        if total_pts * segments > GPU_SWEEP_MAX_WORK {
            return false;
        }
        let max_r = region_f32
            .outer
            .iter()
            .map(|p| (p.x - axis_loc.x).hypot(p.y - axis_loc.y).hypot(-axis_loc.z))
            .fold(0.0f64, f64::max);
        let Some((bmin, bmax)) = transform_aabb_finite(
            &aff,
            axis_loc.x - max_r, axis_loc.y - max_r, axis_loc.z - max_r,
            axis_loc.x + max_r, axis_loc.y + max_r, axis_loc.z + max_r,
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
    let Some(points) = pack_vec3_f32(plan.points[..stations].iter().map(|p| [p.x, p.y, p.z]), stations) else {
        return false;
    };
    let Some(u_axes) = pack_vec3_f32(perp1s[..stations].iter().map(|u| [u.x, u.y, u.z]), stations) else {
        return false;
    };
    let Some(v_axes) = pack_vec3_f32(perp2s[..stations].iter().map(|v| [v.x, v.y, v.z]), stations) else {
        return false;
    };
    let strips = if closed { stations } else { stations - 1 };
    for region in &plan.regions {
        let region_f32 = round_profile_f32(region);
        if region_f32.holes.iter().any(|h| !h.is_empty()) {
            return false;
        }
        let Some((total_pts, _)) = validate_profile_2d(
            &region_f32,
            GPU_SWEEP_MAX_PTS,
            GPU_SWEEP_MAX_PTS,
            false,
            !closed,
        ) else {
            return false;
        };
        if total_pts * strips > GPU_SWEEP_MAX_WORK {
            return false;
        }
        let max_prof_r = region_f32
            .outer
            .iter()
            .map(|p| p.x.hypot(p.y))
            .fold(0.0f64, f64::max);
        if !check_sweep_bounds(&aff, &points, &u_axes, &v_axes, max_prof_r) {
            return false;
        }
        writer.push_surface_sweep(
            entity_id, color, &aff, &region_f32, closed, &points, &u_axes, &v_axes,
        );
    }
    true
}
