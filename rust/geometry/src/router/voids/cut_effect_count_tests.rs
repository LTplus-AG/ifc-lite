// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Rust review finding D11: `rect_boxes_processed` must mean one thing on
//! every cut path, because the silent-no-op detector gates on it.

use super::*;

fn recorded_rect_boxes(router: &GeometryRouter, id: u32) -> usize {
    router.take_host_opening_diagnostics()[&id].rect_boxes_processed
}

#[test]
fn prism_and_exact_paths_record_the_same_rect_box_count() {
    let host = GeometryRouter::make_box_mesh(
        Point3::new(-2.0, -0.15, -1.5),
        Point3::new(2.0, 0.15, 1.5),
    );
    // One non-rectangular (mesh) cutter and no rectangular opening at all.
    let (mn, mx) = (Point3::new(-0.5, -0.4, -0.5), Point3::new(0.5, 0.4, 0.5));
    let cutter = GeometryRouter::make_box_mesh(mn, mx);
    let openings = vec![CutterKind::NonRectangular(
        cutter,
        mn,
        mx,
        Some(Vector3::new(0.0, 1.0, 0.0)),
    )];
    let ctx = VoidContext { merged_openings: openings.clone(), openings, param: None, bool2d: None };

    assert!(prism_cut::enabled(), "IFC_LITE_PRISM_CUT=0 turns off the path this test pins");
    let prism = GeometryRouter::new();
    assert!(prism.try_prism_cut(&host, &ctx).is_some(), "premise: the box cutter takes the prism path");
    prism.apply_void_context(host.clone(), &ctx, 7);

    let exact = GeometryRouter::new();
    let bounds = world_host_bounds(&host);
    exact.cut_in_frame(host, &ctx, 7, bounds, false);

    let (on_prism, on_exact) = (recorded_rect_boxes(&prism, 7), recorded_rect_boxes(&exact, 7));
    assert_eq!(
        on_prism, on_exact,
        "the prism path recorded {on_prism} rect boxes, the exact path {on_exact}, for the same host"
    );
    assert_eq!(on_exact, 0, "a host with no rectangular opening processed no rect box");
}

/// `mesh` turned `theta` radians about +z (positions and normals), then
/// moved by `shift`.
fn turned(mesh: &Mesh, theta: f64, shift: [f64; 3]) -> Mesh {
    let (s, c) = theta.sin_cos();
    let mut out = mesh.clone();
    for p in out.positions.chunks_exact_mut(3) {
        let (x, y) = (p[0] as f64, p[1] as f64);
        p[0] = (c * x - s * y + shift[0]) as f32;
        p[1] = (s * x + c * y + shift[1]) as f32;
        p[2] = (p[2] as f64 + shift[2]) as f32;
    }
    for n in out.normals.chunks_exact_mut(3) {
        let (x, y) = (n[0] as f64, n[1] as f64);
        n[0] = (c * x - s * y) as f32;
        n[1] = (s * x + c * y) as f32;
    }
    out
}

/// A 4 x 0.3 x 3 m wall (thickness along y before the turn) and a 1 m box
/// opening one metre ABOVE it, both turned: the opening misses the host
/// across its depth, so the wall-frame stage keeps the host uncut.
fn wall_and_box_above(wall_turn: f64, box_turn: f64) -> (Mesh, VoidContext) {
    let wall = GeometryRouter::make_box_mesh(Point3::new(-2.0, -0.15, 0.0), Point3::new(2.0, 0.15, 3.0));
    let opening = GeometryRouter::make_box_mesh(Point3::new(-0.5, -0.4, 4.0), Point3::new(0.5, 0.4, 5.0));
    let opening = turned(&opening, box_turn, [0.0; 3]);
    let depth = Vector3::new(-box_turn.sin(), box_turn.cos(), 0.0);
    let frame = OpeningFrame::from_depth(depth).expect("a horizontal depth has a frame");
    let openings = vec![CutterKind::DiagonalRectangular(opening, frame)];
    let ctx = VoidContext {
        merged_openings: GeometryRouter::merge_rectangular_openings(&openings),
        openings,
        param: None,
        bool2d: None,
    };
    (turned(&wall, wall_turn, [0.0; 3]), ctx)
}

/// The transverse-miss exit of the wall-frame stage recorded the WORLD
/// context's rectangle count. That context holds no `Rectangular` cutter by
/// construction (the stage bails on one), so it always recorded 0 while the
/// frame context it tested held one box per opening.
#[test]
fn wall_frame_transverse_miss_records_the_frame_boxes() {
    let turn = 45f64.to_radians();
    let (host, ctx) = wall_and_box_above(turn, turn);
    let router = GeometryRouter::new();
    let bounds = world_host_bounds(&host);
    let out = router.cut_in_frame(host.clone(), &ctx, 7, bounds, true);
    assert_eq!(out.positions, host.positions, "premise: the miss keeps the host as it was");
    assert_eq!(recorded_rect_boxes(&router, 7), 1, "the frame tested one box against the host");
}
