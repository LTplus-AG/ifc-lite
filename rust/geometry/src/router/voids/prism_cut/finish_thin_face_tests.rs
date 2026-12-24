// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A cut keeps a face thinner than the cleanup's grid that closes it (#14343).

use super::*;
use crate::router::voids::geom::mesh_signed_volume;

/// The far side of the thin face.
const FAR: f32 = 0.000_062;

/// A closed solid, wound outwards, with a face 1 m long from `near` to `FAR` in
/// its base. No split closes the place of that face or of its two short sides.
pub(super) fn solid(near: f32) -> Mesh {
    let mut mesh = Mesh::new();
    mesh.positions = [
        [0.0, near, 0.0], [1.0, near, 0.0], [1.0, FAR, 0.0], [0.0, FAR, 0.0],
        [0.5, 1.0, 0.0], [0.5, 0.3, 1.0],
    ].concat();
    mesh.normals = vec![0.0; mesh.positions.len()];
    mesh.indices = vec![
        0, 2, 1, 0, 3, 2, 3, 4, 2,
        0, 1, 5, 1, 2, 5, 2, 4, 5, 4, 3, 5, 3, 0, 5,
    ];
    mesh
}

fn finish_keeps_the_solid(host: &Mesh, near: f32) {
    let candidate = solid(0.000_05);
    let (finished, directed) =
        finish_cut_verdict(candidate, host, ConsolidationBoundary::Established).expect("a closed solid finishes");
    assert!(directed && balances_exactly(&finished), "no gap at the stored positions");
    assert_eq!(finished.triangle_count(), 8);
    let base = f64::from(FAR - near) + 0.5 * f64::from(1.0 - FAR);
    assert!((mesh_signed_volume(&finished) - base / 3.0).abs() < 1e-7, "right way round and whole");
}

#[test]
fn the_cleanup_leaves_the_thin_face() {
    let mut cleaned = solid(0.000_05);
    cleaned.clean_degenerate_watertight();
    assert_eq!(cleaned.indices, solid(0.000_05).indices);
}

#[test]
fn the_finish_leaves_the_thin_face() {
    finish_keeps_the_solid(&solid(0.000_05), 0.000_05);
}

/// The weld moves the near side by 0.2 micrometres to the host's. Both sides of
/// the face are then one line on the 0.1 mm grid: without the face the solid
/// has a gap 12 micrometres wide that the grid can't see.
#[test]
fn a_gap_under_the_closure_grid_is_repaired_too() {
    let host = solid(0.000_050_2);
    let mut by_index = solid(0.000_05);
    by_index.clean_degenerate();
    let welded = dedup_cut_vertices(&by_index, &host);
    assert!(super::super::directed_closed(&welded) && !balances_exactly(&welded), "premise: only the grid is closed");
    finish_keeps_the_solid(&host, 0.000_050_2);
}
