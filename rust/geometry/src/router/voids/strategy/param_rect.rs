// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! ParamRect (stage A, after partitioning): analytic box-minus-boxes cut in the
//! host's placement frame when the parametrics were captured and reconcile.

use super::super::geom::{
    rotate_mesh_from_frame, rotate_mesh_into_frame, rotate_point, signed_permutation_map, thin_axis,
};
use super::super::{hygiene, RectParam};
use super::{Cut, VoidContext};
use crate::math::aabb::Aabb3;
use crate::math::winding::rewind_if_mirrored;
use crate::program::openings::execute::Execution;
use crate::rect_fast::own_planes::{self, Own, OwnPlanes};
use crate::{Mesh, Point3, Vector3};
use nalgebra::Matrix3;

#[path = "param_rect_boxes.rs"]
mod boxes;
use boxes::{f64_max, f64_min, overlaps, padded_boxes_in_place, Cutter};

/// Flag-gated, origin-aware (handles both world and local-frame meshes).
pub(super) fn try_cut(execution: &Execution, host: &Mesh, ctx: &VoidContext) -> Option<Cut> {
    if !crate::rect_fast::param_enabled() {
        return None;
    }
    let mesh = execution.try_param_rect_cut(host, ctx)?;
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

/// How far a corner of a box lies off the box that is used for it in the host's frame,
/// along one axis: `turn` is taken to be the signed permutation `map`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn turned_off(turn: &Matrix3<f64>, map: &[(usize, f64); 3], half: &[f64; 3]) -> f64 {
    map.iter().enumerate().fold(0.0, |most, (i, &(axis, sign))| {
        let off: f64 = (0..3).map(|j| (turn[(i, j)] - if j == axis { sign } else { 0.0 }).abs() * half[j]).sum();
        f64_max(most, off)
    })
}

/// Whether `other` goes through the wall as `own` does, with the same sides up to `tol`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn in_line(own: &Cutter, other: &Cutter, tol: f64) -> bool {
    let (k, same) = (own.2, |a: f64, b: f64| (a - b).abs() <= tol);
    other.2 == k && (0..3).all(|i| i == k || (same(own.0[i], other.0[i]) && same(own.1[i], other.1[i])))
}

/// Whether every opening is cut with the ends it has in the file. `cut` are the boxes
/// after joining, aligning and lengthening. An end may only be missing there if another
/// opening with the same sides goes on from it.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn cut_as_authored(openings: &[Cutter], cut: &[Cutter], tol: f64) -> bool {
    let same = |a: f64, b: f64| (a - b).abs() <= tol;
    openings.iter().all(|own| {
        let k = own.2;
        let goes_on = |end: f64, from: fn(&Cutter) -> &[f64; 3]| {
            openings.iter().any(|other| in_line(own, other, tol) && same(from(other)[k], end))
        };
        cut.iter().any(|now| {
            in_line(own, now, tol)
                && now.0[k] <= own.0[k] + tol
                && own.1[k] <= now.1[k] + tol
                && (same(now.0[k], own.0[k]) || goes_on(own.0[k], |other| &other.1))
                && (same(now.1[k], own.1[k]) || goes_on(own.1[k], |other| &other.0))
        })
    })
}

/// How far `f32` storage can move a face of `mesh` off the authored box: the step of
/// the placed coordinates, and of the lengths they were made from, each with a
/// rounding on the way there and one on the way back.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn storage_rounding(mesh: &Mesh, host: &RectParam) -> f64 {
    let placed = mesh.positions.iter().fold(0.0f32, |m, c| m.max(c.abs()));
    let length = host.half.iter().fold(0.0, |m, &h| f64_max(m, 2.0 * h));
    (f64::from(placed) + length) * f64::from(f32::EPSILON)
}

/// Whether every triangle faces the same way with its corners at `placed`, in the world,
/// as with `on_grid` in the host's frame. A surface can close and still be folded: a corner
/// that moved across the opposite edge of its triangle keeps every edge paired.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn faces_as_before(indices: &[u32], on_grid: &[f32], placed: &[f32], r: &Matrix3<f64>) -> bool {
    let normal = |positions: &[f32], t: &[u32]| own_planes::normal(&own_planes::triangle(positions, t));
    // A mirroring frame turns every triangle round; the caller rewinds them all.
    let sense = r.determinant().signum();
    indices.chunks_exact(3).all(|t| {
        let n = normal(on_grid, t);
        let before = Vector3::from(rotate_point(r, n.x, n.y, n.z)) * sense;
        normal(placed, t).dot(&before) > 0.0
    })
}

/// The volume inside a closed surface (m³).
fn volume_within(indices: &[u32], positions: &[f64]) -> f64 {
    let corner = |i: u32| [0, 1, 2].map(|k| positions[i as usize * 3 + k]);
    let triangles: Vec<_> = indices.chunks_exact(3).map(|t| [corner(t[0]), corner(t[1]), corner(t[2])]).collect();
    crate::kernel::signed_volume::signed_volume_of(&triangles).abs()
}

/// A merged cut in the world, with its corners at `placed` instead of on the grid. Only
/// if the surface closes with them as it is, and no triangle turned over. `cut` is left as it was.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn placed_cut(cut: &mut Mesh, placed: &[f64], host: &RectParam) -> Result<Mesh, own_planes::OnGrid> {
    let on_grid = std::mem::replace(&mut cut.positions, placed.iter().map(|&c| c as f32).collect());
    let mut out = rotate_mesh_from_frame(cut, &host.r, &host.center);
    cut.positions = on_grid;
    if !crate::exact_topology::strict_closed_mesh(&out) {
        return Err("the surface does not close");
    }
    if !faces_as_before(&cut.indices, &cut.positions, &out.positions, &host.r) {
        return Err("a triangle turns over");
    }
    rewind_if_mirrored(&mut out.indices, &host.r.to_homogeneous());
    Ok(out)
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
        let (mut overhang, mut exact, same) = (false, true, own_planes::same(&host.half));
        for (slot, op) in authored.iter_mut().zip(&param.openings) {
            let turn = rt * op.r;
            let map = signed_permutation_map(&turn, 1.0e-3)?;
            exact &= turned_off(&turn, &map, &op.half) <= same;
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
        // As the file has them, before anything below joins, aligns or lengthens them.
        let openings = authored[..opening_count].to_vec();
        if overhang
            && !self.extend_overhanging_through_openings(mesh, host, &mut authored[..opening_count])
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
        let mut lines = [const { Vec::new() }; 3];
        let cut_f = crate::rect_fast::cut_on_grid(&host_f, &host_f, &boxes, 0.0, &mut stats, &mut lines)?;
        let mut merged = if overhang || boxes.len() < opening_count {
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
        if !matches!(*param.own.borrow(), Some(Err(_))) {
            let mut own = || -> Result<_, own_planes::OnGrid> {
                if !exact {
                    return Err("an opening is not along the wall");
                }
                // The joined boxes come first in `authored`, without the margin.
                if !cut_as_authored(&openings, &authored[..boxes.len()], same) {
                    return Err("an opening was lengthened, or aligned with another");
                }
                let planes = OwnPlanes::of(&lines, &bounds, host.half, storage_rounding(mesh, host), &openings)?;
                let placed = planes.place(&merged.positions)?;
                let mesh = placed_cut(&mut merged, &placed, host)?;
                Ok(Box::new(Own { mesh, volume: volume_within(&merged.indices, &placed), gap: planes.gap() }))
            };
            let own = own();
            param.own.replace(Some(own));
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
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn extend_overhanging_through_openings(
        &self,
        mesh: &Mesh,
        host: &RectParam,
        authored: &mut [Cutter],
    ) -> bool {
        let pose = super::inner::HostPose::new(mesh, false);
        let wall = (Point3::from(host.half.map(|h| -h)), Point3::from(host.half));
        for (lo, hi, axis) in authored {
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
            // padded_boxes supplies the crossing margin once.
            lo[k] = -host.half[k];
            hi[k] = host.half[k];
        }
        true
    }
}

#[cfg(test)]
#[path = "param_rect_tests.rs"]
mod tests;
