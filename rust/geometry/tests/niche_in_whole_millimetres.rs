// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A wall minus a niche, both in whole millimetres. The ray from a triangle of the
//! niche's back meets a diagonal of the wall. The kernel counted no crossing there,
//! and the back lost a triangle.

use ifc_lite_geometry::kernel::arrangement::box_mesh;
use ifc_lite_geometry::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{ClippingProcessor, GroupCut, Mesh};

/// The box between two corners in millimetres.
fn solid(lo: [i32; 3], hi: [i32; 3]) -> Mesh {
    let metres = |p: [i32; 3]| p.map(|c| f64::from((f64::from(c) / 1000.0) as f32));
    let mut mesh = Mesh::new();
    for v in box_mesh(metres(lo), metres(hi)).iter().flatten() {
        mesh.indices.push((mesh.positions.len() / 3) as u32);
        mesh.positions.extend(v.map(|c| c as f32));
        mesh.normals.extend([0.0, 0.0, 1.0]);
    }
    mesh
}

#[test]
fn a_niche_in_whole_millimetres_leaves_a_closed_wall() {
    let wall = solid([47_490, 0, 0], [50_760, 300, 3_640]);
    let niche = solid([48_617, -100, 1_034], [49_025, 167, 1_435]);
    let GroupCut::Cut(cut) = ClippingProcessor::new().subtract_mesh(&wall, &niche) else {
        panic!("the niche was not cut");
    };
    let ledger = EdgeLedger::build(&cut, VertexKey::BitsZeroFolded, Degenerate::Reject);
    assert!(ledger.directed_closed(), "open mesh of {} triangles", cut.triangle_count());
    let want = 3.27 * 0.3 * 3.64 - 0.408 * 0.167 * 0.401;
    let volume = signed_volume(&cut);
    assert!((volume - want).abs() < 1e-4, "volume {volume}, expected {want}");
}
