// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{bits_zero_folded, Degenerate, EdgeLedger, VertexKey};

#[test]
fn indexed_boundary_skips_only_collapsed_edges_13373() {
    // The two nonzero edges of a collapsed triangle use the same edge
    // in opposite directions. It is distinct but no longer open.
    assert_eq!(EdgeLedger::indexed_boundary_counts([[0, 0, 1]].into_iter()), (0, 1));
    assert_eq!(EdgeLedger::indexed_boundary_counts([[0, 0, 0]].into_iter()), (0, 0));
}

#[test]
fn indexed_boundary_counts_only_single_uses_13373() {
    // Three faces share edge 0–1. Each contributes two more boundary
    // edges, and the third use must leave the shared edge off the boundary.
    let faces = [[0, 1, 2], [1, 0, 3], [0, 1, 4]];
    for (n, expected) in [(1, (3, 3)), (2, (4, 5)), (3, (6, 7))] {
        let counts = EdgeLedger::indexed_boundary_counts(faces[..n].iter().copied());
        assert_eq!(counts, expected, "{n} face(s)");
    }
}

#[test]
fn undirected_uses_sums_both_directions_and_folds_zero_15108() {
    let positions = [
        0.0_f32, 0.0, 0.0, // 0
        1.0, 0.0, 0.0, // 1
        0.0, 1.0, 0.0, // 2
        0.0, -0.0, 0.0, // 3 (folds to 0)
        1.0, 1.0, 0.0, // 4
    ];
    let indices = [0, 1, 2, 1, 3, 4, 0, 1, 4];
    let ledger = EdgeLedger::build_raw(
        &positions,
        &indices,
        VertexKey::BitsZeroFolded,
        Degenerate::SkipEdge,
    );
    let k0 = bits_zero_folded([0.0, 0.0, 0.0]);
    let k1 = bits_zero_folded([1.0, 0.0, 0.0]);
    let k2 = bits_zero_folded([0.0, 1.0, 0.0]);
    let k4 = bits_zero_folded([1.0, 1.0, 0.0]);
    assert_eq!(ledger.undirected_uses(k0, k1), 3);
    assert_eq!(ledger.undirected_uses(k1, k0), 3);
    assert_eq!(ledger.undirected_uses(k1, k2), 1);
    assert_eq!(ledger.undirected_uses(k2, k4), 0);
}

#[test]
fn build_raw_filtered_restricts_edges_and_skips_excluded_vertices_15108() {
    let positions = [
        0.0_f32, 0.0, 0.0, // 0 (included)
        1.0, 0.0, 0.0, // 1 (included)
        0.0, 1.0, 0.0, // 2 (excluded)
        0.0, -1.0, 0.0, // 3 (excluded)
    ];
    // Triangle [0, 1, 99] has an out-of-range excluded vertex; [0, 0, 1] is collapsed.
    let indices = [0, 1, 2, 1, 0, 3, 0, 1, 99, 0, 0, 1];
    let include = |i: u32| i < 2;
    let k0 = bits_zero_folded([0.0, 0.0, 0.0]);
    let k1 = bits_zero_folded([1.0, 0.0, 0.0]);

    let skip_edge = EdgeLedger::build_raw_filtered(
        &positions,
        &indices,
        VertexKey::BitsZeroFolded,
        Degenerate::SkipEdge,
        include,
    );
    assert_eq!(skip_edge.edges().count(), 1);
    assert_eq!(skip_edge.undirected_uses(k0, k1), 5);

    let skip_tri = EdgeLedger::build_raw_filtered(
        &positions,
        &[0, 1, 2, 1, 0, 3, 0, 0, 1],
        VertexKey::BitsZeroFolded,
        Degenerate::SkipTriangle,
        include,
    );
    assert_eq!(skip_tri.edges().count(), 1);
    assert_eq!(skip_tri.undirected_uses(k0, k1), 2);

    let reject = EdgeLedger::build_raw_filtered(
        &positions,
        &[0, 1, 2, 0, 0, 1],
        VertexKey::BitsZeroFolded,
        Degenerate::Reject,
        include,
    );
    assert!(reject.rejected());
}
