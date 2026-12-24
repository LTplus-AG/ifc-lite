// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! ParamRect (stage A, after partitioning): the analytic box-minus-boxes cut in the host's
//! own placement frame, when the parametrics were captured and reconcile.

use super::super::geom::{
    rotate_mesh_from_frame, rotate_mesh_into_frame, rotate_point, signed_permutation_map, thin_axis,
};
use super::super::flush::{flush_band_at, FLUSH_BAND};
use super::super::hygiene;
use super::super::RectParam;
use super::{Cut, VoidContext};
use crate::math::aabb::Aabb3;
use crate::math::winding::rewind_if_mirrored;
use crate::program::openings::execute::Execution;
use crate::rect_fast::{RectFastStats, MAX_FAST_OPENINGS};
use crate::{Mesh, Point3};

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

#[path = "param_rect_tilt.rs"]
mod tilt;
use tilt::{settle_tilt, touch, Faces, Opening, Settled};

/// Two authored coordinates this close are the same one.
const TOUCH: f64 = 1.0e-6;

/// Move an opening's end that lies on the host's face, or up to [`FLUSH_BAND`]
/// short of it, clear of that face, so that rounding leaves no skin there. An
/// end inside the material is the floor of a niche and stays where it is. An
/// opening that only touches the host from outside must not enter it either.
///
/// `mesh` are the stored faces of the host, `(low, high)` its [`host_faces`].
fn clear_host_faces(opening: (f64, f64), mesh: (f64, f64), (low, high): (f64, f64)) -> (f64, f64) {
    let (mut near, mut far) = opening;
    if far <= low + TOUCH {
        far = far.min(mesh.0);
    } else if far >= high - FLUSH_BAND {
        far = far.max(mesh.1) + FLUSH_BAND;
    }
    if near >= high - TOUCH {
        near = near.max(mesh.1);
    } else if near <= low + FLUSH_BAND {
        near = near.min(mesh.0) - FLUSH_BAND;
    }
    (near, far)
}

/// Where the file puts the host's two faces across an axis: at `half` on either
/// side, if the stored ones, `mesh`, are within `rounding` of that. Asking the
/// file keeps the flush band the same however far the wall is from the origin.
fn host_faces(mesh: (f64, f64), half: f64, rounding: f64) -> (f64, f64) {
    let face = |stored: f64, authored: f64| {
        if (stored - authored).abs() <= rounding { authored } else { stored }
    };
    (face(mesh.0, -half), face(mesh.1, half))
}

/// Whether two boxes overlap by more than rounding can do.
fn overlap(a: &Faces, b: &Faces) -> bool {
    (0..3).all(|i| a.0[i] < b.1[i] - 1.0e-4 && b.0[i] < a.1[i] - 1.0e-4)
}

/// Cut `boxes` out of the host, both in the host's frame, and turn the result
/// back into the world.
fn cut_boxes(host_f: &Mesh, host: &RectParam, boxes: &[Faces]) -> Option<(Mesh, RectFastStats)> {
    // No-overlap: overlapping cutter boxes can diverge from the union-subtract.
    if (0..boxes.len()).any(|a| (0..a).any(|b| overlap(&boxes[a], &boxes[b]))) {
        return None;
    }

    let mut stats = RectFastStats::default();
    let cut_f = crate::rect_fast::subtract_rect_openings(host_f, boxes, &mut stats)?;
    let merged = crate::csg::ClippingProcessor::consolidate_coplanar(cut_f);
    // Emit as a local-frame mesh (small positions + origin), then clean it in
    // that small frame, where it is precise. What passes the self-check is
    // strictly closed, so downstream keeps exactly that.
    let mut out = rotate_mesh_from_frame(&merged, &host.r, &host.center);
    hygiene::clean_cut_candidate(&mut out);
    // The cellular cut is outward in F. F's third axis is the sweep, so F is
    // left-handed for a downward sweep or a mirrored map (not for both).
    rewind_if_mirrored(&mut out.indices, &host.r.to_homogeneous());

    // Self-check: never emit a non-watertight cut; defer to the exact kernel.
    crate::exact_topology::strict_closed_mesh(&out).then_some((out, stats))
}

/// Put the box's faces across `axis` back where the file has them, where storing
/// them in f32 moved them by no more than `rounding`.
fn restore_faces(host_f: &mut Mesh, axis: usize, half: f64, rounding: f64) {
    for p in host_f.positions.chunks_exact_mut(3) {
        let authored = half.copysign(f64::from(p[axis]));
        if (f64::from(p[axis]) - authored).abs() <= rounding {
            p[axis] = authored as f32;
        }
    }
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
        // `rect_fast` takes no more, but below every pair is looked at first.
        if param.openings.len() > MAX_FAST_OPENINGS {
            return None;
        }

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
        let mut host_f = rotate_mesh_into_frame(mesh, &rt, &eff_center);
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

        // How far storing the mesh in f32 can move the host's faces.
        let (low, high) = mesh.bounds();
        let rounding = flush_band_at(f64::from(low.coords.amax().max(high.coords.amax())));

        // Opening boxes in F with the in-bounds + through-cut handling.
        let mut openings: Vec<Opening> = Vec::with_capacity(param.openings.len());
        for op in &param.openings {
            let turn = rt * op.r;
            let map = signed_permutation_map(&turn, 1.0e-3)?;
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
            // In-bounds: the opening must lie within the wall on the in-face axes; an
            // overrun is a partial intersection where box-clamp ≠ exact mesh-intersect.
            for i in 0..3 {
                if i == pen {
                    continue;
                }
                let tol = host.half[i] * 0.01 + 1.0e-4;
                if cf[i] - half_f[i] < -host.half[i] - tol
                    || cf[i] + half_f[i] > host.half[i] + tol
                {
                    return None;
                }
            }
            // Cut the box AS AUTHORED (it is reconciled to equal the opening void), moving
            // only an end that is on a host face (`clear_host_faces`). The earlier
            // full-thickness override over-cut multi-prism openings (each authored box is
            // a thin slice; extending each to the full thickness removes too much).
            openings.push(Opening::new(cf, half_f, &turn, &map, pen));
        }

        // An opening drawn as two boxes, one behind the other. The later stages cut
        // it as one and leave the wall's faces off the grid, where the file has them.
        if touch(&openings) {
            return None;
        }

        let faces: [(f64, f64); 3] = std::array::from_fn(|k| host_faces((hmn[k], hmx[k]), host.half[k], rounding));
        let Settled { mut boxes, moved, exact } =
            settle_tilt(&openings, &(faces.map(|f| f.0), faces.map(|f| f.1)), &(hmn, hmx));
        // Where the tilt moves an end, hand on no wall that this stage can cut with
        // every opening lengthened, and do hand on one that it cannot cut like that
        // if the moved ends open too much.
        let longer = if moved {
            let all: Vec<Faces> = openings.iter().map(Opening::lengthened).collect();
            cut_boxes(&host_f, host, &all)
        } else {
            None
        };
        if !exact && longer.is_none() {
            return None;
        }
        // Axes on which storage may have moved a host face onto or past a floor.
        let mut unclear = [false; 3];
        for (opening, (bmin, bmax)) in openings.iter().zip(&mut boxes) {
            let pen = opening.pen;
            (bmin[pen], bmax[pen]) = clear_host_faces((bmin[pen], bmax[pen]), (hmn[pen], hmx[pen]), faces[pen]);
            if bmin.iter().chain(bmax.iter()).any(|v| !v.is_finite()) {
                return None;
            }
            unclear[pen] |= [bmin[pen], bmax[pen]].iter().any(|end| {
                end.abs() < host.half[pen] && [hmn[pen], hmx[pen]].iter().any(|face| (end - face).abs() <= rounding)
            });
        }
        // The result is stored around the wall's own centre, fine enough for both.
        for k in (0..3).filter(|&k| unclear[k]) {
            restore_faces(&mut host_f, k, host.half[k], rounding);
        }

        let (out, stats) = cut_boxes(&host_f, host, &boxes).or(longer)?;
        self.record_rect_fast(&stats);
        crate::rect_fast::param_record_fire();
        Some(out)
    }
}

#[cfg(test)]
#[path = "param_rect_tests.rs"]
mod tests;
