// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Scan one file once and print what was found, for instruction counts:
//! `perf stat -e instructions:u target/release/examples/scan_probe FILE`.
//! Two builds that print the same line found the same records.

use ifc_lite_core::EntityScanner;
use std::hash::Hasher;

fn main() {
    let path = std::env::args().nth(1).expect("usage: scan_probe FILE");
    let content = std::fs::read(&path).expect("read the file");
    let mut scanner = EntityScanner::new(&content);
    let mut digest = rustc_hash::FxHasher::default();
    let (mut records, mut keyword_bytes) = (0u64, 0u64);
    while let Some((id, keyword, start, end)) = scanner.next_entity() {
        records += 1;
        keyword_bytes += keyword.len() as u64;
        digest.write_u64(u64::from(id) << 32 ^ start as u64);
        digest.write_u64((end - start) as u64);
    }
    println!(
        "bytes={} records={records} keyword_bytes={keyword_bytes} digest={:016x} oversized={} malformed={}",
        content.len(),
        digest.finish(),
        scanner.skipped_oversized_ids(),
        scanner.malformed_record_starts().len()
    );
}
