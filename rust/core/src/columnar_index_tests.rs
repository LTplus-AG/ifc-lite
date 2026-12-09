// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for `columnar_index.rs`.
//!
//! Split out per the repo convention for modules whose bulk is test code
//! (see `rust/core/src/georef.rs` / `georef_tests.rs`), which also keeps
//! `columnar_index.rs` inside its module-size ratchet budget.

use super::*;

#[test]
fn sorted_unique_uses_fast_path_and_looks_up() {
    let ids = [1u32, 5, 9, 100];
    let starts = [10u32, 20, 30, 40];
    let lengths = [3u32, 4, 5, 6];
    let idx = ColumnarEntityIndex::from_columns(&ids, &starts, &lengths).unwrap();
    assert_eq!(idx.len(), 4);
    assert_eq!(idx.lookup(1), Some((10, 13)));
    assert_eq!(idx.lookup(5), Some((20, 24)));
    assert_eq!(idx.lookup(100), Some((40, 46)));
    assert_eq!(idx.lookup(2), None);
    assert_eq!(idx.lookup(101), None);
}

#[test]
fn unsorted_input_is_sorted_then_searched() {
    let ids = [100u32, 1, 9, 5];
    let starts = [40u32, 10, 30, 20];
    let lengths = [6u32, 3, 5, 4];
    let idx = ColumnarEntityIndex::from_columns(&ids, &starts, &lengths).unwrap();
    assert_eq!(idx.ids(), &[1, 5, 9, 100]);
    assert_eq!(idx.lookup(1), Some((10, 13)));
    assert_eq!(idx.lookup(5), Some((20, 24)));
    assert_eq!(idx.lookup(9), Some((30, 35)));
    assert_eq!(idx.lookup(100), Some((40, 46)));
}

#[test]
fn duplicate_id_last_wins() {
    // Same express id 7 appears twice; the LAST occurrence in input order
    // must win, matching FxHashMap::insert / build_entity_index.
    let ids = [7u32, 3, 7];
    let starts = [10u32, 20, 30];
    let lengths = [1u32, 2, 3];
    let idx = ColumnarEntityIndex::from_columns(&ids, &starts, &lengths).unwrap();
    assert_eq!(idx.len(), 2);
    // id 7 -> the (start=30, len=3) entry, NOT (10, 1)
    assert_eq!(idx.lookup(7), Some((30, 33)));
    assert_eq!(idx.lookup(3), Some((20, 22)));
}

#[test]
fn adjacent_duplicate_ids_do_not_take_the_sorted_fast_path() {
    // `is_strictly_ascending` gates `from_columns`'s fast path (adopt the
    // columns as-is, no dedup) vs the slow path (`from_unsorted`, which
    // collapses duplicates last-wins). Ids that are non-decreasing but NOT
    // strictly increasing (an adjacent duplicate, e.g. two entities sharing
    // an express id back-to-back) must still take the slow path: `< ` not
    // `<=` in the ascending check. A `<=` mutation here survives every
    // other fixture in this module because none of them puts a duplicate
    // id in an ALREADY-SORTED, ADJACENT position.
    let ids = [1u32, 1, 5];
    let starts = [10u32, 20, 30];
    let lengths = [1u32, 2, 3];
    let idx = ColumnarEntityIndex::from_columns(&ids, &starts, &lengths).unwrap();
    assert_eq!(idx.len(), 2, "adjacent duplicate id must be deduped, not adopted as-is");
    // Last-in-input-order wins, matching the hashmap/`from_unsorted` contract.
    assert_eq!(idx.lookup(1), Some((20, 22)));
    assert_eq!(idx.lookup(5), Some((30, 33)));
    assert_eq!(idx.ids(), &[1, 5]);
}

/// Empty columns are an empty index; unequal columns are an error naming the
/// three lengths, not an empty index that reads the same as an empty file.
/// A mismatch used to fold into `is_empty()`, and `setEntityIndex` then kept
/// the previous file's index on a malformed install with no signal (#4614).
#[test]
fn empty_columns_are_empty_and_mismatched_columns_are_an_error() {
    assert!(ColumnarEntityIndex::from_columns(&[], &[], &[]).unwrap().is_empty());
    let short_starts = ColumnLengthMismatch { ids: 2, starts: 1, lengths: 2 };
    assert_eq!(ColumnarEntityIndex::from_columns(&[1, 2], &[0], &[0, 0]).err(), Some(short_starts));
    let short_lengths = ColumnLengthMismatch { ids: 2, starts: 2, lengths: 0 };
    assert_eq!(ColumnarEntityIndex::from_columns(&[1, 2], &[0, 0], &[]).err(), Some(short_lengths));
    // The "columns disagree" phrase is also what wasm-column-refusal.ts
    // `isColumnLengthRefusal` keys on; keep the two in step.
    assert_eq!(
        short_starts.to_string(),
        "entity index columns disagree in length: ids 2, starts 1, lengths 2"
    );
}

#[test]
fn from_hashmap_matches_lookup() {
    // #1 is redefined later (duplicate express id): both the hashmap path
    // (`HashMap::insert` overwrite) and the scan path (`from_unsorted`'s
    // last-in-file-order-wins) must resolve it to the SECOND span, not the
    // first — otherwise this fixture couldn't tell the two dedup
    // mechanisms apart (see `duplicate_id_last_wins`, which pins
    // `from_unsorted` alone but not its agreement with the hashmap path).
    let content = "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
        #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
        #7=IFCCARTESIANPOINT((1.,2.,3.));\n\
        #1=IFCCARTESIANPOINT((9.,9.,9.));\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let map = crate::build_entity_index(content);
    let col = ColumnarEntityIndex::from_hashmap(&map).unwrap();
    assert_eq!(col.len(), 2, "duplicate #1 must collapse to one entry");
    assert_eq!(col.len(), map.len());
    for (&id, &(s, e)) in map.iter() {
        assert_eq!(col.lookup(id), Some((s, e)));
    }
    // Pin the actual resolution, not just cross-path agreement: both paths
    // agreeing on the WRONG (first) span would still pass a mere equality
    // check between them.
    let (start_1, end_1) = col.lookup(1).unwrap();
    assert_eq!(&content.as_bytes()[start_1..end_1], b"#1=IFCCARTESIANPOINT((9.,9.,9.));");

    // A scan-built index must agree byte-for-byte with the hashmap one.
    let scanned = ColumnarEntityIndex::from_scan(content).unwrap();
    assert_eq!(scanned.ids(), col.ids());
    assert_eq!(scanned.starts(), col.starts());
    assert_eq!(scanned.lengths(), col.lengths());
    for &id in col.ids() {
        assert_eq!(scanned.lookup(id), col.lookup(id));
    }
}

#[test]
fn consuming_and_borrowing_hashmap_builds_agree() {
    let mut map: crate::EntityIndex = Default::default();
    for (id, start, end) in [(7u32, 100usize, 150usize), (3, 0, 40), (9, 200, 260), (1, 41, 99)] {
        map.insert(id, (start, end));
    }
    let borrowed = ColumnarEntityIndex::from_hashmap(&map).unwrap();
    let consumed = ColumnarEntityIndex::from_hashmap_consuming(map).unwrap();
    for id in [0u32, 1, 3, 7, 9, 10, u32::MAX] {
        assert_eq!(borrowed.lookup(id), consumed.lookup(id), "id {id}");
    }
    assert_eq!(consumed.len(), 4);
}

#[test]
fn issue_3989_owned_sorted_columns_keep_allocations_and_lookup_spans() {
    // Ownership invariant: adopting a sorted index must not transiently double
    // its three buffers while the worker already retains the source file.
    let ids = vec![1, 7, 90];
    let starts = vec![10, 25, 70];
    let lengths = vec![5, 8, 11];
    let pointers = (ids.as_ptr(), starts.as_ptr(), lengths.as_ptr());
    let index = ColumnarEntityIndex::from_owned_columns(ids, starts, lengths).unwrap();
    assert_eq!((index.ids.as_ptr(), index.starts.as_ptr(), index.lengths.as_ptr()), pointers);
    assert_eq!(index.lookup(7), Some((25, 33)));
    assert_eq!(index.lookup(90), Some((70, 81)));
    assert_eq!(index.lookup(8), None);
}

#[test]
fn issue_3989_owned_columns_preserve_unsorted_and_adjacent_duplicate_precedence() {
    for ids in [vec![7, 3, 7], vec![3, 7, 7]] {
        let index = ColumnarEntityIndex::from_owned_columns(ids, vec![10, 20, 30], vec![1, 2, 3]).unwrap();
        assert_eq!(index.ids(), &[3, 7]);
        assert_eq!(index.lookup(7), Some((30, 33)), "last input occurrence wins");
    }
    assert!(ColumnarEntityIndex::from_owned_columns(vec![1, 2], vec![10], vec![1, 2]).is_err());
    assert!(ColumnarEntityIndex::from_owned_columns(vec![], vec![], vec![]).unwrap().is_empty());
}

#[test]
fn dense_scatter_and_sparse_packed_sort_preserve_duplicate_last_wins() {
    // Dense unsorted input (max_id < 1024) hits the O(n) direct bucket scatter.
    let dense = ColumnarEntityIndex::from_columns(
        &[12, 3, 7, 3, 12, 1],
        &[100, 20, 40, 200, 300, 10],
        &[1, 2, 3, 4, 5, 6],
    )
    .unwrap();
    assert_eq!(dense.ids(), &[1, 3, 7, 12]);
    assert_eq!(dense.lookup(1), Some((10, 16)));
    assert_eq!(dense.lookup(3), Some((200, 204)));
    assert_eq!(dense.lookup(7), Some((40, 43)));
    assert_eq!(dense.lookup(12), Some((300, 305)));

    // Sparse unsorted input (max_id >= 2*n and >= 1024) hits packed u64 sort fallback.
    let sparse = ColumnarEntityIndex::from_columns(
        &[50_000, 10, 50_000, 2_000],
        &[100, 10, 400, 200],
        &[5, 2, 9, 4],
    )
    .unwrap();
    assert_eq!(sparse.ids(), &[10, 2_000, 50_000]);
    assert_eq!(sparse.lookup(50_000), Some((400, 409)));
    assert_eq!(sparse.lookup(2_000), Some((200, 204)));
    assert_eq!(sparse.lookup(10), Some((10, 12)));
}

#[test]
fn dense_try_from_sorted_rows_matches_try_from_columns() {
    let rows = [(1u32, 10u32, 5u32), (2, 20, 6), (3, 30, 7), (4, 40, 8)];
    let from_rows = crate::DenseEntityIndex::try_from_sorted_rows(&rows).unwrap();
    let from_cols = crate::DenseEntityIndex::try_from_columns(&[1, 2, 3, 4], &[10, 20, 30, 40], &[5, 6, 7, 8]).unwrap();
    for id in 0..6 {
        assert_eq!(from_rows.lookup(id), from_cols.lookup(id));
    }
    assert!(crate::DenseEntityIndex::try_from_sorted_rows(&[]).is_none());
    assert!(crate::DenseEntityIndex::try_from_sorted_rows(&[(1, 10, 5), (2, 20, 6), (4, 40, 8)]).is_none());
}
