// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The frame-local void-cut chain every host reaches after stage A.

use super::super::admission::{admit_cutter, min_opening_volume, CutterRejection};
use super::super::{post, CutterKind, VoidContext};
use super::exact::{self, CutContext, ExactTail};
use super::rect_fast;
use crate::csg::{is_level_plate, ClippingProcessor};
use crate::program::openings::execute::Execution;
use crate::{Mesh, Point3, Vector3};

mod pose;
pub(in crate::router::voids) use pose::HostPose;

impl Execution {
    /// The frame-local chain: stage B (WallLocalFrame, facet weld, RectFast),
    /// then the exact tail (stage C) and its post passes (stage D), in the
    /// statement order below. `allow_local_frame` (#3641) caps the wall-frame
    /// recursion at one level.
    pub(in crate::router::voids) fn cut_in_frame(
        &self, mesh: Mesh, ctx: &VoidContext, element_id: u32,
        host_bounds_capture: ((f32, f32, f32), (f32, f32, f32)), allow_local_frame: bool,
    ) -> Mesh {
        self.cut_in_frame_with_axes(mesh, ctx, element_id, host_bounds_capture, allow_local_frame, None)
    }

    pub(super) fn cut_in_frame_with_axes(
        &self, mesh: Mesh, ctx: &VoidContext, element_id: u32,
        host_bounds_capture: ((f32, f32, f32), (f32, f32, f32)),
        allow_local_frame: bool, wall_axes: Option<[Vector3<f64>; 3]>,
    ) -> Mesh {
        // Capture the input triangle count so the per-host diagnostic can flag
        // the "cuts attempted but produced no change" case — the silent-no-op
        // signature when an opening box doesn't intersect the host mesh. The
        // WORLD-space host AABB (`host_bounds_capture`) is passed in from
        // `apply_void_context` (captured before the origin clear / frame
        // rotation), not recomputed here from the possibly local-framed `mesh`.
        let tris_before = mesh.triangle_count();
        if ctx.is_noop() {
            return mesh;
        }
        if allow_local_frame {
            if let Some(cut) = self.try_split_recess(&mesh, ctx, element_id, host_bounds_capture) {
                return cut;
            }
        }
        let original_host = mesh.clone(); // stray-shard sweep parity reference

        // LOCAL-FRAME CUT (issue #1167): a vertical wall rotated in plan is cut
        // in its own axis-aligned, origin-centred frame — where the exact
        // subtract is clean and f32-precise — then the result is rotated back.
        // The world-space tilted cut at large coordinates over-cuts and
        // fragments badly. Scoped to plan-rotated walls; everything else falls
        // through to the world path unchanged. Gated on `allow_local_frame`.
        if allow_local_frame {
            if let Some(cut) = self.cut_in_wall_frame(&mesh, ctx, element_id, host_bounds_capture) {
                return cut;
            }
        }

        // A turned wall, the only call with `allow_local_frame` off: Z is its thickness.
        let turned = wall_axes.is_some() || !allow_local_frame;
        let pocket_host = !turned && is_level_plate(&original_host);
        let clipper = ClippingProcessor::for_openings(pocket_host);
        // Every exit drains this clipper's reached failures exactly once,
        // including an unwind before the ordinary drain below.
        let kernel_failures = self.capture_failures(&clipper, element_id);
        // ROOT-CAUSE FIX (issue #1007, host #1112): correct f32 facet jitter on
        // the host triangle soup BEFORE the exact-kernel cut. A faceted-BREP
        // roof slope authored as ONE flat plane comes back from the f32 import
        // with adjacent facets ~0.09° non-coplanar. That jitter (a) splits the
        // slope into many one-triangle plane buckets in `consolidate_coplanar`
        // — a single-triangle bucket bypasses the CDT and is emitted as a 25:1
        // far-corner sliver fan — and (b) blocks clean coalescing of the cut
        // hole. Welding near-coplanar adjacent facets (≤0.15°, well below any
        // real roof pitch) to a single least-squares plane makes the slope
        // EXACTLY coplanar, so the cut emits one CDT-refined region (rim sliver
        // gone) with a clean opening hole. Deterministic + watertight + grid-
        // snapped; a no-op for already-planar extrusion hosts. The ordinary
        // router has already removed sub-grid SOURCE triangles before placement;
        // this whole-position-buffer weld does not replace that hygiene step or
        // promise clean output. Fresh cut candidates require path-specific
        // downstream handling (#4797).
        let mut result = crate::facet_weld::weld_near_coplanar_facets(&mesh);

        // RectFast: the analytic cut of an axis-aligned box host, on the welded
        // host and before the dense-host subdivision (see `rect_fast`).
        let pose = HostPose::with_world_bounds(&mesh, turned, wall_axes, host_bounds_capture);
        if let Some(fast) =
            rect_fast::try_cut(self, &result, &mesh, ctx, element_id, host_bounds_capture, &pose)
        {
            return fast;
        }
        let cut_all = rect_fast::refused_for_a_cavity(self, &result, &mesh, ctx, host_bounds_capture, &pose);

        let unsplit_triangles = result.triangle_count();
        result = exact::prepare::refine_dense_host(result, ctx, pocket_host);

        let (min, max) = result.bounds();
        let (wall_min, wall_max) = (min.cast::<f64>(), max.cast::<f64>());

        let wall_valid = !result.is_empty()
            && result.positions.iter().all(|&v| v.is_finite())
            && result.triangle_count() >= 4;

        if !wall_valid {
            self.record_incomplete_cut();
            return result;
        }

        // NOTE: there is deliberately NO per-element CSG operation budget here.
        // The BSP-era `MAX_CSG_OPERATIONS = 10` cap silently skipped the 11th+
        // opening (it `continue`d past BOTH the exact subtract AND the #635 AABB
        // fallback), which is exactly the regression `csg_void_test::
        // many_tessellated_box_openings_are_all_cut` pins (history: #413/#439).
        // On the unified exact path every opening is a cheap box-vs-host cut, so
        // a budget-skipped opening is a correctness bug, not a perf guard.

        let prepared = exact::prepare::cutters(self, ctx, (wall_min, wall_max), &original_host, &pose);

        // DISJOINT-CUTTER BATCHING: group cutters whose pad-inflated AABBs are
        // pairwise disjoint and subtract each group in ONE conforming arrangement
        // (`ClippingProcessor::subtract_mesh_many`). Sequential per-opening
        // subtraction re-arranges the (growing) host once per cutter, and each
        // intermediate f64→f32→snap round-trip re-jitters carve vertices off
        // shared planes so cut N+1 re-cracks what cut N reconciled (many-void
        // walls' compounding open edges, the 16-void slab's ~3.5 s cost). Batching
        // admits only openings passing the SAME guards as the sequential loop plus
        // per-component watertightness (#2176). Singletons and any group whose
        // batched cut fails its guards — or the kernel conformity gate
        // (`subtract_mesh_many` rejects a group whose N-ary arrangement left an
        // unrecovered constraint) — fall through to the per-opening sequential
        // loop below with its full #635 fallback / engulf / redundant-void machinery.
        let tail = ExactTail::new(result, unsplit_triangles, &prepared, cut_all);
        let (result, host_mutated) = tail.run(CutContext {
            execution: self, clipper: &clipper, wall_min, wall_max, pose: &pose,
            original_host: &original_host,
            #[cfg(feature = "csg_manifold_gate")]
            unextended_rectangles: &prepared.unextended_rectangles,
        }, ctx);

        // NOTE (issue #635): the clipping planes from `IfcBooleanClippingResult`
        // are already applied by `BooleanClippingProcessor::process` during
        // `process_element` — the post-clip mesh is the *input* to this
        // function. Re-clipping here was a leftover from before that
        // processor existed; for `IfcPolygonalBoundedHalfSpace` it actively
        // *broke* gable walls, because `extract_half_space_plane` discards
        // the polygonal bound and the resulting unbounded plane chops off
        // the gable peak. Voids alone are applied here.

        post::finish(
            result,
            post::PostContext {
                execution: self,
                kernel_failures,
                ctx,
                element_id,
                tris_before,
                host_bounds_capture,
                wall_min,
                wall_max,
                original_host: &original_host,
                host_mutated,
                pocket_host,
            },
        )
    }

    // Both operands now share one frame. Do this before wall rotation,
    // cap extension or #635 bounds fallback.
    fn try_split_recess(
        &self,
        host: &Mesh,
        ctx: &VoidContext,
        element_id: u32,
        bounds: ((f32, f32, f32), (f32, f32, f32)),
    ) -> Option<Mesh> {
        if !super::super::flat_contact::split_recess(host, ctx) {
            return None;
        }
        // Match exact batch admission before the shared shell, union or
        // per-layer path can subtract an otherwise filtered opening.
        let [CutterKind::DiagonalRectangular(cutter, _)] = ctx.openings.as_slice() else { return None };
        let floor = min_opening_volume(self.tessellation_quality);
        match admit_cutter(cutter, host.bounds(), floor) {
            Ok(_) if !super::super::admission::below_split_floor(cutter, floor) => {}
            // Neither the rotated bounds nor cap extension may promote
            // a filtered recess into a cut on the exact retry (#14853).
            Ok(_) | Err(CutterRejection::BelowVolumeFloor) => {
                self.record_incomplete_cut();
                return Some(host.clone());
            }
            Err(_) => return None,
        }
        let (candidate, effects) = crate::telemetry_transaction::capture(|| exact_split_recess(host, cutter, floor));
        let cut = candidate?;
        effects.commit();
        self.record_host_cut_effect(element_id, host.triangle_count(), cut.triangle_count(),
            ctx.rect_opening_count(), bounds);
        Some(cut)
    }
}

/// #14853. General exact subtraction must see the authored depth, including
/// when the cutter only grazes a short finish. Remove the internal interface
/// first so coincident shell faces cannot be mistaken for a penetration.
fn exact_split_recess(host: &Mesh, cutter: &Mesh, floor: f64) -> Option<Mesh> {
    use crate::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
    use super::super::aligned_bodies::shell;
    let closed = |mesh: &Mesh| {
        !mesh.is_empty()
            && EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::Reject).strictly_paired()
            && EdgeLedger::build(mesh, VertexKey::GridMul(1e3), Degenerate::SkipTriangle).directed_closed()
    };
    crate::resource::check_current().ok()?;
    let parts: Vec<_> = EdgeLedger::closed_shell_ranges(host)?.into_iter()
        .map(|range| shell(host, &host.indices[range])).collect();
    if !closed(cutter) || parts.iter().any(|part| signed_volume(part) <= 0.0) {
        return None;
    }
    let original = signed_volume(host);
    let tool = signed_volume(cutter).abs();
    let slack = crate::kernel::mesh_bridge::SNAP_GRID * crate::mesh_check::surface_area(host)?;
    if !(original > 0.0 && tool >= floor && tool.is_finite()) {
        return None;
    }
    // A grazing cavity has no intersection loop on the skin. Keep the
    // original vertices where the two shells share a whole interface.
    if let Some(skin) = super::super::prism_cut::interface_patch::without_shared_quad(host) {
        if let Some(result) = enclosed_cut(&skin, cutter, floor) {
            return Some(result);
        }
    }
    let subtract = |part: &Mesh| {
        crate::resource::check_current().ok()?;
        let clipper = ClippingProcessor::new();
        let outcome = clipper.subtract_mesh(part, cutter);
        crate::resource::check_current().ok()?;
        if clipper.failure_count() != 0 {
            return None;
        }
        match outcome {
            crate::csg::GroupCut::Cut(result) if closed(&result) => {
                let remaining = signed_volume(&result);
                let removed = signed_volume(part) - remaining;
                (remaining > 0.0 && removed > 0.0 && removed <= tool + slack).then_some(result)
            }
            other if other.found_no_overlap() => Some(part.clone()),
            _ => None,
        }
    };
    let clipper = ClippingProcessor::new();
    if let Ok(exterior) = clipper.union_meshes(&parts) {
        if clipper.failure_count() == 0 && closed(&exterior)
            && (signed_volume(&exterior) - original).abs() <= slack
        {
            if let Some(result) = enclosed_cut(&exterior, cutter, floor).or_else(|| subtract(&exterior)) {
                return Some(result);
            }
        }
    }
    // Partial contact can leave a seam in the union. Difference distributes
    // over these two touching bodies. Never extend either end of the tool.
    let mut result = Mesh::new();
    for part in parts {
        result.merge(&subtract(&part)?);
    }
    let removed = original - signed_volume(&result);
    (removed >= -slack && removed <= tool + slack).then_some(result)
}

/// The prism stage still has world-framed cutters. Match the host-frame
/// wrapper before testing the cavity and restore the host origin on return.
pub(super) fn shared_cavity(execution: &Execution, host: &Mesh, ctx: &VoidContext) -> Option<Mesh> {
    if !super::super::flat_contact::split_recess(host, ctx) {
        return None;
    }
    let mut skin = super::super::prism_cut::interface_patch::without_shared_quad(host)?;
    let CutterKind::DiagonalRectangular(tool, _) = ctx.openings[0].translated(host.origin) else {
        return None;
    };
    skin.origin = [0.0; 3];
    let mut cut = enclosed_cut(&skin, &tool, min_opening_volume(execution.tessellation_quality))?;
    cut.origin = host.origin;
    Some(cut)
}

/// #14853: a tilted box can lie entirely within the wall, with just one
/// edge within rounding distance of the skin. Difference then consists
/// of the exterior and an inward-wound cavity, with no interface faces.
/// A centre inside plus strict separation from every exterior triangle
/// proves containment of the connected box, even on an inset finish.
fn enclosed_cut(skin: &Mesh, cutter: &Mesh, floor: f64) -> Option<Mesh> {
    use crate::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
    crate::resource::check_current().ok()?;
    if cutter.indices.len() != 36 || skin.origin != cutter.origin
        || EdgeLedger::closed_shell_ranges(cutter)?.len() != 1
    {
        return None;
    }
    // A rotated box can exceed the tier floor in bounds alone.
    let volume = signed_volume(cutter);
    if !volume.is_finite() || volume.abs() < floor || signed_volume(skin) <= volume.abs() {
        return None;
    }
    let mut cavity = cutter.clone();
    if let Some(shift) = skin_clearance(skin, cutter)? {
        // Bound the stored translation too. Keeping each displacement
        // within g/16 of the common shift limits relative deformation of
        // any pair of vertices to g/8, even across f32 exponent boundaries.
        let grid = crate::kernel::mesh_bridge::SNAP_GRID;
        for p in cavity.positions.chunks_exact_mut(3) {
            let before = Vector3::new(p[0], p[1], p[2]).cast::<f64>();
            for k in 0..3 {
                p[k] = (before[k] + shift[k]) as f32;
            }
            let actual = Vector3::new(p[0], p[1], p[2]).cast::<f64>() - before;
            if actual.norm() >= grid || (actual - shift).norm() > grid / 16.0 {
                return None;
            }
        }
        // A second grazing plane, or a displacement lost at f32 precision.
        if skin_clearance(skin, &cavity)?.is_some() {
            return None;
        }
    }
    let (lo, hi) = cavity.bounds();
    let centre = Point3::from((lo.coords.cast::<f64>() + hi.coords.cast::<f64>()) * 0.5);
    if !super::super::geom::point_inside_mesh_agreed(skin, centre)? {
        return None;
    }
    if volume > 0.0 {
        for tri in cavity.indices.chunks_exact_mut(3) {
            tri.swap(1, 2);
        }
        for n in &mut cavity.normals {
            *n = -*n;
        }
    }
    let mut result = skin.clone();
    result.merge(&cavity);
    let removed = signed_volume(skin) - signed_volume(&result);
    let tolerance = crate::kernel::mesh_bridge::SNAP_GRID * crate::mesh_check::surface_area(cutter)?;
    (removed > 0.0 && (removed - volume.abs()).abs() <= tolerance
        && [VertexKey::BitsZeroFolded, VertexKey::GridMul(1e3)].into_iter().all(|key| {
            EdgeLedger::build(&result, key, Degenerate::Reject).strictly_paired()
        })).then_some(result)
}

/// Ignore triangles disjoint along a coordinate axis. For every other
/// triangle require the whole cutter behind its supporting plane. Allow
/// only an isolated grazing point or edge to round onto the skin, never
/// a flush face. Move the box rigidly by less than one kernel grid step
/// to separate that edge, then certify separation again at stored precision.
fn skin_clearance(skin: &Mesh, cutter: &Mesh) -> Option<Option<Vector3<f64>>> {
    let grid = crate::kernel::mesh_bridge::SNAP_GRID;
    let (lo, hi) = cutter.bounds();
    let vertex = |mesh: &Mesh, i: u32| {
        Vector3::from(std::array::from_fn::<_, 3, _>(|k| f64::from(mesh.positions[3 * i as usize + k])))
    };
    let mut shift = None;
    let mut nearest = f64::INFINITY;
    for tri in skin.indices.chunks_exact(3) {
        let points = [tri[0], tri[1], tri[2]].map(|i| vertex(skin, i));
        if (0..3).any(|k| points.iter().all(|p| p[k] < f64::from(lo[k]))
            || points.iter().all(|p| p[k] > f64::from(hi[k]))) {
            continue;
        }
        let [a, b, c] = points;
        let normal = (b - a).cross(&(c - a)).try_normalize(super::super::NORMALIZE_EPSILON)?;
        let mut grazing = Vec::new();
        for &i in &cutter.indices {
            let p = vertex(cutter, i);
            let distance = (a - p).dot(&normal);
            if !distance.is_finite() || distance < -0.5 * grid {
                return None;
            }
            if distance <= grid * 0.0625 {
                if !grazing.contains(&p) {
                    grazing.push(p);
                    if grazing.len() > 2 {
                        return None;
                    }
                }
                if distance < nearest {
                    nearest = distance;
                    shift = Some(normal * (distance - grid * 0.25));
                }
            }
        }
    }
    Some(shift)
}

#[cfg(test)]
#[path = "cavity_tests.rs"]
mod cavity_tests;
