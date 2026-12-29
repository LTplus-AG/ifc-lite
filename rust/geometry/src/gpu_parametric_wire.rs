// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Compact binary `IFGP` v1 wire encoder for GPU compute tessellation descriptors.
//!
//! Zero-serde, 4-byte-aligned little-endian encoding consumed by `@ifc-lite/renderer/gpu-tessellation`.
//! Off by default on every native and browser path unless explicitly opted in.
//!
//! Alignment note: each record's 12×f64 transform begins at item-relative byte offset 24
//! (stream byte offset 36 for item 0), which is 4-byte aligned rather than 8-byte aligned.
//! Decoders MUST read transforms with `DataView.getFloat64(..., true)` rather than a typed `Float64Array` view.

#[path = "gpu_parametric_validate.rs"]
mod validate;

pub(crate) use validate::{
    eval_placed_f32, far_world_exceeds_f32_tolerance, is_affine_invertible_f32, is_f32_finite, is_f32_pos,
    is_placed_box_non_degenerate_in_f32, is_placed_parametric_non_degenerate_in_f32,
    mat4_to_affine3x4, rebase_affine_translation_2d, stable_wire_ring, transform_aabb_finite, validate_profile_2d,
    GPU_DISK_MAX_VERTS, GPU_F32_POS_EPS, GPU_MAX_POLY_VERTS, GPU_SWEEP_MAX_PTS, GPU_SWEEP_MAX_SEGS,
    GPU_SWEEP_MAX_STATIONS, GPU_SWEEP_MAX_WORK,
};

#[inline(never)]
pub(crate) fn mat4_mul(a: &nalgebra::Matrix4<f64>, b: &nalgebra::Matrix4<f64>) -> nalgebra::Matrix4<f64> {
    a * b
}

#[inline(never)]
pub(crate) fn all_f32_pos(vals: &[f64]) -> bool {
    vals.iter().all(|&v| is_f32_pos(v))
}

#[inline(never)]
pub(crate) fn all_f32_non_neg(vals: &[f64]) -> bool {
    vals.iter().all(|&v| is_f32_finite(v) && (v as f32) >= 0.0)
}

#[inline(never)]
pub(crate) fn all_diff_pos_f32(diffs: &[f64]) -> bool {
    diffs.iter().all(|&v| (v as f32) > GPU_F32_POS_EPS)
}

use crate::profile::Profile2D;

/// Magic `"IFGP"` (`0x50474649` little-endian).
pub(crate) const IFGP_MAGIC: u32 = 0x5047_4649;
/// Current binary wire version.
pub(crate) const IFGP_VERSION: u32 = 1;

/// Wire record discriminants (must stay 1:1 with the downstream TypeScript decoder).
pub(crate) const IFGP_KIND_PARAMETRIC_EXTRUSION: u32 = 0;
pub(crate) const IFGP_KIND_ARBITRARY_EXTRUSION: u32 = 1;
pub(crate) const IFGP_KIND_SWEPT_DISK: u32 = 2;
pub(crate) const IFGP_KIND_REVOLVED: u32 = 3;
pub(crate) const IFGP_KIND_SURFACE_SWEEP: u32 = 4;
// An extended record carries two f32 finish lanes before its geometry payload.
// Older readers see an unknown kind and recover the product through CPU remesh.
const IFGP_HAS_FINISH: u32 = 1 << 31;

/// Parametric profile kinds matching `ParametricProfileKind` in TS (ZShape=12 excluded).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub(crate) enum GpuParametricKind {
    Rectangle = 0,
    RectangleHollow = 1,
    RoundedRectangle = 2,
    Circle = 3,
    CircleHollow = 4,
    IShape = 6,
    AsymmetricIShape = 7,
    LShape = 8,
    UShape = 9,
    TShape = 10,
    CShape = 11,
}

/// Accumulates compact `IFGP` v1 binary records for one batch.
pub struct GpuParametricWriter {
    buf: Vec<u8>,
    item_count: u32,
    finish: Option<[f32; 2]>,
    class_mask: u32,
}

impl Default for GpuParametricWriter {
    fn default() -> Self {
        Self::with_class_mask(Self::ALL_CLASSES)
    }
}

impl GpuParametricWriter {
    pub const ALL_CLASSES: u32 = (1 << (IFGP_KIND_SURFACE_SWEEP + 1)) - 1;

    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_class_mask(class_mask: u32) -> Self {
        Self { buf: Vec::new(), item_count: 0, finish: None, class_mask }
    }

    pub(crate) fn allows(&self, kind: u32) -> bool {
        self.class_mask & (1 << kind) != 0
    }

    #[inline]
    pub fn item_count(&self) -> usize {
        self.item_count as usize
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.item_count == 0
    }

    pub(crate) fn checkpoint(&self) -> (usize, u32) {
        (self.buf.len(), self.item_count)
    }

    pub(crate) fn rollback(&mut self, cp: (usize, u32)) {
        self.buf.truncate(cp.0);
        self.item_count = cp.1;
    }

    pub(crate) fn set_finish(&mut self, finish: Option<[f32; 2]>) {
        self.finish = finish;
    }

    /// Finalize header and return the binary `IFGP` blob (empty `Vec` when 0 items).
    pub fn into_bytes(mut self) -> Vec<u8> {
        if self.item_count == 0 {
            return Vec::new();
        }
        self.buf[8..12].copy_from_slice(&self.item_count.to_le_bytes());
        self.buf
    }

    #[inline(never)]
    fn write_u32s(&mut self, s: &[u32]) {
        for &v in s {
            self.buf.extend_from_slice(&v.to_le_bytes());
        }
    }

    #[inline(never)]
    fn write_f32s(&mut self, s: &[f32]) {
        for &v in s {
            self.buf.extend_from_slice(&v.to_le_bytes());
        }
    }

    #[inline(never)]
    fn write_f64s(&mut self, s: &[f64]) {
        for &v in s {
            self.buf.extend_from_slice(&v.to_le_bytes());
        }
    }

    #[inline(never)]
    fn profile_total_pts(profile: &Profile2D) -> usize {
        let mut total = profile.outer.len();
        for h in &profile.holes {
            total += h.len();
        }
        total
    }

    #[inline(never)]
    fn write_ring_pts(&mut self, pts: &[nalgebra::Point2<f64>], as_f64: bool) {
        for p in pts {
            if as_f64 {
                self.write_f64s(&[p.x, p.y]);
            } else {
                self.write_f32s(&[p.x as f32, p.y as f32]);
            }
        }
    }

    #[inline(never)]
    fn write_profile_body(&mut self, profile: &Profile2D, as_f64: bool) {
        for h in &profile.holes {
            self.write_u32s(&[h.len() as u32]);
        }
        self.write_ring_pts(&profile.outer, as_f64);
        for h in &profile.holes {
            self.write_ring_pts(h, as_f64);
        }
    }

    #[inline(never)]
    fn write_profile_header_and_pts(&mut self, profile: &Profile2D, as_f64: bool) {
        self.write_u32s(&[profile.outer.len() as u32, profile.holes.len() as u32]);
        self.write_profile_body(profile, as_f64);
    }

    #[inline(never)]
    fn write_item_header(
        &mut self,
        kind: u32,
        entity_id: u32,
        color: [f32; 4],
        transform: &[f64; 12],
        payload_bytes: u32,
    ) {
        if self.buf.is_empty() {
            self.write_u32s(&[IFGP_MAGIC, IFGP_VERSION, 0]);
        }
        let finish = self.finish;
        let (kind, payload_bytes) = match finish {
            Some(_) => (kind | IFGP_HAS_FINISH, payload_bytes + 8),
            None => (kind, payload_bytes),
        };
        self.write_u32s(&[kind, entity_id]);
        self.write_f32s(&color);
        self.write_f64s(transform);
        self.write_u32s(&[payload_bytes]);
        if let Some(finish) = finish {
            self.write_f32s(&finish);
        }
        self.item_count += 1;
    }

    #[inline(never)]
    pub(crate) fn push_parametric_extrusion(
        &mut self,
        entity_id: u32,
        color: [f32; 4],
        transform: &[f64; 12],
        profile_kind: u32,
        depth: f32,
        params: &[f32; 8],
    ) {
        self.write_item_header(IFGP_KIND_PARAMETRIC_EXTRUSION, entity_id, color, transform, 40);
        self.write_u32s(&[profile_kind]);
        self.write_f32s(&[depth]);
        self.write_f32s(params);
    }

    #[inline(never)]
    pub(crate) fn push_arbitrary_extrusion(
        &mut self,
        entity_id: u32,
        color: [f32; 4],
        transform: &[f64; 12],
        depth: f32,
        flags: u32,
        profile: &Profile2D,
    ) {
        let total_pts = Self::profile_total_pts(profile);
        let payload_bytes = (16 + profile.holes.len() * 4 + total_pts * 16) as u32;
        self.write_item_header(IFGP_KIND_ARBITRARY_EXTRUSION, entity_id, color, transform, payload_bytes);
        self.write_f32s(&[depth]);
        self.write_u32s(&[flags]);
        self.write_profile_header_and_pts(profile, true);
    }

    #[inline(never)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn push_swept_disk(
        &mut self,
        entity_id: u32,
        color: [f32; 4],
        transform: &[f64; 12],
        radius: f32,
        inner_radius: f32,
        segments: u32,
        closed: bool,
        points: &[f32],
        u_axes: Option<&[f32]>,
        v_axes: Option<&[f32]>,
    ) {
        let has_axes = u_axes.is_some() && v_axes.is_some();
        let flags = u32::from(closed) | (u32::from(has_axes) << 1);
        let payload_bytes = (20 + points.len() * 4 + if has_axes { points.len() * 8 } else { 0 }) as u32;
        self.write_item_header(IFGP_KIND_SWEPT_DISK, entity_id, color, transform, payload_bytes);
        self.write_f32s(&[radius, inner_radius]);
        self.write_u32s(&[segments, flags, (points.len() / 3) as u32]);
        self.write_f32s(points);
        if let (Some(ua), Some(va)) = (u_axes, v_axes) {
            self.write_f32s(ua);
            self.write_f32s(va);
        }
    }

    #[inline(never)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn push_revolved(
        &mut self,
        entity_id: u32,
        color: [f32; 4],
        transform: &[f64; 12],
        axis_location: [f32; 3],
        axis_direction: [f32; 3],
        angle: f32,
        segments: u32,
        full_circle: bool,
        profile: &Profile2D,
    ) {
        let total_pts = Self::profile_total_pts(profile);
        let payload_bytes = (44 + profile.holes.len() * 4 + total_pts * 8) as u32;
        self.write_item_header(IFGP_KIND_REVOLVED, entity_id, color, transform, payload_bytes);
        self.write_f32s(&axis_location);
        self.write_f32s(&axis_direction);
        self.write_f32s(&[angle]);
        self.write_u32s(&[segments, u32::from(full_circle)]);
        self.write_profile_header_and_pts(profile, false);
    }

    #[inline(never)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn push_surface_sweep(
        &mut self,
        entity_id: u32,
        color: [f32; 4],
        transform: &[f64; 12],
        profile: &Profile2D,
        closed: bool,
        points: &[f32],
        u_axes: &[f32],
        v_axes: &[f32],
    ) {
        let total_pts = Self::profile_total_pts(profile);
        // bit 0 = closed directrix; bit 1 = precomputed (u_axes, v_axes) follow points.
        let flags = u32::from(closed) | 2u32;
        let payload_bytes =
            (16 + profile.holes.len() * 4 + total_pts * 8 + (points.len() + u_axes.len() + v_axes.len()) * 4) as u32;
        self.write_item_header(IFGP_KIND_SURFACE_SWEEP, entity_id, color, transform, payload_bytes);
        self.write_u32s(&[flags, profile.outer.len() as u32, profile.holes.len() as u32, (points.len() / 3) as u32]);
        self.write_profile_body(profile, false);
        self.write_f32s(points);
        self.write_f32s(u_axes);
        self.write_f32s(v_axes);
    }
}
