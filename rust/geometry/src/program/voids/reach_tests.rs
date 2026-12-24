// SPDX-License-Identifier: MPL-2.0
//! Unit tests for per-component opening reachability partitioning (#14427).

use std::f64::consts::TAU;

use nalgebra::Vector3;

use super::*;
use crate::router::voids::{CutterKind, OpeningFrame};

fn identity_placement() -> ObjectPlacement {
    ObjectPlacement::identity()
}

fn zero_frame() -> WorldFrame {
    WorldFrame { rtc_offset: (0.0, 0.0, 0.0) }
}

fn rect_context(lo: [f64; 3], hi: [f64; 3], dir: Option<Vector3<f64>>) -> VoidContext {
    let cutter = CutterKind::Rectangular(
        Point3::new(lo[0], lo[1], lo[2]),
        Point3::new(hi[0], hi[1], hi[2]),
        dir,
    );
    VoidContext {
        openings: vec![cutter.clone()],
        merged_openings: vec![cutter],
        param: None,
        bool2d: None,
    }
}

fn push_tri(mesh: &mut Mesh, a: [f32; 3], b: [f32; 3], c: [f32; 3]) {
    let base = (mesh.positions.len() / 3) as u32;
    mesh.positions.extend_from_slice(&a);
    mesh.positions.extend_from_slice(&b);
    mesh.positions.extend_from_slice(&c);
    mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0]);
    mesh.indices.extend_from_slice(&[base, base + 1, base + 2]);
}

fn push_rotated_box(mesh: &mut Mesh, u: [f64; 2], v: [f64; 2], z: [f64; 2], c: f64, s: f64) {
    let pt = |uu: f64, vv: f64, zz: f64| [(uu * c - vv * s) as f32, (uu * s + vv * c) as f32, zz as f32];
    let b0 = pt(u[0], v[0], z[0]);
    let b1 = pt(u[1], v[0], z[0]);
    let b2 = pt(u[1], v[1], z[0]);
    let b3 = pt(u[0], v[1], z[0]);
    let t0 = pt(u[0], v[0], z[1]);
    let t1 = pt(u[1], v[0], z[1]);
    let t2 = pt(u[1], v[1], z[1]);
    let t3 = pt(u[0], v[1], z[1]);
    for [a, b, d] in [
        [b0, b2, b1],
        [b0, b3, b2],
        [t0, t1, t2],
        [t0, t2, t3],
        [b0, b1, t1],
        [b0, t1, t0],
        [b3, t2, b2],
        [b3, t3, t2],
        [b0, t0, t3],
        [b0, t3, b3],
        [b1, b2, t2],
        [b1, t2, t1],
    ] {
        push_tri(mesh, a, b, d);
    }
}

fn square_and_disc_tris(r_m: f64, cx_m: f64, cy_m: f64, n: usize) -> Vec<[[f32; 3]; 3]> {
    let mut tris = Vec::with_capacity(2 + n);
    tris.push([[0.0, 0.0, 0.0], [0.01, 0.0, 0.0], [0.01, 0.01, 0.0]]);
    tris.push([[0.0, 0.0, 0.0], [0.01, 0.01, 0.0], [0.0, 0.01, 0.0]]);
    let c = [cx_m as f32, cy_m as f32, 0.0];
    for k in 0..n {
        let a0 = TAU * (k as f64) / (n as f64);
        let a1 = TAU * (((k + 1) % n) as f64) / (n as f64);
        let p0 = [(cx_m + r_m * a0.cos()) as f32, (cy_m + r_m * a0.sin()) as f32, 0.0];
        let p1 = [(cx_m + r_m * a1.cos()) as f32, (cy_m + r_m * a1.sin()) as f32, 0.0];
        tris.push([c, p0, p1]);
    }
    tris
}

fn mesh_from_tris(tris: &[[[f32; 3]; 3]]) -> Mesh {
    let mut mesh = Mesh::new();
    for &[a, b, c] in tris {
        push_tri(&mut mesh, a, b, c);
    }
    mesh
}

fn mesh_area(mesh: &Mesh) -> f64 {
    let at = |i: u32| {
        let b = i as usize * 3;
        Vector3::new(mesh.positions[b] as f64, mesh.positions[b + 1] as f64, mesh.positions[b + 2] as f64)
    };
    mesh.indices
        .chunks_exact(3)
        .map(|t| 0.5 * (at(t[1]) - at(t[0])).cross(&(at(t[2]) - at(t[0]))).norm())
        .sum()
}

fn partition_single_item(mesh: Mesh, ctx: &VoidContext) -> Partition {
    let bounds = raw_cut_frame_bounds(&mesh, &identity_placement(), zero_frame());
    partition_raw(mesh, &identity_placement(), zero_frame(), ctx, bounds, true)
}

#[test]
fn missed_part_is_untouched_and_cut_part_is_reached() {
    let tris = square_and_disc_tris(0.001, 0.015, 0.005, 256);
    let mesh = mesh_from_tris(&tris);
    let ctx = rect_context([0.002, 0.002, -0.005], [0.008, 0.008, 0.005], Some(Vector3::z()));
    match partition_single_item(mesh, &ctx) {
        Partition::Split { reached, untouched } => {
            assert_eq!(reached.triangle_count(), 2, "square is reached");
            assert_eq!(untouched.triangle_count(), 256, "1 mm radius disc is untouched");
            let expected_disc_area = 256.0 * 0.5 * 0.001 * 0.001 * (TAU / 256.0).sin();
            assert!((mesh_area(&untouched) - expected_disc_area).abs() < 1e-10);
        }
        _ => panic!("expected Split between reached square and untouched disc"),
    }
}

#[test]
fn part_touching_opening_boundary_is_reached() {
    let ctx = rect_context([0.002, 0.002, -0.005], [0.008, 0.008, 0.005], Some(Vector3::z()));
    for cx in [0.009_f64, 0.00905_f64] {
        let mesh = mesh_from_tris(&square_and_disc_tris(0.001, cx, 0.005, 64));
        assert!(
            matches!(partition_single_item(mesh, &ctx), Partition::AllReached(_)),
            "disc at cx={cx} touching/within boundary margin must stay reached"
        );
    }
}

#[test]
fn partition_does_not_depend_on_triangle_order() {
    let natural = square_and_disc_tris(0.001, 0.015, 0.005, 256);
    let mut reversed = natural.clone();
    reversed.reverse();
    let mut interleaved = Vec::with_capacity(natural.len());
    interleaved.push(natural[0]);
    for (i, &t) in natural[2..].iter().enumerate() {
        interleaved.push(t);
        if i == 127 {
            interleaved.push(natural[1]);
        }
    }

    let ctx = rect_context([0.002, 0.002, -0.005], [0.008, 0.008, 0.005], Some(Vector3::z()));
    let mut ref_areas = None;
    for (label, order) in [("natural", &natural), ("reversed", &reversed), ("interleaved", &interleaved)] {
        match partition_single_item(mesh_from_tris(order), &ctx) {
            Partition::Split { reached, untouched } => {
                assert_eq!(reached.triangle_count(), 2, "{label}: reached tris");
                assert_eq!(untouched.triangle_count(), 256, "{label}: untouched tris");
                let areas = (mesh_area(&reached), mesh_area(&untouched));
                match ref_areas {
                    None => ref_areas = Some(areas),
                    Some((r0, u0)) => {
                        assert!((areas.0 - r0).abs() < 1e-12, "{label}: reached area drifted");
                        assert!((areas.1 - u0).abs() < 1e-12, "{label}: untouched area drifted");
                    }
                }
            }
            _ => panic!("{label}: expected Split"),
        }
    }
}

#[test]
fn single_connected_part_host_takes_main_path_even_on_disjoint_opening() {
    let mut mesh = Mesh::new();
    push_tri(&mut mesh, [0.014, 0.004, 0.0], [0.016, 0.004, 0.0], [0.015, 0.006, 0.0]);
    let ctx = rect_context([0.002, 0.002, -0.005], [0.008, 0.008, 0.005], Some(Vector3::z()));
    let bounds = raw_cut_frame_bounds(&mesh, &identity_placement(), zero_frame());
    assert!(
        matches!(partition_raw(mesh.clone(), &identity_placement(), zero_frame(), &ctx, bounds, true), Partition::AllReached(_)),
        "single-part host stays on main's path"
    );
    assert!(
        matches!(partition_raw(mesh, &identity_placement(), zero_frame(), &ctx, bounds, false), Partition::AllUntouched(_)),
        "disjoint item on a multi-part host is untouched"
    );
}

#[test]
fn turned_two_skin_and_staggered_walls_stay_all_reached() {
    let theta = 2.0_f64.to_radians();
    let (c, s) = (theta.cos(), theta.sin());
    let mut cutter_mesh = Mesh::new();
    push_rotated_box(&mut cutter_mesh, [-0.4, 0.4], [-0.03, 0.03], [0.7, 2.1], c, s);
    let frame = OpeningFrame::test_frame(
        Vector3::new(-s, c, 0.0),
        Vector3::new(c, s, 0.0),
        Vector3::new(0.0, 0.0, 1.0),
        true,
    );
    let cutter = CutterKind::DiagonalRectangular(cutter_mesh, frame);
    let ctx = VoidContext {
        openings: vec![cutter.clone()],
        merged_openings: vec![cutter],
        param: None,
        bool2d: None,
    };

    // Aligned two-skin wall: both skins reached.
    let mut aligned = Mesh::new();
    push_rotated_box(&mut aligned, [-1.0, 1.0], [-0.25, -0.20], [0.0, 2.8], c, s);
    push_rotated_box(&mut aligned, [-1.0, 1.0], [0.20, 0.25], [0.0, 2.8], c, s);
    assert!(matches!(partition_single_item(aligned, &ctx), Partition::AllReached(_)));

    // Staggered two-skin wall (skin1 shifted to [0.6, 2.6]): excluding skin1
    // would shrink the host depth from 500 mm to 50 mm, so split is declined.
    let mut staggered = Mesh::new();
    push_rotated_box(&mut staggered, [0.6, 2.6], [-0.25, -0.20], [0.0, 2.8], c, s);
    push_rotated_box(&mut staggered, [-1.0, 1.0], [0.20, 0.25], [0.0, 2.8], c, s);
    assert!(
        matches!(partition_single_item(staggered, &ctx), Partition::AllReached(_)),
        "staggered two-skin wall must stay unsplit to preserve 500 mm extension"
    );
}

#[test]
fn rolled_opening_uses_wall_frame_rectangle_and_reaches_strip() {
    let theta = 2.0_f64.to_radians();
    let (c, s) = (theta.cos(), theta.sin());
    let roll = 0.9_f64.to_radians();
    let (rc, rs) = (roll.cos(), roll.sin());
    let run = Vector3::new(c, s, 0.0);
    let normal = Vector3::new(-s, c, 0.0);
    let up = Vector3::z();
    let cross_a = run * rc + up * rs;
    let cross_b = -run * rs + up * rc;

    // Build rolled opening box mesh centred at (0, 0, 1.4), half-sizes (0.4, 0.7, 0.03).
    let mut cutter_mesh = Mesh::new();
    let center = Vector3::new(0.0, 0.0, 1.4);
    let corner = |su: f64, sv: f64, sd: f64| {
        let p = center + cross_a * (su * 0.4) + cross_b * (sv * 0.7) + normal * (sd * 0.03);
        [p.x as f32, p.y as f32, p.z as f32]
    };
    let (b0, b1, b2, b3) = (corner(-1., -1., -1.), corner(1., -1., -1.), corner(1., 1., -1.), corner(-1., 1., -1.));
    let (t0, t1, t2, t3) = (corner(-1., -1., 1.), corner(1., -1., 1.), corner(1., 1., 1.), corner(-1., 1., 1.));
    for [a, b, d] in [
        [b0, b2, b1], [b0, b3, b2], [t0, t1, t2], [t0, t2, t3],
        [b0, b1, t1], [b0, t1, t0], [b3, t2, b2], [b3, t3, t2],
        [b0, t0, t3], [b0, t3, b3], [b1, b2, t2], [b1, t2, t1],
    ] {
        push_tri(&mut cutter_mesh, a, b, d);
    }
    let frame = OpeningFrame::test_frame(normal, cross_a, cross_b, true);
    let cutter = CutterKind::DiagonalRectangular(cutter_mesh, frame);
    let ctx = VoidContext {
        openings: vec![cutter.clone()],
        merged_openings: vec![cutter],
        param: None,
        bool2d: None,
    };

    // Negative skin ending at 0.35 + strip at [0.400, 0.405], height [1.91, 2.05]:
    // inside wall_local_frame's projected half-width 0.41095 m, so both are reached.
    let mut host = Mesh::new();
    push_rotated_box(&mut host, [-1.0, 0.35], [-0.25, -0.20], [0.0, 2.8], c, s);
    push_rotated_box(&mut host, [0.400, 0.405], [-0.25, -0.20], [1.91, 2.05], c, s);
    push_rotated_box(&mut host, [-1.0, 1.0], [0.20, 0.25], [0.0, 2.8], c, s);
    assert!(
        matches!(partition_single_item(host, &ctx), Partition::AllReached(_)),
        "0.9-degree rolled window's wall-frame rectangle must reach the [0.400, 0.405] strip"
    );
}

#[test]
fn opening_without_authored_depth_marks_whole_host_reached() {
    let mesh = mesh_from_tris(&square_and_disc_tris(0.001, 0.015, 0.005, 64));
    let ctx = rect_context([0.002, 0.002, -0.005], [0.008, 0.008, 0.005], None);
    assert!(matches!(partition_single_item(mesh, &ctx), Partition::AllReached(_)));
}

#[test]
fn extraction_preserves_original_vertex_order_across_triangle_swaps() {
    let tet = |base: u32| [base, base + 2, base + 1, base, base + 1, base + 3, base, base + 3, base + 2, base + 1, base + 2, base + 3];
    let make = |c_verts: [[f32; 3]; 4], order: [u32; 3]| {
        let vertices: [[f32; 3]; 12] = [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 0.05, 0.0],
            [0.5, 0.3, 1.0],
            [1.0, 0.0, 1.25],
            [1.0, 0.0, 2.0],
            [1.0, 1.0, 1.25],
            [0.49996, 0.3, 1.00004],
            c_verts[0],
            c_verts[1],
            c_verts[2],
            c_verts[3],
        ];
        let mut m = Mesh::new();
        for p in vertices {
            m.positions.extend_from_slice(&p);
        }
        for base in order {
            m.indices.extend_from_slice(&tet(base));
        }
        m
    };
    let ctx = rect_context([1.00005, 0.1, 0.9], [1.2, 0.2, 1.1], Some(Vector3::z()));

    // Shape 1 (C aligned to Y in [0, 0.3]): Rule 1 allows split, and extracted
    // vertex order + cut-vertex canonicalization stay identical across swaps.
    let c_aligned = [[-3.0, 0.0, 0.0], [-2.0, 0.0, 0.0], [-3.0, 0.05, 0.0], [-2.5, 0.3, 1.0]];
    let Partition::Split { reached: r1, untouched: u1 } = partition_single_item(make(c_aligned, [0, 4, 8]), &ctx) else {
        panic!("expected Split for aligned order A,B,C");
    };
    let Partition::Split { reached: r2, untouched: u2 } = partition_single_item(make(c_aligned, [4, 0, 8]), &ctx) else {
        panic!("expected Split for aligned order B,A,C");
    };
    assert_eq!(r1.positions, r2.positions, "vertex storage order must stay independent of triangle order");
    assert_eq!(u1.positions, u2.positions);
    let c1 = crate::facet_weld::canonicalize_cut_vertices(&r1, None).unwrap_or(r1);
    let c2 = crate::facet_weld::canonicalize_cut_vertices(&r2, None).unwrap_or(r2);
    let sorted_tris = |m: &Mesh| -> Vec<[[u32; 3]; 3]> {
        let mut tris: Vec<[[u32; 3]; 3]> = m
            .indices
            .chunks_exact(3)
            .map(|t| {
                [0, 1, 2].map(|k| {
                    let b = t[k] as usize * 3;
                    [m.positions[b].to_bits(), m.positions[b + 1].to_bits(), m.positions[b + 2].to_bits()]
                })
            })
            .collect();
        tris.sort_unstable();
        tris
    };
    assert_eq!(sorted_tris(&c1), sorted_tris(&c2), "canonicalized triangles must be bit-identical across triangle swap");

    // Shape 2 (C offset to Y in [-3, -2.7]): removing C would shrink min_span
    // from 2.0 to 1.0, so Rule 1 declines the split in EVERY triangle order and
    // returns the original mesh unchanged (bit-identical to main's path).
    let c_offset = [[-3.0, -3.0, 0.0], [-2.0, -3.0, 0.0], [-3.0, -2.95, 0.0], [-2.5, -2.7, 1.0]];
    for order in [[0, 4, 8], [4, 0, 8], [8, 4, 0]] {
        let orig = make(c_offset, order);
        let Partition::AllReached(out) = partition_single_item(orig.clone(), &ctx) else {
            panic!("expected Rule 1 to decline split for offset C in order {order:?}");
        };
        assert_eq!(out.positions, orig.positions, "declined split must keep original positions");
        assert_eq!(out.indices, orig.indices, "declined split must keep original indices");
    }
}

#[test]
fn non_finite_or_oob_mesh_falls_back_to_all_reached() {
    let ctx = rect_context([0.002, 0.002, -0.005], [0.008, 0.008, 0.005], Some(Vector3::z()));

    let mut nan_mesh = Mesh::new();
    push_tri(&mut nan_mesh, [f32::NAN, 0.0, 0.0], [0.02, 0.0, 0.0], [0.02, 0.01, 0.0]);
    assert!(matches!(partition_single_item(nan_mesh, &ctx), Partition::AllReached(_)));

    let mut oob_mesh = Mesh::new();
    push_tri(&mut oob_mesh, [0.02, 0.0, 0.0], [0.03, 0.0, 0.0], [0.02, 0.01, 0.0]);
    oob_mesh.indices[2] = 99;
    assert!(matches!(partition_single_item(oob_mesh, &ctx), Partition::AllReached(_)));
}

#[test]
fn outgrown_by_unplaced_confirms_aabb_corner_against_actual_vertices() {
    use crate::router::transforms::cut_frame::CutFrame;
    use nalgebra::{Rotation3, Translation3};

    // Narrow diagonal beam (0,0,0) -> (500,500,1): local AABB corner (500,0,0)
    // rotated +45 deg + translated X=800 maps to X=1153.55 (> 1000 m), while
    // every actual vertex stays near X=800, Y<=708 (< 1000 m).
    let mut beam = Mesh::new();
    push_tri(&mut beam, [0.0, 0.0, 0.0], [500.0, 500.0, 0.0], [500.0, 500.0, 1.0]);
    let rot = Rotation3::from_axis_angle(&Vector3::z_axis(), 45.0_f64.to_radians()).to_homogeneous();
    let tr = Translation3::new(800.0, 0.0, 0.0).to_homogeneous();
    let placement = ObjectPlacement::from_transform_for_test(tr * rot);
    let mut frame = CutFrame::test_root();
    assert!(
        !frame.outgrown_by_unplaced(&placement, std::iter::once(&beam)),
        "unoccupied AABB corner past 1 km must not abandon root cut frame"
    );

    // An actual vertex at (500,0,0) -> X=1153.55 DOES outgrow the root frame.
    push_tri(&mut beam, [500.0, 0.0, 0.0], [500.0, 1.0, 0.0], [500.0, 0.0, 1.0]);
    assert!(
        frame.outgrown_by_unplaced(&placement, std::iter::once(&beam)),
        "actual vertex past 1 km must abandon root cut frame"
    );
}
