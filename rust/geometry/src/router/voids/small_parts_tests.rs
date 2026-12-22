// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};
use crate::Vector3;

/// A 1 mm fan of 256 faces in the plane z = `at[2]`.
fn fan(at: [f64; 3]) -> Mesh {
    cone(at, 0.)
}

/// The fan with its centre raised by `height`.
fn cone(at: [f64; 3], height: f64) -> Mesh {
    let mut mesh = Mesh::new();
    mesh.origin = at;
    let up = Vector3::z();
    mesh.add_vertex(Point3::new(0., 0., height), up);
    for k in 0..256 {
        let a = std::f64::consts::TAU * k as f64 / 256.;
        mesh.add_vertex(Point3::new(0.0005 * a.cos(), 0.0005 * a.sin(), 0.), up);
    }
    for k in 0..256 {
        mesh.add_triangle(0, 1 + k, 1 + (k + 1) % 256);
    }
    mesh
}

fn opening(kind: CutterKind) -> VoidContext {
    VoidContext {
        openings: vec![kind.clone()],
        merged_openings: vec![kind],
        param: None,
        bool2d: None,
    }
}

/// The half of the unit cube below x + y = 1.
fn wedge() -> VoidContext {
    let p = |i: usize| {
        [
            [0., 0., 0.],
            [1., 0., 0.],
            [0., 1., 0.],
            [0., 0., 1.],
            [1., 0., 1.],
            [0., 1., 1.],
        ][i]
    };
    let faces = [
        [0, 2, 1],
        [3, 4, 5],
        [0, 1, 4],
        [0, 4, 3],
        [1, 2, 5],
        [1, 5, 4],
        [2, 0, 3],
        [2, 3, 5],
    ];
    let mut mesh = Mesh::new();
    for face in faces {
        let base = mesh.vertex_count() as u32;
        face.iter()
            .for_each(|&i| mesh.add_vertex(Point3::from(p(i)), Vector3::zeros()));
        mesh.add_triangle(base, base + 1, base + 2);
    }
    opening(CutterKind::NonRectangular(
        mesh,
        Point3::origin(),
        Point3::new(1., 1., 1.),
        None,
    ))
}

fn settle(at: [f64; 3], context: &VoidContext) -> (usize, usize) {
    settle_mesh(fan(at), context)
}

fn settle_mesh(mut mesh: Mesh, context: &VoidContext) -> (usize, usize) {
    clean_host(&mut mesh);
    assert_eq!(
        mesh.triangle_count(),
        256,
        "kept until the openings are known"
    );
    let aside = set_aside(&mut mesh, context);
    (
        mesh.triangle_count(),
        aside.map_or(0, |part| part.triangle_count()),
    )
}

#[test]
fn reach_is_judged_on_the_opening_solid_14427() {
    // Inside the solid, beside it but inside its bounds, and clear of both.
    assert_eq!(
        settle([0.2, 0.2, 0.5], &wedge()),
        (0, 0),
        "a reached part gets operand cleanup"
    );
    assert_eq!(settle([0.8, 0.8, 0.5], &wedge()), (0, 256));
    assert_eq!(settle([3., 0.2, 0.5], &wedge()), (0, 256));
}

#[test]
fn a_flat_part_on_the_face_an_opening_starts_from_is_reached_14427() {
    let context = opening(CutterKind::Rectangular(
        Point3::origin(),
        Point3::new(1., 1., 1.),
        None,
    ));
    assert_eq!(settle([0.5, 0.5, 0.], &context), (0, 0));
    assert_eq!(settle([0.5, 0.5, -0.0001], &context), (0, 256));
    // Side contact only: the rim touches the plane x = 1.
    assert_eq!(settle([1.0005, 0.5, 0.5], &context), (0, 256));
}

#[test]
fn reach_changes_over_at_the_side_of_an_opening_14427() {
    const CUT: (usize, usize) = (0, 0);
    const KEPT: (usize, usize) = (0, 256);
    let side = opening(CutterKind::Rectangular(
        Point3::origin(),
        Point3::new(1., 1., 1.),
        None,
    ));
    // How far the 0.5 mm rim stops short of the side x = 1. An overlap below
    // one 15 µm grid step is contact.
    for (gap, expected) in [(-30e-6, CUT), (-10e-6, KEPT), (0., KEPT), (30e-6, KEPT)] {
        let at = [1.0005 + gap, 0.5, 0.5];
        assert_eq!(settle(at, &side), expected, "box, gap {gap}");
    }
    // The sloped side x + y = 1, approached along its normal. The rim meets it
    // at 0.5 mm, and the corner of the part's box at 0.5 mm * √2. A part
    // between the two is taken as reached.
    let rim = 0.0005;
    let corner = rim * std::f64::consts::SQRT_2;
    for (distance, expected) in [
        (rim - 30e-6, CUT),
        (rim + 30e-6, CUT),
        (corner - 30e-6, CUT),
        (corner + 30e-6, KEPT),
    ] {
        let c = 0.5 + distance * std::f64::consts::FRAC_1_SQRT_2;
        let at = [c, c, 0.5];
        assert_eq!(settle(at, &wedge()), expected, "slope, distance {distance}");
    }
}

/// A part up to two grid steps (30.5 µm) thick is widened like a flat one.
/// Shrunk by a step a side, its box would turn inside out and miss an opening
/// that surrounds it.
#[test]
fn a_part_thinner_than_two_grid_steps_is_still_reached_14427() {
    let unit_box = opening(CutterKind::Rectangular(
        Point3::origin(),
        Point3::new(1., 1., 1.),
        None,
    ));
    for height in [5e-6, 20e-6, 30e-6, 31e-6, 40e-6] {
        for (name, context) in [("box", &unit_box), ("wedge", &wedge())] {
            let at = |z| settle_mesh(cone([0.2, 0.2, z], height), context);
            assert_eq!(at(0.5), (0, 0), "{name}, inside, {height}");
            assert_eq!(at(2.), (0, 256), "{name}, clear, {height}");
        }
    }
    // The gap left below the face z = 0 by a part 20 µm thick.
    for (gap, expected) in [(-10e-6, (0, 0)), (10e-6, (0, 0)), (20e-6, (0, 256))] {
        for (name, context) in [("box", &unit_box), ("wedge", &wedge())] {
            let part = cone([0.2, 0.2, -20e-6 - gap], 20e-6);
            assert_eq!(settle_mesh(part, context), expected, "{name}, gap {gap}");
        }
    }
}

#[test]
fn a_host_without_small_parts_keeps_its_operand_cleanup_14427() {
    let mut host = tris_to_mesh(&box_mesh([0.; 3], [1.; 3]));
    // A rounding sliver along one edge.
    let base = host.vertex_count() as u32;
    for p in [[0., 0., 0.], [1., 0., 0.], [0.5, 5e-6, 0.]] {
        host.add_vertex(Point3::from(p), Vector3::z());
    }
    host.add_triangle(base, base + 1, base + 2);
    let mut expected = host.clone();
    expected.clean_degenerate_exact_indexed();
    assert_eq!(expected.triangle_count(), 12);
    clean_host(&mut host);
    assert!(set_aside(&mut host, &wedge()).is_none());
    assert_eq!(
        (&host.positions, &host.normals, &host.indices),
        (&expected.positions, &expected.normals, &expected.indices)
    );
}

#[test]
fn only_the_small_part_leaves_the_host_14427() {
    let mut host = tris_to_mesh(&box_mesh([0.; 3], [1.; 3]));
    let alone = host.clone();
    host.merge(&fan([1.5, 0., 0.]));
    clean_host(&mut host);
    let aside = set_aside(&mut host, &wedge()).expect("the fan is out of reach");
    assert_eq!((host.triangle_count(), aside.triangle_count()), (12, 256));
    assert_eq!(
        host.bounds(),
        alone.bounds(),
        "the fan's vertices leave with it"
    );
}

/// A part gets the source cleanup before placement: its face across an edge
/// with a flat triangle on it is split there, and the flat triangle goes.
#[test]
fn a_kept_part_is_cleaned_as_source_geometry_14427() {
    let mut host = fan([3., 0.2, 0.5]);
    let base = host.vertex_count() as u32 - 1;
    // The edge from the middle of the fan up to `base + 1`, `base + 2` halfway.
    for p in [[0., 0., 2.], [0., 0., 1.], [2., 0., 2.], [0., 2., 1.]] {
        host.add_vertex(Point3::from(p.map(|c| c * 0.0005)), Vector3::z());
    }
    let [top, half, whole, split] = [1, 2, 3, 4].map(|k| base + k);
    for [a, b, c] in [[0, top, whole], [0, half, top], [0, split, half], [half, split, top]] {
        host.add_triangle(a, b, c);
    }
    let flat = |mesh: &Mesh| {
        let faces = mesh.indices.chunks_exact(3).filter_map(|t| corners(mesh, t));
        faces.filter(|[a, b, c]| (b - a).cross(&(c - a)).norm() == 0.).count()
    };
    assert_eq!((flat(&host), host.triangle_count()), (1, 260));
    clean_host(&mut host);
    let aside = set_aside(&mut host, &wedge()).expect("out of reach");
    assert_eq!((flat(&aside), aside.triangle_count()), (0, 260));
}

#[test]
fn a_host_with_a_boolean_item_keeps_its_operand_cleanup_14427() {
    use crate::router::processing::SourceHygiene;
    use crate::source_origin::SourceOrigin;
    for (marks, kept) in [([true, true], true), ([true, false], false), ([false, true], false)] {
        let (mut origin, mut host) = (SourceOrigin::default(), fan([0.; 3]));
        let half = host.indices.len() / 2;
        origin.record(0, half, marks[0]);
        origin.record(half, 2 * half, marks[1]);
        let mut operand = host.clone();
        SourceHygiene::BooleanOperand.apply(&mut operand);
        SourceHygiene::VoidHost.apply_by_origin(&mut host, &origin);
        assert!(operand.indices.len() < 256 * 3, "operand cleanup erases the fan");
        assert_eq!(host.indices.len() == 256 * 3, kept, "{marks:?}");
        assert!(kept || host.indices == operand.indices, "{marks:?}");
    }
}
