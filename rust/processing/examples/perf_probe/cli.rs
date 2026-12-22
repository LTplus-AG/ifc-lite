// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `perf_probe` command line.

#[path = "../bench/operand.rs"]
mod operand;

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

/// A flag's value. A missing one, or one that looks like a flag, is refused:
/// `--result-cache --json` would otherwise run uncached and
/// `--result-cache -j` would write the cache under `./-j`.
fn value(flag: &str, value: Option<String>) -> Result<String, String> {
    value.ok_or_else(|| format!("{flag} expects a value")).and_then(operand::parse)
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
                o.iters = value("--iters", args.next())?
                    .parse()
                    .ok()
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
            "--result-cache" => o.cache_dir = Some(value("--result-cache", args.next())?),
            "--result-cache-mode" => {
                o.cache_mode = Some(result_cache::parse_mode(&value("--result-cache-mode", args.next())?)?);
            }
            "--expect-cache" => o.expect_cache = Some(value("--expect-cache", args.next())?),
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
