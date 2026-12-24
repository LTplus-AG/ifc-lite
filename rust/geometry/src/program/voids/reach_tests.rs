// SPDX-License-Identifier: MPL-2.0
//! Unit tests for per-component opening reachability partitioning (#14427).

use std::f64::consts::TAU;

use nalgebra::{Point3, Vector3};

use super::*;
use crate::router::transforms::{ObjectPlacement, WorldFrame};
use crate::router::voids::{CutterKind, VoidContext};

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

#[test]
fn missed_part_is_untouched_and_cut_part_is_reached() {
    let tris = square_and_disc_tris(0.001, 0.015, 0.005, 256);
    let mesh = mesh_from_tris(&tris);
    let ctx = rect_context([0.002, 0.002, -0.005], [0.008, 0.008, 0.005], Some(Vector3::z()));
    match partition_raw(mesh, &identity_placement(), zero_frame(), &ctx) {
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
    // Opening x in [0.002, 0.008]: disc at cx = 0.009, R = 0.001 has x_min = 0.008 (exact boundary touch).
    let ctx = rect_context([0.002, 0.002, -0.005], [0.008, 0.008, 0.005], Some(Vector3::z()));
    for cx in [0.009_f64, 0.00905_f64] {
        let mesh = mesh_from_tris(&square_and_disc_tris(0.001, cx, 0.005, 64));
        assert!(
            matches!(partition_raw(mesh, &identity_placement(), zero_frame(), &ctx), Partition::AllReached(_)),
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
        match partition_raw(mesh_from_tris(order), &identity_placement(), zero_frame(), &ctx) {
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
fn missed_whole_mesh_returns_all_untouched() {
    let mut mesh = Mesh::new();
    push_tri(&mut mesh, [0.014, 0.004, 0.0], [0.016, 0.004, 0.0], [0.015, 0.006, 0.0]);
    let ctx = rect_context([0.002, 0.002, -0.005], [0.008, 0.008, 0.005], Some(Vector3::z()));
    assert!(matches!(
        partition_raw(mesh, &identity_placement(), zero_frame(), &ctx),
        Partition::AllUntouched(_)
    ));
}

#[test]
fn non_finite_or_oob_mesh_falls_back_to_all_reached() {
    let ctx = rect_context([0.002, 0.002, -0.005], [0.008, 0.008, 0.005], Some(Vector3::z()));

    let mut nan_mesh = Mesh::new();
    push_tri(&mut nan_mesh, [f32::NAN, 0.0, 0.0], [0.02, 0.0, 0.0], [0.02, 0.01, 0.0]);
    assert!(matches!(
        partition_raw(nan_mesh, &identity_placement(), zero_frame(), &ctx),
        Partition::AllReached(_)
    ));

    let mut oob_mesh = Mesh::new();
    push_tri(&mut oob_mesh, [0.02, 0.0, 0.0], [0.03, 0.0, 0.0], [0.02, 0.01, 0.0]);
    oob_mesh.indices[2] = 99;
    assert!(matches!(
        partition_raw(oob_mesh, &identity_placement(), zero_frame(), &ctx),
        Partition::AllReached(_)
    ));
}
