// SPDX-License-Identifier: MPL-2.0
//! #14997. Feed bad recovered footprints to the real planar subtraction.
//! Only the recovery is deliberately wrong. The numerical cut, acceptance,
//! mesh, per-host failure list and summary are all the ordinary ones.
use super::{
    account, execute, parametric_fixture, CutterKind, GeometryRouter, Mesh, Point3,
    TessellationQuality, Vector3, VoidContext, ID,
};
use crate::extrusion::{apply_transform, extrude_profile_watertight};
use crate::mesh_check::{directed_closed, signed_volume};
use crate::profile::Profile2D;
use crate::router::voids::{bool2d_path::Bool2dCut, geom::infer_opening_frame};
use nalgebra::{Matrix4, Point2, Rotation3};

fn rectangle(x: f64, y: f64) -> Vec<Point2<f64>> {
    vec![
        Point2::new(-x, -y),
        Point2::new(x, -y),
        Point2::new(x, y),
        Point2::new(-x, y),
    ]
}

fn placed(x: f64, y: f64, z: f64, turn: f64) -> Matrix4<f64> {
    Rotation3::from_axis_angle(&Vector3::z_axis(), turn.to_radians()).to_homogeneous()
        * Matrix4::new_translation(&Vector3::new(x, y, z))
}

fn prism(x: f64, y: f64, depth: f64, pose: Matrix4<f64>) -> Mesh {
    let mut mesh =
        extrude_profile_watertight(&Profile2D::new(rectangle(x, y)), depth, None).unwrap();
    apply_transform(&mut mesh, &pose);
    mesh
}

fn slab(turn: f64, openings: Vec<CutterKind>, footprint: Vec<Point2<f64>>) -> (Mesh, VoidContext) {
    let wt = placed(0., 0., -0.4, turn);
    let host = prism(0.55, 0.55, 0.4, wt);
    let cut = Bool2dCut {
        host_profile: Profile2D::new(rectangle(0.55, 0.55)),
        depth: 0.4,
        dir_sign: 1.,
        wt,
        footprints: vec![footprint],
        residual: None,
    };
    let ctx = VoidContext {
        merged_openings: openings.clone(),
        openings,
        param: None,
        bool2d: Some(cut),
    };
    (host, ctx)
}

fn run((host, ctx): (Mesh, VoidContext), expected: f64) -> GeometryRouter {
    let router = GeometryRouter::new();
    let cut = execute(host, &ctx, ID, TessellationQuality::default())
        .publish(&router)
        .unwrap();
    assert!(directed_closed(&cut));
    let volume = signed_volume(&cut).abs();
    assert!(
        (volume - expected).abs() < 0.00001,
        "got {volume}, expected {expected}"
    );
    router
}

fn reported(router: GeometryRouter) {
    let failures = router.take_csg_failures();
    let reports = failures
        .get(&ID)
        .expect("impossible opening volume went unreported");
    assert_eq!(reports.len(), 1);
    assert_eq!(reports[0].product_id, Some(ID));
    assert_eq!(reports[0].op, crate::BoolOp::Difference);
    assert_eq!(reports[0].reason.label(), "OpeningVolumeOutOfRange");
    let summary = &router.take_host_opening_diagnostics()[&ID];
    assert_eq!(summary.csg_failure_count, 1);
    assert_eq!(
        summary.first_failure_label.as_deref(),
        Some("OpeningVolumeOutOfRange")
    );
    assert!(router.take_csg_failures().is_empty());
}

fn covered_pair() -> (Mesh, VoidContext) {
    let opening = |x: f64, y: f64, end: f64| {
        CutterKind::Rectangular(
            Point3::new(x, -y, -0.3),
            Point3::new(end, y, -0.088),
            Some(Vector3::z()),
        )
    };
    // #14976. The union of the two footprints is 0.23 m². Cutting
    // those through both faces leaves 0.392 instead of 0.43524 m³.
    let footprint = [
        (-0.25, -0.25),
        (0.05, -0.25),
        (0.05, -0.2),
        (0.25, -0.2),
        (0.25, 0.2),
        (0.05, 0.2),
        (0.05, 0.25),
        (-0.25, 0.25),
    ]
    .map(|(x, y)| Point2::new(x, y))
    .to_vec();
    slab(
        0.,
        vec![opening(-0.25, 0.25, 0.05), opening(-0.05, 0.2, 0.25)],
        footprint,
    )
}

#[test]
fn through_cut_of_covered_cavities_keeps_the_mesh_and_reports_the_host() {
    reported(run(covered_pair(), 0.392));
}

#[test]
fn turned_offset_pair_loses_less_than_the_sum_but_more_than_the_union() {
    // Per pair the reported 12 × 12 loss in #14976 is about 0.0533.
    // The sum is 0.05724, the union 0.04956. Neither summing the
    // cutters nor using their world-axis bounds catches this error.
    let turned = |x, y, z| {
        let tool = prism(0.15, y, 0.212, placed(x, 0., z, 33.));
        let frame = infer_opening_frame(&tool, Some(&Vector3::z())).unwrap();
        CutterKind::DiagonalRectangular(tool, frame)
    };
    let cutters = vec![turned(-0.1, 0.25, -0.3), turned(0.1, 0.2, -0.28)];
    let fixture = slab(33., cutters, rectangle(0.1625, 0.205));
    reported(run(fixture, 0.484 - 0.0533));
}

fn inflated() -> (Mesh, VoidContext) {
    // A recovered depth just inside planar reconciliation's 3% volume
    // window. The closed 33° result is larger than the uncut body.
    let cutter = CutterKind::Rectangular(
        Point3::new(-0.05, -0.05, -1.),
        Point3::new(0.05, 0.05, 1.),
        Some(Vector3::z()),
    );
    let (host, mut ctx) = slab(33., vec![cutter], rectangle(0.03, 0.03));
    ctx.bool2d.as_mut().unwrap().depth = 0.408;
    (host, ctx)
}

#[test]
fn a_closed_result_larger_than_the_uncut_body_is_reported() {
    reported(run(inflated(), (1.21 - 0.0036) * 0.408));
}

#[test]
fn a_crack_in_the_source_makes_the_same_volume_comparison_unreliable() {
    let (mut host, ctx) = inflated();
    let i = host.indices[0] as usize * 3;
    let mut p = Point3::new(
        host.positions[i],
        host.positions[i + 1],
        host.positions[i + 2],
    )
    .cast::<f64>();
    p.z += 0.002;
    host.indices[0] = host.vertex_count() as u32;
    host.add_vertex(p, Vector3::z());
    assert!(!directed_closed(&host));
    assert!(run((host, ctx), (1.21 - 0.0036) * 0.408)
        .take_csg_failures()
        .is_empty());
}

#[test]
fn rejected_geometry_cannot_publish_a_volume_failure() {
    let (host, ctx) = covered_pair();
    let router = GeometryRouter::new();
    account().scope(|| {
        let outcome = execute(host, &ctx, ID, TessellationQuality::default());
        crate::resource::stop(crate::resource::ProgramStop::Cancelled);
        assert!(outcome.publish(&router).is_err());
    });
    assert!(router.take_csg_failures().is_empty());
    assert!(router.take_host_opening_diagnostics().is_empty());
}

#[test]
fn parametric_cut_limited_by_the_host_ignores_excess_cutter_depth() {
    // A 1 × 2 opening two metres deep intersects only 1 m of slab.
    // Corrupt its recovered width. The wrong 4 m³ result still fits
    // inside the raw volume of the untrimmed cutter.
    let (host, mut ctx) = parametric_fixture();
    let small = CutterKind::Rectangular(
        Point3::new(-0.5, -1., -1.),
        Point3::new(0.5, 1., 1.),
        Some(Vector3::z()),
    );
    ctx.openings = vec![small.clone()];
    ctx.merged_openings = vec![small];
    reported(run((host, ctx), 96.));
}

#[test]
fn a_window_intentionally_extended_through_both_wall_faces_is_quiet() {
    let mut wt = Rotation3::from_axis_angle(&Vector3::x_axis(), std::f64::consts::FRAC_PI_2)
        .to_homogeneous();
    wt[(1, 3)] = 0.1;
    let host = prism(1., 1., 0.2, wt);
    let tool = CutterKind::Rectangular(
        Point3::new(-0.5, -0.08, -0.5),
        Point3::new(0.5, 0.08, 0.5),
        Some(Vector3::y()),
    );
    let ctx = VoidContext {
        openings: vec![tool.clone()],
        merged_openings: vec![tool],
        param: None,
        bool2d: Some(Bool2dCut {
            host_profile: Profile2D::new(rectangle(1., 1.)),
            depth: 0.2,
            dir_sign: 1.,
            wt,
            footprints: vec![rectangle(0.5, 0.5)],
            residual: None,
        }),
    };
    assert!(run((host, ctx), 0.6).take_csg_failures().is_empty());
}

#[test]
fn a_triangular_cavity_cannot_remove_its_empty_corners() {
    // The triangle occupies half its box. A 0.04 m³ loss fits in the
    // clipped box (0.053) but not the solid (0.0265).
    let profile = Profile2D::new(vec![
        Point2::new(-0.25, -0.25),
        Point2::new(0.25, -0.25),
        Point2::new(0., 0.25),
    ]);
    let tool = extrude_profile_watertight(&profile, 0.212, Some(placed(0., 0., -0.3, 0.))).unwrap();
    let (lo, hi) = tool.bounds();
    let opening = CutterKind::NonRectangular(tool, lo.cast(), hi.cast(), Some(Vector3::z()));
    reported(run(slab(0., vec![opening], rectangle(0.2, 0.125)), 0.444));
}

#[test]
fn three_coincident_cutters_cannot_deduct_the_same_overlap_twice() {
    let tool = CutterKind::Rectangular(
        Point3::new(-0.2, -0.2, -1.),
        Point3::new(0.2, 0.2, 1.),
        Some(Vector3::z()),
    );
    let fixture = slab(0., vec![tool; 3], rectangle(0.2, 0.2));
    assert!(run(fixture, 0.42).take_csg_failures().is_empty());
}

#[test]
fn a_large_local_origin_is_not_a_large_rounding_error() {
    let (mut host, mut ctx) = covered_pair();
    let offset = Vector3::new(5_000_000., 2_000_000., 40.);
    host.origin = offset.into();
    let planar = ctx.bool2d.as_mut().unwrap();
    planar.wt = Matrix4::new_translation(&offset) * planar.wt;
    for kind in ctx.openings.iter_mut().chain(&mut ctx.merged_openings) {
        let CutterKind::Rectangular(lo, hi, _) = kind else {
            unreachable!()
        };
        *lo += offset;
        *hi += offset;
    }
    reported(run((host, ctx), 0.392));
}

#[test]
fn an_oversized_through_cut_still_reports_on_a_turned_wall() {
    // The recovery footprint is deliberately wider than the actual
    // window. Even extending the window through the wall allows 0.216 m³,
    // whereas this accepted result removes 0.36 m³.
    let pose = |depth: f64| {
        placed(0., depth * 0.5, 0., 15.)
            * Rotation3::from_axis_angle(&Vector3::x_axis(), std::f64::consts::FRAC_PI_2)
                .to_homogeneous()
    };
    let wt = pose(0.3);
    let host = prism(2.5, 1.5, 0.3, wt);
    let mesh = prism(0.3, 0.6, 0.1, pose(0.1));
    let normal = Vector3::new(wt[(0, 2)], wt[(1, 2)], wt[(2, 2)]);
    let frame = infer_opening_frame(&mesh, Some(&normal)).unwrap();
    let tool = CutterKind::DiagonalRectangular(mesh, frame);
    let ctx = VoidContext {
        openings: vec![tool.clone()],
        merged_openings: vec![tool],
        param: None,
        bool2d: Some(Bool2dCut {
            host_profile: Profile2D::new(rectangle(2.5, 1.5)),
            depth: 0.3,
            dir_sign: 1.,
            wt,
            footprints: vec![rectangle(0.5, 0.6)],
            residual: None,
        }),
    };
    reported(run((host, ctx), 4.14));
}

fn box_bounds(lo: [f64; 3], hi: [f64; 3]) -> Mesh {
    let c = [
        Point3::new(lo[0], lo[1], lo[2]),
        Point3::new(hi[0], lo[1], lo[2]),
        Point3::new(hi[0], hi[1], lo[2]),
        Point3::new(lo[0], hi[1], lo[2]),
        Point3::new(lo[0], lo[1], hi[2]),
        Point3::new(hi[0], lo[1], hi[2]),
        Point3::new(hi[0], hi[1], hi[2]),
        Point3::new(lo[0], hi[1], hi[2]),
    ];
    let mut mesh = Mesh::new();
    for face in [
        [0, 3, 2, 1],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [2, 3, 7, 6],
        [0, 4, 7, 3],
        [1, 2, 6, 5],
    ] {
        let normal = (c[face[1]] - c[face[0]])
            .cross(&(c[face[2]] - c[face[0]]))
            .normalize();
        let base = mesh.vertex_count() as u32;
        for index in face {
            mesh.add_vertex(c[index], normal);
        }
        mesh.add_triangle(base, base + 1, base + 2);
        mesh.add_triangle(base, base + 2, base + 3);
    }
    mesh
}

fn flipped(mut mesh: Mesh) -> Mesh {
    for tri in mesh.indices.chunks_exact_mut(3) {
        tri.swap(1, 2);
    }
    mesh
}

fn combine(mut a: Mesh, b: &Mesh) -> Mesh {
    a.merge(b);
    a
}

fn rect_ctx(lo: [f64; 3], hi: [f64; 3]) -> VoidContext {
    let tool = CutterKind::Rectangular(Point3::from(lo), Point3::from(hi), Some(Vector3::z()));
    VoidContext {
        openings: vec![tool.clone()],
        merged_openings: vec![tool],
        param: None,
        bool2d: None,
    }
}

#[test]
fn disjoint_opposite_winding_shells_are_unchecked() {
    use super::Execution;
    use crate::mesh_check::has_conflicting_shell_winding;
    use crate::router::voids::volume::{self, Verdict};

    let execution = Execution::new(TessellationQuality::default());
    let unit = box_bounds([0., 0., 0.], [1., 1., 1.]);
    let far_flip = flipped(box_bounds([2., 0., 0.], [3., 1., 1.]));
    let ctx = rect_ctx([0.25, 0.25, -0.5], [0.75, 0.75, 1.5]);

    // Equal-|V| opposite-winding disjoint cubes: partial cut and full shell consumption.
    let equal_host = combine(unit.clone(), &far_flip);
    assert!(directed_closed(&equal_host));
    assert!(has_conflicting_shell_winding(&equal_host, &[1.5, 0.5, 0.5]));
    let equal_cut = combine(box_bounds([0., 0., 0.], [0.75, 1., 1.]), &far_flip);
    for cut in [&equal_cut, &far_flip] {
        let before = volume::before(&execution, &equal_host, &ctx);
        let (_, verdict) = volume::after(&execution, before, cut, &ctx);
        assert!(matches!(verdict, Verdict::Unchecked));
    }

    // Unequal-|V| disjoint opposite-winding host (+1.0 and -0.8 -> net 0.2 > before_tol):
    // partial cut, single-shell consumption, re-oriented outward cut, and empty cut.
    let smaller_flip = flipped(box_bounds([2., 0., 0.], [2.8, 1., 1.]));
    let unequal_host = combine(unit.clone(), &smaller_flip);
    let partial_cut = combine(unit.clone(), &flipped(box_bounds([2., 0., 0.], [2.55, 1., 1.])));
    let reoriented_outward_cut = combine(unit.clone(), &box_bounds([2., 0., 0.], [2.7, 1., 1.]));
    let empty_cut = Mesh::new();
    let ctx_b = rect_ctx([2.15, 0.25, -0.5], [2.65, 0.75, 1.5]);
    for cut in [&partial_cut, &unit, &smaller_flip, &reoriented_outward_cut, &empty_cut] {
        let before = volume::before(&execution, &unequal_host, &ctx_b);
        let (_, verdict) = volume::after(&execution, before, cut, &ctx_b);
        assert!(matches!(verdict, Verdict::Unchecked));
    }

    // Consistent host whose cut result introduces disjoint opposite-winding shells.
    let mixed_cut = combine(unit.clone(), &flipped(box_bounds([2., 0., 0.], [2.5, 1., 1.])));
    let small_ctx = rect_ctx([0.1, 0.1, -0.5], [0.3, 0.3, 1.5]);
    let before = volume::before(&execution, &unit, &small_ctx);
    let (_, verdict) = volume::after(&execution, before, &mixed_cut, &small_ctx);
    assert!(matches!(verdict, Verdict::Unchecked));
}

#[test]
fn non_nested_aabb_and_edge_sharing_opposite_shells_are_unchecked() {
    use super::Execution;
    use crate::mesh_check::has_conflicting_shell_winding;
    use crate::router::voids::volume::{self, Verdict};

    let execution = Execution::new(TessellationQuality::default());

    // (a) Right triangular prism (x,y >= 0, x+y <= 4, z in [0,1], +8 m³) + disjoint
    // flipped box [2.5,3.5]² x [0.25,0.75] (-0.5 m³) strictly outside the prism yet
    // inside the prism's AABB: removing the box makes 7.5 -> 8 and must be Unchecked.
    let tri_prism = extrude_profile_watertight(
        &Profile2D::new(vec![
            Point2::new(0., 0.),
            Point2::new(4., 0.),
            Point2::new(0., 4.),
        ]),
        1.0,
        None,
    )
    .unwrap();
    let outside_box = flipped(box_bounds([2.5, 2.5, 0.25], [3.5, 3.5, 0.75]));
    let prism_host = combine(tri_prism.clone(), &outside_box);
    assert!(directed_closed(&prism_host));
    assert!(has_conflicting_shell_winding(&prism_host, &[2.0, 2.0, 0.5]));
    let ctx_prism = rect_ctx([2.4, 2.4, 0.0], [3.6, 3.6, 1.0]);
    let before = volume::before(&execution, &prism_host, &ctx_prism);
    let (_, verdict) = volume::after(&execution, before, &tri_prism, &ctx_prism);
    assert!(matches!(verdict, Verdict::Unchecked));

    // (b) Unit cube [0,1]³ (+1) + flipped [1,1.5] x [1,2] x [0,1] (-0.5) sharing
    // only a vertical (2,2) edge: must stay separate shells and be Unchecked.
    let unit = box_bounds([0., 0., 0.], [1., 1., 1.]);
    let edge_flip = flipped(box_bounds([1., 1., 0.], [1.5, 2., 1.]));
    let edge_host = combine(unit.clone(), &edge_flip);
    assert!(directed_closed(&edge_host));
    assert!(has_conflicting_shell_winding(&edge_host, &[0.75, 1.0, 0.5]));
    let ctx_edge = rect_ctx([1.0, 1.0, -0.5], [1.5, 2.0, 1.5]);
    let before = volume::before(&execution, &edge_host, &ctx_edge);
    let (_, verdict) = volume::after(&execution, before, &unit, &ctx_edge);
    assert!(matches!(verdict, Verdict::Unchecked));

    // Same-winding edge-sharing cubes stay checked.
    let edge_same = combine(unit.clone(), &box_bounds([1., 1., 0.], [1.5, 2., 1.]));
    assert!(!has_conflicting_shell_winding(&edge_same, &[0.75, 1.0, 0.5]));
}

#[test]
fn saturated_coords_multi_shell_cap_and_mixed_cutter_fall_back_safely() {
    use super::Execution;
    use crate::mesh_check::has_conflicting_shell_winding;
    use crate::router::voids::volume::{self, Verdict};

    // (c1) Saturated grid coordinates (>= 1e14) decline as ambiguous (true).
    let huge = box_bounds([1.0e15, 1.0e15, 0.0], [2.0e15, 2.0e15, 1.0e15]);
    assert!(has_conflicting_shell_winding(&huge, &[1.5e15, 1.5e15, 0.5e15]));

    // (c2) Mixed-sign mesh exceeding MAX_SHELLS (64) declines without quadratic scan.
    let mut many = Mesh::new();
    for i in 0..66 {
        let x = (i as f64) * 2.0;
        let b = box_bounds([x, 0., 0.], [x + 1., 1., 1.]);
        many.merge(&if i % 2 == 0 { b } else { flipped(b) });
    }
    assert!(has_conflicting_shell_winding(&many, &[66.0, 0.5, 0.5]));

    // (d) Mixed-winding NonRectangular cutter (+2.0 and -1.6 -> signed sum 0.4)
    // must fall back to its clipped box credit (2.8) instead of tightening to 0.4.
    let execution = Execution::new(TessellationQuality::default());
    let host = box_bounds([0., 0., 0.], [3., 2., 1.]);
    let mixed_cutter = combine(
        box_bounds([0., 0., -0.5], [1., 1., 1.5]),
        &flipped(box_bounds([2., 0., -0.5], [2.8, 1., 1.5])),
    );
    let cutter = CutterKind::NonRectangular(
        mixed_cutter,
        Point3::new(0., 0., -0.5),
        Point3::new(2.8, 1., 1.5),
        None,
    );
    let ctx = VoidContext {
        openings: vec![cutter.clone()],
        merged_openings: vec![cutter],
        param: None,
        bool2d: None,
    };
    let before = volume::before(&execution, &host, &ctx).expect("measurable box host");
    let (boxes, solids) = before.credit_for_test(&execution, &ctx);
    assert!((boxes - 2.8).abs() < 1.0e-6, "expected 2.8 box credit, got {boxes}");
    assert!((solids - boxes).abs() < 1.0e-6, "mixed cutter must fall back to box credit: {solids}");
    let cut_5m3 = box_bounds([0., 0., 0.], [2.5, 2., 1.]);
    let (_, verdict) = volume::after(&execution, Some(before), &cut_5m3, &ctx);
    assert!(matches!(verdict, Verdict::Plausible));
}

#[test]
fn nested_hollow_cavity_stays_checked_and_reports_impossible_cut() {
    use super::Execution;
    use crate::mesh_check::has_conflicting_shell_winding;
    use crate::router::voids::volume::{self, Verdict};

    let execution = Execution::new(TessellationQuality::default());
    let outer = box_bounds([0., 0., 0.], [2., 2., 1.]);
    let cavity = flipped(box_bounds([0.5, 0.5, 0.25], [1.5, 1.5, 0.75]));
    let overcut_outer = box_bounds([0., 0., 0.], [1.8, 2., 1.]);
    let ctx = rect_ctx([0.1, 0.1, -0.5], [0.3, 0.3, 1.5]);

    // Outward outer (+4.0) + inward nested cavity (-0.5) = 3.5 m³.
    // Shrinking the outer shell to 3.6 removes 0.40 m³ against a 0.04 m³ allowance.
    let hollow_host = combine(outer, &cavity);
    let hollow_overcut = combine(overcut_outer, &cavity);
    assert!(directed_closed(&hollow_host) && directed_closed(&hollow_overcut));
    assert!(!has_conflicting_shell_winding(&hollow_host, &[1.0, 1.0, 0.5]));
    assert!(!has_conflicting_shell_winding(&hollow_overcut, &[0.9, 1.0, 0.5]));

    let before = volume::before(&execution, &hollow_host, &ctx);
    let (_, verdict) = volume::after(&execution, before, &hollow_host, &ctx);
    assert!(matches!(verdict, Verdict::Plausible));

    let before = volume::before(&execution, &hollow_host, &ctx);
    let (_, verdict) = volume::after(&execution, before, &hollow_overcut, &ctx);
    assert!(matches!(verdict, Verdict::Impossible));

    // Inward outer (-4.0) + outward nested cavity (+0.5) stays checked as well.
    let flipped_host = flipped(hollow_host);
    let flipped_overcut = flipped(hollow_overcut);
    let before = volume::before(&execution, &flipped_host, &ctx);
    let (_, verdict) = volume::after(&execution, before, &flipped_overcut, &ctx);
    assert!(matches!(verdict, Verdict::Impossible));
}

fn u_prism_mesh() -> Mesh {
    // U-shaped footprint [0, 4]^2 \ (1 < x < 3, y > 1) extruded over z in [0, 2] (+20 m^3).
    let poly: [[f64; 2]; 8] = [
        [0., 0.],
        [4., 0.],
        [4., 4.],
        [3., 4.],
        [3., 1.],
        [1., 1.],
        [1., 4.],
        [0., 4.],
    ];
    let mut mesh = Mesh::new();
    for &[x, y] in &poly {
        mesh.add_vertex(Point3::new(x, y, 0.), Vector3::z());
    }
    for &[x, y] in &poly {
        mesh.add_vertex(Point3::new(x, y, 2.), Vector3::z());
    }
    let cap_tris: [[u32; 3]; 6] = [
        [0, 1, 4],
        [0, 4, 5],
        [0, 5, 7],
        [5, 6, 7],
        [1, 2, 4],
        [2, 3, 4],
    ];
    for [a, b, c] in cap_tris {
        mesh.add_triangle(a, c, b);
        mesh.add_triangle(a + 8, b + 8, c + 8);
    }
    for i in 0..8u32 {
        let next = (i + 1) % 8;
        mesh.add_triangle(i, next, next + 8);
        mesh.add_triangle(i, next + 8, i + 8);
    }
    mesh
}

#[test]
fn partial_overlap_across_concave_notch_is_unchecked() {
    use super::Execution;
    use crate::mesh_check::has_conflicting_shell_winding;
    use crate::router::voids::volume::{self, Verdict};

    // Outward U-prism (+20 m^3) + flipped bar [0.5,3.5] x [2,3] x [0.5,1.5] (-3 m^3).
    // All 8 bar vertices lie strictly inside the U's arms, yet its middle spans air
    // across the central notch (1 < x < 3, y > 1) and crosses the notch walls.
    let execution = Execution::new(TessellationQuality::default());
    let u_prism = u_prism_mesh();
    let spanning_bar = flipped(box_bounds([0.5, 2.0, 0.5], [3.5, 3.0, 1.5]));
    let host = combine(u_prism.clone(), &spanning_bar);
    assert!(directed_closed(&u_prism) && directed_closed(&host));
    assert!(has_conflicting_shell_winding(&host, &[2.0, 2.0, 1.0]));

    // Removing the bar leaves +20 m^3 vs cancelled signed sum +17 m^3; must stay
    // Unchecked rather than reporting a false Impossible cut.
    let ctx = rect_ctx([0.5, 2.0, 0.5], [3.5, 3.0, 1.5]);
    let before = volume::before(&execution, &host, &ctx);
    let (_, verdict) = volume::after(&execution, before, &u_prism, &ctx);
    assert!(matches!(verdict, Verdict::Unchecked));

    // A disjoint flipped box purely inside the notch air is also Unchecked.
    let notch_air = flipped(box_bounds([1.5, 2.0, 0.5], [2.5, 3.0, 1.5]));
    let air_host = combine(u_prism, &notch_air);
    assert!(directed_closed(&air_host));
    assert!(has_conflicting_shell_winding(&air_host, &[2.0, 2.0, 1.0]));
}

#[test]
fn point_contact_tetrahedron_is_order_invariant_unchecked() {
    use super::Execution;
    use crate::mesh_check::has_conflicting_shell_winding;
    use crate::router::voids::volume::{self, Verdict};

    let execution = Execution::new(TessellationQuality::default());
    let cube = box_bounds([0., 0., 0.], [2., 2., 2.]);
    let ctx = rect_ctx([0.0, 0.0, 0.0], [1.0, 1.0, 1.0]);

    let make_flipped_tet = |offset: [f64; 3], tri_rot: usize, vert_rot: usize| -> Mesh {
        let base: [[f64; 3]; 4] = [
            [0.0, 0.0, 0.0],
            [1.0, 0.5, 0.5],
            [0.5, 1.0, 0.5],
            [0.5, 0.5, 1.0],
        ];
        let mut mesh = Mesh::new();
        for p in base {
            mesh.add_vertex(
                Point3::new(p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]),
                Vector3::z(),
            );
        }
        // Inward-wound faces of the tetrahedron (negative signed volume).
        let faces: [[u32; 3]; 4] = [[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]];
        for f in 0..4 {
            let tri = faces[(f + tri_rot) % 4];
            mesh.add_triangle(
                tri[vert_rot % 3],
                tri[(vert_rot + 1) % 3],
                tri[(vert_rot + 2) % 3],
            );
        }
        mesh
    };

    // Touching [0,2]^3 only at corner (0,0,0): must be Unchecked across all
    // cyclic triangle rotations and per-triangle vertex rotations.
    for tri_rot in 0..4 {
        for vert_rot in 0..3 {
            let tet = make_flipped_tet([0.0, 0.0, 0.0], tri_rot, vert_rot);
            let host = combine(cube.clone(), &tet);
            assert!(directed_closed(&host));
            assert!(
                has_conflicting_shell_winding(&host, &[1.0, 1.0, 1.0]),
                "touching tet must be Unchecked for tri_rot={tri_rot}, vert_rot={vert_rot}"
            );
            let before = volume::before(&execution, &host, &ctx);
            let (_, verdict) = volume::after(&execution, before, &cube, &ctx);
            assert!(matches!(verdict, Verdict::Unchecked));
        }
    }

    // Strictly interior shifted tetrahedron stays checked across all rotations.
    for tri_rot in 0..4 {
        for vert_rot in 0..3 {
            let tet = make_flipped_tet([0.2, 0.2, 0.2], tri_rot, vert_rot);
            let host = combine(cube.clone(), &tet);
            assert!(directed_closed(&host));
            assert!(
                !has_conflicting_shell_winding(&host, &[1.0, 1.0, 1.0]),
                "interior tet cavity must stay checked for tri_rot={tri_rot}, vert_rot={vert_rot}"
            );
        }
    }
}

fn shear_x_by_z(mut mesh: Mesh) -> Mesh {
    for p in mesh.positions.chunks_exact_mut(3) {
        p[0] += p[2];
    }
    mesh
}

#[test]
fn crossing_shell_inside_hollow_body_is_unchecked_while_strict_island_stays_checked() {
    use super::Execution;
    use crate::mesh_check::has_conflicting_shell_winding;
    use crate::router::voids::volume::{self, Verdict};

    let execution = Execution::new(TessellationQuality::default());
    let outer = box_bounds([0., 0., 0.], [4., 4., 4.]);
    let cavity = flipped(box_bounds([1., 1., 1.], [3., 3., 3.]));

    // Outward [0,4]^3 (+64) + inward [1,3]^3 (-8) + outward [2,3.5] x [1.5,2.5]^2 (+1.5)
    // crossing the cavity wall at x = 3: signed sum is 57.5 vs 57.0 real material.
    let crossing_island = box_bounds([2., 1.5, 1.5], [3.5, 2.5, 2.5]);
    let crossing_host = combine(combine(outer.clone(), &cavity), &crossing_island);
    assert!(directed_closed(&crossing_host));
    assert!(has_conflicting_shell_winding(&crossing_host, &[2.0, 2.0, 2.0]));

    // A 1 m^3 through cut outside the cavity leaving 56 m^3 must stay Unchecked
    // instead of appearing to remove 1.5 m^3 against a 1 m^3 allowance.
    let ctx = rect_ctx([0., 0., 0.], [1., 1., 1.]);
    let cut_56m3 = box_bounds([0., 0., 0.], [4., 4., 3.5]);
    let before = volume::before(&execution, &crossing_host, &ctx);
    let (_, verdict) = volume::after(&execution, before, &cut_56m3, &ctx);
    assert!(matches!(verdict, Verdict::Unchecked));

    // Strictly nested non-crossing island [1.5,2.5]^3 (+1) inside [1,3]^3 (-8)
    // inside [0,4]^3 (+64) alternates winding cleanly and stays checked.
    let nested_island = box_bounds([1.5, 1.5, 1.5], [2.5, 2.5, 2.5]);
    let nested_host = combine(combine(outer.clone(), &cavity), &nested_island);
    assert!(directed_closed(&nested_host));
    assert!(!has_conflicting_shell_winding(&nested_host, &[2.0, 2.0, 2.0]));

    // Overlapping same-sign cavities and same-sign embedded solids are Unchecked.
    let overlap_cavity = flipped(box_bounds([2., 1., 1.], [3.5, 3., 3.]));
    let overlap_host = combine(combine(outer.clone(), &cavity), &overlap_cavity);
    assert!(directed_closed(&overlap_host));
    assert!(has_conflicting_shell_winding(&overlap_host, &[2.0, 2.0, 2.0]));

    let embedded_solid = box_bounds([0.2, 0.2, 0.2], [0.8, 0.8, 0.8]);
    let embedded_host = combine(combine(outer, &cavity), &embedded_solid);
    assert!(directed_closed(&embedded_host));
    assert!(has_conflicting_shell_winding(&embedded_host, &[2.0, 2.0, 2.0]));
}

#[test]
fn sheared_cavity_within_near_band_stays_checked_and_reports_impossible() {
    use super::Execution;
    use crate::mesh_check::has_conflicting_shell_winding;
    use crate::router::voids::volume::{self, Verdict};

    // Shear both [0,4]^3 and inward [1,3.99984] x [1,3]^2 by (x + z, y, z):
    // high-X faces overlap in AABB & 2D projection but sit 0.00016 / sqrt(2)
    // ~= 113 um apart (< 122 um CSG NearBand), so exact plane separation keeps
    // this strict hollow cavity checked.
    let execution = Execution::new(TessellationQuality::default());
    let outer = shear_x_by_z(box_bounds([0., 0., 0.], [4., 4., 4.]));
    let cavity = flipped(shear_x_by_z(box_bounds([1., 1., 1.], [3.99984, 3., 3.])));
    let overcut_outer = shear_x_by_z(box_bounds([0.2, 0., 0.], [4., 4., 4.]));
    let host = combine(outer, &cavity);
    let overcut = combine(overcut_outer, &cavity);
    assert!(directed_closed(&host) && directed_closed(&overcut));
    assert!(!has_conflicting_shell_winding(&host, &[4.0, 2.0, 2.0]));
    assert!(!has_conflicting_shell_winding(&overcut, &[4.1, 2.0, 2.0]));

    let ctx = rect_ctx([0.0, 0.1, -0.5], [0.2, 0.3, 4.5]);
    let before = volume::before(&execution, &host, &ctx);
    let (_, verdict) = volume::after(&execution, before, &host, &ctx);
    assert!(matches!(verdict, Verdict::Plausible));

    let before = volume::before(&execution, &host, &ctx);
    let (_, verdict) = volume::after(&execution, before, &overcut, &ctx);
    assert!(matches!(verdict, Verdict::Impossible));
}
