// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Parametric 2D profile extraction for GPU compute tessellation (zero 2D sampling).

use crate::gpu_parametric_wire::{
    all_diff_pos_f32, all_f32_non_neg, all_f32_pos, GpuParametricKind, GPU_F32_POS_EPS,
};
use crate::math::tol;
use crate::placement::Axis2Placement;
use crate::TessellationQuality;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::Matrix4;

pub(super) struct ParametricProfileSpec {
    pub(super) kind: GpuParametricKind,
    pub(super) params: [f32; 8],
    pub(super) pos_2d: Matrix4<f64>,
    pub(super) hx: f64,
    pub(super) hy: f64,
}

#[inline]
fn f32_val(v: f64) -> f64 {
    (v as f32) as f64
}

#[inline(never)]
fn clamp_non_neg(v: f64, max: f64) -> f64 {
    if v.is_finite() && max.is_finite() && max > 0.0 {
        v.clamp(0.0, max)
    } else {
        0.0
    }
}

#[inline(never)]
fn read_profile_pos_2d(profile: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<Matrix4<f64>> {
    let mut pos_2d = Matrix4::identity();
    if let Some(pos_attr) = profile.attr(slot::IfcParameterizedProfileDef::POSITION) {
        if !pos_attr.is_null() {
            let pos_entity = decoder.resolve_ref(pos_attr).ok()??;
            if pos_entity.ifc_type != IfcType::IfcAxis2Placement2D {
                return None;
            }
            let frame = Axis2Placement::read_2d(&pos_entity, decoder).ok()?;
            let m = frame.matrix();
            pos_2d[(0, 0)] = m[(0, 0)];
            pos_2d[(0, 1)] = m[(0, 1)];
            pos_2d[(0, 3)] = m[(0, 3)];
            pos_2d[(1, 0)] = m[(1, 0)];
            pos_2d[(1, 1)] = m[(1, 1)];
            pos_2d[(1, 3)] = m[(1, 3)];
        }
    }
    Some(pos_2d)
}

#[inline(never)]
fn extract_basic_profile(
    profile: &DecodedEntity,
    seg_circle: f64,
    seg_arc: f64,
    p: &mut [f64; 8],
) -> Option<GpuParametricKind> {
    let kind = match profile.ifc_type {
        IfcType::IfcRectangleProfileDef => {
            use slot::IfcRectangleProfileDef as Shape;
            let (x, y) = (
                f32_val(profile.real_at(Shape::X_DIM)?),
                f32_val(profile.real_at(Shape::Y_DIM)?),
            );
            if !all_f32_pos(&[x, y]) {
                return None;
            }
            p[..2].copy_from_slice(&[x, y]);
            GpuParametricKind::Rectangle
        }
        IfcType::IfcRectangleHollowProfileDef => {
            use slot::IfcRectangleHollowProfileDef as Shape;
            let (rx, ry, rwt) = (
                profile.real_at(Shape::X_DIM)?,
                profile.real_at(Shape::Y_DIM)?,
                profile.real_at(Shape::WALL_THICKNESS)?,
            );
            let (hx_r, hy_r) = (rx * 0.5, ry * 0.5);
            let (ihx_r, ihy_r) = ((hx_r - rwt).max(0.0), (hy_r - rwt).max(0.0));
            let rri = clamp_non_neg(
                profile.real_at(Shape::INNER_FILLET_RADIUS).unwrap_or(0.0),
                ihx_r.min(ihy_r),
            );
            let rro = clamp_non_neg(
                profile.real_at(Shape::OUTER_FILLET_RADIUS).unwrap_or(0.0),
                hx_r.min(hy_r),
            );
            let (x, y, wt, ri, ro) = (f32_val(rx), f32_val(ry), f32_val(rwt), f32_val(rri), f32_val(rro));
            if !all_f32_pos(&[x, y, wt])
                || !all_f32_non_neg(&[ri, ro])
                || ((x as f32) * 0.5 - (wt as f32)) <= GPU_F32_POS_EPS
                || ((y as f32) * 0.5 - (wt as f32)) <= GPU_F32_POS_EPS
                || ro * 2.0 > x.min(y)
                || ri * 2.0 > (x - 2.0 * wt).min(y - 2.0 * wt)
            {
                return None;
            }
            p[..6].copy_from_slice(&[x, y, wt, ri, ro, seg_arc]);
            GpuParametricKind::RectangleHollow
        }
        IfcType::IfcRoundedRectangleProfileDef => {
            use slot::IfcRoundedRectangleProfileDef as Shape;
            let (rx, ry) = (profile.real_at(Shape::X_DIM)?, profile.real_at(Shape::Y_DIM)?);
            let rr = clamp_non_neg(profile.real_at(Shape::ROUNDING_RADIUS)?, (rx * 0.5).min(ry * 0.5));
            let rr = if rr < tol::LENGTH_ZERO_EPS { 0.0 } else { rr };
            let (x, y, r) = (f32_val(rx), f32_val(ry), f32_val(rr));
            if !all_f32_pos(&[x, y]) || !all_f32_non_neg(&[r]) || r * 2.0 > x.min(y) {
                return None;
            }
            p[..4].copy_from_slice(&[x, y, r, seg_arc]);
            GpuParametricKind::RoundedRectangle
        }
        IfcType::IfcCircleProfileDef => {
            use slot::IfcCircleProfileDef as Shape;
            let r = f32_val(profile.real_at(Shape::RADIUS)?);
            if !all_f32_pos(&[r]) {
                return None;
            }
            p[..2].copy_from_slice(&[r, seg_circle]);
            GpuParametricKind::Circle
        }
        IfcType::IfcCircleHollowProfileDef => {
            use slot::IfcCircleHollowProfileDef as Shape;
            let (r, wt) = (
                f32_val(profile.real_at(Shape::RADIUS)?),
                f32_val(profile.real_at(Shape::WALL_THICKNESS)?),
            );
            let r_in = (r as f32) - (wt as f32);
            if !all_f32_pos(&[r, wt]) || wt >= r || r_in <= GPU_F32_POS_EPS || r_in >= (r as f32) {
                return None;
            }
            p[..3].copy_from_slice(&[r, wt, seg_circle]);
            GpuParametricKind::CircleHollow
        }
        _ => return None,
    };
    Some(kind)
}

#[inline]
fn extract_i_profile(
    profile: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    seg_arc: f64,
    p: &mut [f64; 8],
) -> Option<GpuParametricKind> {
    let kind = match profile.ifc_type {
        IfcType::IfcIShapeProfileDef => {
            use slot::IfcIShapeProfileDef as Shape;
            let (rw, rd, rtw, rtf) = (
                profile.real_at(Shape::OVERALL_WIDTH)?,
                profile.real_at(Shape::OVERALL_DEPTH)?,
                profile.real_at(Shape::WEB_THICKNESS)?,
                profile.real_at(Shape::FLANGE_THICKNESS)?,
            );
            let rrf = quality.profile_fillet_radius(clamp_non_neg(
                profile.real_at(Shape::FILLET_RADIUS).unwrap_or(0.0),
                ((rd - 2.0 * rtf) * 0.5).min((rw - rtw) * 0.5),
            ));
            let (w, d, tw, tf, rf) = (f32_val(rw), f32_val(rd), f32_val(rtw), f32_val(rtf), f32_val(rrf));
            if !all_f32_pos(&[w, d, tw, tf])
                || !all_f32_non_neg(&[rf])
                || !all_diff_pos_f32(&[d - 2.0 * tf, (w - tw) * 0.5])
                || 2.0 * rf > d - 2.0 * tf
                || rf > (w - tw) * 0.5
            {
                return None;
            }
            p[..6].copy_from_slice(&[w, d, tw, tf, rf, seg_arc]);
            GpuParametricKind::IShape
        }
        IfcType::IfcAsymmetricIShapeProfileDef => {
            let section = crate::profiles::asymmetric_i::AsymmetricI::read(profile, decoder).ok()?;
            // The six-dimension GPU descriptor has no lanes for radii or slopes.
            let extra = [
                section.bottom_radius, section.bottom_edge, section.bottom_slope?,
                section.top_radius, section.top_edge, section.top_slope?,
            ];
            if extra.iter().any(|v| *v != 0.0) {
                return None;
            }
            let bw = f32_val(section.bottom_width);
            let d = f32_val(section.overall_depth);
            let tw = f32_val(section.web_thickness);
            let bft = f32_val(section.bottom_flange_thickness);
            let top_w = f32_val(section.top_width);
            let tft = f32_val(section.top_flange_thickness);
            if !all_f32_pos(&[bw, d, tw, bft, top_w, tft])
                || !all_diff_pos_f32(&[bw - tw, top_w - tw, d - (bft + tft)])
            {
                return None;
            }
            p[..6].copy_from_slice(&[bw, d, tw, bft, top_w, tft]);
            GpuParametricKind::AsymmetricIShape
        }
        _ => return None,
    };
    Some(kind)
}

#[inline(never)]
fn extract_other_steel_profile(
    profile: &DecodedEntity,
    quality: TessellationQuality,
    seg_arc: f64,
    p: &mut [f64; 8],
) -> Option<GpuParametricKind> {
    let kind = match profile.ifc_type {
        IfcType::IfcLShapeProfileDef => {
            use slot::IfcLShapeProfileDef as Shape;
            let (rd, rw, rt) = (
                profile.real_at(Shape::DEPTH)?,
                profile.real_at(Shape::WIDTH)?,
                profile.real_at(Shape::THICKNESS)?,
            );
            let rrf = quality.profile_fillet_radius(clamp_non_neg(
                profile.real_at(Shape::FILLET_RADIUS).unwrap_or(0.0),
                (rw - rt).min(rd - rt),
            ));
            let rre = quality.profile_fillet_radius(clamp_non_neg(
                profile.real_at(Shape::EDGE_RADIUS).unwrap_or(0.0),
                rt * 0.999,
            ));
            let (d, w, t, rf, re) = (f32_val(rd), f32_val(rw), f32_val(rt), f32_val(rrf), f32_val(rre));
            if !all_f32_pos(&[d, w, t])
                || !all_f32_non_neg(&[rf, re])
                || !all_diff_pos_f32(&[d - t, w - t])
                || re > t
                || rf + re > (d - t).min(w - t)
            {
                return None;
            }
            p[..6].copy_from_slice(&[d, w, t, rf, re, seg_arc]);
            GpuParametricKind::LShape
        }
        IfcType::IfcUShapeProfileDef => {
            use slot::IfcUShapeProfileDef as Shape;
            let (rd, rfw, rwt, rft) = (
                profile.real_at(Shape::DEPTH)?,
                profile.real_at(Shape::FLANGE_WIDTH)?,
                profile.real_at(Shape::WEB_THICKNESS)?,
                profile.real_at(Shape::FLANGE_THICKNESS)?,
            );
            let rrf = quality.profile_fillet_radius(clamp_non_neg(
                profile.real_at(Shape::FILLET_RADIUS).unwrap_or(0.0),
                (rfw - rwt).min(rd * 0.5 - rft),
            ));
            let rre = quality.profile_fillet_radius(clamp_non_neg(
                profile.real_at(Shape::EDGE_RADIUS).unwrap_or(0.0),
                rft * 0.999,
            ));
            let (d, fw, wt, ft, rf, re) = (
                f32_val(rd),
                f32_val(rfw),
                f32_val(rwt),
                f32_val(rft),
                f32_val(rrf),
                f32_val(rre),
            );
            if !all_f32_pos(&[d, fw, wt, ft])
                || !all_f32_non_neg(&[rf, re])
                || !all_diff_pos_f32(&[fw - wt, d - 2.0 * ft])
                || 2.0 * rf > d - 2.0 * ft
                || rf + re > fw - wt
                || re > ft
            {
                return None;
            }
            p[..7].copy_from_slice(&[d, fw, wt, ft, rf, re, seg_arc]);
            GpuParametricKind::UShape
        }
        IfcType::IfcTShapeProfileDef => {
            use slot::IfcTShapeProfileDef as Shape;
            let (rd, rfw, rwt, rft) = (
                profile.real_at(Shape::DEPTH)?,
                profile.real_at(Shape::FLANGE_WIDTH)?,
                profile.real_at(Shape::WEB_THICKNESS)?,
                profile.real_at(Shape::FLANGE_THICKNESS)?,
            );
            let rrf = quality.profile_fillet_radius(clamp_non_neg(
                profile.real_at(Shape::FILLET_RADIUS).unwrap_or(0.0),
                (rfw * 0.5 - rwt * 0.5).min(rd - rft),
            ));
            let rr_fl = quality.profile_fillet_radius(clamp_non_neg(
                profile.real_at(Shape::FLANGE_EDGE_RADIUS).unwrap_or(0.0),
                rft * 0.999,
            ));
            let rr_web = quality.profile_fillet_radius(clamp_non_neg(
                profile.real_at(Shape::WEB_EDGE_RADIUS).unwrap_or(0.0),
                rwt * 0.5 * 0.999,
            ));
            let (d, fw, wt, ft, rf, r_fl, r_web) = (
                f32_val(rd),
                f32_val(rfw),
                f32_val(rwt),
                f32_val(rft),
                f32_val(rrf),
                f32_val(rr_fl),
                f32_val(rr_web),
            );
            if !all_f32_pos(&[d, fw, wt, ft])
                || !all_f32_non_neg(&[rf, r_fl, r_web])
                || !all_diff_pos_f32(&[fw - wt, d - ft])
                || 2.0 * r_web > wt
                || r_web + rf > d - ft
                || rf + r_fl > (fw - wt) * 0.5
                || r_fl > ft
            {
                return None;
            }
            *p = [d, fw, wt, ft, rf, r_fl, r_web, seg_arc];
            GpuParametricKind::TShape
        }
        IfcType::IfcCShapeProfileDef => {
            use slot::IfcCShapeProfileDef as Shape;
            let (rd, rw, rt) = (
                profile.real_at(Shape::DEPTH)?,
                profile.real_at(Shape::WIDTH)?,
                profile.real_at(Shape::WALL_THICKNESS)?,
            );
            let rg = profile.real_at(Shape::GIRTH).unwrap_or(rt * 2.0);
            let (d, w, t, g) = (f32_val(rd), f32_val(rw), f32_val(rt), f32_val(rg));
            if !all_f32_pos(&[d, w, t, g]) || !all_diff_pos_f32(&[w - 2.0 * t, d - 2.0 * t, g - t, d - 2.0 * g]) {
                return None;
            }
            p[..4].copy_from_slice(&[d, w, t, g]);
            GpuParametricKind::CShape
        }
        _ => return None,
    };
    Some(kind)
}

/// Extract compact parametric profile floats + 2D placement without sampling 2D contours.
/// Evaluates all constraints on the f32-rounded wire values so `parametricExtrusionBudget`
/// in `pack-extrusions.ts` can never reject an admitted profile.
#[inline(never)]
pub(super) fn extract_parametric_spec(
    profile: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
) -> Option<ParametricProfileSpec> {
    if crate::profiles::flange::needs_cpu_outline(profile, quality) {
        return None;
    }
    let seg_circle = quality.circle_profile_segments(36) as f64;
    let seg_arc = quality.profile_arc_segments(6, 2) as f64;
    let mut p = [0.0f64; 8];
    let kind = extract_basic_profile(profile, seg_circle, seg_arc, &mut p)
        .or_else(|| extract_i_profile(profile, decoder, quality, seg_arc, &mut p))
        .or_else(|| extract_other_steel_profile(profile, quality, seg_arc, &mut p))?;
    let pos_2d = read_profile_pos_2d(profile, decoder)?;
    let params = p.map(|v| v as f32);
    let (hx, hy) = match kind {
        GpuParametricKind::Rectangle
        | GpuParametricKind::RectangleHollow
        | GpuParametricKind::RoundedRectangle
        | GpuParametricKind::IShape => ((params[0] as f64) * 0.5, (params[1] as f64) * 0.5),
        GpuParametricKind::Circle | GpuParametricKind::CircleHollow => (params[0] as f64, params[0] as f64),
        GpuParametricKind::AsymmetricIShape => {
            ((params[0] as f64).max(params[4] as f64) * 0.5, (params[1] as f64) * 0.5)
        }
        GpuParametricKind::LShape
        | GpuParametricKind::UShape
        | GpuParametricKind::TShape
        | GpuParametricKind::CShape => ((params[1] as f64) * 0.5, (params[0] as f64) * 0.5),
    };
    Some(ParametricProfileSpec {
        kind,
        params,
        pos_2d,
        hx,
        hy,
    })
}
