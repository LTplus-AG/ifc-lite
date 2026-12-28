// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::mesh_check::CLOSURE_PITCH;

/// A box from the origin without its far side in x, and a box through it.
fn tube_and_cutter() -> (Mesh, Mesh) {
    let solid = |lo: [f64; 3], hi: [f64; 3], open: bool| {
        let mut mesh = Mesh::new();
        for t in crate::kernel::arrangement::box_mesh(lo, hi) {
            if open && t.iter().all(|p| p[0] == hi[0]) {
                continue;
            }
            for p in t {
                mesh.indices.push(mesh.positions.len() as u32 / 3);
                mesh.positions.extend(p.map(|c| c as f32));
                mesh.normals.extend([0.0, 0.0, 1.0]);
            }
        }
        mesh
    };
    (solid([0.0; 3], [4.0, 0.25, 3.0], true), solid([1.0, -0.5, 1.0], [2.0, 0.5, 2.0], false))
}

#[test]
fn an_open_edge_that_is_only_split_is_not_shorter_14572() {
    // One triangle, and the same one with a side split into 32 parts.
    let step = CLOSURE_PITCH;
    let at = |k: f64| [k * step, k * step, 0.0];
    let top = [0.0, 320.0 * step, 0.0];
    let mesh = |tris: &[[[f64; 3]; 3]]| {
        let mut mesh = Mesh::new();
        for p in tris.iter().flatten() {
            mesh.indices.push(mesh.positions.len() as u32 / 3);
            mesh.positions.extend(p.map(|c| c as f32));
            mesh.normals.extend([0.0, 0.0, 1.0]);
        }
        mesh
    };
    let whole = mesh(&[[at(0.0), at(32.0), top]]);
    let split = mesh(&(0..32).map(|k| [at(f64::from(k)), at(f64::from(k) + 1.0), top]).collect::<Vec<_>>());
    assert_eq!((open_edges(&whole, 1.0).1, open_edges(&split, 1.0).1), (3, 34));
    assert!(!is_less_open(&whole, &split, 1.0) && !is_less_open(&split, &whole, 1.0));
    // One that really is shorter counts.
    let long = mesh(&[[at(0.0), at(3200.0), top]]);
    assert!(is_less_open(&whole, &long, 1.0) && !is_less_open(&long, &whole, 1.0));
}

#[test]
fn a_host_with_a_triangle_that_names_no_vertex_is_not_cut_again_14572() {
    // Allow for rounding the cut vertices to f32 when measuring the remaining volume.
    const VOLUME_EPS_M3: f64 = 1e-3;
    let (mut host, cutter) = tube_and_cutter();
    let clipper = ClippingProcessor::new();
    let cut = clipper.recut_open_host(None, &host, &[&cutter]);
    if cfg!(feature = "csg_topology_gate") {
        assert!(cut.is_none(), "this gate refuses every open result");
    } else {
        // Seen from its plane the missing side adds nothing, so this is the whole volume.
        let volume = crate::mesh_check::signed_volume_about(&cut.expect("a cut"), &[4.0, 0.0, 0.0]);
        assert!((volume - 2.75).abs() < VOLUME_EPS_M3, "{volume}");
    }
    host.indices.extend([0, 1, u32::MAX]);
    assert!(clipper.recut_open_host(None, &host, &[&cutter]).is_none());
    assert_eq!(clipper.failure_count(), 0);
}

#[test]
fn open_edge_comparison_follows_the_processor_length_unit_14572() {
    // 1000-unit tetrahedron with a 0.04-unit apex seam: closed in millimetres
    // (0.04 mm < 0.1 mm grid), torn across ~4.8 km in metres.
    let seamed = crate::mesh_check::closure_tests::split_apex_tetrahedron();
    let mut open_small = Mesh::new();
    for p in [[0.0f32, 0.0, 0.0], [10.0, 0.0, 0.0], [0.0, 10.0, 0.0]] {
        open_small.indices.push(open_small.positions.len() as u32 / 3);
        open_small.positions.extend(p);
        open_small.normals.extend([0.0, 0.0, 1.0]);
    }

    assert_eq!(open_edges(&seamed, 0.001), (0, 0));
    assert!(is_less_open(&seamed, &open_small, 0.001));
    assert!(!is_less_open(&open_small, &seamed, 0.001));
    assert!(!is_less_open(&seamed, &open_small, 1.0));
    assert!(is_less_open(&open_small, &seamed, 1.0));

    // End-to-end through ClippingProcessor::with_unit_scale(0.001): an open
    // 400 x 25 x 300 mm recut (~650 mm open rim) must not replace a closed mm
    // mesh whose 0.04 mm seam lies inside the 0.1 mm closure grid.
    let (mut mm_host, mut mm_cutter) = tube_and_cutter();
    for c in mm_host.positions.iter_mut().chain(&mut mm_cutter.positions) {
        *c *= 100.0;
    }
    let mm = ClippingProcessor::with_unit_scale(0.001);
    assert!(mm.recut_open_host(Some(&seamed), &mm_host, &[&mm_cutter]).is_none());
    if !cfg!(feature = "csg_topology_gate") {
        assert!(mm.recut_open_host(None, &mm_host, &[&mm_cutter]).is_some());
        assert!(
            ClippingProcessor::new()
                .recut_open_host(Some(&seamed), &mm_host, &[&mm_cutter])
                .is_some()
        );
    }
}

fn box_solid(lo: [f64; 3], hi: [f64; 3], drop_x: Option<f64>) -> Mesh {
    let mut mesh = Mesh::new();
    for t in crate::kernel::arrangement::box_mesh(lo, hi) {
        if drop_x.is_some_and(|x| t.iter().all(|p| p[0] == x)) {
            continue;
        }
        for p in t {
            mesh.indices.push(mesh.positions.len() as u32 / 3);
            mesh.positions.extend(p.map(|c| c as f32));
            mesh.normals.extend([0.0, 0.0, 1.0]);
        }
    }
    mesh
}

fn signed_area_in_plane(mesh: &Mesh, axis: usize, at: f64, normal: [f64; 3], tol: f64) -> f64 {
    let pt = |i: u32| -> [f64; 3] {
        std::array::from_fn(|k| f64::from(mesh.positions[i as usize * 3 + k]))
    };
    mesh.indices
        .chunks_exact(3)
        .filter_map(|t| {
            let [a, b, c] = [pt(t[0]), pt(t[1]), pt(t[2])];
            [a, b, c].iter().all(|p| (p[axis] - at).abs() <= tol).then(|| {
                let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
                let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
                let cross = [
                    u[1] * v[2] - u[2] * v[1],
                    u[2] * v[0] - u[0] * v[2],
                    u[0] * v[1] - u[1] * v[0],
                ];
                0.5 * (cross[0] * normal[0] + cross[1] * normal[1] + cross[2] * normal[2])
            })
        })
        .sum()
}

#[test]
fn flush_end_cut_keeps_all_reveals_14572() {
    use crate::csg::{GroupCut, GroupReject};

    // Wall [0,4]x[0,0.25]x[0,3] missing x=4 cut by flush notch [3.984375,4.5]x[0,0.25]x[1,1.125].
    // The intact capped cut has a longer total rim on x=4 (6.75 m) than the damaged first pass
    // (6.5625 m), so comparing only unintended open edges off the cap is required to keep reveals.
    let (host, _) = tube_and_cutter();
    let cutter = box_solid([3.984375, 0.0, 1.0], [4.5, 0.25, 1.125], None);
    let cut = ClippingProcessor::new().subtract_mesh(&host, &cutter);
    if cfg!(feature = "csg_topology_gate") {
        assert!(matches!(cut, GroupCut::Rejected(GroupReject::GateRejected)));
    } else {
        let GroupCut::Cut(mesh) = cut else {
            panic!("expected capped cut to be accepted");
        };
        let sill = signed_area_in_plane(&mesh, 2, 1.0, [0.0, 0.0, 1.0], 1e-4);
        let head = signed_area_in_plane(&mesh, 2, 1.125, [0.0, 0.0, -1.0], 1e-4);
        let jamb = signed_area_in_plane(&mesh, 0, 3.984375, [1.0, 0.0, 0.0], 1e-4);
        assert!((sill - 0.00390625).abs() < 1e-6, "sill={sill}");
        assert!((head - 0.00390625).abs() < 1e-6, "head={head}");
        assert!((jamb - 0.03125).abs() < 1e-6, "jamb={jamb}");
    }
}

#[test]
fn ten_metre_open_wall_in_millimetres_is_recut_14572() {
    use crate::csg::{GroupCut, GroupReject};

    // 10,000 x 250 x 3,000 mm wall missing x=10,000 (scale = 0.001): exceeds 8,192 raw units
    // in metres, so capped_host must normalize by caller scale instead of bailing early.
    let host = box_solid([0.0; 3], [10_000.0, 250.0, 3_000.0], Some(10_000.0));
    let window = box_solid([2_000.0, -500.0, 1_000.0], [4_000.0, 750.0, 2_000.0], None);
    let flush = box_solid([9_984.375, 0.0, 1_000.0], [10_500.0, 250.0, 1_125.0], None);
    let mm = ClippingProcessor::with_unit_scale(0.001);

    let recut = mm.recut_open_host(None, &host, &[&window]);
    let flush_cut = mm.subtract_mesh(&host, &flush);
    if cfg!(feature = "csg_topology_gate") {
        assert!(recut.is_none());
        assert!(matches!(flush_cut, GroupCut::Rejected(GroupReject::GateRejected)));
    } else {
        let cut = recut.expect("10 m mm open wall should be recut");
        let volume = crate::mesh_check::signed_volume_about(&cut, &[10_000.0, 0.0, 0.0]);
        assert!((volume - 7.0e9).abs() < 1.0e6, "volume={volume}");

        let GroupCut::Cut(mesh) = flush_cut else {
            panic!("expected 10 m mm flush cut to be accepted");
        };
        let sill = signed_area_in_plane(&mesh, 2, 1_000.0, [0.0, 0.0, 1.0], 0.1);
        let head = signed_area_in_plane(&mesh, 2, 1_125.0, [0.0, 0.0, -1.0], 0.1);
        let jamb = signed_area_in_plane(&mesh, 0, 9_984.375, [1.0, 0.0, 0.0], 0.1);
        assert!((sill - 3_906.25).abs() < 1.0, "sill={sill}");
        assert!((head - 3_906.25).abs() < 1.0, "head={head}");
        assert!((jamb - 31_250.0).abs() < 1.0, "jamb={jamb}");
    }
}

fn mesh_from_tris(tris: &[[[f64; 3]; 3]]) -> Mesh {
    let mut mesh = Mesh::new();
    for p in tris.iter().flatten() {
        mesh.indices.push(mesh.positions.len() as u32 / 3);
        mesh.positions.extend(p.map(|c| c as f32));
        mesh.normals.extend([0.0, 0.0, 1.0]);
    }
    mesh
}

fn u_cap_tris() -> Vec<Tri> {
    const U: [[f64; 2]; 8] = [[0., 0.], [4., 0.], [4., 4.], [3., 4.], [3., 1.], [1., 1.], [1., 4.], [0., 4.]];
    const TRIS: [[usize; 3]; 6] = [[0, 1, 4], [0, 4, 5], [1, 2, 3], [1, 3, 4], [0, 5, 6], [0, 6, 7]];
    TRIS.iter()
        .map(|&[i, j, k]| [[U[i][0], U[i][1], 1.0], [U[j][0], U[j][1], 1.0], [U[k][0], U[k][1], 1.0]])
        .collect()
}

#[test]
fn u_cap_notch_crossing_edge_is_subdivision_invariant_14572() {
    let caps = u_cap_tris();
    // Endpoints A, B and midpoint M all lie on the U-cap, while ~1.078 m of AB crosses the notch.
    let a = [0.75, 1.75, 1.0];
    let b = [3.25, 0.125, 1.0];
    let c = [0.75, 0.125, 1.0];
    let m = [2.0, 0.9375, 1.0];
    let q = [1.375, 1.34375, 1.0];

    let unsplit = mesh_from_tris(&[[a, b, c]]);
    let split_m = mesh_from_tris(&[[a, m, c], [m, b, c]]);
    let split_q = mesh_from_tris(&[[a, q, c], [q, b, c]]);

    let s0 = open_edges_off_caps(&unsplit, &caps, 1.0);
    let sm = open_edges_off_caps(&split_m, &caps, 1.0);
    let sq = open_edges_off_caps(&split_q, &caps, 1.0);
    assert!(s0.0 > 10_000 && sm.0 > 10_000 && sq.0 > 10_000, "{s0:?} {sm:?} {sq:?}");
    assert!(!is_less_open_off_caps(&unsplit, &split_m, &caps, 1.0));
    assert!(!is_less_open_off_caps(&split_m, &unsplit, &caps, 1.0));
    assert!(!is_less_open_off_caps(&unsplit, &split_q, &caps, 1.0));
    assert!(!is_less_open_off_caps(&split_q, &unsplit, &caps, 1.0));
}

#[test]
fn diagonal_spanning_multiple_cap_triangles_scores_zero_14572() {
    // Diagonal across the bottom bar of the U-cap spans three adjacent cap triangles.
    let u_caps = u_cap_tris();
    let u_diag = mesh_from_tris(&[[[0.25, 0.25, 1.0], [3.75, 0.75, 1.0], [0.25, 0.75, 1.0]]]);
    assert_eq!(open_edges_off_caps(&u_diag, &u_caps, 1.0), (0, 0));

    // Anti-diagonal across a two-triangle rectangular cap on x = 4.
    let rect_caps = [
        [[4.0, 0.0, 0.0], [4.0, 0.25, 0.0], [4.0, 0.25, 3.0]],
        [[4.0, 0.0, 0.0], [4.0, 0.25, 3.0], [4.0, 0.0, 3.0]],
    ];
    let rect_diag = mesh_from_tris(&[[[4.0, 0.0, 3.0], [4.0, 0.25, 0.0], [4.0, 0.0, 0.0]]]);
    assert_eq!(open_edges_off_caps(&rect_diag, &rect_caps, 1.0), (0, 0));
}

#[test]
fn near_cap_tolerance_edge_split_is_subdivision_invariant_14572() {
    // Edge AB slopes gently across the cap's 2*pitch boundary; rounding its exact
    // f32 midpoint M to the 0.1 mm grid would drop half of AB inside 2*pitch.
    let g = crate::kernel::mesh_bridge::SNAP_GRID;
    let cap = [[[0.0, 0.0, g], [4.0, 0.0, g], [0.0, 4.0, g]]];
    let a = [0.5, 0.5, 11.0 * g];
    let b = [2.5, 0.5, 19.0 * g];
    let c = [0.5, 1.5, 11.0 * g];
    let m = [1.5, 0.5, 15.0 * g];

    let whole = mesh_from_tris(&[[a, b, c]]);
    let split = mesh_from_tris(&[[a, m, c], [m, b, c]]);

    let sw = open_edges_off_caps(&whole, &cap, 1.0);
    let ss = open_edges_off_caps(&split, &cap, 1.0);
    assert!(sw.0 > 20_000 && ss.0 > 20_000, "{sw:?} {ss:?}");
    assert!(!is_less_open_off_caps(&whole, &split, &cap, 1.0));
    assert!(!is_less_open_off_caps(&split, &whole, &cap, 1.0));
}

#[test]
fn balanced_vertex_in_same_grid_cell_does_not_perturb_unbalanced_edge_14572() {
    // Disjoint closed tetrahedron with vertex P=(1.5, 0.5, 16g) shares the 0.1 mm
    // grid cell of exact midpoint M=(1.5, 0.5, 15g) (15 um away). Collecting unrounded
    // coordinates per surviving directed edge ignores balanced tetrahedron edges.
    let g = crate::kernel::mesh_bridge::SNAP_GRID;
    let cap = [[[0.0, 0.0, g], [4.0, 0.0, g], [0.0, 4.0, g]]];
    let a = [0.5, 0.5, 11.0 * g];
    let b = [2.5, 0.5, 19.0 * g];
    let c = [0.5, 1.5, 11.0 * g];
    let m = [1.5, 0.5, 15.0 * g];

    let p0 = [1.5, 0.5, 16.0 * g];
    let p1 = [1.5, -0.5, 16.0 * g];
    let p2 = [2.0, -0.5, 16.0 * g];
    let p3 = [1.5, -0.5, 0.5];
    let tet = [[p0, p2, p1], [p0, p1, p3], [p1, p2, p3], [p2, p0, p3]];
    assert_eq!(open_edges_off_caps(&mesh_from_tris(&tet), &cap, 1.0), (0, 0));

    let mut whole_tris = vec![[a, b, c]];
    whole_tris.extend_from_slice(&tet);
    let mut split_tris = vec![[a, m, c], [m, b, c]];
    split_tris.extend_from_slice(&tet);

    let whole = mesh_from_tris(&whole_tris);
    let split = mesh_from_tris(&split_tris);
    let sw = open_edges_off_caps(&whole, &cap, 1.0);
    let ss = open_edges_off_caps(&split, &cap, 1.0);
    assert_eq!(sw.0, ss.0, "{sw:?} vs {ss:?}");
    assert!(!is_less_open_off_caps(&whole, &split, &cap, 1.0));
    assert!(!is_less_open_off_caps(&split, &whole, &cap, 1.0));
}

#[test]
fn balanced_edge_sharing_both_grid_cells_does_not_perturb_unbalanced_edge_14572() {
    // Disjoint closed tetrahedron runs a full balanced edge (12g <-> 16g) whose
    // BOTH endpoints share the 0.1 mm grid cells of surviving open edge A -> M
    // (11g -> 15g). Exact opposite-endpoint cancellation drops the balanced edge.
    let g = crate::kernel::mesh_bridge::SNAP_GRID;
    let cap = [[[0.0, 0.0, g], [4.0, 0.0, g], [0.0, 4.0, g]]];
    let a = [0.5, 0.5, 11.0 * g];
    let b = [2.5, 0.5, 19.0 * g];
    let c = [0.5, 1.5, 11.0 * g];
    let m = [1.5, 0.5, 15.0 * g];

    let p0 = [0.5, 0.5, 12.0 * g];
    let p1 = [1.5, 0.5, 16.0 * g];
    let p2 = [1.0, -0.5, 14.0 * g];
    let p3 = [1.0, -0.5, 0.5];
    let tet = [[p0, p1, p2], [p1, p0, p3], [p0, p2, p3], [p2, p1, p3]];
    assert_eq!(open_edges_off_caps(&mesh_from_tris(&tet), &cap, 1.0), (0, 0));

    let mut whole_tris = vec![[a, b, c]];
    whole_tris.extend_from_slice(&tet);
    let mut split_tris = vec![[a, m, c], [m, b, c]];
    split_tris.extend_from_slice(&tet);

    let whole = mesh_from_tris(&whole_tris);
    let split = mesh_from_tris(&split_tris);
    let sw = open_edges_off_caps(&whole, &cap, 1.0);
    let ss = open_edges_off_caps(&split, &cap, 1.0);
    assert_eq!(sw.0, ss.0, "{sw:?} vs {ss:?}");
    assert!(!is_less_open_off_caps(&whole, &split, &cap, 1.0));
    assert!(!is_less_open_off_caps(&split, &whole, &cap, 1.0));
}
