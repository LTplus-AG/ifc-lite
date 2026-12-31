// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Beam #315763 of ISSUE_129, at the step where it tore open (#14980).
//!
//! Two half-spaces have already cut the beam. That left a sliver 6.9 µm wide on
//! its end face at x = 4.852, less than half a `SNAP_GRID` step, so the sliver
//! folds when the operand is snapped. The fold repair lifts some corners of the
//! flat faces around it off the grid and leaves others on it. The next
//! `IfcBooleanResult` step then no longer closes: 29 open edges in the finished
//! beam, 6 of them still open at 1 mm. The points below are the operands of that
//! step, bit for bit. `rust/processing/tests/beam_315763.rs` cuts the same beam
//! from its IFC records.

use super::*;
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};

const HOST_POINTS: [[f32; 3]; 24] = [
    [0.09622914, -0.2, -0.3],
    [0.09622914, -0.07856112, -0.3],
    [0.09622914, -0.07856112, -0.6035972],
    [0.09622914, -0.2, -0.8],
    [0.09622914, -0.07856112, -0.8],
    [4.8520966, -0.2, -0.3],
    [4.8520966, -0.1999931, -0.30001727],
    [4.8520966, -0.2, -0.8],
    [0.17093335, 1.4901151e-9, -0.8],
    [4.84696, -0.0002159979, -0.8],
    [4.846955, 1.4901151e-9, -0.8],
    [0.17093335, 1.4901151e-9, -0.7921461],
    [0.17093335, 1.4901151e-9, -0.3],
    [4.846955, 1.4901151e-9, -0.3005406],
    [4.846955, 1.4901151e-9, -0.3],
    [0.16806088, -0.0030207615, -0.3],
    [0.17093335, 5.5538463e-9, -0.7921461],
    [0.17093335, 5.5538463e-9, -0.8],
    [0.16806088, -0.003020761, -0.3],
    [0.17093335, 5.5538463e-9, -0.3],
    [4.84696, -0.0002159936, -0.8],
    [4.846955, -2.1241484e-9, -0.3005406],
    [4.846955, -2.1241484e-9, -0.8],
    [4.846955, -2.1241484e-9, -0.3],
];

const HOST_FACES: [[u32; 3]; 33] = [
    [0, 1, 2], [3, 0, 4], [0, 2, 4], [5, 6, 6], [5, 7, 6], [7, 7, 6],
    [0, 3, 7], [0, 7, 5], [3, 8, 9], [8, 10, 9], [3, 4, 8], [7, 3, 7],
    [3, 9, 7], [11, 12, 13], [12, 14, 13], [11, 13, 10], [8, 11, 10], [11, 10, 10],
    [0, 5, 1], [5, 15, 1], [15, 5, 14], [5, 6, 14], [12, 15, 14], [15, 14, 14],
    [16, 17, 4], [18, 19, 2], [19, 16, 2], [16, 4, 2], [18, 2, 1], [7, 20, 21],
    [20, 22, 21], [7, 21, 6], [21, 23, 6],
];

const CUTTER_POINTS: [[f32; 3]; 8] = [
    [0.10138042, -0.2, -0.8],
    [0.15881224, -0.12965824, -0.8],
    [0.15881224, -0.12965824, -0.3],
    [-5.6274467, -0.12965824, -0.3],
    [-5.6274467, -0.12965824, -0.8],
    [-5.684879, -0.2, -0.8],
    [0.10138042, -0.2, -0.3],
    [-5.684879, -0.2, -0.3],
];

const CUTTER_FACES: [[u32; 3]; 12] = [
    [0, 1, 2], [3, 4, 5], [2, 6, 0], [5, 7, 3], [1, 0, 5], [1, 5, 4],
    [0, 6, 7], [0, 7, 5], [6, 2, 3], [6, 3, 7], [2, 1, 4], [2, 4, 3],
];

fn mesh(points: &[[f32; 3]], faces: &[[u32; 3]]) -> Mesh {
    let mut mesh = Mesh::new();
    mesh.positions = points.iter().flatten().copied().collect();
    mesh.normals = vec![0.0; mesh.positions.len()];
    mesh.indices = faces.iter().flatten().copied().collect();
    mesh
}

fn host() -> Mesh {
    mesh(&HOST_POINTS, &HOST_FACES)
}

fn on_grid(tris: &[Tri]) -> bool {
    tris.iter().flatten().flatten().all(|&c| snap(c) == c)
}

#[test]
fn a_boolean_result_operand_stays_on_the_snap_grid() {
    let host = host();
    // Premise: the sliver folds, so the repair of the opening path moves corners.
    let repaired = operand_tris(&host, 1.0, true).expect("host converts");
    assert!(!on_grid(&repaired), "premise: the sliver no longer folds");

    let plain = operand_tris(&host, 1.0, false).expect("host converts");
    assert_eq!(plain.len(), HOST_FACES.len());
    assert!(on_grid(&plain), "a corner of the boolean operand left the grid");
    assert_eq!(plain, plain_operand_tris(&host));
}

#[test]
fn beam_315763_stays_closed_after_the_polygonal_half_space() {
    let (out, changed, _) = subtract_with_change(&host(), &mesh(&CUTTER_POINTS, &CUTTER_FACES), false);
    assert!(changed, "the half-space cuts the beam's end");
    let edges = EdgeLedger::build(&out, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
    assert!(edges.directed_closed(), "the beam has open edges");
    let volume = crate::kernel::mesh_volume::mesh_volume(&out);
    assert!((volume - 0.472_664).abs() < 1.0e-5, "beam volume {volume}");
}
