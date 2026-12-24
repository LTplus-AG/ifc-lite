// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Only the source cleanup keeps a small part made of slivers (#14344).

use super::collinear_cap_prism;
use crate::Mesh;

/// How many triangles a fan has that draws a 1 mm disc in slivers alone.
const FAN: u32 = 256;

/// Such a disc, 5 m from the bodies of these tests.
fn disc() -> Mesh {
    let mut mesh = Mesh::new();
    mesh.positions.extend([-5.0, 0.0, 0.0]);
    for k in 0..FAN {
        let (sin, cos) = (std::f64::consts::TAU * f64::from(k) / f64::from(FAN)).sin_cos();
        mesh.positions.extend([(-5.0 + 0.0005 * cos) as f32, (0.0005 * sin) as f32, 0.0]);
        mesh.indices.extend([0, k + 1, (k + 1) % FAN + 1]);
    }
    mesh.normals = [0.0, 0.0, 1.0].repeat(mesh.vertex_count());
    mesh
}

/// The cleanup before a cut and the one of its steps drop the disc and treat the
/// body beside it as if it stood alone: what they did before #14344. That holds
/// for the last resort of the first one too, where every sliver goes.
#[test]
fn issue_14344_the_cleanups_of_a_cut_keep_no_small_part() {
    type Cleanup = fn(&mut Mesh);
    let cleanups: [(Cleanup, bool); 3] = [
        (Mesh::clean_degenerate_exact_indexed, false),
        (Mesh::clean_degenerate_by_splits, false),
        (Mesh::clean_degenerate_watertight, true),
    ];
    let small = disc();
    let first = small.vertex_count() as u32;
    // With the copied edge the first cleanup finds no split and drops every sliver.
    for copied_cap_edge in [false, true] {
        let body = collinear_cap_prism(0.0, copied_cap_edge);
        for (k, (clean, stays)) in cleanups.into_iter().enumerate() {
            let mut alone = body.clone();
            clean(&mut alone);
            if k == 0 {
                let mut every_sliver = body.clone();
                every_sliver.clean_degenerate();
                assert_eq!(alone.indices == every_sliver.indices, copied_cap_edge, "premise: the last resort");
            }
            let mut both = small.clone();
            both.positions.extend(&body.positions);
            both.normals.extend(&body.normals);
            both.indices.extend(body.indices.iter().map(|i| i + first));
            clean(&mut both);
            let mut expected = if stays { small.indices.clone() } else { Vec::new() };
            expected.extend(alone.indices.iter().map(|i| i + first));
            assert_eq!(both.indices, expected, "cleanup {k}, copied edge {copied_cap_edge}");
        }
    }
}
