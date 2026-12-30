// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::Mesh;

fn strip() -> Mesh {
    let mut mesh = Mesh::new();
    for xyz in [
        [0., 0., 0.],
        [1., 0., 0.],
        [2., 0., 0.],
        [3., 0., 0.],
        [-1., 0., 0.0000003],
        [1., 1., 0.],
    ] {
        mesh.positions.extend(xyz);
        mesh.normals.extend([0., 0., 1.]);
    }
    for i in 0..3 {
        mesh.indices.extend([i, i + 1, 5, i + 1, i, 4]);
    }
    mesh
}

// PR #15948. Keep the three faces at vertex 5 and drop the folded fan at vertex 4.
#[test]
fn three_border_segments_do_not_need_a_fold_back_to_a_free_tip() {
    let mut mesh = strip();
    mesh.clean_degenerate_watertight();
    assert_eq!(mesh.indices, [0, 1, 5, 1, 2, 5, 2, 3, 5]);
}

// PR #15948. The same fan must stay when removing it would open the shell.
#[test]
fn the_same_strip_stays_when_it_seals_a_closed_shell() {
    let mut mesh = strip();
    mesh.positions.extend([1., 1., 1., 3., 0.5, 1.]);
    mesh.normals.extend([0., 0., 1., 0., 0., 1.]);
    mesh.indices.extend([0, 5, 6, 5, 3, 6, 3, 4, 7, 4, 6, 7, 6, 3, 7, 4, 0, 6]);
    assert_closed_after_cleanup(mesh);
}

// PR #15948. Faces (0, 5, 6) and (4, 0, 6) already pair the proposed diagonal (0, 6).
#[test]
fn a_split_must_not_duplicate_the_adjacent_cap_in_reverse() {
    let mut mesh = strip();
    mesh.positions.extend([1., 1., 1.]);
    mesh.normals.extend([0., 0., 1.]);
    mesh.indices.extend([0, 5, 6, 5, 3, 6, 3, 4, 6, 4, 0, 6]);
    assert_closed_after_cleanup(mesh);
}

// PR #15948. The two faces can spell the same diagonal with different indices and zero signs.
#[test]
fn the_paired_diagonal_survives_a_vertex_seam() {
    let mut mesh = strip();
    mesh.positions.extend([1., 1., 1., -0., 0., 0., 1., 1., 1.]);
    mesh.normals.extend([0., 0., 1., 0., 0., 1., 0., 0., 1.]);
    mesh.indices.extend([0, 5, 6, 5, 3, 6, 3, 4, 6, 4, 7, 8]);
    assert_closed_after_cleanup(mesh);
}

fn assert_closed_after_cleanup(mut mesh: Mesh) {
    let original = EdgeLedger::build(&mesh, VertexKey::BitsZeroFolded, Degenerate::Reject);
    assert_eq!(original.undirected_defects(), 0);
    mesh.clean_degenerate_watertight();
    assert!(!mesh.indices.is_empty());
    assert!(mesh.indices.contains(&4));
    let edges = EdgeLedger::build(&mesh, VertexKey::BitsZeroFolded, Degenerate::Reject);
    assert!(!edges.rejected());
    assert_eq!(edges.undirected_defects(), 0);
    assert_eq!(edges.multiplicity_defects().same_direction, 0);
}
