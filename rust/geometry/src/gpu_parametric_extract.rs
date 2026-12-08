// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Parametric profile extraction and CPU reference mesh measurement helpers
//! for `gpu_parametric`.

use super::{CpuRefMetrics, GpuParametricKind, ParametricProfileSpec};
use crate::placement::Axis2Placement;
use crate::{Mesh, TessellationQuality};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcType};
use nalgebra::Matrix4;
use crate::math::tol;
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};

/// Extract compact parametric profile floats + 2D placement without sampling 2D contours.
pub(crate) fn extract_parametric_spec(
    profile: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
) -> Option<ParametricProfileSpec> {
    let seg_circle = quality.circle_profile_segments(36) as f64;
    let seg_arc = quality.profile_arc_segments(6, 2) as f64;
    let mut params = [0.0f64; 8];
    let kind = match profile.ifc_type {
        IfcType::IfcRectangleProfileDef => {
            params[0] = profile.get_float(3)?;
            params[1] = profile.get_float(4)?;
            GpuParametricKind::Rectangle
        }
        IfcType::IfcRectangleHollowProfileDef => {
            let (x, y, wt) = (profile.get_float(3)?, profile.get_float(4)?, profile.get_float(5)?);
            let (hx, hy) = (x * 0.5, y * 0.5);
            if wt >= hx || wt >= hy { return None; }
            let (ihx, ihy) = (hx - wt, hy - wt);
            params[0] = x; params[1] = y; params[2] = wt;
            params[3] = profile.get_float(6).unwrap_or(0.0).max(0.0).min(ihx).min(ihy);
            params[4] = profile.get_float(7).unwrap_or(0.0).max(0.0).min(hx).min(hy);
            params[5] = seg_arc;
            GpuParametricKind::RectangleHollow
        }
        IfcType::IfcRoundedRectangleProfileDef => {
            let (x, y) = (profile.get_float(3)?, profile.get_float(4)?);
            let r = profile.get_float(5)?.max(0.0).min(x * 0.5).min(y * 0.5);
            params[0] = x; params[1] = y; params[2] = if r < tol::LENGTH_ZERO_EPS { 0.0 } else { r }; params[3] = seg_arc;
            GpuParametricKind::RoundedRectangle
        }
        IfcType::IfcCircleProfileDef => {
            params[0] = profile.get_float(3)?;
            params[1] = seg_circle;
            GpuParametricKind::Circle
        }
        IfcType::IfcCircleHollowProfileDef => {
            let (r, wt) = (profile.get_float(3)?, profile.get_float(4)?);
            if wt >= r { return None; }
            params[0] = r; params[1] = wt; params[2] = seg_circle;
            GpuParametricKind::CircleHollow
        }
        IfcType::IfcIShapeProfileDef => {
            let (w, d, tw, tf) = (profile.get_float(3)?, profile.get_float(4)?, profile.get_float(5)?, profile.get_float(6)?);
            let rf = quality.profile_fillet_radius(
                profile.get_float(7).unwrap_or(0.0).clamp(0.0, ((d - 2.0 * tf) * 0.5).min((w - tw) * 0.5).max(0.0)),
            );
            params[0] = w; params[1] = d; params[2] = tw; params[3] = tf; params[4] = rf; params[5] = seg_arc;
            GpuParametricKind::IShape
        }
        IfcType::IfcAsymmetricIShapeProfileDef => {
            let (bw, d, tw, bft, top_w) = (profile.get_float(3)?, profile.get_float(4)?, profile.get_float(5)?, profile.get_float(6)?, profile.get_float(8)?);
            let tft = profile.get_float(9).unwrap_or(bft);
            if d <= bft + tft { return None; }
            params[0] = bw; params[1] = d; params[2] = tw; params[3] = bft; params[4] = top_w; params[5] = tft;
            GpuParametricKind::AsymmetricIShape
        }
        IfcType::IfcLShapeProfileDef => {
            let (d, w, t) = (profile.get_float(3)?, profile.get_float(4)?, profile.get_float(5)?);
            let rf = quality.profile_fillet_radius(profile.get_float(6).unwrap_or(0.0).clamp(0.0, (w - t).min(d - t).max(0.0)));
            let re = quality.profile_fillet_radius(profile.get_float(7).unwrap_or(0.0).clamp(0.0, (t * 0.999).max(0.0)));
            params[0] = d; params[1] = w; params[2] = t; params[3] = rf; params[4] = re; params[5] = seg_arc;
            GpuParametricKind::LShape
        }
        IfcType::IfcUShapeProfileDef => {
            let (d, fw, wt, ft) = (profile.get_float(3)?, profile.get_float(4)?, profile.get_float(5)?, profile.get_float(6)?);
            let rf = quality.profile_fillet_radius(profile.get_float(7).unwrap_or(0.0).clamp(0.0, (fw - wt).min(d * 0.5 - ft).max(0.0)));
            let re = quality.profile_fillet_radius(profile.get_float(8).unwrap_or(0.0).clamp(0.0, (ft * 0.999).max(0.0)));
            params[0] = d; params[1] = fw; params[2] = wt; params[3] = ft; params[4] = rf; params[5] = re; params[6] = seg_arc;
            GpuParametricKind::UShape
        }
        IfcType::IfcTShapeProfileDef => {
            let (d, fw, wt, ft) = (profile.get_float(3)?, profile.get_float(4)?, profile.get_float(5)?, profile.get_float(6)?);
            let rf = quality.profile_fillet_radius(profile.get_float(7).unwrap_or(0.0).clamp(0.0, (fw * 0.5 - wt * 0.5).min(d - ft).max(0.0)));
            let r_fl = quality.profile_fillet_radius(profile.get_float(8).unwrap_or(0.0).clamp(0.0, (ft * 0.999).max(0.0)));
            let r_web = quality.profile_fillet_radius(profile.get_float(9).unwrap_or(0.0).clamp(0.0, (wt * 0.5 * 0.999).max(0.0)));
            params[0] = d; params[1] = fw; params[2] = wt; params[3] = ft; params[4] = rf; params[5] = r_fl; params[6] = r_web; params[7] = seg_arc;
            GpuParametricKind::TShape
        }
        IfcType::IfcCShapeProfileDef => {
            let (d, w, t) = (profile.get_float(3)?, profile.get_float(4)?, profile.get_float(5)?);
            params[0] = d; params[1] = w; params[2] = t; params[3] = profile.get_float(6).unwrap_or(t * 2.0);
            GpuParametricKind::CShape
        }
        IfcType::IfcZShapeProfileDef => {
            params[0] = profile.get_float(3)?; params[1] = profile.get_float(4)?;
            params[2] = profile.get_float(5)?; params[3] = profile.get_float(6)?;
            GpuParametricKind::ZShape
        }
        _ => return None,
    };
    let mut pos_2d = Matrix4::identity();
    if let Some(pos_attr) = profile.get(2) {
        if !pos_attr.is_null() {
            if let Ok(Some(pos_entity)) = decoder.resolve_ref(pos_attr) {
                if pos_entity.ifc_type == IfcType::IfcAxis2Placement2D {
                    if let Ok(frame) = Axis2Placement::read_2d(&pos_entity, decoder) {
                        let m = frame.matrix();
                        pos_2d[(0, 0)] = m[(0, 0)]; pos_2d[(0, 1)] = m[(0, 1)]; pos_2d[(0, 3)] = m[(0, 3)];
                        pos_2d[(1, 0)] = m[(1, 0)]; pos_2d[(1, 1)] = m[(1, 1)]; pos_2d[(1, 3)] = m[(1, 3)];
                    }
                }
            }
        }
    }
    Some(ParametricProfileSpec { kind, params, pos_2d })
}

pub fn measure_cpu_mesh(mesh: &Mesh, eval_ns: u64) -> CpuRefMetrics {
    let (v_count, t_count) = (mesh.positions.len() / 3, mesh.indices.len() / 3);
    if v_count == 0 || t_count == 0 {
        return CpuRefMetrics {
            bbox_min: [0.0; 3], bbox_max: [0.0; 3], signed_volume: 0.0,
            open_edges: 0, non_manifold_edges: 0, outward_normal_ratio: 1.0,
            vertex_count: v_count, triangle_count: t_count, cpu_eval_ns: eval_ns,
        };
    }
    let mut mn = [f64::INFINITY; 3];
    let mut mx = [f64::NEG_INFINITY; 3];
    let mut active = Vec::with_capacity(t_count);
    let pos = |i: usize| -> [f64; 3] {
        [mesh.positions[i * 3] as f64, mesh.positions[i * 3 + 1] as f64, mesh.positions[i * 3 + 2] as f64]
    };
    for tri in mesh.indices.chunks_exact(3) {
        let (a, b, c) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
        if a >= v_count || b >= v_count || c >= v_count || a == b || b == c || a == c { continue; }
        let (pa, pb, pc) = (pos(a), pos(b), pos(c));
        let u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
        let v = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
        let cr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        if cr[0] * cr[0] + cr[1] * cr[1] + cr[2] * cr[2] <= tol::DIRECTION_MIN_LEN * tol::DIRECTION_MIN_LEN { continue; }
        active.push([a, b, c]);
        for p in [pa, pb, pc] {
            for k in 0..3 { mn[k] = mn[k].min(p[k]); mx[k] = mx[k].max(p[k]); }
        }
    }
    if active.is_empty() {
        return CpuRefMetrics {
            bbox_min: [0.0; 3], bbox_max: [0.0; 3], signed_volume: 0.0,
            open_edges: 0, non_manifold_edges: 0, outward_normal_ratio: 1.0,
            vertex_count: v_count, triangle_count: 0, cpu_eval_ns: eval_ns,
        };
    }
    let r = [(mn[0] + mx[0]) * 0.5, (mn[1] + mx[1]) * 0.5, (mn[2] + mx[2]) * 0.5];
    let (mut six_vol, mut aligned, mut total_a) = (0.0f64, 0.0f64, 0.0f64);
    let ledger = EdgeLedger::build_raw(
        &mesh.positions,
        &active.iter().flatten().map(|&index| index as u32).collect::<Vec<_>>(),
        VertexKey::GridDiv(1.0 / 100_000.0),
        Degenerate::SkipTriangle,
    );
    let has_n = mesh.normals.len() == mesh.positions.len();
    for [a, b, c] in active {
        let (pa, pb, pc) = (pos(a), pos(b), pos(c));
        let ra = [pa[0] - r[0], pa[1] - r[1], pa[2] - r[2]];
        let rb = [pb[0] - r[0], pb[1] - r[1], pb[2] - r[2]];
        let rc = [pc[0] - r[0], pc[1] - r[1], pc[2] - r[2]];
        six_vol += ra[0] * (rb[1] * rc[2] - rb[2] * rc[1])
            - ra[1] * (rb[0] * rc[2] - rb[2] * rc[0])
            + ra[2] * (rb[0] * rc[1] - rb[1] * rc[0]);
        let u = [rb[0] - ra[0], rb[1] - ra[1], rb[2] - ra[2]];
        let v = [rc[0] - ra[0], rc[1] - ra[1], rc[2] - ra[2]];
        let cr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        let area2 = (cr[0] * cr[0] + cr[1] * cr[1] + cr[2] * cr[2]).sqrt();
        if area2 > tol::RETAINED_TWICE_AREA_EPS_M2 && has_n {
            total_a += area2;
            let an = [
                (mesh.normals[a * 3] + mesh.normals[b * 3] + mesh.normals[c * 3]) as f64,
                (mesh.normals[a * 3 + 1] + mesh.normals[b * 3 + 1] + mesh.normals[c * 3 + 1]) as f64,
                (mesh.normals[a * 3 + 2] + mesh.normals[b * 3 + 2] + mesh.normals[c * 3 + 2]) as f64,
            ];
            let nl = (an[0] * an[0] + an[1] * an[1] + an[2] * an[2]).sqrt();
            if nl > tol::AXIS_MIN_LEN && (an[0] * cr[0] + an[1] * cr[1] + an[2] * cr[2]) / (nl * area2) > 0.0 {
                aligned += area2;
            }
        }
    }
    CpuRefMetrics {
        bbox_min: mn, bbox_max: mx, signed_volume: six_vol / 6.0,
        open_edges: ledger.undirected_defects() - ledger.multiplicity_defects().over_used,
        non_manifold_edges: ledger.multiplicity_defects().over_used + ledger.multiplicity_defects().same_direction,
        outward_normal_ratio: if total_a > 0.0 { aligned / total_a } else { 1.0 },
        vertex_count: v_count, triangle_count: t_count, cpu_eval_ns: eval_ns,
    }
}
