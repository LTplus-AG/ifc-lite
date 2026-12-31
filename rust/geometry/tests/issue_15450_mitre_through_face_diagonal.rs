// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15450: one mitre that ends where a cap's diagonal ends left the wall open.
//! The cut crosses the diagonal 244 um short of the corner, and one cap was
//! drawn to the crossing while the side faces were drawn to the corner.

use ifc_lite_geometry::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{ClippingProcessor, GroupCut, Mesh, Point3, Vector3};

/// An upright prism over counter-clockwise `corners`, wound outward. Each cap is
/// a fan from the first corner.
fn prism(corners: &[(f64, f64)], z0: f64, z1: f64) -> Mesh {
    let mut mesh = Mesh::new();
    let n = corners.len() as u32;
    for z in [z0, z1] {
        for &(x, y) in corners {
            mesh.add_vertex(Point3::new(x, y, z), Vector3::z());
        }
    }
    for i in 1..n - 1 {
        mesh.add_triangle(0, i + 1, i);
        mesh.add_triangle(n, n + i, n + i + 1);
    }
    for i in 0..n {
        let j = (i + 1) % n;
        mesh.add_triangle(i, j, n + j);
        mesh.add_triangle(i, n + j, n + i);
    }
    mesh
}

fn assert_closed_mitre(cut: GroupCut, host: &Mesh, way: &str) {
    let GroupCut::Cut(wall) = cut else { panic!("{way}: the mitre must be cut") };
    let edges = EdgeLedger::build(&wall, VertexKey::BitsZeroFolded, Degenerate::Reject);
    let open: Vec<_> = edges.unbalanced().collect();
    assert!(edges.strictly_paired(), "{way}: open edges {open:?}");
    let removed = signed_volume(host) - signed_volume(&wall);
    assert!((removed - 1.0 / 512.0).abs() < 1.0e-9, "{way}: removed {removed} m³, expected 1/512 m³");
}

/// The wedge takes the plan triangle (8, 0), (8, 0.25), (8 - 1/128, 0.25) off a
/// wall 2 m high: 1/2 x 1/128 x 0.25 x 2 = 1/512 m³.
#[test]
fn a_mitre_through_the_end_of_a_cap_diagonal_leaves_the_wall_closed() {
    // The fan puts each cap's diagonal between (0, 0) and (8, 0.25).
    let host = prism(&[(0.0, 0.0), (8.0, 0.0), (8.0, 0.25), (0.0, 0.25)], 0.0, 2.0);
    let wedge = prism(&[(8.007_812_5, -0.25), (8.5, 0.5), (7.984_375, 0.5)], -1.0, 3.0);
    let csg = ClippingProcessor::new();
    assert_closed_mitre(csg.subtract_mesh(&host, &wedge), &host, "opening");
    assert_closed_mitre(csg.subtract_operand(&host, &wedge), &host, "boolean operand");
}
