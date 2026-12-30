// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};
use crate::Vector3;

/// A 1 mm radius fan of 256 faces in the plane z = `at[2]`.
/// Rim chords are ~24.5 µm (below `MERGEABLE_EDGE`, above `SNAP_GRID`).
fn fan(at: [f64; 3]) -> Mesh {
    cone(at, 0.0)
}

/// The 1 mm radius fan with its centre raised by `height`.
fn cone(at: [f64; 3], height: f64) -> Mesh {
    let mut mesh = Mesh::new();
    mesh.origin = at;
    let up = Vector3::z();
    mesh.add_vertex(Point3::new(0.0, 0.0, height), up);
    for k in 0..256 {
        let a = std::f64::consts::TAU * k as f64 / 256.0;
        mesh.add_vertex(Point3::new(0.001 * a.cos(), 0.001 * a.sin(), 0.0), up);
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
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            [1.0, 0.0, 1.0],
            [0.0, 1.0, 1.0],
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
        Point3::new(1.0, 1.0, 1.0),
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
        (256, 0),
        "a reached part stays to be cut"
    );
    assert_eq!(settle([0.8, 0.8, 0.5], &wedge()), (0, 256));
    assert_eq!(settle([3.0, 0.2, 0.5], &wedge()), (0, 256));
}

#[test]
fn a_flat_part_on_the_face_an_opening_starts_from_is_reached_14427() {
    let context = opening(CutterKind::Rectangular(
        Point3::origin(),
        Point3::new(1.0, 1.0, 1.0),
        None,
    ));
    assert_eq!(settle([0.5, 0.5, 0.0], &context), (256, 0));
    assert_eq!(settle([0.5, 0.5, -0.0001], &context), (0, 256));
    // Side contact only: the 1 mm rim touches the plane x = 1.
    assert_eq!(settle([1.001, 0.5, 0.5], &context), (0, 256));
}

#[test]
fn reach_changes_over_at_the_side_of_an_opening_14427() {
    const CUT: (usize, usize) = (256, 0);
    const KEPT: (usize, usize) = (0, 256);
    let side = opening(CutterKind::Rectangular(
        Point3::origin(),
        Point3::new(1.0, 1.0, 1.0),
        None,
    ));
    let rim = 0.001;
    // How far the 1 mm rim stops short of the side x = 1. An overlap below
    // one 15 µm grid step is contact.
    for (gap, expected) in [(-30e-6, CUT), (-10e-6, KEPT), (0.0, KEPT), (30e-6, KEPT)] {
        let at = [1.0 + rim + gap, 0.5, 0.5];
        assert_eq!(settle(at, &side), expected, "box, gap {gap}");
    }
    // The sloped side x + y = 1, approached along its normal. The rim meets it
    // at 1 mm, and the corner of the part's box at 1 mm * √2. A part between
    // the two misses the solid despite the overlap of its bounds.
    let corner = rim * std::f64::consts::SQRT_2;
    for (distance, expected) in [
        (rim - 30e-6, CUT),
        (rim + 30e-6, KEPT),
        (corner - 30e-6, KEPT),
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
        Point3::new(1.0, 1.0, 1.0),
        None,
    ));
    for height in [5e-6, 20e-6, 30e-6, 31e-6, 40e-6] {
        for (name, context) in [("box", &unit_box), ("wedge", &wedge())] {
            let at = |z| settle_mesh(cone([0.2, 0.2, z], height), context);
            assert_eq!(at(0.5), (256, 0), "{name}, inside, {height}");
            assert_eq!(at(2.0), (0, 256), "{name}, clear, {height}");
        }
    }
    // The gap left below the face z = 0 by a part 20 µm thick.
    for (gap, expected) in [(-10e-6, (256, 0)), (10e-6, (256, 0)), (20e-6, (0, 256))] {
        for (name, context) in [("box", &unit_box), ("wedge", &wedge())] {
            let part = cone([0.2, 0.2, -20e-6 - gap], 20e-6);
            assert_eq!(settle_mesh(part, context), expected, "{name}, gap {gap}");
        }
    }
}

#[test]
fn a_host_without_small_parts_keeps_its_operand_cleanup_14427() {
    let mut host = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
    // A rounding sliver along one edge.
    let base = host.vertex_count() as u32;
    for p in [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.5, 5e-6, 0.0]] {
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
    let mut host = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
    let alone = host.clone();
    host.merge(&fan([1.5, 0.0, 0.0]));
    clean_host(&mut host);
    let aside = set_aside(&mut host, &wedge()).expect("the fan is out of reach");
    assert_eq!((host.triangle_count(), aside.triangle_count()), (12, 256));
    assert_eq!(
        host.bounds(),
        alone.bounds(),
        "the fan's vertices leave with it"
    );
}

/// A 1 mm x 1 mm x 10 µm closed plate has sub-grid sides whose removal would
/// break closure. `clean_host` preserves all 12 faces until reach is known;
/// `set_aside` gives an unreached plate `Watertight` cleanup (12 faces) and a
/// reached plate operand cleanup (4 faces).
#[test]
fn a_subgrid_closed_plate_keeps_watertight_until_reached_14427() {
    let plate = |at: [f64; 3]| {
        let mut mesh = tris_to_mesh(&box_mesh([0.0; 3], [0.001, 0.001, 10e-6]));
        mesh.origin = at;
        mesh
    };
    let mut missed = plate([2.0, 0.0, 0.0]);
    clean_host(&mut missed);
    assert_eq!(missed.triangle_count(), 12, "preserves thin closed sides until reach");
    let aside = set_aside(&mut missed, &wedge()).expect("plate is clear of wedge");
    assert_eq!((missed.triangle_count(), aside.triangle_count()), (0, 12));

    let mut reached = plate([0.2, 0.2, 0.5]);
    clean_host(&mut reached);
    assert_eq!(reached.triangle_count(), 12);
    assert!(set_aside(&mut reached, &wedge()).is_none());
    assert_eq!(
        reached.triangle_count(),
        4,
        "reached sub-grid part receives operand cleanup before cutting"
    );
}

fn mesh_area_and_unpaired_edges(mesh: &Mesh) -> (f64, usize) {
    let mut area = 0.0;
    let mut first_at: FxHashMap<[u32; 3], u32> = FxHashMap::default();
    let mut edges: FxHashMap<(u32, u32), i32> = FxHashMap::default();
    for t in mesh.indices.chunks_exact(3) {
        let [a, b, c] = corners_v3(mesh, t).expect("valid triangle corners");
        area += 0.5 * v3::norm(v3::tri_normal(a, b, c));
        let mut weld = |idx: u32| -> u32 {
            let next = first_at.len() as u32;
            *first_at.entry(pos_key(mesh, idx)).or_insert(next)
        };
        let (v0, v1, v2) = (weld(t[0]), weld(t[1]), weld(t[2]));
        for (u, w) in [(v0, v1), (v1, v2), (v2, v0)] {
            if u < w {
                *edges.entry((u, w)).or_insert(0) += 1;
            } else if w < u {
                *edges.entry((w, u)).or_insert(0) -= 1;
            }
        }
    }
    let unpaired = edges.values().filter(|&&net| net != 0).count();
    (area, unpaired)
}

/// A closed `25 x 25 mm x 10 µm` plate has 8 thin side faces totaling 0.080%
/// of its area (below `ERASED_AREA = 0.1%`). Dropping them breaks closure, so
/// an untouched plate matches the unvoided `Watertight` control (12 faces,
/// paired edges, full area), while a reached plate still gets operand cleanup.
#[test]
fn a_25mm_subgrid_closed_plate_keeps_closure_until_reached_14427() {
    let plate = |at: [f64; 3]| {
        let mut mesh = tris_to_mesh(&box_mesh([0.0; 3], [0.025, 0.025, 10e-6]));
        mesh.origin = at;
        mesh
    };
    let mut unvoided = plate([2.0, 0.0, 0.0]);
    SourceHygiene::Watertight.apply(&mut unvoided);
    let (unvoided_area, unvoided_open) = mesh_area_and_unpaired_edges(&unvoided);
    assert_eq!((unvoided.triangle_count(), unvoided_open), (12, 0));

    let mut missed = plate([2.0, 0.0, 0.0]);
    clean_host(&mut missed);
    assert_eq!(missed.triangle_count(), 12);
    let aside = set_aside(&mut missed, &wedge()).expect("distant opening misses 25 mm plate");
    let (aside_area, aside_open) = mesh_area_and_unpaired_edges(&aside);
    assert_eq!((missed.triangle_count(), aside.triangle_count()), (0, 12));
    assert_eq!(aside_open, 0, "missed plate stays watertight");
    assert!(
        (aside_area - unvoided_area).abs() <= unvoided_area * 1e-6,
        "missed plate area {aside_area} vs unvoided {unvoided_area}"
    );

    let mut reached = plate([0.2, 0.2, 0.5]);
    clean_host(&mut reached);
    assert_eq!(reached.triangle_count(), 12);
    assert!(set_aside(&mut reached, &wedge()).is_none());
    assert_eq!(
        reached.triangle_count(),
        4,
        "reached 25 mm plate still gets operand cleanup"
    );
}
