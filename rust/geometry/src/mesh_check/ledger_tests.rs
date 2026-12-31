// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::EdgeLedger;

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
fn remapped_surplus_cannot_wrap_to_a_closed_edge_14762() {
    use super::{Degenerate, VertexKey};

    let mut ledger = EdgeLedger::build_raw(&[], &[], VertexKey::BitsZeroFolded, Degenerate::SkipEdge);
    let (a, b) = ([1, 0, 0], [0, 0, 0]);
    let max = i64::from(u32::MAX);
    ledger.record_edge_uses(a, b, max).unwrap();
    assert!(ledger.record_edge_uses(a, b, 1).is_none());
    assert!(ledger.record_edge_uses(b, a, max + 1).is_none());
    assert_eq!(ledger.net(a, b), max);
    assert!(!ledger.directed_closed());
}
