// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Opt-in GPU parametric descriptor extraction for standalone extrusions and sweeps.
//!
//! Runs strictly ahead of CPU meshing only when requested by the browser batch path.
//! Any unsupported profile, void, mapped item, boolean, texture, or limit overflow
//! rolls back the writer checkpoint and returns `false` with zero records emitted.

#[path = "gpu_parametric_closure.rs"]
mod closure;
#[path = "gpu_parametric_extrusion.rs"]
mod extrusion;
#[path = "gpu_parametric_profiles.rs"]
mod profiles;
#[path = "gpu_parametric_sanitization.rs"]
mod sanitization;
#[path = "gpu_parametric_sweeps.rs"]
mod sweeps;

use crate::extrusion_generic::is_approximately_circular_profile;
use crate::gpu_parametric_wire::{
    far_world_exceeds_f32_tolerance, is_f32_pos,
    is_placed_box_non_degenerate_in_f32, is_placed_parametric_non_degenerate_in_f32, mat4_mul,
    mat4_to_affine3x4, rebase_affine_translation_2d, transform_aabb_finite, validate_profile_2d,
    GpuParametricKind, GpuParametricWriter, GPU_MAX_POLY_VERTS, IFGP_KIND_ARBITRARY_EXTRUSION,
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
use closure::{cpu_extrusion_closes, cpu_may_drop_faces, parametric_record_matches_closure, slenderness};
use extrusion::{
    axis_aligned_rect_matches_cpu, extrusion_rounding_bound, parametric_widths, profile_widths,
    same_sampled_contours, sampled_contour_matches_cpu, within_volume_budget,
};
use sanitization::{sanitized_area_change, SANITIZED_AREA_LIMIT};
use nalgebra::{Matrix4, Point2, Translation3, Vector3};
use profiles::extract_parametric_spec;
use sweeps::{emit_revolved, emit_surface_sweep, emit_swept_disk};

/// An item's RGBA colour and its optional (metallic, roughness) finish; a NaN
/// lane is not authored.
type ItemAppearance = ([f32; 4], Option<[f32; 2]>);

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
        // Classes follow the profile type; the arbitrary fall-through below also needs its own class.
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
        let local = extrusion_local_transform(&direction, depth).unwrap_or_else(Matrix4::identity);
        let profile_frame = mat4_mul(&local, &spec.pos_2d);
        let item_frame = apply_extrusion_position(position.as_ref(), &profile_frame);
        let placed = mat4_mul(base_world, &item_frame);
        let aff = mat4_to_affine3x4(&placed);
        use slot::IfcRectangleProfileDef as Rect;
        let rectangle = (spec.kind == GpuParametricKind::Rectangle)
            .then(|| profile.real_at(Rect::X_DIM).zip(profile.real_at(Rect::Y_DIM)))
            .flatten();
        let Some(error) = extrusion_rounding_bound(
            &profile_frame,
            &item_frame,
            &placed,
            Vector3::new(spec.hx, spec.hy, depth),
            router.unit_scale(),
        ) else {
            return false;
        };
        let widths = parametric_widths(&spec, depth);
        let within_bound = within_volume_budget(error * 2.0, widths);
        let exact_rect = || rectangle == Some((spec.hx * 2.0, spec.hy * 2.0))
            && local == Matrix4::identity() && spec.pos_2d == Matrix4::identity()
            && axis_aligned_rect_matches_cpu(&item_frame, &placed, spec.hx, spec.hy, depth, router.unit_scale());
        if (within_bound || exact_rect())
            && is_placed_parametric_non_degenerate_in_f32(&aff, spec.hx, spec.hy, depth, spec.kind, &spec.params)
            && parametric_record_matches_closure(&spec, widths, local[(2, 2)], item, decoder, quality, router)
        {
            writer.push_parametric_extrusion(entity_id, color, &aff, spec.kind as u32, depth as f32, &spec.params);
            return true;
        }
        // A compact analytic record can be too imprecise while its sampled CPU
        // contour still survives rebasing and rounding in the arbitrary tier.
    }
    if !writer.allows(IFGP_KIND_ARBITRARY_EXTRUSION) {
        return false;
    }
    let proc = ExtrudedAreaSolidProcessor::new(router.schema().clone());
    let Ok(plan) = proc.lower(item, decoder, quality) else {
        return false;
    };
    let ExtrusionPlan::Regions { regions, direction, depth, position, recentered, .. } = &plan else {
        return false;
    };
    let (direction, depth) = (*direction, *depth);
    // Several regions are several records, which the product refuses.
    if regions.len() != 1 || !is_f32_pos(depth) {
        return false;
    }
    let local = extrusion_local_transform(&direction, depth).unwrap_or_else(Matrix4::identity);
    let item = apply_extrusion_position(position.as_ref(), &local);
    let placed = mat4_mul(base_world, &item);
    let aff = mat4_to_affine3x4(&placed);
    for region in regions {
        let Some((_, ob, sanitized)) = validate_profile_2d(region, GPU_MAX_POLY_VERTS, GPU_MAX_POLY_VERTS, true, true) else {
            return false;
        };
        if sanitized_area_change(region, &sanitized) > SANITIZED_AREA_LIMIT {
            return false;
        }
        let (cx, cy) = ((ob[0] + ob[2]) * 0.5, (ob[1] + ob[3]) * 0.5);
        let Some(([width, height], clearance)) = profile_widths(&sanitized, cx, cy) else {
            return false;
        };
        let center = Translation3::new(cx, cy, 0.0).to_homogeneous();
        let Some(error) = extrusion_rounding_bound(
            &mat4_mul(&local, &center),
            &mat4_mul(&item, &center),
            &mat4_mul(&placed, &center),
            Vector3::new(ob[2] - cx, ob[3] - cy, depth),
            router.unit_scale(),
        ) else {
            return false;
        };
        // Disjoint edges can meet after independent endpoint rounding even
        // when every triangle retains positive area after placement.
        if clearance <= 2.0 * error.x.hypot(error.y) {
            return false;
        }
        let rebased = rebase_affine_translation_2d(&aff, cx, cy);
        let widths = Vector3::new(width, height, depth);
        // The sampled check matches one CPU vertex to one GPU vertex at
        // both ends of the extrusion, so it needs contours shared by both.
        let (cpu_local, cpu_position) = if *recentered { (&item, None) } else { (&local, position.as_ref()) };
        if !within_volume_budget(error * 2.0, widths)
            && (!same_sampled_contours(region, &sanitized)
                || !sampled_contour_matches_cpu(
                    &sanitized, cpu_local, cpu_position, base_world, &rebased,
                    [cx, cy, depth], router, widths,
                ))
        {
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
        let smooth_radial = is_smooth_radial(&region.outer);
        let thinnest = clearance.min(width).min(height);
        // Last, as it meshes the extrusion on the CPU.
        if (!same_sampled_contours(region, &sanitized)
            || cpu_may_drop_faces(thinnest, slenderness(&sanitized), depth, local[(2, 2)], router.unit_scale()))
            && !cpu_extrusion_closes(&plan, router)
        {
            return false;
        }
        writer.push_arbitrary_extrusion(entity_id, color, &aff, depth as f32, u32::from(smooth_radial), &sanitized);
    }
    true
}

/// The arbitrary record's smooth-radial flag: whether the outer ring
/// approximates a circle about its vertex mean.
fn is_smooth_radial(outer: &[Point2<f64>]) -> bool {
    let (mx, my) = outer.iter().fold((0.0f64, 0.0f64), |(x, y), pt| (x + pt.x, y + pt.y));
    is_approximately_circular_profile(outer, mx / outer.len() as f64, my / outer.len() as f64)
}

fn apply_extrusion_position(position: Option<&Matrix4<f64>>, local: &Matrix4<f64>) -> Matrix4<f64> {
    match position {
        Some(position) => mat4_mul(position, local),
        None => *local,
    }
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
    ///   (`is_material_layer_sliceable`) or needing per-submesh material
    ///   selection, and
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
        self.try_extract_gpu_parametric_element_styled(
            element, decoder, &|id| (color_for_item(id), None), is_item_blocked, writer,
        )
    }

    /// Like `try_extract_gpu_parametric_element`, with optional authored metallic
    /// and roughness lanes for each item. A missing lane is encoded as NaN.
    #[inline(never)]
    pub fn try_extract_gpu_parametric_element_styled(
        &self,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
        appearance_for_item: &dyn Fn(u32) -> ItemAppearance,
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
        // Touching solids of one product weld into shared edges whose count
        // depends on each path's own cap triangulation. One record per product
        // keeps the CPU and GPU closure identical, so a product with several
        // solid records or profile regions stays on the CPU.
        if total_items != 1 {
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
                let (color, finish) = appearance_for_item(item.id);
                writer.set_finish(finish);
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
                writer.set_finish(None);
                if !ok {
                    writer.rollback(cp);
                    return false;
                }
            }
        }
        // An item may still emit several records.
        if writer.checkpoint().1 != cp.1 + 1 {
            writer.rollback(cp);
            return false;
        }
        true
    }
}

#[cfg(test)]
#[path = "gpu_parametric_tests.rs"]
mod tests;
