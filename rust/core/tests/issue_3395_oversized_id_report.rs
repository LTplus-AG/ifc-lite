// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #3395, reporting half: the whole-file index builders must SAY that
//! they refused a record, not only count it internally.
//!
//! `EntityScanner::skipped_oversized_ids` shipped with exactly one consumer
//! reading it, so `build_entity_index`, `ColumnarEntityIndex::from_scan` and
//! `SourceBundle::new` — the index builds behind every CLI, server, Python
//! and browser load — handed back a model that was quietly one record short.
//! A missing bound corrupts; a missing report returns a truncated success,
//! which is the failure this pins.
//!
//! Both directions are asserted in the same test, because "it reported" is
//! only evidence if the same harness stays silent on a file with nothing to
//! refuse: a sink that fires unconditionally would pass a one-directional
//! check.

#[path = "support/report_sink.rs"]
mod report_sink;

use ifc_lite_core::{build_entity_index, ColumnarEntityIndex, SourceBundle};
use report_sink::{expect_none, expect_one, install, OVERSIZED, WITH_OVERSIZED};

/// `#4294967295` is `u32::MAX` itself and must survive untouched.
const WITHOUT_OVERSIZED: &str = "#1=IFCWALL('a');\n#4294967295=IFCWALL('b');\n#2=IFCDOOR('c');\n";
/// `#1=IFCWALL('a');` spans bytes 0..16 (hand-counted). A wrapped
/// `#4294967297` would overwrite it with its own span, 17..42.
const SPAN_1: (usize, usize) = (0, 16);
/// `#2=IFCDOOR('c');` spans bytes 43..59.
const SPAN_2: (usize, usize) = (43, 59);

#[test]
fn native_index_builders_report_a_refused_oversized_id() {
    install();

    // ── build_entity_index (the decoder's index, every native load) ──
    // The record really is gone, and it did not alias onto #1's span, which
    // is the corruption the bound half of #3395 fixed.
    let index = build_entity_index(WITH_OVERSIZED);
    assert_eq!(index.len(), 2, "the oversized record must not be indexed");
    assert_eq!((index.get(&1), index.get(&2)), (Some(&SPAN_1), Some(&SPAN_2)));
    expect_one(OVERSIZED, "build_entity_index");

    // ── ColumnarEntityIndex::from_scan (the wasm lazy fallback's index) ──
    let columnar = ColumnarEntityIndex::from_scan(WITH_OVERSIZED).unwrap();
    assert_eq!(columnar.len(), 2);
    assert_eq!((columnar.lookup(1), columnar.lookup(2)), (Some(SPAN_1), Some(SPAN_2)));
    expect_one(OVERSIZED, "ColumnarEntityIndex::from_scan");

    // ── SourceBundle::new (the immutable source load) ──
    let bundle = SourceBundle::new(WITH_OVERSIZED.as_bytes().to_vec());
    let mut decoder = bundle.decoder();
    assert_eq!(decoder.decode_by_id(1).unwrap().get_string(0), Some("a"));
    assert_eq!(decoder.decode_by_id(2).unwrap().get_string(0), Some("c"));
    expect_one(OVERSIZED, "SourceBundle::new");

    // ── The other direction, through the same sink ──
    // u32::MAX is inclusive, so this file refuses nothing and must produce
    // NO report. Without this, a sink that fired on every scan would pass.
    let index = build_entity_index(WITHOUT_OVERSIZED);
    assert_eq!(index.len(), 3, "u32::MAX must load, not be refused");
    assert!(index.contains_key(&u32::MAX));
    assert_eq!(ColumnarEntityIndex::from_scan(WITHOUT_OVERSIZED).unwrap().len(), 3);
    drop(SourceBundle::new(WITHOUT_OVERSIZED.as_bytes().to_vec()));
    expect_none("a file with nothing to refuse");
}
