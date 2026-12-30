// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! WallLocalFrame (stage B, first): cut a plan-rotated wall in its own
//! axis-aligned, origin-centred frame. Retry on shared planes for split
//! openings, open results or chips from a grazing cutter. The
//! frame recursion runs the frame-local chain again with
//! `allow_local_frame: false` (#3641).

use super::super::flush::recess_face_tol;
use super::super::frame_snap;
use super::super::geom::{
    bounds_are_the_box, box_in_frame, is_axis_aligned_direction, mesh_to_frame,
    rotate_mesh_from_frame, wall_frame_from_depth,
};
use super::super::local_frame::{
    dominant_horizontal_normal, host_thickness_wall_frame, qualified_wall_frame,
    vertical_depth_wall_frame,
};
use super::super::{CutterKind, VoidContext, NORMALIZE_EPSILON, WALL_NORMAL_DEPTH_COS};
use crate::mesh_check::triangle_shape;
use crate::program::openings::execute::Execution;
use crate::{GeometryRouter, Mesh, Point3, Vector3};
use nalgebra::Matrix3;

const MAX_CUT_VOLUME_CHANGE: f64 = 1.0 / 1000.0;
const MAX_SHEET_VOLUME_LOSS: f64 = 1.0 / 200.0;

type WallFrame = ([Vector3<f64>; 3], Vector3<f64>, (Point3<f32>, Point3<f32>));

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
        let (axes, center, (mn, mx)) = self.wall_frame(mesh, ctx)?;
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
        if misses_host(&host_local, &local_ctx.merged_openings, snap_tolerance) {
            let triangles = mesh.triangle_count();
            // The boxes this stage would have cut are the frame's: the world
            // context holds no `Rectangular` cutter by construction (see
            // `wall_frame_axes`), so it always counted none.
            self.record_host_cut_effect(
                element_id, triangles, triangles, local_ctx.rect_opening_count(), host_world_bounds,
            );
            return Some(mesh.clone());
        }
        let mut touching = frame_snap::touching_openings(&host_local, &local_ctx.openings, snap_tolerance);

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
        // #14697: even a closed ordinary cut can have a sheet between
        // two caps. Keep it as the volume reference and fallback.
        let split = frame_snap::split_boxes(&local_ctx.openings, snap_tolerance);
        let has_split = !split.indices.is_empty();
        let result_local = self
            .cut_in_frame(host_local, &local_ctx, element_id, host_world_bounds, false);
        // Rotation-only positions retain the far centre in `Mesh::origin`.
        let mut result = rotate_mesh_from_frame(&result_local, &frame, &center_point);
        // #5635: retry an open cut on shared planes, retaining the 0.1%
        // volume guard for ordinary cuts. For frame-relative storage,
        // check closure after rotation and degenerate cleanup (#5739).
        let closed = if frame_relative {
            frame_snap::closed_as_emitted(&result)
        } else {
            frame_snap::closed_and_consistently_wound(&result_local)
        };
        // Slivers of a closed cut by an opening that only touches the host:
        // `Some` when that cut is retried too.
        let first_slivers =
            (closed && !touching.is_empty()).then(|| triangle_shape(&result_local).slivers).filter(|&n| n > 0);
        if !result_local.positions.is_empty() && (has_split || !closed || first_slivers.is_some()) {
            let first_volume = frame_snap::enclosed_volume(&result_local);
            // Only the kept run may leave a diagnostics record.
            let diag_first = self.split_off(diag_before);
            // Rebuilt rather than kept from above: the clean path pays nothing.
            let mut host_snapped = mesh_to_frame(mesh, &axes, center);
            // Snap grazing cutters together with the split halves, otherwise
            // the repaired doorway can leave chips on another host face.
            touching.extend_from_slice(&split.indices);
            let only = closed.then_some(touching.as_slice());
            let snapped_ctx = frame_snap::snapped_context(&mut host_snapped, &local_ctx, only, snap_tolerance);
            let retry = self.cut_in_frame(
                host_snapped,
                &snapped_ctx,
                element_id,
                host_world_bounds,
                false,
            );
            let retry_volume = frame_snap::enclosed_volume(&retry);
            // A different opening may have been skipped on both attempts.
            // Only a new give-up or a blocked seam disqualifies a sheet repair.
            let failed = has_split
                && ((!diag_first.incomplete_since(0) && self.gave_up_since(diag_before))
                    || blocked(&retry, &split));
            // A verified repair can remove a sheet worth 0.43% of the wall.
            // Keep the ordinary guard for increases and for closure alone.
            let allowance = if has_split && !failed && retry_volume.abs() < first_volume.abs() {
                MAX_SHEET_VOLUME_LOSS
            } else {
                MAX_CUT_VOLUME_CHANGE
            };
            let same_cut = (retry_volume - first_volume).abs()
                <= allowance * first_volume.abs().max(retry_volume.abs());
            let fewer_slivers = || first_slivers.is_none_or(|n| triangle_shape(&retry).slivers < n);
            // Never prefer a torn wall to a closed retry of the same volume.
            let accepted = if !same_cut || (closed && failed) || !fewer_slivers() {
                None
            } else if frame_relative {
                let emitted = rotate_mesh_from_frame(&retry, &frame, &center_point);
                frame_snap::closed_as_emitted(&emitted).then_some(emitted)
            } else {
                frame_snap::closed_and_consistently_wound(&retry)
                    .then(|| rotate_mesh_from_frame(&retry, &frame, &center_point))
            };
            if let Some(emitted) = accepted {
                if failed {
                    self.check_retained_seam(diag_before, element_id, &retry, &split);
                }
                result = emitted;
            } else {
                self.restore(diag_before, diag_first);
                // Only the retained cut can make the outer strategies retry.
                self.check_retained_seam(diag_before, element_id, &result_local, &split);
            }
        }
        Some(result)
    }

    fn check_retained_seam(&self, mark: usize, element_id: u32, kept: &Mesh, split: &frame_snap::SplitBoxes) {
        if !blocked(kept, split) || self.gave_up_since(mark) {
            return;
        }
        self.record_incomplete_cut();
        crate::diag::diag_warn!(
            { target: "ifc_lite_geometry::router::voids", element_id = element_id,
              "voids: could not verify a sheet-free cut for touching opening boxes" }
            else {
                #[cfg(any(debug_assertions, test))]
                eprintln!("Unverified touching opening cut for host #{element_id}");
            }
        );
        let _ = element_id; // Logging compiles out of release builds without tracing.
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(in crate::router::voids) fn wall_frame(&self, mesh: &Mesh, ctx: &VoidContext) -> Option<WallFrame> {
        // Most hosts never need a wall frame. Scan the stored positions on the
        // first use, then share those bounds with the frame and closure checks.
        let stored_bounds = std::cell::LazyCell::new(|| mesh.bounds());
        let axes = self.wall_frame_axes(mesh, ctx, || *stored_bounds)?;
        let (mn, mx) = *stored_bounds;
        let mid = |a: f32, b: f32| ((a + b) * 0.5) as f64;
        let center = Vector3::new(mid(mn.x, mx.x), mid(mn.y, mx.y), mid(mn.z, mx.z));
        Some((axes, center, (mn, mx)))
    }

    /// The #1167 wall frame `[run, height, normal]` for a plan-rotated wall
    /// whose openings can all be expressed in it, else `None` (the host keeps
    /// the world path). Translation-invariant, so it gives the same answer for a
    /// world-stored host and a local-frame one (#5739).
    #[cfg_attr(target_arch = "wasm32", inline(never))]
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
        // A box extruded upwards, or without an authored depth, carries the
        // wall normal on one of its other axes. Those qualify the host as a
        // thin wall too, as the selectors for larger turns do (#14569).
        let turned_frame = |op: &CutterKind| {
            let depth = op.cutter().depth()?;
            if !is_axis_aligned_direction(&depth) {
                return (depth.z.abs() <= 0.2).then(|| wall_frame_from_depth(depth)).flatten();
            }
            let CutterKind::DiagonalRectangular(cutter, frame) = op else { return None };
            if !frame.is_axis_aligned() || bounds_are_the_box(cutter) {
                return None;
            }
            if host_turned_with(&depth) {
                return wall_frame_from_depth(depth);
            }
            [frame.cross_a, frame.cross_b]
                .into_iter()
                .find(host_turned_with)
                .and_then(|normal| qualified_wall_frame(mesh, normal))
        };
        let horizontal_axes = ctx.merged_openings.iter().find_map(turned_frame);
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
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::router::voids) fn openings_in_frame(ctx: &VoidContext, axes: &[Vector3<f64>; 3], center: Vector3<f64>) -> Option<VoidContext> {
    let z = Vector3::new(0.0, 0.0, 1.0);
    let mut local_openings: Vec<CutterKind> = Vec::with_capacity(ctx.merged_openings.len());
    for op in &ctx.merged_openings {
        let opening = op.cutter();
        // An AABB-only `Rectangular` opening has no mesh to carry into the frame.
        let cutter = opening.mesh()?;
        let (lmn, lmx, fills_bounds) = box_in_frame(cutter, axes, center)?;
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
        // (#1259 review), by any angle (#14569). Only a clean box that fills
        // its bounds in the wall frame may take the fast rectangular cut;
        // everything else — brep/curved voids and frame-misaligned boxes
        // alike — keeps its exact (un-rotated, centred) mesh for the subtract.
        if opening.frame().is_some() && fills_bounds {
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

fn misses_host(host: &Mesh, openings: &[CutterKind], snap_tolerance: f64) -> bool {
    let (host_min, host_max) = host.bounds();
    // A gap transverse to a rectangular cutter's depth survives cap
    // extension. Keep the original wall when every cutter misses by
    // more than the cut grid and frame-snap tolerances, since the exact
    // path can quantize even the uncut wall.
    let margin = snap_tolerance.max(crate::kernel::mesh_bridge::SNAP_GRID);
    openings.iter().all(|opening| {
        let CutterKind::Rectangular(min, max, Some(depth)) = opening else {
            return false;
        };
        (0..3).any(|axis| {
            depth[axis] == 0.0
                && (max[axis] + margin < f64::from(host_min[axis])
                    || min[axis] - margin > f64::from(host_max[axis]))
        })
    })
}

// A small off-centre opening can miss both centroids of a wall face.
// Clip the actual triangles to the interior of the joined boxes instead.
fn blocked(mesh: &Mesh, split: &frame_snap::SplitBoxes) -> bool {
    split.spans.iter().any(|&(lo, hi)| super::exact::prepare::host_face_inside_opening(mesh, lo, hi))
}

#[cfg(test)]
#[test]
fn refused_retry_marks_only_a_still_blocked_opening_14697() {
    // Keep a narrow off-centre window away from either triangle centroid.
    let opening = |z0, z1| CutterKind::Rectangular(
        Point3::new(0.1, 0.1, z0), Point3::new(0.2, 0.2, z1), Some(Vector3::z()),
    );
    let tol = frame_snap::frame_snap_tolerance(300.0);
    let split = frame_snap::split_boxes(&[opening(-1.0, 0.0), opening(tol / 2.0, 1.0)], tol);
    for (left, obstructed) in [(0.0, true), (0.3, false)] {
        let kept = GeometryRouter::make_box_mesh(
            Point3::new(left, 0.0, -0.15), Point3::new(3.0, 3.0, 0.15),
        );
        let execution = Execution::new(crate::TessellationQuality::default());
        let before = execution.mark();
        let original = execution.split_off(before);
        execution.record_incomplete_cut(); // rejected speculative attempt
        execution.restore(before, original);
        execution.check_retained_seam(before, 14697, &kept, &split);
        assert_eq!(execution.gave_up_since(before), obstructed);
    }
}
