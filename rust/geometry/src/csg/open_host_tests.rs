// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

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
    assert_eq!((open_edges(&whole).1, open_edges(&split).1), (3, 34));
    assert!(!is_less_open(&whole, &split) && !is_less_open(&split, &whole));
    // One that really is shorter counts.
    let long = mesh(&[[at(0.0), at(3200.0), top]]);
    assert!(is_less_open(&whole, &long) && !is_less_open(&long, &whole));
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
