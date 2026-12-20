// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `perf_probe` best-of-N selection and entity count (#14048).

// `perf_probe` and its `result_cache` module need the native result cache.
// Two separate gates, because the revert oracle cannot parse `not` nested
// inside `all`.
#![cfg(feature = "native-result-cache")]
#![cfg(not(target_arch = "wasm32"))]

#[path = "../examples/perf_probe/fingerprint.rs"]
mod fingerprint;
#[path = "../examples/perf_probe/measurement.rs"]
#[allow(dead_code)]
mod measurement;
#[path = "../examples/perf_probe/phase_timings.rs"]
#[allow(dead_code)]
mod phase_timings;
#[path = "../examples/perf_probe/probe.rs"]
#[allow(dead_code)]
mod probe;
#[path = "../examples/perf_probe/result_cache.rs"]
// Its unit tests sit mid-file; that lint only fires when it is compiled as a test.
#[allow(dead_code, clippy::items_after_test_module)]
mod result_cache;

use ifc_lite_processing::ProcessingStats;
use measurement::{keep_best, run, Kept, TimingMode};

fn kept(total_ms: f64, fingerprint: &str) -> Kept {
    Kept {
        total_ms,
        stats: ProcessingStats { total_time_ms: total_ms as u64, ..ProcessingStats::default() },
        phase_timings: None,
        census: None,
        result_fingerprint: Some(fingerprint.to_string()),
        entities: total_ms as usize,
    }
}

/// The result fingerprint was taken from the LAST iteration while the stats
/// came from the fastest one; it hashes timings, so the two disagreed.
#[test]
fn the_fingerprint_comes_from_the_kept_run() {
    let mut best = None;
    for (total_ms, fingerprint) in [(5.0, "slow"), (3.0, "fast"), (4.0, "last")] {
        keep_best(&mut best, kept(total_ms, fingerprint));
    }
    let best = best.expect("three runs were offered");
    assert_eq!(best.stats.total_time_ms, 3);
    assert_eq!(best.result_fingerprint.as_deref(), Some("fast"));
    assert_eq!(best.entities, 3);
}

/// A duplicated id (#7682): the isolated scan keeps one record per id, the
/// pipeline counts both. Warm mode reported the first, `--cold` the second.
#[test]
fn warm_and_cold_report_the_same_entity_count() {
    let model = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
        FILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
        #1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCCARTESIANPOINT((1.,0.,0.));\n\
        #2=IFCCARTESIANPOINT((2.,0.,0.));\nENDSEC;\nEND-ISO-10303-21;\n";
    let path = std::env::temp_dir().join(format!("perf-probe-duplicate-id-{}.ifc", std::process::id()));
    std::fs::write(&path, model).expect("write the fixture");
    let path_str = path.to_str().expect("utf-8 temp path");
    let measure = |cold| run(path_str, 1, false, false, false, TimingMode { cold, precise_phases: false }, None);
    let (warm, cold) = (measure(false), measure(true));
    std::fs::remove_file(&path).expect("remove the fixture");
    let (Ok(warm), Ok(cold)) = (warm, cold) else { panic!("the fixture is readable") };
    assert_eq!(warm.entities, cold.entities);
    assert_eq!(warm.entities, 3);
}
