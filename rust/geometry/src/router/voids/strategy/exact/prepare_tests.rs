// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::kernel::mesh_bridge::SNAP_GRID;

fn axes() -> [Vector3<f64>; 3] {
    [Vector3::x(), Vector3::y(), Vector3::z()]
}

/// A 4 m x 0.2 m x 3 m core, the #11313 wall without its finish.
fn core() -> Mesh {
    GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(4.0, 0.2, 3.0))
}

#[test]
fn a_box_holding_core_material_is_air_along_no_axis() {
    // The #635 fallback skips a directionless cut when ANY axis proves the
    // box is air (#11318). That is safe because a box holding material is
    // air along no axis: started 0.1 m inside the core, the core face
    // crosses its interior whichever axis is the depth.
    let host = core();
    let opening = (Point3::new(1.0, 0.1, 1.0), Point3::new(2.0, 0.212, 2.0));
    for dir in axes() {
        assert!(!cutter_is_outside_source(&host, opening, dir, SNAP_GRID * 0.5), "axis {dir:?}");
    }
}

#[test]
fn an_air_recess_on_the_core_face_is_air_along_its_depth_only() {
    // The recess fills y in [0.2, 0.212], touching the core and enclosing
    // only air. Its depth axis proves it; the other two see no exterior cap.
    let host = core();
    let recess = (Point3::new(1.0, 0.2, 1.0), Point3::new(2.0, 0.212, 2.0));
    let proved = axes().map(|axis| cutter_is_outside_source(&host, recess, axis, SNAP_GRID * 0.5));
    assert_eq!(proved, [false, true, false]);
}

/// #14980: opposite caps share a diagonal split on just one side of each
/// cap. Refining each triangle independently leaves that seam open.
#[test]
fn paired_cap_seams_close_before_pocket_subtraction_14980() {
    use crate::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};

    let mut host = Mesh::new();
    for z in [-1., 0.] {
        for (x, y) in [(0., 0.), (4., 0.), (4., 4.), (0., 4.), (1., 1.)] {
            host.add_vertex(Point3::new(x, y, z), Vector3::zeros());
        }
    }
    for [a, b, c] in [[0, 2, 1], [0, 3, 4], [4, 3, 2]] {
        host.add_triangle(a, b, c);
        host.add_triangle(a + 5, c + 5, b + 5);
    }
    for i in 0..4 {
        let j = (i + 1) % 4;
        host.add_triangle(i, j, j + 5);
        host.add_triangle(i, j + 5, i + 5);
    }
    let openings: Vec<_> = (0..8)
        .map(|i| {
            let x = f64::from(i) * 0.5;
            CutterKind::Rectangular(
                Point3::new(x + 0.1, 1., -0.5),
                Point3::new(x + 0.4, 2., 0.1),
                Some(Vector3::z()),
            )
        })
        .collect();
    let ctx = VoidContext {
        merged_openings: openings.clone(),
        openings,
        param: None,
        bool2d: None,
    };
    let edges = |m: &Mesh| EdgeLedger::build(m, VertexKey::Bits, Degenerate::Reject);
    assert_eq!(edges(&host).undirected_defects(), 6);
    // Both caps can split independently, but these two seams do not match.
    let mut different = host.clone();
    let top_split = different.positions.chunks_exact_mut(3).next_back().unwrap();
    top_split[..2].copy_from_slice(&[3., 3.]);
    assert!(!edges(&refine_dense_host(different, &ctx, true)).strictly_paired());

    let prepared = refine_dense_host(host.clone(), &ctx, true);
    assert!(edges(&prepared).strictly_paired());
    assert!(prepared.positions.starts_with(&host.positions));
    assert!((signed_volume(&prepared) - 16.).abs() < 1e-12);
    for t in prepared.indices.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| mesh_point(&prepared, i).unwrap());
        if a.z == b.z && b.z == c.z {
            assert!((b - a).cross(&(c - a)).z * (a.z + 0.5) > 0.);
        }
    }
}
