// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A host whose openings together cover it is consumed on every cut path: the
//! cut is empty and the host is marked consumed, so the element pipeline keeps
//! the empty result instead of re-rendering the host uncut. A partial cut and
//! an untouched host are not marked. Exposed when #7942 made the opening
//! merge exact: two prisms a rounding apart stopped merging into one cutter.

use super::*;

const ID: u32 = 7;

/// A 4 x 0.2 x 3 m wall, thickness along y.
fn wall() -> Mesh {
    GeometryRouter::make_box_mesh(Point3::new(-2.0, -0.1, 0.0), Point3::new(2.0, 0.1, 3.0))
}

fn rect(mn: [f64; 3], mx: [f64; 3]) -> CutterKind {
    CutterKind::Rectangular(
        Point3::new(mn[0], mn[1], mn[2]),
        Point3::new(mx[0], mx[1], mx[2]),
        Some(Vector3::y()),
    )
}

fn boxed(mn: [f64; 3], mx: [f64; 3]) -> CutterKind {
    let (mn, mx) = (
        Point3::new(mn[0], mn[1], mn[2]),
        Point3::new(mx[0], mx[1], mx[2]),
    );
    CutterKind::NonRectangular(
        GeometryRouter::make_box_mesh(mn, mx),
        mn,
        mx,
        Some(Vector3::y()),
    )
}

fn context(openings: Vec<CutterKind>, param: Option<ParamRectCut>) -> VoidContext {
    VoidContext {
        merged_openings: GeometryRouter::merge_rectangular_openings(&openings),
        openings,
        param,
        bool2d: None,
    }
}

/// A parametric box whose local z (its extrusion) is the wall's thickness
/// axis, world y; `half` is (run, height, thickness).
fn param_box(center: [f64; 3], half: [f64; 3]) -> RectParam {
    let r = Matrix3::from_columns(&[Vector3::x(), -Vector3::z(), Vector3::y()]);
    RectParam { r, center: Point3::new(center[0], center[1], center[2]), half }
}

/// Cut through the owned execution and report (volume left, consumed).
fn cut(ctx: &VoidContext) -> (f64, bool) {
    let router = GeometryRouter::new();
    let out = router.apply_void_context(wall(), ctx, ID);
    (crate::mesh_check::signed_volume(&out).abs(), router.host_consumed_by_void(ID))
}

const WALL_M3: f64 = 4.0 * 0.2 * 3.0;

#[test]
fn openings_that_cover_the_host_consume_it() {
    let tiled = vec![rect([-2.0, -0.1, 0.0], [0.0, 0.1, 3.0]), rect([0.0, -0.1, 0.0], [2.0, 0.1, 3.0])];
    let param = ParamRectCut {
        host: param_box([0.0, 0.0, 1.5], [2.0, 1.5, 0.1]),
        openings: vec![param_box([-1.0, 0.0, 1.5], [1.0, 1.5, 0.1]), param_box([1.0, 0.0, 1.5], [1.0, 1.5, 0.1])],
        own: Default::default(),
    };
    let cases = [
        // Two halves overlapping by 10 cm, so they cannot merge into one box:
        // the analytic rectangle path empties the wall.
        (
            "overlapping rectangles",
            context(
                vec![rect([-2.5, -0.3, -0.5], [0.05, 0.3, 3.5]), rect([-0.05, -0.4, -0.5], [2.5, 0.4, 3.5])],
                None,
            ),
        ),
        // Two prisms from one inner plane spanning the thickness, one a hair
        // longer, so the exact merge keeps them apart. Each is extended
        // through the wall, so the exact path's engulf test consumes it.
        (
            "stacked rectangles",
            context(
                vec![rect([-2.0, -0.1, 0.0], [2.0, 0.02, 3.0]), rect([-2.0, 0.02, 0.0], [2.000_001, 0.1, 3.0])],
                None,
            ),
        ),
        // The parametric path refuses an empty cut and defers; the path it
        // defers to consumes the host.
        ("parametric tiles", context(tiled, Some(param))),
        // The prism path refuses, the exact path cuts the first cutter, and
        // the second then engulfs what is left.
        (
            "overlapping mesh cutters",
            context(
                vec![boxed([-2.5, -0.3, -0.5], [0.05, 0.3, 3.5]), boxed([-0.05, -0.4, -0.5], [2.5, 0.4, 3.5])],
                None,
            ),
        ),
        ("one engulfing mesh cutter", context(vec![boxed([-2.5, -0.3, -0.5], [2.5, 0.3, 3.5])], None)),
    ];
    for (name, ctx) in cases {
        assert_eq!(cut(&ctx), (0.0, true), "{name}");
    }
}

#[test]
fn a_partial_cut_is_not_consumed() {
    for ctx in [
        context(vec![rect([-2.5, -0.3, -0.5], [0.0, 0.3, 3.5])], None),
        context(vec![boxed([-2.5, -0.3, -0.5], [0.0, 0.3, 3.5])], None),
    ] {
        let (volume, consumed) = cut(&ctx);
        assert!((volume - WALL_M3 / 2.0).abs() < 1e-5, "half the wall stays, got {volume}");
        assert!(!consumed);
    }
}

#[test]
fn a_host_its_openings_miss_is_not_consumed() {
    for ctx in [
        context(vec![rect([3.0, -0.3, 0.5], [4.0, 0.3, 1.5])], None),
        context(vec![boxed([3.0, -0.3, 0.5], [4.0, 0.3, 1.5])], None),
    ] {
        let (volume, consumed) = cut(&ctx);
        // The exact path re-triangulates the welded host; its f32 volume moves
        // by ~1e-4 m³ without any cut.
        assert!((volume - WALL_M3).abs() < 1e-3, "the whole wall stays, got {volume}");
        assert!(!consumed);
    }
}

/// #15296: an opening that reaches past the wall on every side, with a notch of 0.6 m up to
/// half the wall's thickness. The piece in the notch is a plain box, with far fewer
/// triangles than the wall with its four windows.
#[test]
fn a_notched_opening_leaves_its_piece_of_a_wall_with_windows() {
    let window = |x: f64, z: f64| rect([x, -0.3, z], [x + 0.5, 0.3, z + 0.6]);
    let windows = context(vec![window(-1.5, 0.4), window(1.0, 0.4), window(-1.5, 1.8), window(1.0, 1.8)], None);
    let router = GeometryRouter::new();
    let host = router.apply_void_context(wall(), &windows, ID);
    assert!(host.triangle_count() > 48, "premise: a quarter of them is more than a box has");

    let ring = [[-2.5, -0.3], [0.3, -0.3], [0.3, 0.0], [0.9, 0.0], [0.9, -0.3], [2.5, -0.3], [2.5, 0.3], [-2.5, 0.3]];
    let profile = crate::Profile2D::new(ring.map(|[x, y]| crate::Point2::new(x, y)).to_vec());
    let up = nalgebra::Matrix4::new_translation(&Vector3::new(0.0, 0.0, -0.5));
    let notched = crate::extrusion::extrude_profile(&profile, 4.0, Some(up)).expect("notched opening");
    let (min, max) = (Point3::new(-2.5, -0.3, -0.5), Point3::new(2.5, 0.3, 3.5));
    let opening = context(vec![CutterKind::NonRectangular(notched, min, max, Some(Vector3::z()))], None);
    let router = GeometryRouter::new();
    let left = crate::mesh_check::signed_volume(&router.apply_void_context(host, &opening, ID)).abs();
    assert!((left - 0.6 * 0.1 * 3.0).abs() < 0.001, "{left} m3 left");
    assert!(!router.host_consumed_by_void(ID));
}

// A thin web between two through-openings (#7942 stopped merging them) must
// survive the analytic cut closed: consolidation's size rules used to drop its
// rim faces and open the mesh. Both cellular-cut paths are exercised.

/// Half-gaps of 1, 2 and 3 snap-grid steps: `subtract_rect_openings` snaps
/// opening edges to `SNAP_GRID`, so only whole steps give distinct webs. The
/// webs are 2, 4 and 6 steps (about 31, 61 and 92 um), all under the old
/// 0.1 mm weld.
const WEB_GAPS: [f64; 3] = [crate::kernel::mesh_bridge::SNAP_GRID, 2.0 * crate::kernel::mesh_bridge::SNAP_GRID, 3.0 * crate::kernel::mesh_bridge::SNAP_GRID];

/// Wall of `WALL_M3`'s family, 6 x 0.2 x 3 m, cut by two full-height openings
/// `gap` either side of x = 0, so a web of 2 * `gap` remains.
fn web_wall() -> Mesh {
    GeometryRouter::make_box_mesh(Point3::new(-3.0, -0.1, 0.0), Point3::new(3.0, 0.1, 3.0))
}

fn web_boxes(gap: f64) -> Vec<([f64; 3], [f64; 3])> {
    vec![([-2.0, -0.3, -0.5], [-gap, 0.3, 3.5]), ([gap, -0.3, -0.5], [2.0, 0.3, 3.5])]
}

fn web_openings(gap: f64) -> Vec<CutterKind> {
    web_boxes(gap)
        .into_iter()
        .map(|(a, b)| rect(a, b))
        .collect()
}

#[test]
fn thin_residual_between_rect_openings_stays_closed() {
    for gap in WEB_GAPS {
        let ctx = context(web_openings(gap), None);
        assert_eq!(ctx.merged_openings.len(), 2, "the authored gap must survive the merge");
        let router = GeometryRouter::new();
        let out = router.apply_void_context(web_wall(), &ctx, 1);
        assert_eq!(router.take_rect_fast_stats().fired, 1, "gap {gap}: must come from rect_fast");
        let tris = out.indices.len() / 3;
        assert!(crate::exact_topology::strict_closed_mesh(&out), "gap {gap}: open cut ({tris} tris)");
    }
}

/// The same web, and a third opening that touches the second one along one corner
/// line. Four faces meet at that line, so the cut is closed but not
/// `strict_closed_mesh`, and the merge used to replace it unchecked: 8 open edges.
#[test]
fn thin_residual_beside_a_corner_touching_opening_stays_closed() {
    use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
    for gap in WEB_GAPS {
        let boxes = [
            ([-2.0, -0.3, -0.5], [-gap, 0.3, 3.5]),
            ([gap, -0.3, -0.5], [1.0, 0.3, 2.0]),
            ([1.0, -0.3, 2.0], [1.5, 0.3, 2.5]),
        ];
        let ctx = context(boxes.into_iter().map(|(a, b)| rect(a, b)).collect(), None);
        assert_eq!(ctx.merged_openings.len(), 3);
        let router = GeometryRouter::new();
        let out = router.apply_void_context(web_wall(), &ctx, 1);
        assert_eq!(router.take_rect_fast_stats().fired, 1, "gap {gap}: must come from rect_fast");
        let edges = EdgeLedger::build(&out, VertexKey::BitsZeroFolded, Degenerate::Reject);
        assert!(edges.directed_closed(), "gap {gap}: {} open edges", edges.unbalanced().count());
    }
}

#[test]
fn thin_residual_between_param_openings_is_rejected_and_stays_closed() {
    for gap in WEB_GAPS {
        let hx = (2.0 - gap) / 2.0;
        let param = ParamRectCut {
            host: param_box([0.0, 0.0, 1.5], [3.0, 1.5, 0.1]),
            openings: vec![
                param_box([-(gap + hx), 0.0, 1.5], [hx, 1.5, 0.1]),
                param_box([gap + hx, 0.0, 1.5], [hx, 1.5, 0.1]),
            ],
            own: Default::default(),
        };
        let ctx = context(web_openings(gap), Some(param));
        // The parametric attempt is called directly, so IFC_LITE_RECT_PARAM and
        // IFC_LITE_RECT_FAST cannot skip it. Its torn cut fails the exact closure
        // self-check (the old 0.1 mm weld could not see it) and it defers.
        let router = GeometryRouter::new();
        assert!(router.try_param_rect_cut(&web_wall(), &ctx).is_none(), "gap {gap}: torn param cut emitted");
        assert_eq!(router.take_rect_fast_stats().fired, 0, "a rejected cut is not counted");
        // With rect_fast on, the pipeline falls back to it, which keeps the closed cut.
        let out = router.apply_void_context(web_wall(), &ctx, 1);
        assert_eq!(router.take_rect_fast_stats().fired, 1, "gap {gap}: fallback must come from rect_fast");
        let tris = out.indices.len() / 3;
        assert!(crate::exact_topology::strict_closed_mesh(&out), "gap {gap}: open cut ({tris} tris)");
    }
}

/// (Cuts of the fast path, openings cut) for a wall and its openings. Closed walls
/// get to the prism path first, so this starts after it, with the wall in the world.
fn fast_path(host: Mesh, openings: Vec<CutterKind>) -> (u64, u64) {
    let router = GeometryRouter::new();
    let bounds = world_host_bounds(&host);
    router.cut_in_frame(host, &context(openings, None), ID, bounds, true);
    let stats = router.take_rect_fast_stats();
    (stats.fired, stats.openings_cut)
}

/// A wall turned in plan 60 m from the origin, a window, and an opening beside the
/// wall whose face is the wall's. In the wall's frame that face is off by the `f32`
/// step of the world, 4 um, on either side.
#[test]
fn an_opening_beside_a_turned_wall_keeps_it_on_the_fast_path() {
    use crate::router::voids::cutter::OpeningFrame;
    for degrees in [17.0f64, 30.0, 38.0, 52.0, 71.0] {
        for place in [[60.0, 5.0], [41.3, 47.7], [-58.9, 33.1]] {
            let (sin, cos) = degrees.to_radians().sin_cos();
            let turned = |mut mesh: Mesh| {
                for p in mesh.positions.chunks_exact_mut(3) {
                    let (x, y) = (f64::from(p[0]), f64::from(p[1]));
                    p[0] = (cos * x - sin * y + place[0]) as f32;
                    p[1] = (sin * x + cos * y + place[1]) as f32;
                }
                for n in mesh.normals.chunks_exact_mut(3) {
                    let (x, y) = (f64::from(n[0]), f64::from(n[1]));
                    (n[0], n[1]) = ((cos * x - sin * y) as f32, (sin * x + cos * y) as f32);
                }
                mesh
            };
            let opening = |mn: [f64; 3], mx: [f64; 3]| {
                let mesh = GeometryRouter::make_box_mesh(Point3::from(mn), Point3::from(mx));
                let frame = OpeningFrame::from_depth(Vector3::new(-sin, cos, 0.0)).expect("a direction");
                CutterKind::DiagonalRectangular(turned(mesh), frame)
            };
            let openings = vec![opening([-0.5, -0.3, 1.0], [0.5, 0.3, 2.0]), opening([1.0, 0.1, 1.0], [1.5, 0.3, 2.0])];
            assert_eq!(fast_path(turned(wall()), openings), (1, 1), "{degrees} degrees at {place:?}");
        }
    }
}

/// The facet weld puts the faces of a wall on the kernel's grid, up to 7.6 um away. An
/// opening on the face the wall had before still only touches it.
#[test]
fn an_opening_beside_a_wall_off_the_grid_keeps_it_on_the_fast_path() {
    for (half, outwards) in [(0.1f64, true), (0.13, true), (0.15, false), (0.12, false)] {
        let host = GeometryRouter::make_box_mesh(Point3::new(-2.0, -half, 0.0), Point3::new(2.0, half, 3.0));
        let face = f64::from(host.bounds().1.y);
        let welded = f64::from(crate::facet_weld::weld_near_coplanar_facets(&host).bounds().1.y);
        assert!((welded - face).abs() > 2e-6, "{half}: the weld moves the face");
        assert_eq!(welded > face, outwards, "{half}: {welded}");
        for beside in [([1.0, face, 1.0], [1.5, 0.3, 2.0]), ([1.0, -0.3, 1.0], [1.5, -face, 2.0])] {
            let openings = vec![rect([-0.5, -0.3, 1.0], [0.5, 0.3, 2.0]), rect(beside.0, beside.1)];
            assert_eq!(fast_path(host.clone(), openings), (1, 1), "{half}: beside {beside:?}");
        }
    }
}

/// The same for walls only the fast path repairs: one lacks a triangle, the other has an
/// edge that is split on one side. If the opening sent them to the kernel, they would
/// come out open.
#[test]
fn an_opening_beside_a_damaged_wall_off_the_grid_leaves_it_closed() {
    use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
    let mut moved_outwards = 0;
    for thickness in [0.24, 0.1, 0.115, 0.13, 0.175, 0.2, 0.22, 0.3, 0.365, 0.4] {
        for (x, y) in [(0.0, 0.0), (3.3, 1.7), (-12.1, 7.45), (0.6, -21.3), (41.9, 33.05)] {
            let whole = GeometryRouter::make_box_mesh(Point3::new(x, y, 0.0), Point3::new(x + 4.0, y + thickness, 3.0));
            let face = f64::from(whole.bounds().1.y);
            let welded = f64::from(crate::facet_weld::weld_near_coplanar_facets(&whole).bounds().1.y);
            moved_outwards += usize::from(welded - face > 2e-6);
            let opening = |x0: f64, x1: f64, from: f64, z0: f64, z1: f64| {
                rect([x + x0, from, z0], [x + x1, y + thickness + 0.2, z1])
            };
            let front = y - 0.2;
            let mut lacking = whole.clone();
            lacking.indices.drain(0..3);
            split(&mut lacking, 5, [1.0 / 3.0; 3]);
            let mut uneven = whole;
            split(&mut uneven, 4, [0.5, 0.5, 0.0]);
            let window = || opening(0.5, 1.5, front, 1.0, 2.0);
            for (name, host, openings) in [
                ("lacks a triangle", lacking, vec![window(), opening(2.0, 3.0, face, 1.0, 2.0)]),
                ("split edge", uneven, vec![window(), opening(1.5, 1.8, front, 2.0, 2.5), opening(2.0, 3.0, face, 1.0, 2.0)]),
            ] {
                let what = format!("{name}, {thickness} m thick at {x}, {y}");
                let router = GeometryRouter::new();
                let bounds = world_host_bounds(&host);
                let cut = router.cut_in_frame(host, &context(openings, None), ID, bounds, true);
                assert_eq!(router.take_rect_fast_stats().fired, 1, "{what}");
                let edges = EdgeLedger::build(&cut, VertexKey::BitsZeroFolded, Degenerate::Reject);
                assert!(edges.directed_closed(), "{what}: {} open edges", edges.unbalanced().count());
            }
        }
    }
    assert!(moved_outwards >= 10, "only {moved_outwards} of 50 walls moved outwards");
}

/// Split triangle `t` at the point with these weights on its corners: in three, or in two
/// if the point lies on the first edge.
fn split(mesh: &mut Mesh, t: usize, weights: [f32; 3]) {
    let [a, b, c]: [u32; 3] = std::array::from_fn(|k| mesh.indices[t * 3 + k]);
    let point = (mesh.positions.len() / 3) as u32;
    for k in 0..3 {
        let at = |i: u32| mesh.positions[i as usize * 3 + k];
        let value = if at(a) == at(b) && at(b) == at(c) {
            at(a)
        } else {
            at(a) * weights[0] + at(b) * weights[1] + at(c) * weights[2]
        };
        mesh.positions.push(value);
        mesh.normals.push(mesh.normals[a as usize * 3 + k]);
    }
    mesh.indices[t * 3 + 1] = point;
    mesh.indices.extend([point, b, c]);
    if weights[2] > 0.0 {
        mesh.indices.extend([a, b, point]);
    }
}

/// A box with a corner cut off and the sloped face missing has eleven triangles and three
/// open edges too. It is not filled up: 2.325 m3 stay, where the whole box has 2.825.
#[test]
fn a_box_with_a_cut_off_corner_is_not_filled_up() {
    use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
    let corners: [[f32; 3]; 8] = [
        [0.0, 0.0, 0.0], [4.0, 0.0, 0.0], [4.0, 0.25, 0.0], [0.0, 0.25, 0.0], // bottom
        [0.0, 0.0, 3.0], [2.0, 0.0, 3.0], [4.0, 0.25, 3.0], [0.0, 0.25, 3.0], // top
    ];
    let faces: [([u32; 3], [f32; 3]); 11] = [
        ([0, 3, 2], [0.0, 0.0, -1.0]), ([0, 2, 1], [0.0, 0.0, -1.0]),
        ([4, 5, 6], [0.0, 0.0, 1.0]), ([4, 6, 7], [0.0, 0.0, 1.0]),
        ([0, 1, 5], [0.0, -1.0, 0.0]), ([0, 5, 4], [0.0, -1.0, 0.0]),
        ([2, 3, 7], [0.0, 1.0, 0.0]), ([2, 7, 6], [0.0, 1.0, 0.0]),
        ([0, 4, 7], [-1.0, 0.0, 0.0]), ([0, 7, 3], [-1.0, 0.0, 0.0]),
        ([1, 2, 6], [1.0, 0.0, 0.0]),
    ];
    let mut host = Mesh::new();
    for (corner_ids, normal) in faces {
        for i in corner_ids {
            host.indices.push((host.positions.len() / 3) as u32);
            host.positions.extend(corners[i as usize]);
            host.normals.extend(normal);
        }
    }
    let open = |m: &Mesh| {
        EdgeLedger::build(m, VertexKey::GridDiv(1e-4), Degenerate::SkipTriangle).unbalanced().count()
    };
    assert_eq!((host.triangle_count(), open(&host)), (11, 3));
    let router = GeometryRouter::new();
    let window = context(vec![rect([0.5, -0.1, 0.5], [1.2, 0.35, 1.5])], None);
    let cut = router.apply_void_context(host, &window, ID);
    assert_eq!(router.take_rect_fast_stats().fired, 0);
    // That gate refuses every open cut, also of a host that was open before.
    if cfg!(feature = "csg_topology_gate") {
        return;
    }
    assert_eq!(open(&cut), 3);
    let volume = crate::mesh_check::signed_volume(&cut);
    assert!((volume - 2.325).abs() < 1e-3, "{volume} m3");
}

/// On the axes the wall's own coordinates show its rounding. An opening that enters
/// by more is a thin recess and goes to the exact kernel, however far out. The wall is
/// 0.25 m thick, on the kernel's grid, so the facet weld does not move its faces.
#[test]
fn a_thin_recess_in_a_wall_on_the_axes_defers_far_from_the_origin() {
    for (at, enters, fast) in
        [(60.0, 5e-6, 1), (60.0, 12e-6, 0), (60.0, 18e-6, 0), (60.0, 22e-6, 0), (150.0, 10e-6, 1), (150.0, 44e-6, 0)]
    {
        let host = GeometryRouter::make_box_mesh(Point3::new(at - 2.0, -0.125, 0.0), Point3::new(at + 2.0, 0.125, 3.0));
        let openings = vec![
            rect([at - 0.5, -0.3, 1.0], [at + 0.5, 0.3, 2.0]),
            rect([at + 1.0, 0.125 - enters, 1.0], [at + 1.5, 0.3, 2.0]),
        ];
        assert_eq!(fast_path(host, openings), (fast, fast), "{enters} at {at} m");
    }
}

/// A wall that lacks a triangle is cut as the whole wall, also where the opening goes
/// through the damaged face: closed, and with the volume of the wall less the window.
/// With two missing it is not a box and the kernel keeps the holes.
#[test]
fn a_wall_with_a_missing_triangle_is_cut_as_a_whole_one() {
    use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
    let open = |m: &Mesh| {
        EdgeLedger::build(m, VertexKey::GridDiv(1e-4), Degenerate::SkipTriangle).unbalanced().count()
    };
    let window = || context(vec![rect([-0.5, -0.3, 1.0], [0.5, 0.3, 2.0])], None);
    for lost in 0..12 {
        let mut eleven = wall();
        eleven.indices.drain(lost * 3..lost * 3 + 3);
        // Another triangle in three parts gives more triangles than a whole box has.
        let mut finer = eleven.clone();
        let split = (lost + 4) % 11 * 3;
        let [a, b, c]: [u32; 3] = std::array::from_fn(|k| finer.indices[split + k]);
        let middle = (finer.positions.len() / 3) as u32;
        for k in 0..3 {
            let sum: f32 = [a, b, c].iter().map(|&i| finer.positions[i as usize * 3 + k]).sum();
            finer.positions.push(sum / 3.0);
            finer.normals.push(finer.normals[a as usize * 3 + k]);
        }
        finer.indices[split + 2] = middle;
        finer.indices.extend([b, c, middle, c, a, middle]);
        for (name, host) in [("eleven", &eleven), ("finer", &finer)] {
            assert_eq!(open(host), 3, "{name}, {lost}: only the hole is open");
            let router = GeometryRouter::new();
            let cut = router.apply_void_context(host.clone(), &window(), ID);
            assert_eq!(router.take_rect_fast_stats().fired, 1, "{name}, {lost}");
            assert_eq!(open(&cut), 0, "{name}, {lost}: open edges");
            let volume = crate::mesh_check::signed_volume(&cut);
            assert!((volume - (WALL_M3 - 0.2)).abs() < 1e-3, "{name}, {lost}: {volume} m3");
        }
        let mut ten = eleven;
        ten.indices.drain(split..split + 3);
        let router = GeometryRouter::new();
        let cut = router.apply_void_context(ten, &window(), ID);
        assert_eq!(router.take_rect_fast_stats().fired, 0, "ten, {lost}");
        assert!(open(&cut) > 0, "ten, {lost}: the holes were closed");
    }
}

/// A NaN half-extent passes every in-bounds comparison, and `rect_fast`
/// clamps a NaN bound to the host's edge: the parametric cut emitted a slot
/// across the full run of the wall. It now defers to the exact kernel.
#[test]
fn param_rect_defers_a_non_finite_opening_instead_of_slotting_the_wall() {
    let host = param_box([0.0, 0.0, 1.5], [2.0, 1.5, 0.1]);
    let router = GeometryRouter::new();
    let finite = ParamRectCut { host, openings: vec![param_box([0.0, 0.0, 1.5], [0.5, 0.5, 0.1])], own: Default::default() };
    assert!(router.try_param_rect_cut(&wall(), &context(vec![], Some(finite))).is_some(), "the finite window cuts");
    let nan = ParamRectCut { host, openings: vec![param_box([0.0, 0.0, 1.5], [f64::NAN, 0.5, 0.1])], own: Default::default() };
    assert!(router.try_param_rect_cut(&wall(), &context(vec![], Some(nan))).is_none(), "NaN run: no full-wall slot");
    let nan_host = ParamRectCut {
        host: param_box([0.0, 0.0, 1.5], [2.0, f64::NAN, 0.1]),
        openings: vec![param_box([0.0, 0.0, 1.5], [0.5, 0.5, 0.1])],
        own: Default::default(),
    };
    assert!(router.try_param_rect_cut(&wall(), &context(vec![], Some(nan_host))).is_none(), "NaN host reconciles nothing");
}

/// Reconciliation compared extents only, so a parametric host shifted half a
/// metre along the run still "matched" the mesh and its openings were checked
/// in bounds against a box the mesh does not occupy. The mesh must sit on the
/// parametric box.
#[test]
fn param_rect_reconciles_the_host_position_not_only_its_extent() {
    let opening = param_box([0.0, 0.0, 1.5], [0.5, 0.5, 0.1]);
    let router = GeometryRouter::new();
    for (shift, cuts) in [(0.0, true), (0.01, true), (0.5, false), (-0.5, false)] {
        let param = ParamRectCut { host: param_box([shift, 0.0, 1.5], [2.0, 1.5, 0.1]), openings: vec![opening], own: Default::default() };
        let out = router.try_param_rect_cut(&wall(), &context(vec![], Some(param)));
        assert_eq!(out.is_some(), cuts, "host shifted {shift} m along the run");
    }
}

/// A flush full-depth overhanging door whose wall thickness carries ~1e-15 m
/// export fuzz must not slip past the short-opening guard into `ParamRect`,
/// while genuine overhanging short through-openings (11 um / 2 mm inside both
/// faces) still pass (#14570).
#[test]
fn param_rect_defers_flush_overhanging_door_with_f64_fuzz_14570() {
    let host = param_box([0.0, 0.0, 1.5], [2.0, 1.5, 0.1 + 1.0e-15]);
    let router = GeometryRouter::new();
    // Overhangs 30 mm below the wall bottom (Z in [-0.03, 2.25]), full 0.2 m depth.
    let flush_door = ParamRectCut {
        host,
        openings: vec![param_box([0.0, 0.0, 1.11], [0.6, 1.14, 0.1])],
        own: Default::default(),
    };
    assert!(
        router.try_param_rect_cut(&wall(), &context(vec![], Some(flush_door))).is_none(),
        "flush overhanging door with 1e-15 m wall fuzz must defer out of ParamRect"
    );
    // Genuine overhanging short through-openings (2 mm and 11 um inside both faces) still cut.
    for inset in [2.0e-3, 1.1e-5] {
        let short_through = ParamRectCut {
            host,
            openings: vec![param_box([0.0, 0.0, 1.11], [0.6, 1.14, 0.1 - inset])],
            own: Default::default(),
        };
        assert!(
            router.try_param_rect_cut(&wall(), &context(vec![], Some(short_through))).is_some(),
            "overhanging short through-opening ({inset} m inset) must cut in ParamRect"
        );
    }
}

const SECOND_END: f64 = 2.0 - 4e-6;

fn successive_openings_14988() -> VoidContext {
    let lower = boxed([-3.0, -1.0, -1.0], [3.0, 1.0, 1.0]);
    let left = boxed([-3.0, -1.0, -1.0], [SECOND_END, 1.0, 4.0]);
    context(vec![lower, left], None)
}

// Overlapping boxes can be fused before either sequential cut. Exercise
// both the ordinary route and the second cut on an already mutated host.
fn second_opening_cuts(host: &Mesh, ctx: &VoidContext) -> [Mesh; 2] {
    let bounds = world_host_bounds(host);
    let cut = || GeometryRouter::new().cut_in_frame(host.clone(), ctx, ID, bounds, true);
    let ordinary = cut();
    coaxial_union::set_enabled_override(Some(false));
    let sequential = cut();
    coaxial_union::set_enabled_override(None);
    [ordinary, sequential]
}

#[test]
fn near_total_second_opening_does_not_restore_the_first_cut_14988() {
    // First remove the bottom metre. A retry against the original wall
    // would bring that metre back in the 4 µm strip at the right end.
    for out in second_opening_cuts(&wall(), &successive_openings_14988()) {
        assert!(crate::exact_topology::strict_closed_mesh(&out));
        let (lo, hi) = out.bounds();
        assert!((lo.z - 1.0).abs() < 1e-6 && (hi.z - 3.0).abs() < 1e-6);
        assert!((hi.x - 2.0).abs() < 1e-6 && (hi.x - lo.x - 4e-6).abs() < 0.25e-6);
    }
}

#[test]
fn flush_second_opening_consumes_the_host_after_the_first_cut_14988() {
    // The same cuts now meet the authored end exactly. The first cut snaps
    // that end to 2 m, so the apparent strip in the remaining mesh is spurious.
    let host = GeometryRouter::make_box_mesh(
        Point3::new(-2.0, -0.1, 0.0),
        Point3::new(SECOND_END, 0.1, 3.0),
    );
    let ctx = successive_openings_14988();
    for out in second_opening_cuts(&host, &ctx) {
        assert!(out.is_empty(), "the exact path left a strip outside the authored wall");
    }

    // Only the owned execution publishes the consumed flag for an empty cut.
    let router = GeometryRouter::new();
    assert!(router.apply_void_context(host, &ctx, ID).is_empty());
    assert!(router.host_consumed_by_void(ID));
}
