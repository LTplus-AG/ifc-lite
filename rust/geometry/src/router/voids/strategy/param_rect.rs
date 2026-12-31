// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! ParamRect (stage A, after partitioning): the analytic box-minus-boxes cut in the host's
//! own placement frame, when the parametrics were captured and reconcile.

use super::super::geom::{
    rotate_mesh_from_frame, rotate_mesh_into_frame, rotate_point, signed_permutation_map, thin_axis,
};
use super::super::{hygiene, RectParam};
use super::{Cut, VoidContext};
use crate::math::aabb::Aabb3;
use crate::math::winding::rewind_if_mirrored;
use crate::program::openings::execute::Execution;
use crate::{Mesh, Point3, Vector3};

/// Flag-gated. ORIGIN-AWARE: it handles both the world mesh (origin 0, native
/// default) AND a per-element local-frame mesh (origin != 0, the wasm default —
/// the precision-critical case this path is FOR), since it builds its own frame
/// from the parametrics. Any miss falls through unchanged.
pub(super) fn try_cut(execution: &Execution, host: &Mesh, ctx: &VoidContext) -> Option<Cut> {
    if !crate::rect_fast::param_enabled() {
        return None;
    }
    let mesh = execution.try_param_rect_cut(host, ctx)?;
    Some(Cut::Whole { mesh, residual: None })
}

impl Execution {
    /// PARAMETRIC analytic fast path: subtract the openings as EXACT parametric boxes
    /// in the host's own placement frame (where the rotated wall + windows are
    /// axis-aligned), using the watertight cellular `rect_fast` cut, then rotate the
    /// result back to world. Frame + extents come from the IFC parametrics (not the
    /// mesh), so the cut is the analytic box-minus-boxes solid — ground-truth exact and
    /// MORE correct than the exact kernel on engulfing-opening walls. Fires only on the
    /// gated subset (`ctx.param` captured; host/opening reconciliation, shared-frame,
    /// in-bounds, no-overlap, watertight self-check); any miss returns `None` → exact
    /// kernel. Deterministic f64 → byte-identical native==wasm.
    pub(in crate::router::voids) fn try_param_rect_cut(&self, mesh: &Mesh, ctx: &VoidContext) -> Option<Mesh> {
        let param = ctx.param.as_ref()?;
        let host = &param.host;
        let rt = host.r.transpose();

        // Host expressed in F (small coords) + reconciliation against the real mesh.
        // ORIGIN-AWARE: the mesh may already be in a per-element local frame (wasm
        // defaults `local_frame_enabled()` ON), where positions are relative to
        // `mesh.origin` (world = origin + position). Frame the cut around
        // `center - origin` so host_f = Rᵀ·(world_vertex - center) either way.
        let o = mesh.origin;
        let eff_center = Point3::new(
            host.center.x - o[0],
            host.center.y - o[1],
            host.center.z - o[2],
        );
        let host_f = rotate_mesh_into_frame(mesh, &rt, &eff_center);
        if host_f.positions.is_empty() {
            return None;
        }
        // NaN passes every `<` and `>` below, and `rect_fast` clamps a NaN
        // bound to the host's edge: one NaN half-extent cut a full-wall slot.
        if !(host.half.iter().all(|h| h.is_finite() && *h > 0.0) && host.center.coords.iter().all(|c| c.is_finite())) {
            return None;
        }
        let bounds = Aabb3::from_f32_positions(&host_f.positions);
        let (hmn, hmx) = (bounds.min, bounds.max);
        for k in 0..3 {
            let ext = hmx[k] - hmn[k];
            let lo = ext.min(2.0 * host.half[k]);
            let hi = ext.max(2.0 * host.half[k]).max(1.0e-9);
            // Equal extents are not the same box: the mesh must also sit on
            // the parametric box, or an opening checked in bounds against
            // `±half` lands off the mesh and is clamped into an edge notch.
            let tol = 0.01 * hi;
            if !(lo / hi >= 0.99 && (hmn[k] + host.half[k]).abs() <= tol && (hmx[k] - host.half[k]).abs() <= tol) {
                return None;
            }
        }

        // Opening boxes in F with the in-bounds + through-cut handling.
        // Bound the pair search by the same limit as the cellular cut.
        if param.openings.len() > crate::rect_fast::MAX_FAST_OPENINGS {
            return None;
        }
        let mut authored = Vec::with_capacity(param.openings.len());
        let mut overhang = false;
        for op in &param.openings {
            let map = signed_permutation_map(&(rt * op.r), 1.0e-3)?;
            let cf = rotate_point(
                &rt,
                op.center.x - host.center.x,
                op.center.y - host.center.y,
                op.center.z - host.center.z,
            );
            // The opening must penetrate along the wall's THIN (thickness) axis. If its
            // extrude axis maps to a length/height axis, extending it across the host
            // would wipe out a full slab — defer that case to the exact kernel.
            let pen = (0..3).find(|&i| map[i].0 == 2)?;
            if host.half[pen] > host.half[thin_axis(&host.half)] * 1.05 {
                return None;
            }
            let mut half_f = [0.0f64; 3];
            for i in 0..3 {
                half_f[i] = op.half[map[i].0];
            }
            // Keep the in-face guard unless the whole set proves to be short
            // through openings below. A box missing the face still defers.
            for i in 0..3 {
                if i == pen {
                    continue;
                }
                let tol = host.half[i] * 0.01 + 1.0e-4;
                if cf[i] - half_f[i] < -host.half[i] - tol
                    || cf[i] + half_f[i] > host.half[i] + tol
                {
                    if cf[i] + half_f[i] <= -host.half[i] || cf[i] - half_f[i] >= host.half[i] {
                        return None;
                    }
                    overhang = true;
                }
            }
            let min: [f64; 3] = std::array::from_fn(|i| cf[i] - half_f[i]);
            let max: [f64; 3] = std::array::from_fn(|i| cf[i] + half_f[i]);
            if min.iter().chain(&max).any(|v| !v.is_finite()) {
                return None;
            }
            authored.push((min, max, pen));
        }

        if overhang && !self.extend_overhanging_through_openings(mesh, host, &mut authored) {
            return None;
        }
        let boxes = padded_boxes(authored, host.half);
        // No-overlap: overlapping cutter boxes can diverge from the union-subtract.
        for a in 0..boxes.len() {
            for b in (a + 1)..boxes.len() {
                let (amn, amx) = boxes[a];
                let (bmn, bmx) = boxes[b];
                if (0..3).all(|i| amn[i] < bmx[i] - 1.0e-4 && bmn[i] < amx[i] - 1.0e-4) {
                    return None;
                }
            }
        }

        let mut stats = crate::rect_fast::RectFastStats::default();
        let cut_f = crate::rect_fast::subtract_rect_openings(&host_f, &boxes, &mut stats)?;
        let merged = if overhang || boxes.len() < param.openings.len() {
            // Keep the conforming grid if merging a thin web or shared jamb would tear it.
            crate::rect_fast::consolidate_keeping_closed(cut_f)
        } else {
            crate::csg::ClippingProcessor::consolidate_coplanar(cut_f)
        };
        // Emit as a local-frame mesh (small positions + origin), then clean it in
        // that small frame, where it is precise. What passes the self-check is
        // strictly closed, so downstream keeps exactly that.
        let mut out = rotate_mesh_from_frame(&merged, &host.r, &host.center);
        hygiene::clean_cut_candidate(&mut out);
        // The cellular cut is outward in F. F's third axis is the sweep, so F is
        // left-handed for a downward sweep or a mirrored map (not for both).
        rewind_if_mirrored(&mut out.indices, &host.r.to_homogeneous());

        // Self-check: never emit a non-watertight cut; defer to the exact kernel.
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
    /// here. Recesses, mixed sets and plates keep their previous route.
    fn extend_overhanging_through_openings(
        &self,
        mesh: &Mesh,
        host: &RectParam,
        authored: &mut [([f64; 3], [f64; 3], usize)],
    ) -> bool {
        let pose = super::inner::HostPose::new(mesh, false);
        let wall = (Point3::from(host.half.map(|h| -h)), Point3::from(host.half));
        for (lo, hi, axis) in authored {
            let k = *axis;
            if host.r[(2, k)].abs() > 0.2 || lo[k] <= -host.half[k] + 1.0e-9 || hi[k] >= host.half[k] - 1.0e-9 {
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
            // padded_boxes supplies the crossing margin once.
            lo[k] = -host.half[k];
            hi[k] = host.half[k];
        }
        true
    }
}

type Bounds = ([f64; 3], [f64; 3]);

/// #14697: adding a margin to both sides of a shared cap makes an artificial
/// overlap twice as wide as the overlap guard permits. Join matching halves
/// in the authored frame first, before any f32 conversion or cap extension.
/// Only a pair spanning the thickness can lose its internal plane.
fn padded_boxes(
    mut authored: Vec<([f64; 3], [f64; 3], usize)>,
    half: [f64; 3],
) -> Vec<Bounds> {
    let tol = crate::math::tol::OPENING_JOIN_EPS_M;
    let mut boxes = Vec::with_capacity(authored.len());
    let mut i = 0;
    while i < authored.len() {
        let (mut lo, mut hi, axis) = authored[i];
        let mut j = i + 1;
        while j < authored.len() {
            let (a, b, other) = authored[j];
            let joint = hi[axis].min(b[axis]);
            if axis == other
                && joint.abs() < half[axis]
                && (joint - lo[axis].max(a[axis])).abs() <= tol
                && lo[axis].min(a[axis]) <= -half[axis] + tol
                && hi[axis].max(b[axis]) >= half[axis] - tol
                && (0..3).all(|k| k == axis || ((lo[k] - a[k]).abs() <= tol && (hi[k] - b[k]).abs() <= tol))
            {
                lo = std::array::from_fn(|k| lo[k].min(a[k]));
                hi = std::array::from_fn(|k| hi[k].max(b[k]));
                authored.remove(j);
                break;
            }
            j += 1;
        }
        // #14980: clearance belongs at an exit. On a blind cut the
        // opposite cap is the authored floor, even beside a through-hole.
        // Leave enclosed boxes and joined through-cuts on their old path.
        let margin = 1.0e-4;
        let inside = |end: f64| end.abs() < half[axis] - tol;
        match (inside(lo[axis]), inside(hi[axis])) {
            (true, false) => hi[axis] += margin,
            (false, true) => lo[axis] -= margin,
            _ => {
                lo[axis] -= margin;
                hi[axis] += margin;
            }
        }
        boxes.push((lo, hi));
        i += 1;
    }
    boxes
}

#[test]
fn blind_boxes_keep_the_inner_cap_on_either_side_14980() {
    let half = [1.25, 1.25, 0.2];
    let opening = |a, b| ([-0.25, -0.25, a], [0.25, 0.25, b], 2);
    let top = padded_boxes(vec![opening(0.05, 0.2)], half);
    let bottom = padded_boxes(vec![opening(-0.2, -0.05)], half);
    assert!(top[0].0[2] == 0.05 && top[0].1[2] > half[2]);
    assert!(bottom[0].0[2] < -half[2] && bottom[0].1[2] == -0.05);

    // #14697: joining two flush halves still clears both exits.
    let joined = padded_boxes(vec![opening(-0.2, 0.0), opening(0.0, 0.2)], half);
    assert_eq!(joined.len(), 1);
    assert!(joined[0].0[2] < -half[2] && joined[0].1[2] > half[2]);
}
