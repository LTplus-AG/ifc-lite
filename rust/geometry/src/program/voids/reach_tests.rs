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

/// 10x10 mm square at x in [0, 0.01], y in [0, 0.01] plus an N-triangle disc
/// of radius `r_m` centred at `(cx_m, cy_m, 0)`. Each face gets distinct vertex
/// indices (as `IfcShellBasedSurfaceModel` emits) to verify position-based
/// component connectivity.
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
fn turned_two_skin_wall_with_short_diagonal_window_is_all_reached() {
    let theta = 2.0_f64.to_radians();
    let (c, s) = (theta.cos(), theta.sin());
    let mut host = Mesh::new();
    push_rotated_box(&mut host, [-1.0, 1.0], [-0.25, -0.20], [0.0, 2.8], c, s);
    push_rotated_box(&mut host, [-1.0, 1.0], [0.20, 0.25], [0.0, 2.8], c, s);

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
    assert!(
        matches!(partition_single_item(host, &ctx), Partition::AllReached(_)),
        "short 60 mm window turned 2 deg must reach both skins across the 500 mm host"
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
    let vertices: [[f32; 3]; 12] = [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 0.05, 0.0],
        [0.5, 0.3, 1.0],
        [1.0, 0.0, 1.25],
        [1.0, 0.0, 2.0],
        [1.0, 1.0, 1.25],
        [0.49996, 0.3, 1.00004],
        [-3.0, -3.0, -3.0],
        [-2.0, -3.0, -3.0],
        [-3.0, -2.95, -3.0],
        [-2.5, -2.7, -2.0],
    ];
    let tet = |base: u32| [base, base + 2, base + 1, base, base + 1, base + 3, base, base + 3, base + 2, base + 1, base + 2, base + 3];
    let make = |order: [u32; 3]| {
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
    let Partition::Split { reached: r1, untouched: u1 } = partition_single_item(make([0, 4, 8]), &ctx) else {
        panic!("expected Split for order A,B,C");
    };
    let Partition::Split { reached: r2, untouched: u2 } = partition_single_item(make([4, 0, 8]), &ctx) else {
        panic!("expected Split for order B,A,C");
    };
    assert_eq!(r1.positions, r2.positions, "vertex storage order must stay independent of triangle order");
    assert_eq!(u1.positions, u2.positions);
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
