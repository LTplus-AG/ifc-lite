// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! ParamRect (stage A, after partitioning): the analytic box-minus-boxes cut in the host's
//! own placement frame, when the parametrics were captured and reconcile.

use super::super::geom::{
    rotate_mesh_from_frame, rotate_mesh_into_frame, rotate_point, signed_permutation_map, thin_axis,
};
use super::super::hygiene;
use super::{Cut, VoidContext};
use crate::math::aabb::Aabb3;
use crate::math::winding::rewind_if_mirrored;
use crate::program::openings::execute::Execution;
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
            let min: [f64; 3] = std::array::from_fn(|i| cf[i] - half_f[i]);
            let max: [f64; 3] = std::array::from_fn(|i| cf[i] + half_f[i]);
            if min.iter().chain(&max).any(|v| !v.is_finite()) {
                return None;
            }
            authored.push((min, max, pen));
        }

        let boxes = padded_boxes(authored, host.half)?;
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
        let merged = if boxes.len() < param.openings.len() {
            // Keep the conforming grid if merging the shared jamb would tear it.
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
}

type Bounds = ([f64; 3], [f64; 3]);

/// #14697 / #14843: join stacked boxes with matching in-face footprints in the
/// authored frame before any f32 conversion or face-cap extension, align any
/// remaining stepped joints inside the wall so rounding cannot split them across
/// a grid step, and extend only ends that lie on or outside a wall face so a
/// recess floor stays at its modelled depth. Defer a through cut paired with
/// a matching exterior solid at a wall face, or incompatible stepped joints.
fn padded_boxes(
    mut authored: Vec<([f64; 3], [f64; 3], usize)>,
    half: [f64; 3],
) -> Option<Vec<Bounds>> {
    let tol = crate::math::tol::OPENING_JOIN_EPS_M;
    let face_tol = 0.5 * crate::kernel::mesh_bridge::SNAP_GRID;
    // Tolerance is not transitive. Visit slices in sweep order with exact
    // geometric tie-breaks, independent of the order of IfcRelVoidsElement.
    authored.sort_unstable_by(|&(a, b, axis), &(c, d, other)| {
        let mut order = axis
            .cmp(&other)
            .then_with(|| crate::cmp_f64_nan_last(a[axis], c[other]));
        for k in 0..3 {
            order = order
                .then_with(|| crate::cmp_f64_nan_last(a[k], c[k]))
                .then_with(|| crate::cmp_f64_nan_last(b[k], d[k]));
        }
        order
    });
    let mut merged = Vec::with_capacity(authored.len());
    let mut i = 0;
    while i < authored.len() {
        let (mut lo, mut hi, axis) = authored[i];
        // Keep both extrema of each footprint edge. The outer hull alone
        // could hide a chain of small shifts whose total exceeds the tolerance.
        let (mut max_lo, mut min_hi) = (lo, hi);
        let mut j = i + 1;
        while j < authored.len() {
            let (a, b, other) = authored[j];
            let joint = hi[axis].min(b[axis]);
            if axis == other
                && (joint - lo[axis].max(a[axis])).abs() <= tol
                && (0..3).all(|k| {
                    k == axis
                        || (max_lo[k].max(a[k]) - lo[k].min(a[k]) <= tol
                            && hi[k].max(b[k]) - min_hi[k].min(b[k]) <= tol)
                })
            {
                if joint.abs() < half[axis] {
                    lo = std::array::from_fn(|k| lo[k].min(a[k]));
                    hi = std::array::from_fn(|k| hi[k].max(b[k]));
                    max_lo = std::array::from_fn(|k| max_lo[k].max(a[k]));
                    min_hi = std::array::from_fn(|k| min_hi[k].min(b[k]));
                    authored.remove(j);
                    // Re-scan from `i + 1`: the grown span can now touch an earlier
                    // unmerged slice in a 3+ box stack regardless of input order.
                    j = i + 1;
                    continue;
                }
                // #14843: AC20 through doors have a matching solid outside the
                // wall. The old two margins made this face joint defer. With
                // one margin it sits at the overlap threshold and can switch
                // the entire wall to a snapped cut. Preserve the later stages.
                if joint.abs() <= half[axis] + tol
                    && lo[axis].min(a[axis]) <= -half[axis] + tol
                    && hi[axis].max(b[axis]) >= half[axis] - tol
                {
                    return None;
                }
            }
            j += 1;
        }
        merged.push((lo, hi, axis));
        i += 1;
    }

    if !align_touching_planes(&mut merged, half, face_tol, tol) {
        return None;
    }

    let margin = 1.0e-4;
    Some(
        merged
            .into_iter()
            .map(|(mut lo, mut hi, axis)| {
                if lo[axis] <= -half[axis] + face_tol {
                    lo[axis] -= margin;
                }
                if hi[axis] >= half[axis] - face_tol {
                    hi[axis] += margin;
                }
                (lo, hi)
            })
            .collect(),
    )
}

/// Align interior meeting planes of stepped boxes stacked along the same
/// penetration axis within `tol`, so world-centre rounding cannot split a
/// shared plane across two `SNAP_GRID` steps and leave a thin wall layer.
///
/// Contacts are determined solely from the immutable original caps; each
/// connected contact group snaps to the midpoint of its original cap range,
/// keeping alignment order-independent and within `tol` of every original cap.
/// Returns `false` if any contact group cannot share one plane within `tol`,
/// would collapse/invert a box, or would cross two previously disjoint boxes,
/// so the caller defers deterministically to the exact kernel.
fn align_touching_planes(
    boxes: &mut [([f64; 3], [f64; 3], usize)],
    half: [f64; 3],
    face_tol: f64,
    tol: f64,
) -> bool {
    fn find(parent: &mut [usize], mut x: usize) -> usize {
        while parent[x] != x {
            parent[x] = parent[parent[x]];
            x = parent[x];
        }
        x
    }

    let n = boxes.len();
    if n < 2 {
        return true;
    }
    let node_count = 2 * n;
    let mut parent: Vec<usize> = (0..node_count).collect();

    // Build contact edges from immutable original coordinates only.
    for (a, &(lo_a, hi_a, axis)) in boxes.iter().enumerate() {
        if hi_a[axis].abs() >= half[axis] - face_tol {
            continue;
        }
        for (b, &(lo_b, hi_b, other)) in boxes.iter().enumerate() {
            if a == b
                || axis != other
                || lo_b[axis].abs() >= half[axis] - face_tol
                || (hi_a[axis] - lo_b[axis]).abs() > tol
            {
                continue;
            }
            let in_face_overlap = (0..3).all(|k| {
                k == axis || (lo_a[k] < hi_b[k] - tol && lo_b[k] < hi_a[k] - tol)
            });
            if in_face_overlap {
                let ra = find(&mut parent, 2 * a + 1);
                let rb = find(&mut parent, 2 * b);
                if ra != rb {
                    parent[rb] = ra;
                }
            }
        }
    }

    // Aggregate immutable original cap ranges per connected contact group.
    let mut groups = vec![(f64::INFINITY, f64::NEG_INFINITY, 0usize); node_count];
    let mut roots = vec![0usize; node_count];
    for (i, &(lo, hi, axis)) in boxes.iter().enumerate() {
        for (node, coord) in [(2 * i, lo[axis]), (2 * i + 1, hi[axis])] {
            let root = find(&mut parent, node);
            roots[node] = root;
            let group = &mut groups[root];
            group.0 = group.0.min(coord);
            group.1 = group.1.max(coord);
            group.2 += 1;
        }
    }

    // Validate every connected group before mutating any box.
    let mut planes = vec![None; node_count];
    for (plane_slot, &(min_c, max_c, count)) in planes.iter_mut().zip(&groups) {
        if count < 2 {
            continue;
        }
        let plane = 0.5 * (min_c + max_c);
        if (plane - min_c).abs() > tol || (max_c - plane).abs() > tol {
            return false;
        }
        *plane_slot = Some(plane);
    }

    let aligned = |node: usize, orig: f64| planes[roots[node]].unwrap_or(orig);
    for (a, &(lo_a, hi_a, axis)) in boxes.iter().enumerate() {
        let new_lo_a = aligned(2 * a, lo_a[axis]);
        let new_hi_a = aligned(2 * a + 1, hi_a[axis]);
        if new_lo_a >= new_hi_a {
            return false;
        }
        for (b, &(lo_b, hi_b, other)) in boxes.iter().enumerate() {
            if a == b || axis != other || hi_a[axis] > lo_b[axis] {
                continue;
            }
            let in_face_overlap = (0..3).all(|k| {
                k == axis || (lo_a[k] < hi_b[k] - tol && lo_b[k] < hi_a[k] - tol)
            });
            if in_face_overlap && new_hi_a > aligned(2 * b, lo_b[axis]) {
                return false;
            }
        }
    }

    for (i, entry) in boxes.iter_mut().enumerate() {
        let axis = entry.2;
        if let Some(plane) = planes[roots[2 * i]] {
            entry.0[axis] = plane;
        }
        if let Some(plane) = planes[roots[2 * i + 1]] {
            entry.1[axis] = plane;
        }
    }
    true
}

/// #14843: adjacent footprints match within 1 µm, but the two ends do not.
/// A chain cannot swallow the rear step, even when its middle box comes first.
#[test]
fn stacked_recess_footprints_are_order_independent() {
    let mid = 0.5 * crate::kernel::mesh_bridge::SNAP_GRID;
    let half = [0.75, 0.1, 0.75];
    for drift in [0.8e-6, -0.8e-6] {
        let slice = |x, y, end| ([x, y, -0.5], [0.5, end, 0.5], 1);
        let a = slice(mid - 0.4e-6, -0.1, -0.08);
        let b = slice(a.0[0] + drift, -0.08, -0.06);
        let c = slice(b.0[0] + drift, -0.06, -0.04);
        let orders = [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]];
        for order in orders {
            let boxes = padded_boxes(order.to_vec(), half).unwrap();
            assert_eq!(boxes.len(), 2);
            assert_eq!(boxes[0].0[0], a.0[0].min(b.0[0]));
            assert_eq!(boxes[0].1, b.1);
            assert_eq!(boxes[1], (c.0, c.1));
        }
    }
}
