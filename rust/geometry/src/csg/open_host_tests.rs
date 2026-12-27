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
