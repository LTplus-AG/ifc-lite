// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #13918. Match the standalone probe's process boundary. Tracing callsite
//! interest is shared across threads, so a concurrent, unsubscribed IFC load
//! in the same test binary can interfere with span registration.

#![cfg(target_os = "linux")]

#[path = "../examples/native_memory_probe/phases.rs"]
mod phases;

#[test]
fn the_linux_probe_observes_each_processing_phase_in_order() {
    let model = include_bytes!("fixtures/issue_2019_wall_two_overlapping_openings.ifc");
    let result = phases::measure(|| ifc_lite_processing::process_geometry(model))
        .expect("scan, lookup, preprocessing and geometry spans");
    assert!(result.stats.total_triangles > 0);
    assert!(phases::measure(|| ()).is_err(), "an empty trace must fail");
}
