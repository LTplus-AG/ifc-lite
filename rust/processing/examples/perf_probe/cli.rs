// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `perf_probe` command line.

use super::result_cache;
use ifc_lite_processing::result_cache::CacheMode;

pub(super) const USAGE: &str = "usage: perf_probe [<file.ifc>...] [--suite] [--iters N] [--cold] [--single-thread] [--census] [--fingerprint] [--result-fingerprint] [--result-cache DIR [--result-cache-mode rw|ro|off] [--expect-cache hit|miss]] [--json] [--precise-phases]";

/// One fixture to measure. A suite fixture missing from disk is skipped, since
/// suite models are fetched on demand; a missing explicit one fails the run.
pub(super) struct Fixture {
    pub(super) path: String,
    pub(super) explicit: bool,
}

pub(super) struct Options {
    pub(super) iters: usize,
    pub(super) json: bool,
    pub(super) census: bool,
    pub(super) fingerprint: bool,
    pub(super) cold: bool,
    pub(super) precise_phases: bool,
    pub(super) single_thread: bool,
    pub(super) result_fingerprint: bool,
    pub(super) cache_dir: Option<String>,
    pub(super) cache_mode: Option<CacheMode>,
    pub(super) expect_cache: Option<String>,
    pub(super) fixtures: Vec<Fixture>,
}

/// Parse the arguments after the program name; `suite` is what `--suite`
/// adds. `Err` is the message to print with [`USAGE`] before exiting 2. Every
/// `-`-prefixed argument is a flag, so `-h` or a misspelt flag is refused
/// rather than measured as a missing fixture.
pub(super) fn parse(args: impl IntoIterator<Item = String>, suite: &[&str]) -> Result<Options, String> {
    let mut o = Options {
        iters: 3,
        json: false,
        census: false,
        fingerprint: false,
        cold: false,
        precise_phases: false,
        single_thread: false,
        result_fingerprint: false,
        cache_dir: None,
        cache_mode: None,
        expect_cache: None,
        fixtures: Vec::new(),
    };
    let mut with_suite = false;
    let mut args = args.into_iter();
    while let Some(a) = args.next() {
        match a.as_str() {
            "--iters" => {
                o.iters = args
                    .next()
                    .and_then(|v| v.parse().ok())
                    .filter(|n| *n >= 1)
                    .ok_or("--iters expects a positive integer")?;
            }
            "--json" => o.json = true,
            "--precise-phases" => o.precise_phases = true,
            "--census" => o.census = true,
            "--fingerprint" => o.fingerprint = true,
            "--suite" => with_suite = true,
            "--cold" => o.cold = true,
            "--single-thread" => o.single_thread = true,
            "--result-fingerprint" => o.result_fingerprint = true,
            "--result-cache" => o.cache_dir = Some(result_cache::flag_value("--result-cache", args.next())),
            "--result-cache-mode" => {
                o.cache_mode = Some(result_cache::parse_mode(Some(result_cache::flag_value("--result-cache-mode", args.next()))));
            }
            "--expect-cache" => o.expect_cache = Some(result_cache::flag_value("--expect-cache", args.next())),
            other if other.starts_with('-') => return Err(format!("unknown flag: {other}")),
            other => o.fixtures.push(Fixture { path: other.to_string(), explicit: true }),
        }
    }
    if with_suite {
        o.fixtures.extend(suite.iter().map(|path| Fixture { path: (*path).to_string(), explicit: false }));
    }
    if o.fixtures.is_empty() {
        return Err("no fixtures given; try --suite (uses catalogued models on disk)".into());
    }
    Ok(o)
}

#[cfg(test)]
mod tests {
    use super::parse;

    fn parse_args(args: &[&str]) -> Result<super::Options, String> {
        parse(args.iter().map(|arg| arg.to_string()), &["suite.ifc"])
    }

    #[test]
    fn single_dash_arguments_are_flags_not_fixtures() {
        assert!(parse_args(&["-h"]).is_err());
        assert!(parse_args(&["model.ifc", "-j"]).is_err());
        assert!(parse_args(&["--jsn", "model.ifc"]).is_err());
    }

    #[test]
    fn suite_fixtures_are_marked_optional() {
        let o = parse_args(&["model.ifc", "--suite", "--iters", "2", "--json"]).expect("parses");
        let fixtures: Vec<_> = o.fixtures.iter().map(|f| (f.path.as_str(), f.explicit)).collect();
        assert_eq!(fixtures, [("model.ifc", true), ("suite.ifc", false)]);
        assert_eq!(o.iters, 2);
        assert!(o.json);
        assert!(parse_args(&["model.ifc", "--iters", "0"]).is_err());
        assert!(parse_args(&[]).is_err());
    }
}
