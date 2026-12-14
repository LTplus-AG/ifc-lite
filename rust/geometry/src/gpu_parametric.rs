// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Opt-in GPU parametric descriptor extraction for standalone extrusions and sweeps.
//!
//! Runs strictly ahead of CPU meshing only when requested by the browser batch path.
//! Any unsupported profile, void, mapped item, boolean, texture, or limit overflow
//! rolls back the writer checkpoint and returns `false` with zero records emitted.

#[path = "gpu_parametric_profiles.rs"]
mod profiles;
#[path = "gpu_parametric_sweeps.rs"]
mod sweeps;

use crate::extrusion_generic::{is_approximately_circular_profile, profile_has_extreme_aspect_ratio};
use crate::gpu_parametric_wire::{
    far_world_exceeds_f32_tolerance, is_affine_invertible_f32, is_f32_pos,
    is_placed_box_non_degenerate_in_f32, is_placed_parametric_non_degenerate_in_f32, mat4_mul,
    mat4_to_affine3x4, rebase_affine_translation_2d, transform_aabb_finite, validate_profile_2d,
    GpuParametricWriter, GPU_MAX_POLY_VERTS, IFGP_KIND_ARBITRARY_EXTRUSION,
    IFGP_KIND_PARAMETRIC_EXTRUSION, IFGP_KIND_REVOLVED, IFGP_KIND_SURFACE_SWEEP, IFGP_KIND_SWEPT_DISK,
};
use crate::processors::extrusion::{extrusion_local_transform, plan::ExtrusionPlan};
use crate::processors::extrusion_params::ExtrusionParams;
use crate::processors::{
    ExtrudedAreaSolidProcessor, RevolvedAreaSolidProcessor, SurfaceCurveSweptAreaSolidProcessor,
    SweptDiskSolidProcessor,
};
use crate::representation::{product_budget::admit_product, MAX_WALK_LEVELS};
use crate::{GeometryRouter, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::Matrix4;
use profiles::extract_parametric_spec;
use sweeps::{emit_revolved, emit_surface_sweep, emit_swept_disk};

fn is_supported_gpu_item(ifc_type: &IfcType, writer: &GpuParametricWriter) -> bool {
    match ifc_type {
        IfcType::IfcExtrudedAreaSolid => writer.allows(IFGP_KIND_PARAMETRIC_EXTRUSION)
            || writer.allows(IFGP_KIND_ARBITRARY_EXTRUSION),
        IfcType::IfcSweptDiskSolid => writer.allows(IFGP_KIND_SWEPT_DISK),
        IfcType::IfcRevolvedAreaSolid => writer.allows(IFGP_KIND_REVOLVED),
        IfcType::IfcSurfaceCurveSweptAreaSolid => writer.allows(IFGP_KIND_SURFACE_SWEEP),
        _ => false,
    }
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn emit_extrusion(
    entity_id: u32,
    router: &GeometryRouter,
    item: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    base_world: &Matrix4<f64>,
    color: [f32; 4],
    writer: &mut GpuParametricWriter,
) -> bool {
    let Some(profile_attr) = item.attr(slot::IfcExtrudedAreaSolid::SWEPT_AREA) else {
        return false;
    };
    let Ok(Some(profile)) = decoder.resolve_ref(profile_attr) else {
        return false;
    };
    // Rust CPU process_z_shape emits a distinct 12-vertex outline; keep ZShape on CPU for 100% parity.
    if profile.ifc_type == IfcType::IfcZShapeProfileDef {
        return false;
    }
    if let Some(spec) = extract_parametric_spec(&profile, decoder, quality) {
        if !writer.allows(IFGP_KIND_PARAMETRIC_EXTRUSION) {
            return false;
        }
        let Ok(ExtrusionParams { direction, depth, position }) =
            ExtrusionParams::decode(item, decoder, "ExtrudedAreaSolid")
        else {
            return false;
        };
        if !is_f32_pos(depth) {
            return false;
        }
        let mut m = if let Some(pos) = position { mat4_mul(base_world, &pos) } else { *base_world };
        if let Some(local) = extrusion_local_transform(&direction, depth) {
            m = mat4_mul(&m, &local);
        }
        m = mat4_mul(&m, &spec.pos_2d);
        let aff = mat4_to_affine3x4(&m);
        if !is_affine_invertible_f32(&aff)
            || !is_placed_parametric_non_degenerate_in_f32(&aff, spec.hx, spec.hy, depth, spec.kind, &spec.params)
        {
            return false;
        }
        writer.push_parametric_extrusion(entity_id, color, &aff, spec.kind as u32, depth as f32, &spec.params);
        return true;
    }
    if !writer.allows(IFGP_KIND_ARBITRARY_EXTRUSION) {
        return false;
    }
    let proc = ExtrudedAreaSolidProcessor::new(router.schema().clone());
    let Ok(ExtrusionPlan::Regions { regions, direction, depth, position, .. }) = proc.lower(item, decoder, quality) else {
        return false;
    };
    if regions.is_empty() || !is_f32_pos(depth) {
        return false;
    }
    let mut m = if let Some(pos) = position { mat4_mul(base_world, &pos) } else { *base_world };
    if let Some(local) = extrusion_local_transform(&direction, depth) {
        m = mat4_mul(&m, &local);
    }
    let aff = mat4_to_affine3x4(&m);
    if !is_affine_invertible_f32(&aff) {
        return false;
    }
    for region in &regions {
        let Some((_, ob, sanitized)) = validate_profile_2d(region, GPU_MAX_POLY_VERTS, GPU_MAX_POLY_VERTS, true, true) else {
            return false;
        };
        let (cx, cy) = ((ob[0] + ob[2]) * 0.5, (ob[1] + ob[3]) * 0.5);
        let rebased = rebase_affine_translation_2d(&aff, cx, cy);
        if !rebased.iter().all(|&v| v.is_finite() && (v as f32).is_finite()) {
            return false;
        }
        let (lmn_x, lmx_x, lmn_y, lmx_y) = (ob[0] - cx, ob[2] - cx, ob[1] - cy, ob[3] - cy);
        let Some((bmin, bmax)) = transform_aabb_finite(&rebased, lmn_x, lmn_y, 0.0, lmx_x, lmx_y, depth) else {
            return false;
        };
        if !is_placed_box_non_degenerate_in_f32(&rebased, lmn_x, lmx_x, lmn_y, lmx_y, depth)
            || far_world_exceeds_f32_tolerance(bmin, bmax)
        {
            return false;
        }
        let (mut mx, mut my) = (0.0f64, 0.0f64);
        for pt in &region.outer {
            mx += pt.x;
            my += pt.y;
        }
        let smooth_radial = is_approximately_circular_profile(
            &region.outer,
            mx / region.outer.len() as f64,
            my / region.outer.len() as f64,
        );
        let skip_caps = profile_has_extreme_aspect_ratio(&region.outer);
        let flags = u32::from(smooth_radial) | (u32::from(skip_caps) << 1);
        writer.push_arbitrary_extrusion(entity_id, color, &aff, depth as f32, flags, &sanitized);
    }
    true
}

impl GeometryRouter {
    /// Attempt to extract compact GPU parametric descriptors for a standalone
    /// `IfcProduct`. Returns `true` iff every admitted representation item was
    /// encoded into `writer`; returns `false` with zero records written on any
    /// unsupported item, refusal, or limit overflow.
    ///
    /// # Host preconditions
    /// Callers must exclude elements that require host-level post-processing
    /// before invoking this method:
    /// - elements with void openings requiring boolean subtraction
    ///   (`opening_requires_subtraction`),
    /// - elements eligible for material-layer slicing
    ///   (`is_material_layer_sliceable`) or per-element material colours, and
    /// - opening subtypes, class-toggled classes, and alignment/window/door
    ///   entities that must remain on the CPU mesh pipeline.
    #[inline(never)]
    pub fn try_extract_gpu_parametric_element(
        &self,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
        color_for_item: &dyn Fn(u32) -> [f32; 4],
        is_item_blocked: &dyn Fn(u32) -> bool,
        writer: &mut GpuParametricWriter,
    ) -> bool {
        let admitted = admit_product(element, decoder, MAX_WALK_LEVELS, self);
        if admitted.refusal.is_some()
            || admitted.shape_error.is_some()
            || admitted.fallback.is_some()
            || admitted.terminal.is_some()
            || admitted.representations.is_empty()
        {
            return false;
        }
        let mut total_items = 0usize;
        for (_, items) in &admitted.representations {
            for item in items {
                if !is_supported_gpu_item(&item.ifc_type, writer) || is_item_blocked(item.id) {
                    return false;
                }
                total_items += 1;
            }
        }
        if total_items == 0 {
            return false;
        }
        let Ok(placement) = self.resolve_object_placement(element, decoder) else {
            return false;
        };
        let (rx, ry, rz) = self.rtc_offset();
        let s = self.unit_scale();
        let mut base_world = placement.transform;
        for c in 0..3 {
            for r in 0..3 {
                base_world[(r, c)] *= s;
            }
        }
        base_world[(0, 3)] -= rx;
        base_world[(1, 3)] -= ry;
        base_world[(2, 3)] -= rz;
        let quality = self.tessellation_quality();
        let cp = writer.checkpoint();

        for (_, items) in &admitted.representations {
            for item in items {
                let color = color_for_item(item.id);
                let ok = match item.ifc_type {
                    IfcType::IfcExtrudedAreaSolid => {
                        emit_extrusion(element.id, self, item, decoder, quality, &base_world, color, writer)
                    }
                    IfcType::IfcSweptDiskSolid => {
                        let proc = SweptDiskSolidProcessor::new(self.schema().clone());
                        if let Ok(Some(plan)) = proc.lower(item, decoder, quality) {
                            emit_swept_disk(element.id, plan, &base_world, color, writer)
                        } else {
                            false
                        }
                    }
                    IfcType::IfcRevolvedAreaSolid => {
                        let proc = RevolvedAreaSolidProcessor::new(self.schema().clone());
                        if let Ok(plan) = proc.lower(item, decoder, quality) {
                            emit_revolved(element.id, plan, &base_world, color, writer)
                        } else {
                            false
                        }
                    }
                    IfcType::IfcSurfaceCurveSweptAreaSolid => {
                        let proc = SurfaceCurveSweptAreaSolidProcessor::new(self.schema().clone());
                        if let Ok(Some(plan)) = proc.lower(item, decoder, quality) {
                            emit_surface_sweep(element.id, plan, &base_world, color, writer)
                        } else {
                            false
                        }
                    }
                    _ => false,
                };
                if !ok {
                    writer.rollback(cp);
                    return false;
                }
            }
        }
        writer.checkpoint().1 > cp.1
    }
}

#[cfg(test)]
#[path = "gpu_parametric_tests.rs"]
mod tests;
