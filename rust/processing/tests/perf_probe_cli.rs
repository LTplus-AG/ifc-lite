// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `perf_probe` argument parsing and final verdict (#14048).

// `perf_probe` and its `result_cache` module need the native result cache.
// Two separate gates, because the revert oracle cannot parse `not` nested
// inside `all`.
#![cfg(feature = "native-result-cache")]
#![cfg(not(target_arch = "wasm32"))]

#[path = "../examples/perf_probe/cli.rs"]
#[allow(dead_code)]
mod cli;
#[path = "../examples/perf_probe/result_cache.rs"]
// Its unit tests sit mid-file; that lint only fires when it is compiled as a test.
#[allow(dead_code, clippy::items_after_test_module)]
mod result_cache;
#[path = "../examples/perf_probe/summary.rs"]
mod summary;

use ifc_lite_processing::ProcessingStats;
use summary::{finish, index_scan_share, pct, verdict, Finish};

fn parse(args: &[&str]) -> Result<cli::Options, String> {
    cli::parse(args.iter().map(|arg| arg.to_string()), &["suite.ifc"])
}

/// Only `--` flags were recognised, so `-h` was measured as a missing fixture.
#[test]
fn single_dash_arguments_are_flags_not_fixtures() {
    assert!(parse(&["-h"]).is_err());
    assert!(parse(&["model.ifc", "-j"]).is_err());
    assert!(parse(&["--jsn", "model.ifc"]).is_err());
}

#[test]
fn suite_fixtures_are_marked_optional() {
    let o = parse(&["model.ifc", "--suite", "--iters", "2", "--json"]).expect("parses");
    let fixtures: Vec<_> = o.fixtures.iter().map(|f| (f.path.as_str(), f.explicit)).collect();
    assert_eq!(fixtures, [("model.ifc", true), ("suite.ifc", false)]);
    assert_eq!(o.iters, 2);
    assert!(o.json);
    assert!(parse(&["model.ifc", "--iters", "0"]).is_err());
    assert!(parse(&[]).is_err());
}

/// With every fixture missing, `--json --suite` printed `[\n]` on stdout and
/// then exited 1. The run must fail with nothing on stdout, and the report
/// must not even be rendered.
#[test]
fn nothing_measured_fails_the_run_with_empty_stdout() {
    let failed = finish(0, &[], Some(|| -> String { panic!("rendered a failed run's report") }));
    assert_eq!(failed.stdout, None, "a failed run prints no JSON");
    assert!(failed.error.is_some(), "and exits 1");
    let failed = finish(0, &[], Some(|| "[\n]".to_string()));
    assert_eq!((failed.stdout.as_deref(), failed.error.is_some()), (None, true));
    assert_eq!(
        finish(2, &[], Some(|| "[report]".to_string())),
        Finish { stdout: Some("[report]".into()), error: None }
    );
    assert_eq!(finish(2, &[], None::<fn() -> String>), Finish { stdout: None, error: None });
}

/// A missing fixture named on the command line was skipped with exit 0.
#[test]
fn a_missing_explicit_fixture_fails_the_run() {
    let error = verdict(1, &["b.ifc".into()]).unwrap_err();
    assert!(error.contains("b.ifc"), "{error}");
    let failed = finish(1, &["b.ifc".into()], Some(|| "[report]".to_string()));
    assert_eq!((failed.stdout, failed.error.is_some()), (None, true));
}

/// Only `--`-prefixed values were refused, so `--result-cache -j` wrote the
/// cache under `./-j`.
#[test]
fn a_flag_value_that_looks_like_a_flag_is_refused() {
    for flag in ["--result-cache", "--result-cache-mode", "--expect-cache", "--iters"] {
        assert!(parse(&["m.ifc", "--cold", flag, "-j"]).is_err(), "{flag} -j");
        assert!(parse(&["m.ifc", "--cold", flag, "--json"]).is_err(), "{flag} --json");
        assert!(parse(&["m.ifc", "--cold", flag]).is_err(), "{flag} with no value");
    }
    let o = parse(&["m.ifc", "--cold", "--result-cache", "/tmp/rc", "--result-cache-mode", "ro"]).expect("parses");
    assert_eq!(o.cache_dir.as_deref(), Some("/tmp/rc"));
    // #14305: flags and explicit relative paths are distinct.
    let relative = parse(&["m.ifc", "--cold", "--result-cache", "./-j"]).unwrap();
    assert_eq!(relative.cache_dir.as_deref(), Some("./-j"));
    assert!(parse(&["m.ifc", "--result-cache-mode", "sometimes"]).is_err());
}

/// The scan share was computed from `index_ms as u64`, so 0.5 ms read as 0%.
#[test]
fn a_sub_millisecond_scan_share_is_not_truncated() {
    let stats = ProcessingStats { total_time_ms: 2, ..ProcessingStats::default() };
    assert_eq!(index_scan_share(0.5, &stats), 25.0);
    assert_eq!(pct(3.0, 0.0), 0.0);
}
