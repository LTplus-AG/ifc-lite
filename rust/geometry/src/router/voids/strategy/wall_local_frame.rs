// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! WallLocalFrame (stage B, first): cut a plan-rotated wall in its own
//! axis-aligned, origin-centred frame, on snapped operands when two openings
//! almost meet, and retrying once on them when the first cut comes back open or
//! an opening only touches the host. The frame recursion runs the frame-local
//! chain again with `allow_local_frame: false` (#3641).

use super::super::flush::recess_face_tol;
use super::super::frame_snap;
use super::super::geom::{
    bounds_are_the_box, is_axis_aligned_direction, mesh_to_frame,
    project_aabb_in_frame, rotate_mesh_from_frame, wall_frame_from_depth,
};
use super::super::local_frame::{
    dominant_horizontal_normal, host_thickness_wall_frame, vertical_depth_wall_frame,
};
use super::super::{CutterKind, VoidContext, NORMALIZE_EPSILON, WALL_NORMAL_DEPTH_COS};
use crate::mesh_check::triangle_shape;
use crate::program::openings::execute::Execution;
use crate::{GeometryRouter, Mesh, Point3, Vector3};
use nalgebra::Matrix3;

/// Relative volume by which snapping alone may leave more wall: it moves faces
/// by micrometres.
const SAME_VOLUME: f64 = 1.0e-4;

#[cfg(test)]
#[path = "touching_openings_tests.rs"]
mod touching_openings_tests;

impl Execution {
    /// Cut a plan-rotated wall's openings in the wall's own axis-aligned,
    /// origin-centred frame (issue #1167). Returns `None` (caller uses the
    /// world path) unless the wall is rotated in plan and every opening carries
    /// a cutter mesh. The wall normal comes from an opening's non-axis-aligned,
    /// ~horizontal depth axis; else from vertical strips' frames (#3977); else,
    /// when no opening authors a depth at all, from the host's own thickness
    /// axis (#5410).
    ///
    /// In the wall frame the host and its openings are axis-aligned and near the
    /// origin, so the exact subtract runs in the clean, f32-precise regime a
    /// straight wall enjoys — clean-box openings even reclassify to the
    /// watertight `rect_fast` path. Curved / brep openings keep their mesh and
    /// are subtracted there too. The result is rotated back; the orthonormal,
    /// origin-centred round-trip is identity for untouched geometry. Recurses
    /// into [`Self::cut_in_frame`] with `allow_local_frame: false` (#3641).
    pub(super) fn cut_in_wall_frame(
        &self,
        mesh: &Mesh,
        ctx: &VoidContext,
        element_id: u32,
        host_world_bounds: ((f32, f32, f32), (f32, f32, f32)),
    ) -> Option<Mesh> {
        // Most hosts never need a wall frame. Scan the stored positions on the
        // first use, then share those bounds with the frame and closure checks.
        let stored_bounds = std::cell::LazyCell::new(|| mesh.bounds());
        let axes = self.wall_frame_axes(mesh, ctx, || *stored_bounds)?;
        let (mn, mx) = *stored_bounds;
        let center = Vector3::new(
            ((mn.x + mx.x) * 0.5) as f64,
            ((mn.y + mx.y) * 0.5) as f64,
            ((mn.z + mx.z) * 0.5) as f64,
        );
        let host_local = mesh_to_frame(mesh, &axes, center);

        let local_ctx = openings_in_frame(ctx, &axes, center)?;
        // The WORLD magnitude (a local-frame host's origin folded in), so
        // the tolerance does not depend on the vertex frame (#5739). For a
        // world-frame host these are its own bounds, as before.
        let ((wx0, wy0, wz0), (wx1, wy1, wz1)) = host_world_bounds;
        let world_magnitude = [wx0, wy0, wz0, wx1, wy1, wz1]
            .iter()
            .fold(0.0_f64, |m, v| m.max((*v as f64).abs()));
        let snap_tolerance = frame_snap::frame_snap_tolerance(world_magnitude);
        let (host_min, host_max) = host_local.bounds();
        // A gap transverse to a rectangular cutter's depth survives cap
        // extension. Keep the original wall when every cutter misses by
        // more than the cut grid and frame-snap tolerances, since the exact
        // path can quantize even the uncut wall.
        let margin = snap_tolerance.max(crate::kernel::mesh_bridge::SNAP_GRID);
        if local_ctx.merged_openings.iter().all(|opening| {
            let CutterKind::Rectangular(min, max, Some(depth)) = opening else {
                return false;
            };
            (0..3).any(|axis| {
                depth[axis] == 0.0
                    && (max[axis] + margin < f64::from(host_min[axis])
                        || min[axis] - margin > f64::from(host_max[axis]))
            })
        }) {
            let triangles = mesh.triangle_count();
            // The boxes this stage would have cut are the frame's: the world
            // context holds no `Rectangular` cutter by construction (see
            // `wall_frame_axes`), so it always counted none.
            self.record_host_cut_effect(
                element_id, triangles, triangles, local_ctx.rect_opening_count(), host_world_bounds,
            );
            return Some(mesh.clone());
        }
        let touching = frame_snap::touching_openings(&host_local, &local_ctx.openings, snap_tolerance);

        // Forward the WORLD host bounds captured before this rotation so the
        // diagnostic reports world coords, not wall-frame (rotated/centred) ones.
        let diag_before = self.mark();
        // Whether the host reached us stored relative to a per-element origin
        // (the wasm default): `apply_void_context` then cleared that origin, so
        // the world bounds it passed differ from the stored ones. A world-frame
        // host has identical bounds and keeps its established closure test.
        let frame_relative = host_world_bounds != ((mn.x, mn.y, mn.z), (mx.x, mx.y, mx.z));
        let frame = Matrix3::from_columns(&axes);
        let center_point = Point3::from(center);
        // The cut as it is emitted, rotated back, when it is closed. For a
        // frame-relative host the closure is judged on that emitted mesh, after
        // the degenerate-triangle hygiene. Stored that way, a cut can be closed
        // on the frame's grid only through µm slivers that hygiene then drops
        // (#5739). The world frame's test is unchanged, so its output is too.
        let closed_emitted = |cut: &Mesh| {
            if frame_relative {
                let emitted = rotate_mesh_from_frame(cut, &frame, &center_point);
                frame_snap::closed_as_emitted(&emitted).then_some(emitted)
            } else {
                frame_snap::closed_and_consistently_wound(cut)
                    .then(|| rotate_mesh_from_frame(cut, &frame, &center_point))
            }
        };
        let cut_snapped = |mut host: Mesh, only: Option<&[usize]>| {
            let mut openings = local_ctx.openings.clone();
            frame_snap::snap_to_frame_planes(&mut host, &mut openings, only, snap_tolerance);
            let merged_openings = GeometryRouter::merge_rectangular_openings(&openings);
            let ctx = VoidContext { merged_openings, openings, param: None, bool2d: None };
            self.cut_in_frame(host, &ctx, element_id, host_world_bounds, false)
        };
        // Openings authored face to face that storage moved apart are cut
        // snapped first. Cut as stored, the wall between the two faces can stay
        // as a sheet across the opening, and that cut is closed, so the closure
        // test below never sends it to the retry. A snapped cut that is open or
        // lost an opening is dropped, and its exact work is not counted: the
        // cut as stored gets the budget it would have had alone.
        let mut snapped_is_open = false;
        let snapped = frame_snap::openings_nearly_touch(&local_ctx.openings, snap_tolerance).then(|| {
            let budget = crate::kernel::budget::snapshot_counters();
            let cut = cut_snapped(host_local.clone(), None);
            #[cfg(test)]
            let cut = touching_openings_tests::tamper(self, &host_local, cut);
            crate::kernel::budget::restore_counters(budget);
            let effects = self.split_off(diag_before);
            let emitted = closed_emitted(&cut);
            snapped_is_open = emitted.is_none();
            let volume = frame_snap::enclosed_volume(&cut);
            emitted.filter(|_| !effects.lost_a_cut()).map(|emitted| (emitted, volume, effects))
        }).flatten();
        let result_local = self
            .cut_in_frame(host_local, &local_ctx, element_id, host_world_bounds, false);
        // Rotation-only positions retain the far centre in `Mesh::origin`.
        let mut result = rotate_mesh_from_frame(&result_local, &frame, &center_point);
        // #5635: the operands arrive as f32 WORLD positions, so in the frame one
        // authored face can land on dozens of depth values micrometres apart and
        // the cut keeps T-junction seams along them. Only when the cut came back
        // open (and not empty), cut again on operands whose coincident planes are
        // snapped back onto one value. Keep the retry only if it is strictly
        // closed and removed the same material as the first cut to within 0.1%
        // (a retry whose cut silently failed returns the whole host). A cut that
        // is already closed is not touched, so it stays byte-identical. The
        // host itself need not be closed: an extruded voided profile carries
        // T-junctions of its own that the cut consolidates away.
        //
        // One closed cut is retried too: that of an opening which only touches
        // the host (`frame_snap::touching_openings`) and left slivers. The same
        // storage noise makes the opening bite a few micrometres into a face
        // it was authored on, and the cut is closed with the chips in it. That
        // retry must also come back with fewer slivers, by the census measure:
        // snapping a cut that was clean only moves its faces.
        let closed = if frame_relative {
            frame_snap::closed_as_emitted(&result)
        } else {
            frame_snap::closed_and_consistently_wound(&result_local)
        };
        // The snapped cut must remove at least what the cut as stored removes: a
        // whole host is closed too. An open or damaged cut is no measure.
        if let Some((emitted, volume, effects)) = snapped {
            let stored_failed =
                (!closed && !result_local.positions.is_empty()) || self.lost_a_cut_since(diag_before);
            if stored_failed || volume <= frame_snap::enclosed_volume(&result_local) * (1.0 + SAME_VOLUME) {
                self.restore(diag_before, effects);
                return Some(emitted);
            }
        }
        // Slivers of a closed cut by an opening that only touches the host:
        // `Some` when that cut is retried too.
        let first_slivers =
            (closed && !touching.is_empty()).then(|| triangle_shape(&result_local).slivers).filter(|&n| n > 0);
        if !result_local.positions.is_empty() && ((!closed && !snapped_is_open) || first_slivers.is_some()) {
            let first_volume = frame_snap::enclosed_volume(&result_local);
            // Only the kept run may leave a diagnostics record.
            let diag_first = self.split_off(diag_before);
            // Rebuilt rather than kept from above: the clean path pays nothing.
            let host = mesh_to_frame(mesh, &axes, center);
            // A closed cut snaps only the openings that touch, so the snap
            // cannot close a thin slot elsewhere in the host. An open cut's
            // retry snaps them all, as it always has, unless that very cut
            // was made above and came back open.
            let only = first_slivers.is_some().then_some(touching.as_slice());
            let retry = cut_snapped(host, only);
            let retry_volume = frame_snap::enclosed_volume(&retry);
            let same_cut = (retry_volume - first_volume).abs()
                <= 1.0e-3 * first_volume.abs().max(retry_volume.abs());
            let fewer_slivers = || first_slivers.is_none_or(|n| triangle_shape(&retry).slivers < n);
            let accepted = if same_cut && fewer_slivers() { closed_emitted(&retry) } else { None };
            if let Some(emitted) = accepted {
                result = emitted;
            } else {
                self.restore(diag_before, diag_first);
            }
        }
        Some(result)
    }

    /// The #1167 wall frame `[run, height, normal]` for a plan-rotated wall
    /// whose openings can all be expressed in it, else `None` (the host keeps
    /// the world path). Translation-invariant, so it gives the same answer for a
    /// world-stored host and a local-frame one (#5739).
    fn wall_frame_axes(
        &self,
        mesh: &Mesh,
        ctx: &VoidContext,
        stored_bounds: impl Fn() -> (Point3<f32>, Point3<f32>),
    ) -> Option<[Vector3<f64>; 3]> {
        if ctx.merged_openings.is_empty() {
            return None;
        }
        // Define the wall frame from the first opening whose depth is a
        // genuinely rotated, ~horizontal axis. Axis-aligned walls find none and
        // keep their (unchanged) world path. A box within `cos(1°)` of the axes
        // whose bounds are not the box was classified diagonal for that
        // reason (#11321). It seeds the frame only when the host is turned
        // with it: the host must sit closer to the axes of the box's frame
        // than to the world's. A box turned in a wall on the axes would
        // otherwise turn the wall off them, and its recess would no longer
        // start on the face it was authored on. The host must also line up
        // with the box to the recess face tolerance over its run: a box
        // turned 0.2 degrees against a 0.5 degree wall left the host 14 mm
        // off its own faces in that frame, and the cut tore it.
        let host_normal = std::cell::OnceCell::new();
        let host_turned_with = |depth: &Vector3<f64>| {
            let normal = host_normal.get_or_init(|| {
                dominant_horizontal_normal(mesh).and_then(|n| n.try_normalize(NORMALIZE_EPSILON))
            });
            match (normal, depth.try_normalize(NORMALIZE_EPSILON)) {
                (Some(normal), Some(depth)) => {
                    let turn = normal.cross(&depth).norm();
                    turn < off_axis(normal) && host_lines_up(stored_bounds(), &depth, turn)
                }
                _ => false,
            }
        };
        let rotated_depth = |op: &CutterKind| {
            let depth = op.cutter().depth()?;
            let near_axis_box = || matches!(op, CutterKind::DiagonalRectangular(mesh, frame)
                if frame.is_axis_aligned() && !bounds_are_the_box(mesh));
            (!is_axis_aligned_direction(&depth) || (near_axis_box() && host_turned_with(&depth)))
                .then_some(depth)
        };
        let horizontal_axes = ctx
            .merged_openings
            .iter()
            .filter_map(rotated_depth)
            .find(|d| d.z.abs() <= 0.2)
            .and_then(wall_frame_from_depth);
        let axes = match horizontal_axes {
            Some(axes) => axes,
            None => vertical_depth_wall_frame(mesh, &ctx.merged_openings)
                .or_else(|| host_thickness_wall_frame(mesh, &ctx.merged_openings))?,
        };

        // AABB-only `Rectangular` openings can't be rotated into the frame; a
        // plan-rotated wall never has them (they'd be diagonal), so bail.
        if ctx.merged_openings.iter().any(|op| matches!(op, CutterKind::Rectangular(..))) {
            return None;
        }
        Some(axes)
    }
}

/// Whether a host turned `turn` (a sine) off the unit `depth` stays within
/// the recess face tolerance, as the flush extension reads it, over its run:
/// the horizontal diagonal of its bounds, which no run along the wall exceeds.
fn host_lines_up((min, max): (Point3<f32>, Point3<f32>), depth: &Vector3<f64>, turn: f64) -> bool {
    let bounds = [min.cast::<f64>(), max.cast::<f64>()];
    let size = bounds[1] - bounds[0];
    let extent = size.abs().dot(&depth.abs());
    turn * size.x.hypot(size.y) <= recess_face_tol(&bounds, depth, extent)
}

/// The sine of the angle between the unit `dir` and its nearest world axis:
/// the norm of its two other components, exact for the tiny turns that
/// `1 - max²` would cancel away.
fn off_axis(dir: &Vector3<f64>) -> f64 {
    let a = dir.abs();
    let nearest = if a.x >= a.y && a.x >= a.z { 0 } else if a.y >= a.z { 1 } else { 2 };
    (0..3).filter(|&k| k != nearest).map(|k| dir[k] * dir[k]).sum::<f64>().sqrt()
}

/// The merged openings re-expressed in the wall frame `axes` around `center`,
/// each reclassified there without changing its authored depth. `None` when
/// an opening has no cutter mesh to carry into the frame.
fn openings_in_frame(ctx: &VoidContext, axes: &[Vector3<f64>; 3], center: Vector3<f64>) -> Option<VoidContext> {
    let z = Vector3::new(0.0, 0.0, 1.0);
    let mut local_openings: Vec<CutterKind> = Vec::with_capacity(ctx.merged_openings.len());
    for op in &ctx.merged_openings {
        let opening = op.cutter();
        // An AABB-only `Rectangular` opening has no mesh to carry into the frame.
        let cutter = opening.mesh()?;
        let (lmn, lmx) = project_aabb_in_frame(cutter, axes, center)?;
        let in_frame =
            |v: Vector3<f64>| Vector3::new(v.dot(&axes[0]), v.dot(&axes[1]), v.dot(&axes[2]));
        // The cutter's own penetration (depth) axis expressed in the wall
        // frame. Drives both the alignment test and — for the exact fallback
        // — the cap-extension direction, which MUST stay faithful to THIS
        // cutter: hardcoding the wall normal would push a misaligned
        // opening's flush/short cap along the wrong axis and carve the wrong
        // prism (#1270 review).
        let frame_depth = opening.depth().map(in_frame);
        // Whether THIS opening's own oriented box is axis-aligned in the
        // wall frame. The frame is seeded from the FIRST rotated opening
        // (#1167); a second opening tilted differently *in plane* is NOT
        // axis-aligned here, so projecting its frame AABB would over-cut it
        // (#1259 review). Only a clean box whose full frame aligns with the
        // wall frame may take the fast rectangular cut; everything else —
        // brep/curved voids and frame-misaligned boxes alike — keeps its
        // exact (un-rotated, centred) mesh for the subtract.
        let frame_aligned = opening.frame().is_some_and(|frame| frame.is_axis_aligned_in(axes));
        if frame_aligned {
            // Preserve THIS cutter's authored penetration axis. The new
            // #3977 selector also admits vertically extruded strips, whose
            // local depth is +Y rather than the wall normal (+Z). Extending
            // those along +Z would turn a partial-thickness vertical slot
            // into a full-through cut. An inferred box axis carries no such
            // intent and must retain the established wall-normal fallback.
            // A cutter authored along the wall normal itself keeps +Z too:
            // handing the rectangular cut an antiparallel (-Z) depth flips
            // its cap extension and tears the host (rvt01 #10191 census).
            let rect_depth = match opening.authored_depth() {
                Some(_) if frame_depth.is_some_and(|d| d.z.abs() < WALL_NORMAL_DEPTH_COS) => frame_depth,
                _ => Some(z),
            };
            local_openings.push(CutterKind::Rectangular(lmn, lmx, rect_depth));
        } else {
            let mesh_local = mesh_to_frame(cutter, axes, center);
            // Keep this cutter's true depth in the frame; fall back to the
            // wall normal (+Z) only when the opening carried no direction.
            let dir = frame_depth.unwrap_or(z);
            local_openings.push(CutterKind::NonRectangular(mesh_local, lmn, lmx, Some(dir)));
        }
    }
    Some(VoidContext {
        merged_openings: GeometryRouter::merge_rectangular_openings(&local_openings),
        openings: local_openings,
        // The local-frame recursion never re-captures the parametric cut
        // (issue #1209): it operates on already-classified openings, so the
        // analytic `param` / 2D paths are irrelevant here — defer to the exact
        // path.
        param: None,
        bool2d: None,
    })
}
