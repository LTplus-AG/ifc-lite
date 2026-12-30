// SPDX-License-Identifier: MPL-2.0
//! Positive and negative geometric/topological tests for ordered layer
//! adjacency right at the opening cavity (#15940).

use super::contact::{cap_tie_test_slice, shared_interface_meets, MAX_SLICE_POLYS_PER_PART};
use super::{prove_ordered_layer_parts, MAX_ACTIVE_SLICES_PER_OPENING};
use crate::extrusion::extrude_profile_watertight;
use crate::profile::Profile2D;
use crate::program::openings::execute::Execution;
use crate::router::voids::{CutterKind, OpeningFrame, VoidContext};
use crate::{GeometryRouter, Mesh, Point3, Vector3};
use nalgebra::{Matrix4, Point2};

fn box_mesh(min: [f64; 3], max: [f64; 3]) -> Mesh {
    GeometryRouter::make_box_mesh(
        Point3::new(min[0], min[1], min[2]),
        Point3::new(max[0], max[1], max[2]),
    )
}

/// Build a closed box with a rectangular through-hole in `(x, z)` along `y`
/// by extruding a 2D profile with one interior hole.
fn pre_cut_wall_layer(
    x_span: (f64, f64),
    y_span: (f64, f64),
    z_span: (f64, f64),
    hole_x: (f64, f64),
    hole_z: (f64, f64),
) -> Mesh {
    let mut profile = Profile2D::new(vec![
        Point2::new(x_span.0, z_span.0),
        Point2::new(x_span.1, z_span.0),
        Point2::new(x_span.1, z_span.1),
        Point2::new(x_span.0, z_span.1),
    ]);
    profile.holes.push(vec![
        Point2::new(hole_x.0, hole_z.0),
        Point2::new(hole_x.0, hole_z.1),
        Point2::new(hole_x.1, hole_z.1),
        Point2::new(hole_x.1, hole_z.0),
    ]);
    // Right-handed transform (det = +1): (u, v, w) -> (u, y_span.1 - w, v).
    let depth = y_span.1 - y_span.0;
    let tf = Matrix4::new(
        1.0, 0.0, 0.0, 0.0,
        0.0, 0.0, -1.0, y_span.1,
        0.0, 1.0, 0.0, 0.0,
        0.0, 0.0, 0.0, 1.0,
    );
    extrude_profile_watertight(&profile, depth, Some(tf)).expect("pre-cut layer")
}

/// Extrude a 2D `(x, y)` polygon along `z in [z0, z1]`.
fn extrude_xy_prism(outer: Vec<Point2<f64>>, z0: f64, z1: f64) -> Mesh {
    let profile = Profile2D::new(outer);
    let tf = Matrix4::new_translation(&Vector3::new(0.0, 0.0, z0));
    extrude_profile_watertight(&profile, z1 - z0, Some(tf)).expect("xy prism")
}

/// Extrude a 2D `(x, z)` polygon along `y in [y0, y1]`.
fn extrude_xz_wall(outer: Vec<Point2<f64>>, y0: f64, y1: f64) -> Mesh {
    let profile = Profile2D::new(outer);
    let tf = Matrix4::new(
        1.0, 0.0, 0.0, 0.0,
        0.0, 0.0, -1.0, y1,
        0.0, 1.0, 0.0, 0.0,
        0.0, 0.0, 0.0, 1.0,
    );
    extrude_profile_watertight(&profile, y1 - y0, Some(tf)).expect("xz wall")
}

fn rect_ctx(min: [f64; 3], max: [f64; 3], dir: Vector3<f64>) -> VoidContext {
    let op = CutterKind::Rectangular(
        Point3::new(min[0], min[1], min[2]),
        Point3::new(max[0], max[1], max[2]),
        Some(dir),
    );
    VoidContext {
        openings: vec![op.clone()],
        merged_openings: vec![op],
        param: None,
        bool2d: None,
    }
}

fn rotate_mesh_z(mesh: &Mesh, angle: f64) -> Mesh {
    let (s, c) = angle.sin_cos();
    let mut out = mesh.clone();
    for p in out.positions.chunks_exact_mut(3) {
        let (x, y) = (f64::from(p[0]), f64::from(p[1]));
        p[0] = (c * x - s * y) as f32;
        p[1] = (s * x + c * y) as f32;
    }
    out.normals.clear();
    out
}

fn shift_to_local_origin(mesh: &Mesh, origin: [f64; 3]) -> Mesh {
    let mut out = mesh.clone();
    for p in out.positions.chunks_exact_mut(3) {
        p[0] = (f64::from(p[0]) - origin[0]) as f32;
        p[1] = (f64::from(p[1]) - origin[1]) as f32;
        p[2] = (f64::from(p[2]) - origin[2]) as f32;
    }
    out.origin = origin;
    out
}

#[test]
fn positive_ordered_adjacent_wall_layers_with_precut_core_15940() {
    // Revit #6305 pattern: uncut 12 mm render + pre-cut 250 mm core + pre-cut 12 mm plaster.
    let render = box_mesh([0.0, -0.137, 0.0], [5.8, -0.125, 3.6]);
    let core = pre_cut_wall_layer((0.0, 5.8), (-0.125, 0.125), (0.0, 3.6), (4.5, 5.2), (1.3, 2.7));
    let plaster = pre_cut_wall_layer((0.0, 5.8), (0.125, 0.137), (0.0, 3.6), (4.5, 5.2), (1.3, 2.7));
    let ctx = rect_ctx([4.5, -0.137, 1.3], [5.2, 0.137, 2.7], Vector3::y());

    let proven = prove_ordered_layer_parts(&[&render, &core, &plaster], &ctx);
    assert!(proven.iter().all(|p| p.aligned_with_cardinal(1)));
    assert!(proven.iter().all(|p| !p.aligned_with_cardinal(0) && !p.aligned_with_cardinal(2)));
}

#[test]
fn positive_plan_rotated_diagonal_opening_and_per_part_local_origins_15940() {
    let render = box_mesh([0.0, -0.137, 0.0], [5.8, -0.125, 3.6]);
    let core = pre_cut_wall_layer((0.0, 5.8), (-0.125, 0.125), (0.0, 3.6), (4.5, 5.2), (1.3, 2.7));
    let cutter = box_mesh([4.5, -0.137, 1.3], [5.2, 0.137, 2.7]);

    let angle = 0.72_f64;
    let (s, c) = angle.sin_cos();
    let wall_normal = Vector3::new(-s, c, 0.0);
    let wall_len = Vector3::new(c, s, 0.0);
    let render_rot = shift_to_local_origin(&rotate_mesh_z(&render, angle), [120.0, -45.0, 3.0]);
    let core_rot = shift_to_local_origin(&rotate_mesh_z(&core, angle), [121.5, -44.2, 3.0]);
    let cutter_rot = shift_to_local_origin(&rotate_mesh_z(&cutter, angle), [122.0, -43.0, 3.0]);

    let frame = OpeningFrame {
        depth: wall_normal,
        cross_a: wall_len,
        cross_b: Vector3::z(),
        depth_is_authored: true,
        aligned_bodies: None,
        near_axis_bounds: None,
    };
    let op = CutterKind::DiagonalRectangular(cutter_rot, frame);
    let ctx = VoidContext {
        openings: vec![op.clone()],
        merged_openings: vec![op],
        param: None,
        bool2d: None,
    };

    let proven = prove_ordered_layer_parts(&[&render_rot, &core_rot], &ctx);
    assert!(proven[0].contains_axis(wall_normal) && proven[1].contains_axis(wall_normal));
    assert!(!proven[0].contains_axis(wall_len) && !proven[1].contains_axis(wall_len));
}

#[test]
fn positive_stacked_floor_slab_with_rotated_diagonal_opening_15940() {
    let make_slab = |z0: f64, depth: f64| -> Mesh {
        let mut p = Profile2D::new(vec![
            Point2::new(0.0, 0.0),
            Point2::new(8.0, 0.0),
            Point2::new(8.0, 8.0),
            Point2::new(0.0, 8.0),
        ]);
        p.holes.push(vec![
            Point2::new(1.5, 1.5),
            Point2::new(1.5, 2.5),
            Point2::new(2.5, 2.5),
            Point2::new(2.5, 1.5),
        ]);
        let tf = Matrix4::new_translation(&Vector3::new(0.0, 0.0, z0));
        extrude_profile_watertight(&p, depth, Some(tf)).expect("pre-cut slab")
    };

    let angle = 0.65_f64;
    let (s, c) = angle.sin_cos();
    let lower_rot = rotate_mesh_z(&make_slab(-0.25, 0.15), angle);
    let upper_rot = rotate_mesh_z(&make_slab(-0.10, 0.10), angle);
    let cutter = rotate_mesh_z(&box_mesh([1.5, 1.5, -0.25], [2.5, 2.5, 0.0]), angle);

    let frame = OpeningFrame {
        depth: -Vector3::z(),
        cross_a: Vector3::new(c, s, 0.0),
        cross_b: Vector3::new(-s, c, 0.0),
        depth_is_authored: true,
        aligned_bodies: None,
        near_axis_bounds: None,
    };
    let op = CutterKind::DiagonalRectangular(cutter, frame);
    let ctx = VoidContext {
        openings: vec![op.clone()],
        merged_openings: vec![op],
        param: None,
        bool2d: None,
    };
    let proven = prove_ordered_layer_parts(&[&lower_rot, &upper_rot], &ctx);
    assert!(proven[0].aligned_with_cardinal(2) && proven[1].aligned_with_cardinal(2));
}

#[test]
fn positive_inferred_frame_discovers_wall_normal_axis_and_binds_in_wall_frame_15940() {
    let render = box_mesh([0.0, -0.02, 0.0], [4.0, 0.0, 3.0]);
    let core = pre_cut_wall_layer((0.0, 4.0), (0.0, 0.25), (0.0, 3.0), (1.0, 2.0), (1.0, 2.0));
    let cutter = box_mesh([1.0, -0.02, 1.0], [2.0, 0.25, 2.0]);

    let angle = 0.41_f64;
    let (s, c) = angle.sin_cos();
    let wall_len = Vector3::new(c, s, 0.0);
    let wall_normal = Vector3::new(-s, c, 0.0);
    let frame = OpeningFrame {
        depth: wall_len,      // inferred along wall length, NOT thickness
        cross_a: wall_normal, // actual thickness axis
        cross_b: Vector3::z(),
        depth_is_authored: false,
        aligned_bodies: None,
        near_axis_bounds: None,
    };
    let op = CutterKind::DiagonalRectangular(rotate_mesh_z(&cutter, angle), frame);
    let ctx = VoidContext {
        openings: vec![op.clone()],
        merged_openings: vec![op],
        param: None,
        bool2d: None,
    };
    let proven = prove_ordered_layer_parts(
        &[&rotate_mesh_z(&render, angle), &rotate_mesh_z(&core, angle)],
        &ctx,
    );
    assert!(proven[1].contains_axis(wall_normal));
    assert!(!proven[1].contains_axis(wall_len));

    // Rotating into the wall frame (axes[2] = wall_normal -> local Z) binds depth=2.
    let exec = Execution::new(Default::default());
    exec.set_layer_axes(proven[1]);
    let wall_axes = [wall_len, Vector3::z(), wall_normal];
    let _guard = exec.enter_layer_frame(&wall_axes);
    assert!(exec.layer_proven_along(2));
    assert!(!exec.layer_proven_along(0));
}

#[test]
fn negative_rotated_side_by_side_walls_crossing_opening_never_bind_wall_depth_15940() {
    // Blocker 1 regression: two side-by-side walls X=[0,2] and X=[2,4], both Y=[0,0.2], Z=[0,3],
    // with matching through-notches on each side of the X=2 seam so an inferred box X=[1,3],
    // Y=[-0.05,0.25], Z=[1,2] sees opposing end faces along X across the seam, while the wall
    // frame cuts along Y (axes[2]). Proof along X must NOT qualify cutting along Y.
    let left_notched = extrude_xz_wall(
        vec![
            Point2::new(0.0, 0.0),
            Point2::new(2.0, 0.0),
            Point2::new(2.0, 1.0),
            Point2::new(1.0, 1.0),
            Point2::new(1.0, 2.0),
            Point2::new(2.0, 2.0),
            Point2::new(2.0, 3.0),
            Point2::new(0.0, 3.0),
        ],
        0.0,
        0.2,
    );
    let right_notched = extrude_xz_wall(
        vec![
            Point2::new(2.0, 0.0),
            Point2::new(4.0, 0.0),
            Point2::new(4.0, 3.0),
            Point2::new(2.0, 3.0),
            Point2::new(2.0, 2.0),
            Point2::new(3.0, 2.0),
            Point2::new(3.0, 1.0),
            Point2::new(2.0, 1.0),
        ],
        0.0,
        0.2,
    );
    let cutter = box_mesh([1.0, -0.05, 1.0], [3.0, 0.25, 2.0]);

    let angle = 0.41_f64;
    let (s, c) = angle.sin_cos();
    let wall_len = Vector3::new(c, s, 0.0);
    let wall_normal = Vector3::new(-s, c, 0.0);
    let frame = OpeningFrame {
        depth: wall_normal,
        cross_a: wall_len,
        cross_b: Vector3::z(),
        depth_is_authored: false,
        aligned_bodies: None,
        near_axis_bounds: None,
    };
    let op = CutterKind::DiagonalRectangular(rotate_mesh_z(&cutter, angle), frame);
    let ctx = VoidContext {
        openings: vec![op.clone()],
        merged_openings: vec![op],
        param: None,
        bool2d: None,
    };

    let proven = prove_ordered_layer_parts(
        &[&rotate_mesh_z(&left_notched, angle), &rotate_mesh_z(&right_notched, angle)],
        &ctx,
    );
    assert!(!proven[0].contains_axis(wall_normal), "side-by-side seam must never prove wall-normal Y");
    assert!(!proven[1].contains_axis(wall_normal), "side-by-side seam must never prove wall-normal Y");

    // In wall_local_frame (axes[2] = wall_normal -> local Z), depth=2 must remain unproven.
    let wall_axes = [wall_len, Vector3::z(), wall_normal];
    for p in proven {
        let exec = Execution::new(Default::default());
        exec.set_layer_axes(p);
        let _guard = exec.enter_layer_frame(&wall_axes);
        assert!(!exec.layer_proven_along(2), "wall-frame depth axis must stay unproven");
    }
}

#[test]
fn negative_stepped_opposing_faces_with_gap_everywhere_rejected_15940() {
    // Blocker 2 regression: A's upper face is 0 mm with a +0.4 mm step on the left third;
    // B's lower face is 1.2 mm with a drop to 0.8 mm on the right third.
    // Extrema differ by 0.4 mm <= 0.5 mm, yet the actual gap everywhere is 0.8..1.2 mm > 0.5 mm.
    let a = extrude_xy_prism(
        vec![
            Point2::new(-0.1, -0.1),
            Point2::new(1.1, -0.1),
            Point2::new(1.1, 0.0),
            Point2::new(0.33, 0.0),
            Point2::new(0.33, 0.0004),
            Point2::new(-0.1, 0.0004),
        ],
        -0.1,
        1.1,
    );
    let b_gapped = extrude_xy_prism(
        vec![
            Point2::new(-0.1, 0.0012),
            Point2::new(0.67, 0.0012),
            Point2::new(0.67, 0.0008),
            Point2::new(1.1, 0.0008),
            Point2::new(1.1, 0.1),
            Point2::new(-0.1, 0.1),
        ],
        -0.1,
        1.1,
    );
    let ctx = rect_ctx([0.0, -0.1, 0.0], [1.0, 0.1, 1.0], Vector3::y());

    let proven_gap = prove_ordered_layer_parts(&[&a, &b_gapped], &ctx);
    assert!(
        proven_gap.iter().all(|p| p.is_empty()),
        "stepped faces with 0.8..1.2 mm gap everywhere must be rejected"
    );

    // Positive control: when B drops to 0.4 mm on the left third (coincident with A's +0.4 mm step),
    // the overlapping patches coincide at 0.0 mm gap over > 0.3 m² and must qualify.
    let b_touching = extrude_xy_prism(
        vec![
            Point2::new(-0.1, 0.0004),
            Point2::new(0.33, 0.0004),
            Point2::new(0.33, 0.0012),
            Point2::new(1.1, 0.0012),
            Point2::new(1.1, 0.1),
            Point2::new(-0.1, 0.1),
        ],
        -0.1,
        1.1,
    );
    let proven_touch = prove_ordered_layer_parts(&[&a, &b_touching], &ctx);
    assert!(proven_touch[0].aligned_with_cardinal(1) && proven_touch[1].aligned_with_cardinal(1));
}

#[test]
fn negative_disconnected_sibling_solid_rejected_15940() {
    // V4 counterexample: sheared box + disconnected sibling solid in the same product.
    let mut sheared = box_mesh([0.0, 0.0, 0.0], [4.0, 1.0, 4.0]);
    for p in sheared.positions.chunks_exact_mut(3) {
        p[0] += p[2] * 0.5;
    }
    let ctx = rect_ctx([0.25, -1.0, 2.0], [0.75, 2.0, 3.0], Vector3::y());

    // (a) Depth-separated sibling (20 mm air gap)
    let depth_gap = box_mesh([0.0, 1.02, 0.0], [4.0, 1.22, 4.0]);
    assert!(prove_ordered_layer_parts(&[&sheared, &depth_gap], &ctx).iter().all(|p| p.is_empty()));

    // (b) Laterally detached sibling solid
    let detached = box_mesh([10.0, 0.0, 0.0], [11.0, 1.0, 4.0]);
    assert!(prove_ordered_layer_parts(&[&sheared, &detached], &ctx).iter().all(|p| p.is_empty()));

    // (c) Sibling touching face-to-face ONLY far away from the opening cavity
    let wall = pre_cut_wall_layer((0.0, 6.0), (0.0, 0.2), (0.0, 3.0), (1.0, 2.0), (1.0, 2.0));
    let remote_touch = box_mesh([4.5, 0.2, 0.0], [6.0, 0.3, 3.0]);
    let wall_ctx = rect_ctx([1.0, -0.05, 1.0], [2.0, 0.35, 2.0], Vector3::y());
    assert!(prove_ordered_layer_parts(&[&wall, &remote_touch], &wall_ctx).iter().all(|p| p.is_empty()));

    // (d) Laterally adjacent side-by-side wall sharing a u-plane
    let side_by_side = box_mesh([6.0, 0.0, 0.0], [9.0, 0.2, 3.0]);
    assert!(prove_ordered_layer_parts(&[&wall, &side_by_side], &wall_ctx).iter().all(|p| p.is_empty()));

    // (e) Overlapping / interpenetrating solids at the opening
    let overlap_a = box_mesh([0.0, 0.0, 0.0], [4.0, 0.2, 3.0]);
    let overlap_b = box_mesh([0.0, 0.1, 0.0], [4.0, 0.3, 3.0]);
    assert!(prove_ordered_layer_parts(&[&overlap_a, &overlap_b], &wall_ctx).iter().all(|p| p.is_empty()));
}

#[test]
fn negative_disconnected_third_sibling_excluded_while_adjacent_pair_qualifies_15940() {
    let render = box_mesh([0.0, -0.02, 0.0], [4.0, 0.0, 3.0]);
    let core = pre_cut_wall_layer((0.0, 4.0), (0.0, 0.25), (0.0, 3.0), (1.0, 2.0), (1.0, 2.0));
    let disconnected = box_mesh([0.0, 0.80, 0.0], [4.0, 0.90, 3.0]);
    let ctx = rect_ctx([1.0, -0.05, 1.0], [2.0, 0.95, 2.0], Vector3::y());

    let proven = prove_ordered_layer_parts(&[&render, &core, &disconnected], &ctx);
    assert!(proven[0].aligned_with_cardinal(1));
    assert!(proven[1].aligned_with_cardinal(1));
    assert!(proven[2].is_empty());
}

#[test]
fn compact_active_set_handles_20k_distant_parts_and_budgets_fail_closed_15940() {
    // Blocker 3 regression (a): 20,000 distant parts + 2 local layers must never allocate n².
    let render = box_mesh([0.0, -0.02, 0.0], [4.0, 0.0, 3.0]);
    let core = pre_cut_wall_layer((0.0, 4.0), (0.0, 0.25), (0.0, 3.0), (1.0, 2.0), (1.0, 2.0));
    let distant = box_mesh([100.0, 0.0, 0.0], [101.0, 0.2, 3.0]);
    let ctx = rect_ctx([1.0, -0.05, 1.0], [2.0, 0.30, 2.0], Vector3::y());

    let mut refs: Vec<&Mesh> = vec![&distant; 20_000];
    refs[0] = &render;
    refs[1] = &core;
    let proven = prove_ordered_layer_parts(&refs, &ctx);
    assert!(proven[0].aligned_with_cardinal(1));
    assert!(proven[1].aligned_with_cardinal(1));
    assert!(proven[2..].iter().all(|p| p.is_empty()));

    // Blocker 3 regression (b): active-slice budget exhaustion fails closed.
    let count = MAX_ACTIVE_SLICES_PER_OPENING + 2;
    let layers: Vec<Mesh> = (0..count)
        .map(|i| {
            let y0 = i as f64 * 0.01;
            box_mesh([0.0, y0, 0.0], [4.0, y0 + 0.01, 3.0])
        })
        .collect();
    let layer_refs: Vec<&Mesh> = layers.iter().collect();
    let big_ctx = rect_ctx([1.0, -0.05, 1.0], [2.0, count as f64 * 0.01 + 0.05, 2.0], Vector3::y());
    assert!(
        prove_ordered_layer_parts(&layer_refs, &big_ctx).iter().all(|p| p.is_empty()),
        "active-slice budget exhaustion must fail closed"
    );

    // Blocker 3 regression (c): per-slice polygon budget exhaustion fails closed.
    // A closed extruded profile with > MAX_SLICE_POLYS_PER_PART/2 top-edge subdivisions
    // inside the opening collar generates > MAX_SLICE_POLYS_PER_PART clipped cap triangles.
    let segs = MAX_SLICE_POLYS_PER_PART / 2 + 16;
    let mut dense_ring = Vec::with_capacity(segs + 5);
    dense_ring.push(Point2::new(0.0, 0.0));
    dense_ring.push(Point2::new(4.0, 0.0));
    dense_ring.push(Point2::new(4.0, 3.0));
    for i in 0..=segs {
        let t = i as f64 / segs as f64;
        let x = 2.0 - t;
        let z = 2.0 + if i.is_multiple_of(2) { 0.005 } else { 0.01 };
        dense_ring.push(Point2::new(x, z));
    }
    dense_ring.push(Point2::new(0.0, 3.0));
    let dense = extrude_xz_wall(dense_ring, -0.02, 0.0);
    assert!(
        prove_ordered_layer_parts(&[&dense, &core], &ctx).iter().all(|p| p.is_empty()),
        "per-slice polygon budget exhaustion must fail closed"
    );
}

#[test]
fn negative_single_part_always_rejected_15940() {
    let core = pre_cut_wall_layer((0.0, 4.0), (0.0, 0.25), (0.0, 3.0), (1.0, 2.0), (1.0, 2.0));
    let ctx = rect_ctx([1.0, -0.05, 1.0], [2.0, 0.30, 2.0], Vector3::y());
    assert!(prove_ordered_layer_parts(&[&core], &ctx)[0].is_empty());
}

#[test]
fn cap_sort_preserves_original_order_on_equal_u_lo_ties_15940() {
    // 129 positive caps on A with u_lo = [1.0 x 128, 0.0] and 128 negative caps on B
    // all starting at u_lo = 0.0. Only A[71] overlaps B[0] above min_area.
    // Stable order places A[71] at index 72 (hit on raw scan 9,217 <= 16,384);
    // unstable Shellsort gap 57 would move A[71] to index 128 and exhaust 16,384 scans.
    let mut pos_rects = Vec::with_capacity(129);
    for i in 0..128 {
        if i == 71 {
            pos_rects.push([1.0, 0.0, 2.0, 1.0]);
        } else {
            let v = 10.0 + i as f64;
            pos_rects.push([1.0, v, 2.0, v + 0.5]);
        }
    }
    pos_rects.push([0.0, 500.0, 0.5, 500.5]);

    let mut neg_rects = Vec::with_capacity(128);
    neg_rects.push([0.0, 0.0, 2.0, 1.0]);
    for j in 1..128 {
        let v = -10.0 - j as f64;
        neg_rects.push([0.0, v, 2.0, v + 0.5]);
    }

    let slice_a = cap_tie_test_slice(-0.1, 0.0, &pos_rects, &[]);
    let slice_b = cap_tie_test_slice(0.0, 0.1, &[], &neg_rects);
    assert!(
        shared_interface_meets(&slice_a, &slice_b, 5.0e-4, 1.0e-4),
        "equal-u_lo cap ties must preserve original order so A[71] hits before raw scan budget"
    );
}

#[test]
fn negative_boundary_kissing_disconnected_tetra_triggers_depth_conflict_15940() {
    // Opening along d=Y (canonical basis u=Z, v=X, d=Y) with collar window W = [0.0, 1.0]^2:
    // u_span = v_span = 0.96 -> collar = 0.02 -> w_u = w_v = [0.0, 1.0].
    // Two touching [0.25, 0.75]^2 boxes at d=[0, 0.125] and d=[0.125, 0.25],
    // plus an outward-wound disconnected closed tetrahedron in part A touching
    // W's u = 0 (Z = 0) boundary at (u, v, d) = (0, 0.25, 0.5), (0, 0.75, 0.5),
    // (-0.5, 0.25, 0.5), (-0.5, 0.25, 0.75). Preserving endpoint crossings clips
    // its faces to lengths 4, 4, 3, 3 and raises part A's d_hi to 0.5 (conflict).
    let mut part_a = box_mesh([0.25, 0.0, 0.25], [0.75, 0.125, 0.75]);
    let tetra = Mesh {
        positions: vec![
            0.25, 0.5, 0.0,
            0.75, 0.5, 0.0,
            0.25, 0.5, -0.5,
            0.25, 0.75, -0.5,
        ],
        normals: Vec::new(),
        indices: vec![
            0, 2, 1,
            0, 1, 3,
            0, 3, 2,
            1, 2, 3,
        ],
        origin: [0.0; 3],
        ..Mesh::new()
    };
    part_a.merge(&tetra);
    let part_b = box_mesh([0.25, 0.125, 0.25], [0.75, 0.25, 0.75]);
    let ctx = rect_ctx([0.02, -0.05, 0.02], [0.98, 0.30, 0.98], Vector3::y());

    assert!(
        prove_ordered_layer_parts(&[&part_a, &part_b], &ctx)
            .iter()
            .all(|p| p.is_empty()),
        "boundary-kissing disconnected tetra must raise slice d_hi and reject the pair"
    );
}
