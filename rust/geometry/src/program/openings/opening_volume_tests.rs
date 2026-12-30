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
