// SPDX-License-Identifier: MPL-2.0
//! #14997. Exercise the whole cut, including the choice of wall frame.
//! Check what was removed as well as the report. Keeping a floating
//! cavity at its authored depth would also silence a false warning.

use super::{
    box_mesh, execute, CutterKind, GeometryRouter, Mesh, Point3, TessellationQuality, Vector3,
    VoidContext, ID,
};
use crate::extrusion::{apply_transform, extrude_profile_watertight};
use crate::mesh_check::{directed_closed, signed_volume};
use crate::profile::Profile2D;
use crate::router::voids::geom::infer_opening_frame;
use nalgebra::{Matrix4, Point2, Rotation3};

fn turn(degrees: f64) -> Rotation3<f64> {
    Rotation3::from_axis_angle(&Vector3::z_axis(), degrees.to_radians())
}

fn window(angle: f64, dimensions: [f64; 3], authored: bool) -> CutterKind {
    let mut mesh = box_mesh(0., dimensions.map(|s| s * 0.5));
    let rotation = turn(angle);
    apply_transform(&mut mesh, &rotation.to_homogeneous());
    let normal = authored.then(|| rotation * Vector3::y());
    let mut frame = infer_opening_frame(&mesh, normal.as_ref()).unwrap();
    if frame.is_axis_aligned() {
        let (lo, hi) = mesh.bounds();
        frame.near_axis_bounds = Some((lo.cast(), hi.cast()));
    }
    CutterKind::DiagonalRectangular(mesh, frame)
}

/// The lower rectangle has area 0.02, the faceted arch adds 0.014 m².
fn light(angle: f64) -> CutterKind {
    let outline = [
        (-0.1, -0.1),
        (0.1, -0.1),
        (0.1, 0.),
        (0.06, 0.08),
        (0., 0.1),
        (-0.06, 0.08),
        (-0.1, 0.),
    ];
    let profile = Profile2D::new(outline.map(|(x, z)| Point2::new(x, z)).to_vec());
    let mut mesh = extrude_profile_watertight(&profile, 0.4, None).unwrap();
    let rotation = turn(angle);
    let placement = rotation.to_homogeneous()
        * Matrix4::new_translation(&Vector3::new(1.25, 0.2, 0.))
        * Rotation3::from_axis_angle(&Vector3::x_axis(), std::f64::consts::FRAC_PI_2)
            .to_homogeneous();
    apply_transform(&mut mesh, &placement);
    let (lo, hi) = mesh.bounds();
    CutterKind::NonRectangular(mesh, lo.cast(), hi.cast(), Some(rotation * Vector3::y()))
}

fn wall(length: f64, angle: f64, openings: Vec<CutterKind>) -> (Mesh, VoidContext) {
    let mut host = box_mesh(0., [length / 2., 0.15, 1.5]);
    apply_transform(&mut host, &turn(angle).to_homogeneous());
    let ctx = VoidContext {
        merged_openings: GeometryRouter::merge_rectangular_openings(&openings),
        openings,
        param: None,
        bool2d: None,
    };
    (host, ctx)
}

fn quiet((host, ctx): (Mesh, VoidContext), expected: f64) {
    let router = GeometryRouter::new();
    let before = signed_volume(&host).abs();
    let result = execute(host, &ctx, ID, TessellationQuality::default())
        .publish(&router)
        .unwrap();
    let removed = before - signed_volume(&result).abs();
    assert!(
        (removed - expected).abs() < 0.00025,
        "removed {removed}, expected {expected}"
    );
    assert!(
        directed_closed(&result),
        "an open output would skip the check"
    );
    let failures = router.take_csg_failures();
    assert!(failures.is_empty(), "unexpected cut failures: {failures:?}");
}

#[test]
fn turned_short_window_alone() {
    quiet(
        wall(5., 15., vec![window(15., [0.6, 0.1, 1.2], true)]),
        0.216,
    );
}

#[test]
fn turned_short_window_beside_an_arched_light() {
    // A world-axis box around the short tool holds only about 0.183 m³.
    // Put the nonrectangular light first to rule out a first-cutter shortcut.
    let tools = vec![light(15.), window(15., [0.6, 0.1, 1.2], true)];
    quiet(wall(5., 15., tools), 0.216 + 0.034 * 0.3);
}

#[test]
fn a_brep_slots_shortest_axis_is_not_its_penetration() {
    // The shortest axis is vertical (0.15), but the box gets extended
    // through the 0.30 m wall along its 0.20 m horizontal side.
    quiet(
        wall(4., 33., vec![window(33., [1., 0.2, 0.15], false)]),
        0.045,
    );
}

#[test]
fn an_embedded_pair_is_long_enough_to_extend_only_after_merging() {
    let part = |x| {
        CutterKind::Rectangular(
            Point3::new(x, -0.1, -0.1),
            Point3::new(x + 0.2, 0.1, 0.1),
            Some(Vector3::y()),
        )
    };
    let fixture = wall(4., 0., vec![part(-0.2), part(0.)]);
    assert_eq!(fixture.1.merged_openings.len(), 1);
    quiet(fixture, 0.024);
}

#[test]
fn a_half_degree_turn_uses_wall_thickness_even_with_a_bounds_retry() {
    // In world axes the wall projects to 0.387 m along the window normal.
    // The 0.36 m width only qualifies for extension in the true wall frame.
    let tool = window(0.5, [0.36, 0.1, 0.34], true);
    assert!(
        matches!(&tool, CutterKind::DiagonalRectangular(_,frame) if frame.near_axis_bounds.is_some())
    );
    quiet(wall(5., 0.5, vec![tool]), 0.36 * 0.34 * 0.3);
}
