// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::section_bytes;
use std::{ops::Range, panic::catch_unwind};

const MODULE_BYTES: &[u8] = b"prefixsectionsuffix";

#[test]
fn section_bytes_returns_exact_in_bounds_bytes() {
    assert_eq!(section_bytes(MODULE_BYTES, 6..13).unwrap(), b"section");
}

// #13514 / #13515: wasmparser reports section offsets as u64.
fn assert_rejected(range: Range<u64>) {
    let result = catch_unwind(|| section_bytes(MODULE_BYTES, range.clone()));
    assert!(
        matches!(result, Ok(Err(_))),
        "expected {range:?} to return an error without panicking, got {result:?}"
    );
}

#[test]
fn section_bytes_rejects_reversed_range() {
    let (start, end) = (13, 6);
    assert_rejected(start..end);
}

#[test]
fn section_bytes_rejects_range_past_end() {
    assert_rejected(6..(MODULE_BYTES.len() as u64 + 1));
}

#[test]
fn section_bytes_rejects_maximum_offset() {
    assert_rejected(u64::MAX..u64::MAX);
}
