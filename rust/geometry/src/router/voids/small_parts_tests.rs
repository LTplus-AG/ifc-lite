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

/// An ordinary wall with an `exact_collinear` cap sliver on shared indices
/// is repaired immediately in the object frame by `BooleanOperand`
/// (`Repair::ExactIndexed`). Deferring it past an oblique wall rotation would
/// let `f32` rounding break `exact_collinear` and drop the sliver without
/// splitting its neighbouring cap triangle.
#[test]
fn an_exact_collinear_cap_sliver_is_repaired_in_object_frame_14427() {
    let ring = [
        [0.0, -0.15],
        [8.936_317_863_306_3, -0.15],
        [9.236_318_744_722_33, -0.15],
        [9.237_045_965_728_32, 0.15],
        [0.0, 0.15],
    ];
    let mut host = Mesh::new();
    for z in [0.0, 5.9] {
        let n = if z == 0.0 { -Vector3::z() } else { Vector3::z() };
        for [x, y] in ring {
            host.add_vertex(Point3::new(x, y, z), n);
        }
    }
    for [a, b, c] in [
        [0, 2, 1],
        [0, 3, 2],
        [0, 4, 3],
        [5, 6, 7],
        [5, 7, 8],
        [5, 8, 9],
    ] {
        host.add_triangle(a, b, c);
    }
    for i in 0..5u32 {
        let j = (i + 1) % 5;
        host.add_triangle(i, j, 5 + j);
        host.add_triangle(i, 5 + j, 5 + i);
    }
    assert_eq!(mesh_area_and_unpaired_edges(&host).1, 0);

    let mut expected = host.clone();
    SourceHygiene::BooleanOperand.apply(&mut expected);
    assert_eq!(expected.triangle_count(), 16);
    assert_eq!(mesh_area_and_unpaired_edges(&expected).1, 0);

    clean_host(&mut host);
    assert_eq!(
        (&host.positions, &host.normals, &host.indices),
        (&expected.positions, &expected.normals, &expected.indices),
        "exact-collinear cap sliver on shared indices must repair in object frame"
    );

    let (ux, uy) = (-0.146_004_792_454_267_f64, -0.989_283_882_705_256_f64);
    let (vx, vy) = (-uy, ux);
    let (tx, ty, tz) = (-26.144_637_801_827_2_f64, 30.503_136_716_360_7_f64, 7.0_f64);
    for p in host.positions.chunks_exact_mut(3) {
        let (x, y, z) = (f64::from(p[0]), f64::from(p[1]), f64::from(p[2]));
        p[0] = (tx + ux * x + vx * y) as f32;
        p[1] = (ty + uy * x + vy * y) as f32;
        p[2] = (tz + z) as f32;
    }
    let opening_ctx = opening(CutterKind::Rectangular(
        Point3::new(-30.0, 20.0, 6.0),
        Point3::new(-24.0, 32.0, 14.0),
        None,
    ));
    assert!(set_aside(&mut host, &opening_ctx).is_none());
    assert_eq!(host.triangle_count(), 16, "oblique wall keeps repaired cap faces");
    assert_eq!(
        mesh_area_and_unpaired_edges(&host).1,
        0,
        "oblique wall must stay closed without T-junction openings"
    );
}

/// Triangular prism with exact-collinear cap ears whose neighbouring cap edge
/// uses distinct vertex indices (`collinear_cap_prism(0.0, true)`).
/// `BooleanOperand` (`Repair::ExactIndexed`) refuses the split and opens the
/// boundary, so `clean_host` repairs it with `Watertight` in the object frame
/// so both unreached and reached instances stay closed.
#[test]
fn a_copied_edge_collinear_cap_prism_keeps_closure_when_unreached_14427() {
    let build = |at: [f64; 3]| {
        let bottom = [
            [0.0f32, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.5, 0.0, 0.0],
            [0.5, 1.0, 0.0],
        ];
        let top = bottom.map(|p| [p[0], p[1], 1.0]);
        let mut mesh = Mesh::new();
        mesh.origin = at;
        mesh.positions.extend(bottom.into_iter().flatten());
        mesh.positions.extend(top.into_iter().flatten());
        for normal in [[0.0f32, 0.0, -1.0], [0.0, 0.0, 1.0]] {
            for _ in 0..4 {
                mesh.normals.extend(normal);
            }
        }
        mesh.indices.extend([0, 1, 2, 1, 0, 3, 5, 4, 6, 4, 5, 7]);
        for (a, b, normal) in [
            (0, 2, [0.0f32, -1.0, 0.0]),
            (2, 1, [0.0, -1.0, 0.0]),
            (1, 3, [1.0, 0.5, 0.0]),
            (3, 0, [-1.0, 0.5, 0.0]),
        ] {
            let base = mesh.vertex_count() as u32;
            for point in [bottom[a], bottom[b], top[b], top[a]] {
                mesh.positions.extend(point);
                mesh.normals.extend(normal);
            }
            mesh.indices.extend([base, base + 1, base + 2, base, base + 2, base + 3]);
        }
        for slot in [3, 4, 9, 10] {
            let old = mesh.indices[slot] as usize * 3;
            let point = [mesh.positions[old], mesh.positions[old + 1], mesh.positions[old + 2]];
            let normal = [mesh.normals[old], mesh.normals[old + 1], mesh.normals[old + 2]];
            let index = mesh.vertex_count() as u32;
            mesh.positions.extend(point);
            mesh.normals.extend(normal);
            mesh.indices[slot] = index;
        }
        mesh
    };

    let mut operand_only = build([2.0, 0.0, 0.0]);
    SourceHygiene::BooleanOperand.apply(&mut operand_only);
    assert!(
        mesh_area_and_unpaired_edges(&operand_only).1 > 0,
        "ExactIndexed must refuse copied-edge split and open the prism"
    );

    let mut unvoided = build([2.0, 0.0, 0.0]);
    SourceHygiene::Watertight.apply(&mut unvoided);
    let (unvoided_area, unvoided_open) = mesh_area_and_unpaired_edges(&unvoided);
    assert_eq!((unvoided.triangle_count(), unvoided_open), (12, 0));

    let mut missed = build([2.0, 0.0, 0.0]);
    clean_host(&mut missed);
    let (missed_area, missed_open) = mesh_area_and_unpaired_edges(&missed);
    assert_eq!((missed.triangle_count(), missed_open), (12, 0), "closed in object frame");
    assert!((missed_area - unvoided_area).abs() <= unvoided_area * 1e-6);
    assert!(set_aside(&mut missed, &wedge()).is_none());
    assert_eq!(mesh_area_and_unpaired_edges(&missed).1, 0);

    let mut reached = build([0.2, 0.2, 0.5]);
    clean_host(&mut reached);
    assert_eq!(
        (reached.triangle_count(), mesh_area_and_unpaired_edges(&reached).1),
        (12, 0),
        "reached copied-edge prism stays watertight in object frame"
    );
    assert!(set_aside(&mut reached, &wedge()).is_none());
    assert_eq!(mesh_area_and_unpaired_edges(&reached).1, 0);
}

/// A wall with a sub-nanometer (`1.2e-13 m`) curve-junction duplicate vertex
/// near `x = 0` alongside an exact-collinear midpoint on the opposite face is
/// cleaned immediately by `BooleanOperand` in the object frame (not deferred
/// past placement, where translation collapses the `1.2e-13 m` gap).
#[test]
fn a_sub_nanometer_junction_seam_is_repaired_in_object_frame_14427() {
    let ring = [
        [7.15_f32, 0.4],
        [-0.0_f32, 0.4],
        [1.207_922_7e-13_f32, 0.4],
        [0.36_f32, -0.4],
        [6.75_f32, -0.4],
        [7.79_f32, -0.4],
    ];
    let n = ring.len() as u32;
    let mut host = Mesh::new();
    for z in [0.0_f32, 2.05_f32] {
        let normal = if z == 0.0 { -Vector3::z() } else { Vector3::z() };
        for [x, y] in ring {
            host.add_vertex(Point3::new(f64::from(x), f64::from(y), f64::from(z)), normal);
        }
    }
    // Fan from vertex 0 (includes both the 1.2e-13 m needle and exact-collinear (3,4,5)).
    for [a, b, c] in [[0, 2, 1], [0, 3, 2], [0, 5, 3], [3, 5, 4]] {
        host.add_triangle(a, b, c);
        host.add_triangle(n + a, n + c, n + b);
    }
    for i in 0..n {
        let j = (i + 1) % n;
        let base = host.vertex_count() as u32;
        for (idx, z) in [(i, 0.0), (j, 0.0), (j, 2.05), (i, 2.05)] {
            let [x, y] = ring[idx as usize];
            host.add_vertex(Point3::new(f64::from(x), f64::from(y), z), Vector3::x());
        }
        host.add_triangle(base, base + 1, base + 2);
        host.add_triangle(base, base + 2, base + 3);
    }
    assert_eq!(mesh_area_and_unpaired_edges(&host).1, 0);

    let mut expected = host.clone();
    SourceHygiene::BooleanOperand.apply(&mut expected);
    assert_eq!(expected.triangle_count(), 16);

    clean_host(&mut host);
    assert_eq!(
        (&host.positions, &host.normals, &host.indices),
        (&expected.positions, &expected.normals, &expected.indices),
        "sub-nanometer curve-junction seam must clean immediately in object frame"
    );
}

/// A far-from-origin (`x = 700 m`) unreached 1 mm 256-gon prism has zero
/// sub-grid triangles in the object frame; post-placement f32 quantization
/// (`61 µm` ULP) creates thin pole faces, so `set_aside` must NOT re-run
/// `Watertight` post-placement and drop faces relative to an unvoided host.
#[test]
fn a_far_from_origin_small_part_is_not_recleaned_post_placement_14427() {
    let mut prism = Mesh::new();
    let n = 256u32;
    let r = 0.001_f64;
    let up = Vector3::z();
    let dn = -Vector3::z();
    prism.add_vertex(Point3::new(0.0, 0.0, 0.0), dn);
    for k in 0..n {
        let a = std::f64::consts::TAU * k as f64 / n as f64;
        prism.add_vertex(Point3::new(r * a.cos(), r * a.sin(), 0.0), dn);
    }
    for k in 0..n {
        prism.add_triangle(0, 1 + (k + 1) % n, 1 + k);
    }
    let top = prism.vertex_count() as u32;
    prism.add_vertex(Point3::new(0.0, 0.0, 0.001), up);
    for k in 0..n {
        let a = std::f64::consts::TAU * k as f64 / n as f64;
        prism.add_vertex(Point3::new(r * a.cos(), r * a.sin(), 0.001), up);
    }
    for k in 0..n {
        prism.add_triangle(top, top + 1 + k, top + 1 + (k + 1) % n);
    }
    for k in 0..n {
        let b0 = 1 + k;
        let b1 = 1 + (k + 1) % n;
        let t0 = top + 1 + k;
        let t1 = top + 1 + (k + 1) % n;
        prism.add_triangle(b0, b1, t1);
        prism.add_triangle(b0, t1, t0);
    }
    assert_eq!(prism.triangle_count(), 1024);

    clean_host(&mut prism);
    assert_eq!(prism.triangle_count(), 1024);
    // Simulate world placement at x = 700 m (f32 ULP ~61 µm).
    for p in prism.positions.chunks_exact_mut(3) {
        p[0] += 700.0_f32;
    }
    let aside = set_aside(&mut prism, &wedge()).expect("distant prism at x = 700 m is set aside");
    assert_eq!(prism.triangle_count(), 0);
    assert_eq!(
        aside.triangle_count(),
        1024,
        "unreached far-from-origin prism must keep all 1024 object-frame faces"
    );
}

/// Coincident opened-edge pairing must be 100% permutation-invariant so
/// 32-bit `wasm32` and 64-bit native hash iteration orders never diverge.
/// A 4-edge chain offset by `0, 0.75, 1.50, 2.25 nm` has ambiguous middle
/// neighbors and must be rejected under every ordering; isolated `<= 1 nm`
/// pairs must be accepted under every ordering.
#[test]
fn a_coincident_edge_chain_pairing_is_permutation_invariant_14427() {
    let build_edges = |xs: &[f64]| -> (Vec<[u32; 2]>, Vec<v3::V3>) {
        let mut coords = Vec::with_capacity(xs.len() * 2);
        let mut edges = Vec::with_capacity(xs.len());
        for &x in xs {
            let base = coords.len() as u32;
            coords.push([x, 0.0, 0.0]);
            coords.push([x, 0.0, 1.0]);
            edges.push([base, base + 1]);
        }
        (edges, coords)
    };
    let orders = [
        [0usize, 1, 2, 3],
        [1, 2, 0, 3],
        [3, 2, 1, 0],
        [0, 2, 1, 3],
        [2, 0, 3, 1],
        [3, 1, 2, 0],
    ];

    let (chain, chain_coords) = build_edges(&[0.0, 0.75e-9, 1.50e-9, 2.25e-9]);
    for order in orders {
        let perm = order.map(|i| chain[i]);
        assert!(
            !all_edges_pair_within(&perm, &chain_coords),
            "ambiguous 0.75 nm chain must reject under order {order:?}"
        );
    }

    let (pairs, pair_coords) = build_edges(&[0.0, 1.2e-13, 1.0, 1.0 + 1.2e-13]);
    for order in orders {
        let perm = order.map(|i| pairs[i]);
        assert!(
            all_edges_pair_within(&perm, &pair_coords),
            "isolated opposing pairs must accept under order {order:?}"
        );
    }
}
