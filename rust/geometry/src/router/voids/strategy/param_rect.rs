// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! ParamRect (stage A, after partitioning): analytic box-minus-boxes cut in the
//! host's placement frame when the parametrics were captured and reconcile.

use super::super::geom::{
    rotate_mesh_from_frame, rotate_mesh_into_frame, rotate_point, signed_permutation_map, thin_axis,
};
use super::super::synthesis::unmarked;
use super::super::{hygiene, RectParam};
use super::{Cut, VoidContext};
use crate::math::aabb::Aabb3;
use crate::math::winding::rewind_if_mirrored;
use crate::program::openings::execute::Execution;
use crate::{Mesh, Point3, Vector3};

#[path = "param_rect_boxes.rs"]
mod boxes;
use boxes::{f64_max, f64_min, overlaps, padded_boxes_in_place, Cutter};

/// Flag-gated, origin-aware (handles both world and local-frame meshes).
pub(super) fn try_cut(execution: &Execution, host: &Mesh, ctx: &VoidContext) -> Option<Cut> {
    if !crate::rect_fast::param_enabled() || ctx.param.is_none() {
        return None;
    }
    // The faces of an opening that stays as drawn can lie too close together for
    // this grid. Left to a later route, another one beside it would keep its skins.
    let mesh = execution.try_param_rect_cut(host, ctx)
        .or_else(|| execution.try_param_rect_cut(host, &unmarked(ctx)?))?;
    Some(Cut::Whole {
        mesh,
        residual: None,
    })
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn host_axis_matches(hmn: f64, hmx: f64, half: f64, center: f64) -> bool {
    if !(half.is_finite() && half > 0.0 && center.is_finite()) {
        return false;
    }
    let ext = hmx - hmn;
    let span = 2.0 * half;
    let lo = f64_min(ext, span);
    let hi = f64_max(f64_max(ext, span), 1.0e-9);
    let tol = 0.01 * hi;
    lo / hi >= 0.99 && (hmn + half).abs() <= tol && (hmx - half).abs() <= tol
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn opening_span(
    c: f64,
    oh: f64,
    hh: f64,
    bounded: bool,
    overhang: &mut bool,
) -> Option<(f64, f64)> {
    let (lo, hi) = (c - oh, c + oh);
    if !lo.is_finite() || !hi.is_finite() {
        return None;
    }
    if bounded {
        let tol = hh * 0.01 + 1.0e-4;
        if lo < -hh - tol || hi > hh + tol {
            if hi <= -hh || lo >= hh {
                return None;
            }
            *overhang = true;
        }
    }
    Some((lo, hi))
}

impl Execution {
    /// Analytic parametric box-minus-boxes cut in the host's placement frame;
    /// any reconciliation, overlap, or watertightness miss defers to the exact kernel.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(in crate::router::voids) fn try_param_rect_cut(
        &self,
        mesh: &Mesh,
        ctx: &VoidContext,
    ) -> Option<Mesh> {
        let param = ctx.param.as_ref()?;
        let host = &param.host;
        let rt = host.r.transpose();
        // Origin-aware framing: host_f = Rᵀ·(world_vertex - center).
        let (o, c) = (mesh.origin, host.center);
        let eff_center = Point3::new(c.x - o[0], c.y - o[1], c.z - o[2]);
        let host_f = rotate_mesh_into_frame(mesh, &rt, &eff_center);
        if host_f.positions.is_empty() {
            return None;
        }
        let bounds = Aabb3::from_f32_positions(&host_f.positions);
        for k in 0..3 {
            if !host_axis_matches(bounds.min[k], bounds.max[k], host.half[k], c.coords[k]) {
                return None;
            }
        }
        let opening_count = param.openings.len();
        if opening_count > crate::rect_fast::MAX_FAST_OPENINGS {
            return None;
        }
        let mut authored = [([0.0; 3], [0.0; 3], 0usize); crate::rect_fast::MAX_FAST_OPENINGS];
        let mut overhang = false;
        for (slot, op) in authored.iter_mut().zip(&param.openings) {
            let map = signed_permutation_map(&(rt * op.r), 1.0e-3)?;
            let cf = rotate_point(&rt, op.center.x - c.x, op.center.y - c.y, op.center.z - c.z);
            // Opening must penetrate along the wall's thin (thickness) axis.
            let pen = (0..3).find(|&i| map[i].0 == 2)?;
            if host.half[pen] > *host.half.get(thin_axis(&host.half))? * 1.05 {
                return None;
            }
            let (mut min, mut max) = ([0.0f64; 3], [0.0f64; 3]);
            for i in 0..3 {
                let h = *op.half.get(map[i].0)?;
                (min[i], max[i]) = opening_span(cf[i], h, host.half[i], i != pen, &mut overhang)?;
            }
            *slot = (min, max, pen);
        }
        if overhang
            && !self.extend_overhanging_through_openings(mesh, ctx, host, &mut authored[..opening_count])
        {
            return None;
        }
        let boxes = padded_boxes_in_place(&mut authored[..opening_count], host.half)?;
        // No-overlap: overlapping cutter boxes can diverge from the union-subtract.
        for (a, box_a) in boxes.iter().enumerate() {
            for box_b in &boxes[a + 1..] {
                if overlaps(&box_a.0, &box_a.1, &box_b.0, &box_b.1, 3, 1.0e-4) {
                    return None;
                }
            }
        }
        let mut stats = crate::rect_fast::RectFastStats::default();
        let cut_f = crate::rect_fast::subtract_rect_openings(&host_f, &boxes, &mut stats)?;
        let merged = if overhang || boxes.len() < opening_count {
            // Keep the conforming grid if merging a thin web or shared jamb would tear it.
            crate::rect_fast::consolidate_keeping_closed(cut_f)
        } else {
            crate::csg::ClippingProcessor::consolidate_coplanar(cut_f)
        };
        let mut out = rotate_mesh_from_frame(&merged, &host.r, &host.center);
        hygiene::clean_cut_candidate(&mut out);
        rewind_if_mirrored(&mut out.indices, &host.r.to_homogeneous());
        if !crate::exact_topology::strict_closed_mesh(&out) {
            return None;
        }
        self.record_rect_fast(&stats);
        crate::rect_fast::param_record_fire();
        Some(out)
    }

    /// #14570: a window past the wall top can reach the prism cut before
    /// the wall's short-opening rule runs. A prism preserves interior caps.
    /// Test the unpadded f64 bounds in the common placement frame first.
    /// Only a full through cut of aligned boxes can be clipped to the face
    /// here. Recesses, mixed sets and plates keep their previous route. An
    /// opening that stays as drawn (#16102) keeps its caps here as well.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn extend_overhanging_through_openings(
        &self,
        mesh: &Mesh,
        ctx: &VoidContext,
        host: &RectParam,
        authored: &mut [Cutter],
    ) -> bool {
        let pose = super::inner::HostPose::new(mesh, false);
        let wall = (Point3::from(host.half.map(|h| -h)), Point3::from(host.half));
        // Both lists follow the file, opening by opening and item by item. An item
        // that one of them leaves out would shift the rest: then no mark is used.
        let listed = ctx.openings.len() == authored.len();
        let stays = |n: usize, lo: &[f64; 3], hi: &[f64; 3]| {
            listed && ctx.openings[n].cutter().kept() && {
                let (min, max) = ctx.openings[n].cutter().world_bounds();
                let centre = host.r.transpose() * (nalgebra::center(&min, &max) - host.center);
                (0..3).all(|k| lo[k] < centre[k] && centre[k] < hi[k])
            }
        };
        for (n, (lo, hi, axis)) in authored.iter_mut().enumerate() {
            let k = *axis;
            if host.r[(2, k)].abs() > 0.2
                || lo[k] <= -host.half[k] + 1.0e-9
                || hi[k] >= host.half[k] - 1.0e-9
            {
                return false;
            }
            let mut dir = Vector3::zeros();
            dir[k] = 1.0;
            let (start, end) = self.extend_opening_along_direction(
                (Point3::from(*lo), Point3::from(*hi)),
                wall,
                dir,
                0.0,
                &|| pose.lies_flat(),
            );
            if start[k] >= -host.half[k] || end[k] <= host.half[k] {
                return false;
            }
            if stays(n, lo, hi) {
                continue;
            }
            // padded_boxes supplies the crossing margin once.
            lo[k] = -host.half[k];
            hi[k] = host.half[k];
        }
        true
    }
}

#[cfg(test)]
#[path = "param_rect_kept_tests.rs"]
mod kept_tests;
