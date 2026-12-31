// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The area proof of an opening may miss one, but never invents one.

use super::*;
use crate::csg::Plane;
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::{Mesh, Point3, Vector3};

/// A turned box far from the origin, with rounded corners. With `seam` one
/// edge of the top is halved on the top's side only.
fn turned_box(turn: f64, size: f64, seam: bool) -> Mesh {
    let (s, c) = turn.sin_cos();
    let mut mesh = Mesh::new();
    for i in 0..8 {
        let [x, y, z] = [i & 1, i >> 1 & 1, i >> 2].map(|bit| f64::from(bit) * size);
        let p = [
            4096. + 2. * c * x - s * y,
            -512. + 2. * s * x + c * y,
            3. + z,
        ];
        mesh.positions.extend(p.map(|v| v as f32));
    }
    let points = mesh.positions.as_chunks::<3>().0;
    let half: [f32; 3] = std::array::from_fn(|k| 0.5 * (points[4][k] + points[5][k]));
    mesh.positions.extend(half);
    // The bottom comes first.
    mesh.indices = vec![0, 2, 3, 0, 3, 1, 0, 1, 5, 0, 5, 4, 1, 3, 7, 1, 7, 5];
    mesh.indices.extend([3, 2, 6, 3, 6, 7, 2, 0, 4, 2, 4, 6]);
    mesh.indices.extend(if seam {
        vec![4, 8, 6, 8, 5, 7, 8, 7, 6]
    } else {
        vec![4, 5, 7, 4, 7, 6]
    });
    mesh
}

fn closed(mesh: &Mesh) -> bool {
    let ledger = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
    ledger.directed_closed() || balanced_seams(&ledger)
}

#[test]
fn a_closed_mesh_never_counts_as_open_and_a_cut_one_does() {
    let origin = Point3::new(4096., -512., 3.);
    let level = Plane::new(origin, Vector3::z());
    let mut seams = 0;
    for size in [0.001, 0.3, 1., 700.] {
        for step in 0..64 {
            let turn = f64::from(step) * 0.2;
            let slope = f64::from(step) * 0.1;
            let sloping = Plane::new(origin, Vector3::new(slope.sin(), 0., slope.cos()));
            assert!(closed(&turned_box(turn, size, false)));
            for seam in [false, true] {
                let mut mesh = turned_box(turn, size, seam);
                // Rounding can move the halved edge off its line.
                if closed(&mesh) {
                    seams += usize::from(seam);
                    for plane in [&level, &sloping] {
                        assert!(!leaves_an_opening(&mesh, plane), "{size} {step} {seam}");
                    }
                }
                // The bottom is gone, as after a cut along it. Rounding folds
                // the smallest box, so its opening may have no area.
                mesh.indices.drain(..6);
                if size > 0.1 {
                    assert!(leaves_an_opening(&mesh, &level), "{size} {step} {seam}");
                }
            }
        }
    }
    assert!(seams >= 4, "one straight box per size at least");
}
