// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Frozen order of the void-cut stage chain (#8263, C2-7).
//!
//! The chain's order is part of the geometry-output and diagnostics contract
//! (`docs/architecture/mesh-determinism.md`), and before C2-7 nothing failed
//! when two stages traded places. Each test here uses a fixture on which the
//! two neighbours it guards give different observable results, so swapping or
//! dropping one turns it red:
//!
//! - VerticalRecess before the retryable chain on a tilted split-wall pocket;
//! - Partition before Sealed when a sibling body is preserved;
//! - ParamRect before Sealed on a host with a plan for its openings;
//! - Sealed before Prism and the frame-local cut;
//! - Partition before ParamRect on the untouched core of a two-body wall;
//! - ParamRect before Bool2d (both fixtures eligible on one host);
//! - malformed recut before the flap clip;
//! - a rejected frame retry restoring the first run's diagnostics;
//! - the coaxial union before the disjoint-batch plan;
//! - the touching-shell retry before the open-rim fallback.
//!
//! Idle has no place to pin: it accepts only a host whose openings all have
//! nothing left to remove, and Sealed never accepts such a host. The tests here
//! pin what it leaves alone.
//!
//! Not pinned here: the shard sweep's `host_mutated` gate. Forcing the sweep
//! always on or always off changes no output in this crate's tests, and no
//! host in the local corpus has a face the sweep would drop either way, so no
//! reachable fixture tells the two apart.

use super::super::*;
use crate::csg::CsgCensus;
use crate::profile::Profile2D;
use nalgebra::{Matrix4, Point2};

/// Runs its reset when dropped, so a test override never outlives the test,
/// even when an assertion panics.
struct ResetOnDrop(fn());

impl Drop for ResetOnDrop {
    fn drop(&mut self) {
        (self.0)()
    }
}

fn box_mesh(mn: [f64; 3], mx: [f64; 3]) -> Mesh {
    GeometryRouter::make_box_mesh(Point3::new(mn[0], mn[1], mn[2]), Point3::new(mx[0], mx[1], mx[2]))
}

fn mesh_cutter(mn: [f64; 3], mx: [f64; 3], depth: Option<Vector3<f64>>) -> CutterKind {
    let (lo, hi) = (Point3::new(mn[0], mn[1], mn[2]), Point3::new(mx[0], mx[1], mx[2]));
    CutterKind::NonRectangular(GeometryRouter::make_box_mesh(lo, hi), lo, hi, depth)
}

fn context(openings: Vec<CutterKind>) -> VoidContext {
    VoidContext {
        merged_openings: GeometryRouter::merge_rectangular_openings(&openings),
        openings,
        param: None,
        bool2d: None,
    }
}

/// The mesh without the faces whose normal points along `+axis`: an open host,
/// which is where the post passes stop commuting.
fn without_faces_facing(mesh: &Mesh, axis: usize) -> Mesh {
    let at = |i: u32| {
        let b = i as usize * 3;
        Vector3::new(mesh.positions[b] as f64, mesh.positions[b + 1] as f64, mesh.positions[b + 2] as f64)
    };
    let mut open = mesh.clone();
    open.indices = mesh
        .indices
        .chunks_exact(3)
        .filter(|t| {
            let n = (at(t[1]) - at(t[0])).cross(&(at(t[2]) - at(t[0])));
            n[axis] <= 0.99 * n.norm()
        })
        .flatten()
        .copied()
        .collect();
    open
}

#[cfg(not(any(feature = "csg_topology_gate", feature = "csg_manifold_gate")))]
fn same_mesh(a: &Mesh, b: &Mesh) -> bool {
    a.positions == b.positions && a.indices == b.indices
}

/// A 4 x 3 m plate, 0.2 m thick along z, through-cut by a 1 x 1 m opening
/// that BOTH the parametric box cut and the 2D re-extrude can take.
fn plate_with_both_fast_paths() -> (Mesh, VoidContext) {
    let rect = |x0: f64, y0: f64, x1: f64, y1: f64| {
        vec![Point2::new(x0, y0), Point2::new(x1, y0), Point2::new(x1, y1), Point2::new(x0, y1)]
    };
    let profile = Profile2D::new(rect(0.0, 0.0, 4.0, 3.0));
    let host = crate::extrusion::extrude_profile_watertight(&profile, 0.2, None).unwrap();
    let opening = CutterKind::Rectangular(
        Point3::new(1.0, 1.0, -0.5),
        Point3::new(2.0, 2.0, 0.7),
        Some(Vector3::z()),
    );
    let param_box = |center: [f64; 3], half: [f64; 3]| RectParam {
        r: Matrix3::identity(),
        center: Point3::new(center[0], center[1], center[2]),
        half,
    };
    let mut ctx = context(vec![opening]);
    ctx.param = Some(ParamRectCut {
        host: param_box([2.0, 1.5, 0.1], [2.0, 1.5, 0.1]),
        openings: vec![param_box([1.5, 1.5, 0.1], [0.5, 0.5, 0.1])],
        own: Default::default(),
    });
    ctx.bool2d = Some(bool2d_path::Bool2dCut {
        host_profile: profile,
        depth: 0.2,
        dir_sign: 1.0,
        wt: Matrix4::identity(),
        footprints: vec![rect(1.0, 1.0, 2.0, 2.0)],
        residual: None,
    });
    (host, ctx)
}

/// Sealed cavities are taken out before the cut in the host's frame, which
/// would otherwise handle both boxes in its cellular rectangular fast path.
#[test]
fn sealed_cavities_are_taken_out_before_the_host_frame_cut() {
    let host = box_mesh([-2.0, -2.0, -0.4], [2.0, 2.0, 0.0]);
    let rect = |x: f64, z0: f64, z1: f64| {
        CutterKind::Rectangular(Point3::new(x, -0.25, z0), Point3::new(x + 0.5, 0.25, z1), Some(Vector3::z()))
    };
    let ctx = context(vec![rect(-1.0, -0.3, -0.088), rect(0.5, -0.5, 0.1)]);
    let removed = |out: &Mesh| 4.0 * 4.0 * 0.4 - mesh_signed_volume(out).abs();
    let staged_router = GeometryRouter::new();
    let _staged = staged_router.cut_in_frame(host.clone(), &ctx, 1, world_host_bounds(&host), false);
    assert_eq!(staged_router.take_rect_fast_stats().fired, 1, "alone, the host-frame cut must take rect_fast");
    let out_router = GeometryRouter::new();
    let out = out_router.apply_void_context(host, &ctx, 1);
    assert_eq!(out_router.take_rect_fast_stats().fired, 0, "Sealed must take the cavity out before the host-frame cut");
    assert!(crate::exact_topology::strict_closed_mesh(&out));
    assert!((removed(&out) - 0.25 * (0.212 + 0.4)).abs() < 1e-3, "removed {}", removed(&out));
}

/// A plan captured for all the openings is used before any is taken out as a
/// cavity: the parametric cut is the only stage that records rect_fast stats.
#[test]
fn a_planned_cut_is_tried_before_sealed_cavities_14136() {
    crate::rect_fast::param_set_enabled_override(Some(true));
    let _reset = ResetOnDrop(|| crate::rect_fast::param_set_enabled_override(None));
    let (host, mut ctx) = plate_with_both_fast_paths();
    let enclosed = CutterKind::Rectangular(Point3::new(3.0, 1.0, 0.05), Point3::new(3.5, 1.5, 0.15), Some(Vector3::z()));
    ctx.openings.push(enclosed.clone());
    ctx.merged_openings.push(enclosed);
    let taken = |ctx: &VoidContext| {
        let router = GeometryRouter::new();
        router.apply_void_context(host.clone(), ctx, 1);
        router.take_rect_fast_stats().fired
    };
    assert_eq!(taken(&ctx), 1, "the parametric stage must cut first");
    (ctx.param, ctx.bool2d) = (None, None);
    assert!(prism_cut::sealed::split(&host, &ctx, Default::default()).is_some(), "the fixture has a cavity");
}

/// The plate with a second hole in its profile, and a second opening that lies
/// in that hole.
fn plate_with_an_idle_opening(other: CutterKind) -> (Mesh, VoidContext) {
    let (_, planned) = plate_with_both_fast_paths();
    let mut profile = planned.bool2d.unwrap().host_profile;
    let hole = [[3.0, 1.0], [3.0, 2.0], [3.5, 2.0], [3.5, 1.0]];
    profile.add_hole(hole.map(|[x, y]| Point2::new(x, y)).to_vec());
    let host = crate::extrusion::extrude_profile_watertight(&profile, 0.2, None).unwrap();
    let ctx = context(vec![other, mesh_cutter([3.0, 1.0, 0.0], [3.5, 2.0, 0.2], Some(Vector3::z()))]);
    assert_eq!(prism_cut::idle::idle(&host, &ctx), Some(vec![false, true]), "the fixture has an idle opening");
    (host, ctx)
}

fn run_stages(stages: &[strategy::HostStage], host: &Mesh, ctx: &VoidContext) -> (Vec<f32>, Vec<u32>) {
    let out = Execution::new(Default::default()).run_stages(stages, host.clone(), ctx, 1);
    (out.positions, out.indices)
}

/// Beside an opening that has to be cut, an idle one goes through the stages
/// with it: without it the cut of the other is a different one, which left two
/// walls of a local model open.
#[test]
fn an_idle_opening_beside_a_cut_changes_nothing_14136() {
    let (host, ctx) = plate_with_an_idle_opening(mesh_cutter([1.0, 1.0, -0.5], [2.0, 2.0, 0.7], Some(Vector3::z())));
    let without: Vec<_> = strategy::HOST_STAGES.retryable.into_iter().filter(|s| !matches!(s, strategy::HostStage::Idle)).collect();
    assert_eq!(run_stages(&strategy::HOST_STAGES.retryable, &host, &ctx), run_stages(&without, &host, &ctx));
    let shorter = ctx.without(&[false, true]);
    assert_ne!(run_stages(&without, &host, &ctx), run_stages(&without, &host, &shorter), "the fixture tells the two apart");
}

/// Beside a cavity it is left out: the host has nothing to cut, and keeps its
/// own triangles beside the cavity's twelve.
#[test]
fn an_idle_opening_beside_a_cavity_is_not_cut_14136() {
    let (host, ctx) = plate_with_an_idle_opening(mesh_cutter([1.0, 1.0, 0.05], [2.0, 2.0, 0.15], Some(Vector3::z())));
    let out = GeometryRouter::new().apply_void_context(host.clone(), &ctx, 1);
    assert_eq!(out.triangle_count(), host.triangle_count() + 12);
    assert!((mesh_signed_volume(&host).abs() - mesh_signed_volume(&out).abs() - 0.1).abs() < 1e-6);
}

/// A slab with a cavity whose other cut leaves an open seam (`!all_closed`):
/// the cavity stage drops its attempt and keeps the slab bit-identical to
/// running without the cavity stage, since a cavity added to an open shell
/// would be oriented outward as a solid.
#[test]
fn a_cut_that_leaves_a_tear_keeps_the_slab_as_without_the_cavity_stage_14136() {
    let profile = Profile2D::new(vec![
        Point2::new(-2.0, -2.0), Point2::new(2.0, -2.0), Point2::new(2.0, 1.2),
        Point2::new(1.2, 1.2), Point2::new(1.2, 2.0), Point2::new(-2.0, 2.0),
    ]);
    let mut host = crate::extrusion::extrude_profile_watertight(&profile, 0.4, None).unwrap();
    // Split the -X side face along its top edge (z = 0.4) at a midpoint lifted
    // 140 um (+Z): 1 grid unit on the 0.1 mm hairline grid (<= COLLINEAR_TOL =
    // 2, so `closed_enough_to_emit` admits the slab), yet past `SNAP_GRID`
    // (15.3 um) and `CONFORM_TOL` (100 um) so neither `close_dropped_slivers`
    // nor consolidation closes the seam. `Sealed::rejoin` then sees an open
    // result and must drop its attempt.
    let at = |m: &Mesh, i: u32| [0, 1, 2].map(|k| f64::from(m.positions[i as usize * 3 + k]));
    let is_left_top = |t: &[u32]| {
        let on_left = |i: u32| (at(&host, i)[0] + 2.0).abs() < 1.0e-5;
        let on_top = |i: u32| (at(&host, i)[2] - 0.4).abs() < 1.0e-5;
        t.iter().all(|&i| on_left(i)) && t.iter().filter(|&&i| on_top(i)).count() == 2
    };
    let t = host.indices.chunks_exact(3).position(is_left_top).expect("a -X side triangle on the top edge");
    let mut tri = [0, 1, 2].map(|k| host.indices[t * 3 + k]);
    while (at(&host, tri[2])[2] - 0.4).abs() < 1.0e-5 {
        tri.rotate_left(1);
    }
    let [a, b, c] = tri;
    let (pa, pb) = (at(&host, a), at(&host, b));
    let mid = Point3::new(-2.0, 0.5 * (pa[1] + pb[1]), 0.4 + 1.4e-4);
    let m = (host.positions.len() / 3) as u32;
    host.add_vertex(mid, -Vector3::x());
    host.indices[t * 3..t * 3 + 3].copy_from_slice(&[a, m, c]);
    host.add_triangle(m, b, c);

    let former = mesh_cutter([0.4, 0.3, 0.1], [0.9, 0.8, 0.3], Some(Vector3::z()));
    let shaft = mesh_cutter([-1.0, -1.0, -0.5], [-0.4, -0.4, 0.9], Some(Vector3::z()));
    let ctx = context(vec![shaft, former]);
    assert!(prism_cut::sealed::split(&host, &ctx, Default::default()).is_some(), "the fixture has a cavity");
    let without: Vec<_> = strategy::HOST_STAGES.retryable.into_iter().filter(|s| !matches!(s, strategy::HostStage::Sealed)).collect();
    let expected = Execution::new(Default::default()).run_stages(&without, host.clone(), &ctx, 1);
    assert!(!crate::exact_topology::strict_closed_mesh(&expected), "the fixture's cut leaves a tear");
    assert_eq!(run_stages(&strategy::HOST_STAGES.retryable, &host, &ctx), (expected.positions, expected.indices));
}

/// Partition holds a touching finish sibling while cutting the core: Sealed
/// must stay off while a sibling is preserved, or merging the sibling back
/// creates non-manifold shared edges that make outward orientation flip the
/// sealed cavity into added volume (#14136).
#[test]
fn partition_skips_sealed_while_sibling_is_preserved_14136() {
    use ifc_lite_core::{build_entity_index, EntityDecoder};
    let mut text = split_wall::wall_with_finish(
        [0.0; 2],
        0.5,
        2.274,
        split_wall::Recess::FromInterface,
        4.0,
    );
    for (from, to) in [
        ("#110=IFCCARTESIANPOINT((1.,0.2,2.))", "#110=IFCCARTESIANPOINT((1.,0.1,1.))"),
        ("#111=IFCAXIS2PLACEMENT3D(#110,#15,#17)", "#111=IFCAXIS2PLACEMENT3D(#110,#14,#17)"),
        ("#120=IFCCARTESIANPOINT((0.5,0.5))", "#120=IFCCARTESIANPOINT((0.,0.))"),
        ("'Recess',#121,1.0,1.0", "'Recess',#121,0.5,0.1"),
        ("#123=IFCEXTRUDEDAREASOLID(#122,#11,#14,0.012)", "#123=IFCEXTRUDEDAREASOLID(#122,#11,#14,0.5)"),
    ] {
        assert!(text.contains(from), "{from}");
        text = text.replace(from, to);
    }
    let mut decoder = EntityDecoder::with_index(&text, build_entity_index(&text));
    let router = GeometryRouter::with_units(&text, &mut decoder);
    let wall = decoder.decode_by_id(100).unwrap();
    let voids: rustc_hash::FxHashMap<u32, Vec<u32>> = [(100, vec![200])].into_iter().collect();
    let mut mesh = router.process_element_with_voids(&wall, &mut decoder, &voids).unwrap();
    let verdict = crate::orient_mesh_outward_verdict(&mut mesh);
    let volume = mesh_signed_volume(&mesh);
    assert!(
        verdict.all_closed,
        "partitioned wall must stay closed after orientation (vol={volume:.4})",
    );
    assert!(
        (volume - 2.5190).abs() < 0.005,
        "expected ~2.5190 m³ after orientation, got {volume:.4} m³",
    );
}

/// ParamRect is tried before Bool2d: on a host both can cut, the parametric
/// cut is the one emitted (it is the only stage that records rect_fast stats).
#[test]
fn param_rect_is_tried_before_bool2d() {
    // Force the parametric stage on, whatever IFC_LITE_RECT_PARAM or
    // IFC_LITE_RECT_FAST say, so this test can never pass by skipping.
    crate::rect_fast::param_set_enabled_override(Some(true));
    let _reset = ResetOnDrop(|| crate::rect_fast::param_set_enabled_override(None));
    let (host, ctx) = plate_with_both_fast_paths();
    let router = GeometryRouter::new();
    // The fixture is sensitive: on its own, the 2D route accepts this host.
    let bool2d = router.try_staged_bool2d(&host, ctx.bool2d.as_ref().unwrap(), 1);
    assert!(bool2d.is_some(), "the 2D route must accept the fixture on its own");
    router.take_rect_fast_stats();
    let out = router.apply_void_context(host, &ctx, 1);
    assert_eq!(router.take_rect_fast_stats().fired, 1, "the parametric stage must cut first");
    assert!(crate::exact_topology::strict_closed_mesh(&out));
    let removed = 4.0 * 3.0 * 0.2 - mesh_signed_volume(&out).abs();
    assert!((removed - 0.2).abs() < 1e-3, "removed {removed}");
}

#[allow(dead_code)] // The shared IFC fixture also serves integration and manifold-only tests.
#[path = "../../../tests/voids_common/split_wall.rs"]
mod split_wall;

/// Authored core and finish meshes, classified together. Offer the specified
/// item's own parametric proof to make both competing stage decisions observable.
fn split_wall_stages(router: &GeometryRouter, content: &str, param_item: usize) -> (Mesh, Mesh, VoidContext) {
    use ifc_lite_core::{build_entity_index, EntityDecoder};
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let wall = decoder.decode_by_id(100).unwrap();
    let opening = decoder.decode_by_id(200).unwrap();
    let parts = router.process_element_with_submeshes(&wall, &mut decoder).unwrap().sub_meshes;
    let [core, finish]: [crate::mesh::SubMesh; 2] = parts.try_into().expect("two authored wall bodies");
    assert_eq!((core.geometry_id, finish.geometry_id), (63, 67));
    let mut ctx = crate::program::openings::context(&wall, &[200], router, &mut decoder).unwrap();
    ctx.param = Some(ParamRectCut {
        host: router.parametric_rect_probe_all(&wall, &mut decoder).unwrap()[param_item],
        openings: router.parametric_rect_probe_all(&opening, &mut decoder).unwrap(),
        own: Default::default(),
    });
    (core.mesh, finish.mesh, ctx)
}

fn full_face_recess() -> String {
    // Cover the whole contact face so ParamRect also emits a closed solid.
    split_wall::wall_with_finish([0.0; 2], 0.5, 2.274, split_wall::Recess::FromInterface, 4.0)
        .replace("#110=IFCCARTESIANPOINT((1.,0.2,2.))", "#110=IFCCARTESIANPOINT((0.,0.2,3.))")
        .replace("#120=IFCCARTESIANPOINT((0.5,0.5))", "#120=IFCCARTESIANPOINT((2.,1.5))")
        .replace("'Recess',#121,1.0,1.0", "'Recess',#121,4.,3.")
}

/// #11423 / #14843: a flush recess on the finish no longer shaves the core
/// through ParamRect's face margin; when a parametric opening does cut the
/// core, Partition still preserves the untouched core before ParamRect runs.
#[test]
fn partition_preserves_the_core_before_param_rect() {
    crate::rect_fast::param_set_enabled_override(Some(true));
    let _reset = ResetOnDrop(|| crate::rect_fast::param_set_enabled_override(None));
    let router = GeometryRouter::with_scale(1.0);
    let (core, _, mut ctx) = split_wall_stages(&router, &full_face_recess(), 0);
    assert!(
        router.try_param_rect_cut(&core, &ctx).is_none(),
        "flush recess outside the core must not shave the contact face",
    );
    // Offer a parametric window that penetrates the core while Partition's
    // classified opening still leaves the core untouched, so swapping the two
    // stages stays observable.
    let param = ctx.param.as_mut().unwrap();
    let mut window = param.openings[0];
    window.center = param.host.center;
    window.half = [0.5, 0.5, param.host.half[1]];
    param.openings = vec![window];
    let analytic = router.try_param_rect_cut(&core, &ctx).expect("ParamRect must accept on its own");
    let removed = mesh_signed_volume(&core).abs() - mesh_signed_volume(&analytic).abs();
    assert!((removed - 0.2).abs() < 0.001, "the unpartitioned cut removed {removed} m³");
    router.take_rect_fast_stats();

    let out = router.apply_void_context(core.clone(), &ctx, 100);
    assert_eq!(router.take_rect_fast_stats().fired, 0, "the untouched core must bypass the analytic cut");
    assert_eq!(out.positions, core.positions);
    assert_eq!(out.indices, core.indices);
    assert_eq!(out.origin, core.origin);
}

/// A positive manifold-gated cut intentionally stays on the combined host.
#[cfg(not(feature = "csg_manifold_gate"))]
#[test]
fn partition_continues_the_selected_finish_at_param_rect() {
    crate::rect_fast::param_set_enabled_override(Some(true));
    let _reset = ResetOnDrop(|| crate::rect_fast::param_set_enabled_override(None));
    let router = GeometryRouter::with_scale(1.0);
    let content = split_wall::wall_with_finish([0.0; 2], 0.5, 2.274, split_wall::Recess::FromInterface, 4.0);
    let (core, finish, ctx) = split_wall_stages(&router, &content, 1);
    let mut wall = Mesh::new();
    wall.merge(&core);
    wall.merge(&finish);
    assert!(router.try_param_rect_cut(&wall, &ctx).is_none());
    assert!(router.try_param_rect_cut(&finish, &ctx).is_some());
    router.take_rect_fast_stats();

    let out = router.apply_void_context(wall, &ctx, 100);
    assert_eq!(router.take_rect_fast_stats().fired, 1, "only the selected finish takes ParamRect");
    assert!((mesh_signed_volume(&out).abs() - 2.532).abs() < 0.0001);
}

/// A prism trims an extended core back to the authored box. The flush recess
/// left on that box must re-enter partitioning as a single residual opening.
#[test]
fn prism_residual_restarts_at_partition() {
    if !prism_cut::enabled() {
        // The flag is process-wide and read once. Exercise the enabled path in
        // isolation when the parent test run is forcing exact subtraction.
        let this_test = std::thread::current();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", this_test.name().unwrap()])
            .env("IFC_LITE_PRISM_CUT", "1")
            .status().unwrap();
        assert!(status.success());
        return;
    }
    let router = GeometryRouter::with_scale(1.0);
    let content = split_wall::wall_with_finish([0.0; 2], 0.5, 2.274, split_wall::Recess::FromInterface, 4.0);
    let (_, _, mut ctx) = split_wall_stages(&router, &content, 0);
    let core = ctx.param.take().unwrap().host;
    let [x, y, z] = core.half;
    let in_wall = |min, max| geom::rotate_mesh_from_frame(&box_mesh(min, max), &core.r, &core.center);
    let host = in_wall([-x, -y, -z], [x + 1.0, y, z]);
    let blade = in_wall([x, -y - 0.1, -z - 0.1], [x + 2.0, y + 0.1, z + 0.1]);
    let (min, max) = blade.bounds();
    let center = core.center.coords;
    let trim = CutterKind::NonRectangular(blade, min.cast::<f64>() + center, max.cast::<f64>() + center, Some(Vector3::z()));
    ctx.openings.insert(0, trim);
    ctx.merged_openings = GeometryRouter::merge_rectangular_openings(&ctx.openings);
    let (trimmed, rest) = router.try_prism_cut(&host, &ctx).expect("the prism trims the extension");
    let rest = rest.expect("the flush recess is the residual");
    assert_eq!(rest.openings.len(), 1);
    assert_eq!(trimmed.triangle_count(), 12, "the trim restores a complete cuboid");
    assert!((mesh_signed_volume(&trimmed).abs() - 2.4).abs() < 0.0001);
    let out = router.apply_void_context(host, &ctx, 100);
    assert_eq!(out.origin, trimmed.origin);
    assert_eq!(out.positions, trimmed.positions);
    assert_eq!(out.indices, trimmed.indices);
}

/// Two recesses across the interface of three touching solids. There is no
/// world-coordinate rebase in this near-origin fixture. The manifold gate's
/// rejected cut needs the closed-shell retry before #635 opens the rim.
#[cfg(feature = "csg_manifold_gate")]
#[test]
fn split_shell_recess_retries_before_the_open_rim_fallback_10512() {
    use ifc_lite_core::{build_entity_index, EntityDecoder};
    use split_wall::{analytic_volume, wall, Recess};

    for recess in [Recess::FromInterface, Recess::ToInterfaceAtTop] {
        let content = wall([0.0, 0.0], 0.0, 2.137, recess);
        let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
        let voids = crate::void_index_from_content(&content, &mut decoder);
        let entity = decoder.decode_by_id(100).unwrap();
        let router = GeometryRouter::with_scale(1.0);
        let cut = router.process_element_with_voids(&entity, &mut decoder, &voids).unwrap();
        assert!(crate::exact_topology::strict_closed_mesh(&cut), "{recess:?}: the exact retry closes the recess floor");
        assert!((mesh_signed_volume(&cut).abs() - analytic_volume()).abs() < 0.0005,
            "{recess:?}: the recess removes only the 12 mm finish");
        assert!(router.take_csg_failures().is_empty(), "{recess:?}: the successful retry clears the rejected attempt");
    }
}

/// The exact tail's post passes run recut -> flap clip after vertex
/// canonicalization, so the expected result is composed here from the same passes
/// in the frozen order. On an OPEN host with top and one end missing, a gap that is
/// not flat and so is not capped for the cut (#14572), the recut and the clip do not
/// commute, and the swapped order is shown to differ. A gap that is only the top is
/// capped: the recut leaves no flap there, and nothing for the clip to do.
///
/// Excluded under the topology/manifold gates, like the open-box tests in
/// `csg_tests.rs` (#3440): they refuse to cut an open host, so the recut does
/// nothing and the fixture cannot tell the orders apart.
#[cfg(not(any(feature = "csg_topology_gate", feature = "csg_manifold_gate")))]
#[test]
fn malformed_recut_runs_before_the_flap_clip() {
    let topless = without_faces_facing(&box_mesh([-2.0, -0.4, 0.0], [2.0, 0.4, 3.0]), 2);
    let endless = without_faces_facing(&topless, 0);
    for (host, leaves_flaps) in [(topless, false), (endless, true)] {
        recut_runs_before_the_flap_clip(host, leaves_flaps);
    }
}

#[cfg(not(any(feature = "csg_topology_gate", feature = "csg_manifold_gate")))]
fn recut_runs_before_the_flap_clip(host: Mesh, leaves_flaps: bool) {
    // A box cutter carrying far "fin" triangles 9 m off the wall: malformed,
    // so the exact passes skip it and only the recut carves it.
    let mut cutter = box_mesh([-0.5, -0.6, 1.0], [0.5, 0.6, 2.0]);
    let base = (cutter.positions.len() / 3) as u32;
    for y in [9.0f32, -9.0] {
        for (dx, dz) in [(0.0, 0.0), (0.05, 0.0), (0.0, 0.05)] {
            cutter.positions.extend_from_slice(&[dx, y, 1.5 + dz]);
            cutter.normals.extend_from_slice(&[0.0, 1.0, 0.0]);
        }
    }
    cutter.indices.extend((base..base + 6).collect::<Vec<_>>());
    assert!(malformed_opening_repair::opening_obb_if_malformed(&cutter).is_some());
    let (lo, hi) = cutter.bounds();
    let ctx = context(vec![CutterKind::NonRectangular(cutter, lo.cast(), hi.cast(), Some(Vector3::y()))]);

    let welded = crate::facet_weld::weld_near_coplanar_facets(&host);
    let (wall_min, wall_max) = welded.bounds();
    let clip = |mesh: &mut Mesh| {
        mesh.clip_triangles_to_host_aabb(
            [wall_min.x, wall_min.y, wall_min.z],
            [wall_max.x, wall_max.y, wall_max.z],
        );
    };
    let mut expected = welded.clone();
    recut_malformed_openings(&mut expected, &ctx.malformed_opening_boxes());
    clip(&mut expected);
    let mut swapped = welded;
    clip(&mut swapped);
    recut_malformed_openings(&mut swapped, &ctx.malformed_opening_boxes());
    assert_eq!(!same_mesh(&expected, &swapped), leaves_flaps, "a flap tells the two orders apart");

    let out = GeometryRouter::new().cut_in_frame(host.clone(), &ctx, 1, world_host_bounds(&host), false);
    assert!(same_mesh(&out, &expected), "recut must run before the flap clip");
}

/// A long, thin wall cut by a mesh cutter stays closed and adds no triangle
/// thinner than the wall's own 4 m × 0.2 m top face (#10511).
#[test]
fn exact_tail_output_keeps_no_sliver() {
    use crate::mesh_check::triangle_shape;
    let host = box_mesh([-2.0, -0.1, 0.0], [2.0, 0.1, 3.0]);
    let ctx = context(vec![mesh_cutter([-0.5, -0.3, 1.0], [0.5, 0.3, 2.0], Some(Vector3::y()))]);
    let out = GeometryRouter::new().cut_in_frame(host.clone(), &ctx, 1, world_host_bounds(&host), false);
    assert!(crate::exact_topology::strict_closed_mesh(&out));
    let (shape, uncut) = (triangle_shape(&out), triangle_shape(&host));
    assert_eq!(shape.slivers, 0, "sliver of {}:1 left by the exact tail", shape.max_aspect);
    assert!(shape.max_aspect <= uncut.max_aspect + 1e-6, "{} past the wall's own {}", shape.max_aspect, uncut.max_aspect);
}

/// `R_z(deg)` then translate to `at`, applied to f32 positions.
fn plan_rotated(mesh: &Mesh, deg: f64, at: [f64; 3]) -> Mesh {
    let (s, c) = deg.to_radians().sin_cos();
    let mut out = mesh.clone();
    for p in out.positions.chunks_exact_mut(3) {
        let (x, y, z) = (p[0] as f64, p[1] as f64, p[2] as f64);
        p[0] = (c * x - s * y + at[0]) as f32;
        p[1] = (s * x + c * y + at[1]) as f32;
        p[2] = (z + at[2]) as f32;
    }
    out
}

/// A plan-rotated wall 230 m out with its top face missing: the wall-frame cut
/// comes back open, so the frame stage retries on snapped operands; the retry
/// is open too and is rejected. The first run's output is kept, and so must be
/// its diagnostics: one cut-effect record describing the emitted mesh, none of
/// the retry's (which cut to a different triangle count).
#[test]
fn rejected_frame_retry_restores_the_first_runs_diagnostics() {
    const DEG: f64 = 30.0;
    const AT: [f64; 3] = [200.0, 115.0, 12.0];
    let host = plan_rotated(&without_faces_facing(&box_mesh([-4.0, -0.15, 0.0], [4.0, 0.15, 3.0]), 2), DEG, AT);
    let cutter = plan_rotated(&box_mesh([-0.4, -0.3, 0.9], [0.8, 0.3, 2.1]), DEG, AT);
    let depth = Vector3::new(-DEG.to_radians().sin(), DEG.to_radians().cos(), 0.0);
    let frame = infer_opening_frame(&cutter, Some(&depth)).expect("a box has a frame");
    let ctx = context(vec![CutterKind::DiagonalRectangular(cutter, frame)]);
    let router = GeometryRouter::with_scale_and_local_frame(1.0, false);
    let out = router.cut_in_frame(host.clone(), &ctx, 1, world_host_bounds(&host), true);
    assert!(!out.is_empty() && !crate::exact_topology::strict_closed_mesh(&out), "the fixture must stay open");
    let diagnostics = router.take_host_opening_diagnostics();
    let host_record = diagnostics.get(&1).expect("the kept run records its cut");
    assert_eq!(host_record.tris_before, Some(host.triangle_count()));
    assert_eq!(host_record.tris_after, Some(out.triangle_count()), "diagnostics must describe the kept run");
}

/// The coaxial union is a whole-set prepass that runs BEFORE the disjoint
/// batch is planned: the two overlapping coaxial boxes are cut as one fused
/// prism, and the remaining disjoint box is cut on its own. Planning first
/// would batch a consumed box with the disjoint one and cut it twice.
#[test]
fn coaxial_union_runs_before_the_batch_plan() {
    let host = box_mesh([-2.0, -0.15, -1.5], [2.0, 0.15, 1.5]);
    let through = |x0: f64, x1: f64| mesh_cutter([x0, -0.4, -0.6], [x1, 0.4, 0.6], Some(Vector3::y()));
    let ctx = context(vec![through(-1.6, -0.6), through(-1.0, 0.0), through(0.8, 1.6)]);
    let census = CsgCensus::new();
    let router = GeometryRouter::new();
    coaxial_union::set_enabled_override(Some(true));
    let _reset = ResetOnDrop(|| coaxial_union::set_enabled_override(None));
    let out = census.with_scope(|| {
        router.cut_in_frame(host.clone(), &ctx, 1, world_host_bounds(&host), false)
    });
    // Every subtract takes one 12-triangle box: the fused union, then the
    // disjoint opening. A batched pair would be one subtract of 24.
    let cutter_tris: Vec<(u8, u32)> = census.take().iter().map(|r| (r.op, r.b_tris)).collect();
    assert_eq!(cutter_tris, [(0, 12), (0, 12)]);
    assert!(crate::exact_topology::strict_closed_mesh(&out));
    let removed = 4.0 * 0.3 * 3.0 - mesh_signed_volume(&out).abs();
    let expected = (1.6 + 0.8) * 0.3 * 1.2;
    assert!((removed - expected).abs() < 5e-3, "removed {removed}, expected {expected}");
}

/// #14853. Partition requires aligned bodies, which exclude a tilted
/// recess. Give the next eligible stage a competing through-cut proof
/// on the same host. Only the original pass may use the shallow floor.
#[test]
fn vertical_recess_precedes_the_retryable_host_stages() {
    let mut wall = box_mesh([0.0; 3], [4.0, 0.2, 3.0]);
    wall.merge(&box_mesh([0.0, 0.2, 0.0], [4.0, 0.3, 3.0]));
    let mut tool = box_mesh([1.0, 0.25, 1.0], [2.0, 0.3, 2.0]);
    // Rotate about the left outer jamb. The right jamb stands 5 mm proud.
    let (sin, cos) = 0.005_f32.sin_cos();
    for p in tool.positions.chunks_exact_mut(3) {
        let (x, y) = (p[0] - 1.0, p[1] - 0.3);
        p[0] = 1.0 + cos * x - sin * y;
        p[1] = 0.3 + sin * x + cos * y;
    }
    let frame = OpeningFrame::from_depth(Vector3::new(-f64::from(sin), f64::from(cos), 0.0)).unwrap();
    let mut ctx = context(vec![CutterKind::DiagonalRectangular(tool, frame)]);
    let rect = |a, b, c, d| vec![Point2::new(a, b), Point2::new(c, b), Point2::new(c, d), Point2::new(a, d)];
    ctx.bool2d = Some(bool2d_path::Bool2dCut {
        host_profile: Profile2D::new(rect(0.0, 0.0, 4.0, 0.3)),
        depth: 3.0,
        dir_sign: 1.0,
        wt: Matrix4::identity(),
        footprints: vec![rect(1.0, 0.25, 2.0, 0.29)],
        residual: None,
    });

    let execution = Execution::new(crate::TessellationQuality::Medium);
    let retry = execution.apply_void_context(wall.clone(), &ctx, 100);
    let original = GeometryRouter::new().apply_void_context(wall, &ctx, 100);
    let removed = |m: &Mesh| 3.6 - mesh_signed_volume(m).abs();
    assert!((removed(&retry) - 0.12).abs() < 0.0001, "the through-cut must win on re-entry");
    // One square metre at mean depth 47.5 mm, within the jamb rotation error.
    assert!((removed(&original) - 0.0475).abs() < 0.0001, "keep the tilted recess on the original host");
}
