// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Parametric 2D profile extraction for GPU compute tessellation (zero 2D sampling).

use crate::gpu_parametric_wire::{is_f32_non_neg, is_f32_pos, GpuParametricKind};
use crate::math::tol;
use crate::placement::Axis2Placement;
use crate::TessellationQuality;
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcType};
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
    if let Some(pos_attr) = profile.get(2) {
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
            let (x, y) = (f32_val(profile.get_float(3)?), f32_val(profile.get_float(4)?));
            if !is_f32_pos(x) || !is_f32_pos(y) {
                return None;
            }
            p[0] = x;
            p[1] = y;
            GpuParametricKind::Rectangle
        }
        IfcType::IfcRectangleHollowProfileDef => {
            let (rx, ry, rwt) = (profile.get_float(3)?, profile.get_float(4)?, profile.get_float(5)?);
            let (hx_r, hy_r) = (rx * 0.5, ry * 0.5);
            let (ihx_r, ihy_r) = ((hx_r - rwt).max(0.0), (hy_r - rwt).max(0.0));
            let rri = clamp_non_neg(profile.get_float(6).unwrap_or(0.0), ihx_r.min(ihy_r));
            let rro = clamp_non_neg(profile.get_float(7).unwrap_or(0.0), hx_r.min(hy_r));
            let (x, y, wt, ri, ro) = (f32_val(rx), f32_val(ry), f32_val(rwt), f32_val(rri), f32_val(rro));
            if !is_f32_pos(x) || !is_f32_pos(y) || !is_f32_pos(wt) || !is_f32_non_neg(ri) || !is_f32_non_neg(ro) {
                return None;
            }
            if ((x as f32) * 0.5 - (wt as f32)) <= 1e-12
                || ((y as f32) * 0.5 - (wt as f32)) <= 1e-12
                || ro * 2.0 > x.min(y)
                || ri * 2.0 > (x - 2.0 * wt).min(y - 2.0 * wt)
            {
                return None;
            }
            p[0] = x;
            p[1] = y;
            p[2] = wt;
            p[3] = ri;
            p[4] = ro;
            p[5] = seg_arc;
            GpuParametricKind::RectangleHollow
        }
        IfcType::IfcRoundedRectangleProfileDef => {
            let (rx, ry) = (profile.get_float(3)?, profile.get_float(4)?);
            let rr = clamp_non_neg(profile.get_float(5)?, (rx * 0.5).min(ry * 0.5));
            let rr = if rr < tol::LENGTH_ZERO_EPS { 0.0 } else { rr };
            let (x, y, r) = (f32_val(rx), f32_val(ry), f32_val(rr));
            if !is_f32_pos(x) || !is_f32_pos(y) || !is_f32_non_neg(r) || r * 2.0 > x.min(y) {
                return None;
            }
            p[0] = x;
            p[1] = y;
            p[2] = r;
            p[3] = seg_arc;
            GpuParametricKind::RoundedRectangle
        }
        IfcType::IfcCircleProfileDef => {
            let r = f32_val(profile.get_float(3)?);
            if !is_f32_pos(r) {
                return None;
            }
            p[0] = r;
            p[1] = seg_circle;
            GpuParametricKind::Circle
        }
        IfcType::IfcCircleHollowProfileDef => {
            let (r, wt) = (f32_val(profile.get_float(3)?), f32_val(profile.get_float(4)?));
            let r_in = (r as f32) - (wt as f32);
            if !is_f32_pos(r) || !is_f32_pos(wt) || wt >= r || r_in <= 1e-12 || r_in >= (r as f32) {
                return None;
            }
            p[0] = r;
            p[1] = wt;
            p[2] = seg_circle;
            GpuParametricKind::CircleHollow
        }
        _ => return None,
    };
    Some(kind)
}

#[inline(never)]
fn extract_steel_profile(
    profile: &DecodedEntity,
    quality: TessellationQuality,
    seg_arc: f64,
    p: &mut [f64; 8],
) -> Option<GpuParametricKind> {
    let kind = match profile.ifc_type {
        IfcType::IfcIShapeProfileDef => {
            let (rw, rd, rtw, rtf) = (profile.get_float(3)?, profile.get_float(4)?, profile.get_float(5)?, profile.get_float(6)?);
            let rrf = quality.profile_fillet_radius(
                clamp_non_neg(profile.get_float(7).unwrap_or(0.0), ((rd - 2.0 * rtf) * 0.5).min((rw - rtw) * 0.5)),
            );
            let (w, d, tw, tf, rf) = (f32_val(rw), f32_val(rd), f32_val(rtw), f32_val(rtf), f32_val(rrf));
            if !is_f32_pos(w) || !is_f32_pos(d) || !is_f32_pos(tw) || !is_f32_pos(tf) || !is_f32_non_neg(rf) {
                return None;
            }
            if ((d - 2.0 * tf) as f32) <= 1e-12 || (((w - tw) * 0.5) as f32) <= 1e-12 || 2.0 * rf > d - 2.0 * tf || rf > (w - tw) * 0.5 {
                return None;
            }
            p[0] = w;
            p[1] = d;
            p[2] = tw;
            p[3] = tf;
            p[4] = rf;
            p[5] = seg_arc;
            GpuParametricKind::IShape
        }
        IfcType::IfcAsymmetricIShapeProfileDef => {
            let bw = f32_val(profile.get_float(3)?);
            let d = f32_val(profile.get_float(4)?);
            let tw = f32_val(profile.get_float(5)?);
            let bft = f32_val(profile.get_float(6)?);
            let top_w = f32_val(profile.get_float(8)?);
            let tft = f32_val(profile.get_float(9).unwrap_or(bft));
            if !is_f32_pos(bw) || !is_f32_pos(d) || !is_f32_pos(tw) || !is_f32_pos(bft) || !is_f32_pos(top_w) || !is_f32_pos(tft) {
                return None;
            }
            if ((bw - tw) as f32) <= 1e-12 || ((top_w - tw) as f32) <= 1e-12 || ((d - (bft + tft)) as f32) <= 1e-12 {
                return None;
            }
            p[0] = bw;
            p[1] = d;
            p[2] = tw;
            p[3] = bft;
            p[4] = top_w;
            p[5] = tft;
            GpuParametricKind::AsymmetricIShape
        }
        IfcType::IfcLShapeProfileDef => {
            let (rd, rw, rt) = (profile.get_float(3)?, profile.get_float(4)?, profile.get_float(5)?);
            let rrf = quality.profile_fillet_radius(clamp_non_neg(profile.get_float(6).unwrap_or(0.0), (rw - rt).min(rd - rt)));
            let rre = quality.profile_fillet_radius(clamp_non_neg(profile.get_float(7).unwrap_or(0.0), rt * 0.999));
            let (d, w, t, rf, re) = (f32_val(rd), f32_val(rw), f32_val(rt), f32_val(rrf), f32_val(rre));
            if !is_f32_pos(d) || !is_f32_pos(w) || !is_f32_pos(t) || !is_f32_non_neg(rf) || !is_f32_non_neg(re) {
                return None;
            }
            if ((d - t) as f32) <= 1e-12 || ((w - t) as f32) <= 1e-12 || re > t || rf + re > (d - t).min(w - t) {
                return None;
            }
            p[0] = d;
            p[1] = w;
            p[2] = t;
            p[3] = rf;
            p[4] = re;
            p[5] = seg_arc;
            GpuParametricKind::LShape
        }
        IfcType::IfcUShapeProfileDef => {
            let (rd, rfw, rwt, rft) = (profile.get_float(3)?, profile.get_float(4)?, profile.get_float(5)?, profile.get_float(6)?);
            let rrf = quality.profile_fillet_radius(clamp_non_neg(profile.get_float(7).unwrap_or(0.0), (rfw - rwt).min(rd * 0.5 - rft)));
            let rre = quality.profile_fillet_radius(clamp_non_neg(profile.get_float(8).unwrap_or(0.0), rft * 0.999));
            let (d, fw, wt, ft, rf, re) = (f32_val(rd), f32_val(rfw), f32_val(rwt), f32_val(rft), f32_val(rrf), f32_val(rre));
            if !is_f32_pos(d) || !is_f32_pos(fw) || !is_f32_pos(wt) || !is_f32_pos(ft) || !is_f32_non_neg(rf) || !is_f32_non_neg(re) {
                return None;
            }
            if ((fw - wt) as f32) <= 1e-12 || ((d - 2.0 * ft) as f32) <= 1e-12 || 2.0 * rf > d - 2.0 * ft || rf + re > fw - wt || re > ft {
                return None;
            }
            p[0] = d;
            p[1] = fw;
            p[2] = wt;
            p[3] = ft;
            p[4] = rf;
            p[5] = re;
            p[6] = seg_arc;
            GpuParametricKind::UShape
        }
        IfcType::IfcTShapeProfileDef => {
            let (rd, rfw, rwt, rft) = (profile.get_float(3)?, profile.get_float(4)?, profile.get_float(5)?, profile.get_float(6)?);
            let rrf = quality.profile_fillet_radius(clamp_non_neg(profile.get_float(7).unwrap_or(0.0), (rfw * 0.5 - rwt * 0.5).min(rd - rft)));
            let rr_fl = quality.profile_fillet_radius(clamp_non_neg(profile.get_float(8).unwrap_or(0.0), rft * 0.999));
            let rr_web = quality.profile_fillet_radius(clamp_non_neg(profile.get_float(9).unwrap_or(0.0), rwt * 0.5 * 0.999));
            let (d, fw, wt, ft, rf, r_fl, r_web) = (
                f32_val(rd), f32_val(rfw), f32_val(rwt), f32_val(rft), f32_val(rrf), f32_val(rr_fl), f32_val(rr_web),
            );
            if !is_f32_pos(d) || !is_f32_pos(fw) || !is_f32_pos(wt) || !is_f32_pos(ft)
                || !is_f32_non_neg(rf) || !is_f32_non_neg(r_fl) || !is_f32_non_neg(r_web)
            {
                return None;
            }
            if ((fw - wt) as f32) <= 1e-12 || ((d - ft) as f32) <= 1e-12
                || 2.0 * r_web > wt || r_web + rf > d - ft || rf + r_fl > (fw - wt) * 0.5 || r_fl > ft
            {
                return None;
            }
            p[0] = d;
            p[1] = fw;
            p[2] = wt;
            p[3] = ft;
            p[4] = rf;
            p[5] = r_fl;
            p[6] = r_web;
            p[7] = seg_arc;
            GpuParametricKind::TShape
        }
        IfcType::IfcCShapeProfileDef => {
            let (rd, rw, rt) = (profile.get_float(3)?, profile.get_float(4)?, profile.get_float(5)?);
            let rg = profile.get_float(6).unwrap_or(rt * 2.0);
            let (d, w, t, g) = (f32_val(rd), f32_val(rw), f32_val(rt), f32_val(rg));
            if !is_f32_pos(d) || !is_f32_pos(w) || !is_f32_pos(t) || !is_f32_pos(g) {
                return None;
            }
            if ((w - 2.0 * t) as f32) <= 1e-12 || ((d - 2.0 * t) as f32) <= 1e-12
                || ((g - t) as f32) <= 1e-12 || ((d - 2.0 * g) as f32) <= 1e-12
            {
                return None;
            }
            p[0] = d;
            p[1] = w;
            p[2] = t;
            p[3] = g;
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
    let seg_circle = quality.circle_profile_segments(36) as f64;
    let seg_arc = quality.profile_arc_segments(6, 2) as f64;
    let mut p = [0.0f64; 8];
    let kind = extract_basic_profile(profile, seg_circle, seg_arc, &mut p)
        .or_else(|| extract_steel_profile(profile, quality, seg_arc, &mut p))?;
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
