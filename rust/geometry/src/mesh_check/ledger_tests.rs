// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{bits_zero_folded, Degenerate, EdgeLedger, NumberedEdgeLedger, VertexKey};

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
    let mut ledger = EdgeLedger::build_raw(&[], &[], VertexKey::BitsZeroFolded, Degenerate::SkipEdge);
    let (a, b) = ([1, 0, 0], [0, 0, 0]);
    let max = i64::from(u32::MAX);
    ledger.record_edge_uses(a, b, max).unwrap();
    assert!(ledger.record_edge_uses(a, b, 1).is_none());
    assert!(ledger.record_edge_uses(b, a, max + 1).is_none());
    assert_eq!(ledger.net(a, b), max);
    assert!(!ledger.directed_closed());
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
fn numbered_edge_ledger_counts_undirected_parity_and_directed_net_15108() {
    const NONE: u32 = u32::MAX;
    // Edge 0: places [0, 1]; Edge 1: places [1, 2]; Edge 2: places [2, 0].
    let ends = [[0, 1], [1, 2], [2, 0]];
    // Triangle 0 uses (0->1, 1->2, 2->0); triangle 1 reverses edge 0 and skips
    // untracked sides; triangle 2 repeats edge 0 forward; triangle 3 skips all.
    let sides = [[0, 1, 2], [0, NONE, NONE], [0, NONE, NONE], [NONE, NONE, NONE]];
    let mut ledger = NumberedEdgeLedger::count_sides(ends.len(), &sides);
    assert_eq!(ledger.uses(), &[3, 1, 1]);
    assert_eq!(ledger.undirected_uses(0), 3);
    assert!(ledger.is_odd(0));
    assert!(ledger.is_odd(1));

    // Appended split edge starts at zero uses.
    ledger.resize(4);
    assert_eq!(ledger.undirected_uses(3), 0);
    assert!(!ledger.is_odd(3));

    // Parity toggles on tracked sides and ignores NONE.
    let mut odd = vec![false; 3];
    for s in [[0, 1, 2], [0, NONE, NONE]] {
        NumberedEdgeLedger::record_parity(&mut odd, s);
    }
    assert_eq!(odd, vec![false, true, true]);

    // Signed directed tally cancels opposite directions on edge 0 and leaves +1 on third use.
    let mut net = vec![0_i64; 3];
    NumberedEdgeLedger::record_directed(&mut net, &ends, [0, 1, 2], [0, 1, 2]);
    NumberedEdgeLedger::record_directed(&mut net, &ends, [1, 0, 3], [0, NONE, NONE]);
    assert_eq!(net, vec![0, 1, 1]);
    NumberedEdgeLedger::record_directed(&mut net, &ends, [0, 1, 4], [0, NONE, NONE]);
    assert_eq!(net, vec![1, 1, 1]);
}
