// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #13918. Match the standalone probe's process boundary. Tracing callsite
//! interest is shared across threads, so a concurrent, unsubscribed IFC load
//! in the same test binary can interfere with span registration.

#![cfg(any(target_os = "linux", target_os = "macos"))]

#[path = "../examples/native_memory_probe/phases.rs"]
mod phases;

#[test]
fn the_probe_observes_each_processing_phase_in_order() {
    let model = include_bytes!("fixtures/issue_2019_wall_two_overlapping_openings.ifc");
    let result = phases::measure(|| ifc_lite_processing::process_geometry(model))
        .expect("scan, lookup, preprocessing and geometry spans");
    assert!(result.stats.total_triangles > 0);
    assert!(phases::measure(|| ()).is_err(), "an empty trace must fail");

    // #16045. One process, so the counters above cannot be read concurrently.
    let before = phases::counters();
    let block = std::hint::black_box(vec![1u8; 64 << 20]);
    let after = phases::counters();
    let kib = |c: &serde_json::Value, key: &str| c[key].as_i64().expect(key);
    let heap = if cfg!(target_os = "macos") { "footprintKiB" } else { "anonKiB" };
    for key in ["rssKiB", "peakKiB", heap] {
        assert!(kib(&after, key) > 0, "{key}");
    }
    assert!(kib(&after, heap) - kib(&before, heap) > 60 << 10, "{heap} counts a touched 64 MiB heap block, in KiB");
    assert!(kib(&after, "peakKiB") >= 60 << 10);
    drop(block);
}
