// SPDX-License-Identifier: MPL-2.0
//! #14997. Exercise the whole cut, including the choice of wall frame.
//! Check what was removed as well as the report. A window that ends up to
//! 1 mm short of both faces is cut through, a deeper one is a cavity (#16102).

use super::{
    box_mesh, execute, CutterKind, GeometryRouter, Mesh, Point3, TessellationQuality, Vector3,
    VoidContext, ID,
};
use crate::extrusion::{apply_transform, extrude_profile_watertight};
use crate::mesh_check::{directed_closed, signed_volume};
use crate::profile::Profile2D;
use crate::router::voids::geom::infer_opening_frame;
use nalgebra::{Matrix4, Point2, Rotation3};

/// Depth of a window 0.95 mm short of each face of the 0.3 m wall.
const SHORT: f64 = 0.2981;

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

fn wall(length: f64, angle: f64, openings: Vec<CutterKind>) -> (Mesh, VoidContext, f64) {
    let mut host = box_mesh(0., [length / 2., 0.15, 1.5]);
    apply_transform(&mut host, &turn(angle).to_homogeneous());
    let ctx = VoidContext {
        merged_openings: GeometryRouter::merge_rectangular_openings(&openings),
        openings,
        param: None,
        bool2d: None,
    };
    (host, ctx, angle)
}

/// `depth` is how near to the middle of the wall the cut surface comes: 0.15,
/// its faces, if the opening goes through. A skin is too thin for the volume.
fn quiet((host, ctx, angle): (Mesh, VoidContext, f64), expected: f64, depth: f64) {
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
    let normal = turn(angle) * Vector3::y();
    let nearest = result
        .positions
        .chunks_exact(3)
        .map(|p| (Vector3::new(p[0], p[1], p[2]).cast::<f64>() + Vector3::from(result.origin)).dot(&normal).abs())
        .fold(f64::INFINITY, f64::min);
    assert!((nearest - depth).abs() < 0.0001, "cut surface {nearest} from the middle, expected {depth}");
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
        wall(5., 15., vec![window(15., [0.6, SHORT, 1.2], true)]),
        0.6 * 0.3 * 1.2,
        0.15,
    );
}

#[test]
fn turned_cavity_alone_stays_closed_16102() {
    // 0.1 m of wall in front and behind: only the authored box is removed.
    quiet(
        wall(5., 15., vec![window(15., [0.6, 0.1, 1.2], true)]),
        0.6 * 0.1 * 1.2,
        0.05,
    );
}

#[test]
fn turned_short_window_beside_an_arched_light() {
    // Put the nonrectangular light first to rule out a first-cutter shortcut.
    let tools = vec![light(15.), window(15., [0.6, SHORT, 1.2], true)];
    quiet(wall(5., 15., tools), 0.6 * 0.3 * 1.2 + 0.034 * 0.3, 0.15);
}

#[test]
fn a_brep_slots_shortest_axis_is_not_its_penetration() {
    // The shortest axis is vertical (0.15), but the box gets extended
    // through the 0.30 m wall along its horizontal depth.
    quiet(
        wall(4., 33., vec![window(33., [1., SHORT, 0.15], false)]),
        1. * 0.3 * 0.15,
        0.15,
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
    quiet(fixture, 0.024, 0.15);
}

#[test]
fn a_half_degree_turn_uses_wall_thickness_even_with_a_bounds_retry() {
    // In world axes the wall projects to 0.387 m along the window normal.
    // The 0.36 m width only qualifies for extension in the true wall frame.
    let tool = window(0.5, [0.36, SHORT, 0.34], true);
    assert!(
        matches!(&tool, CutterKind::DiagonalRectangular(_,frame) if frame.near_axis_bounds.is_some())
    );
    quiet(wall(5., 0.5, vec![tool]), 0.36 * 0.34 * 0.3, 0.15);
}
