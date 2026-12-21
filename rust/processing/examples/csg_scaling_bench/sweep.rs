// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `csg_scaling_bench` sweep arithmetic, free of the `csg-capture` feature.

#[path = "../bench/operand.rs"]
mod operand;

/// Timed iterations per thread count when `CSG_BENCH_ITERS` is unset.
pub(super) const DEFAULT_ITERS: usize = 4;

/// `CSG_BENCH_ITERS`: a positive count. Zero would time nothing and report
/// `u128::MAX` as the best wall time.
pub(super) fn iterations(raw: Option<&str>) -> Result<usize, String> {
    let Some(raw) = raw else { return Ok(DEFAULT_ITERS) };
    raw.trim()
        .parse()
        .ok()
        .filter(|&n: &usize| n >= 1)
        .ok_or_else(|| format!("CSG_BENCH_ITERS must be a positive integer, got {raw:?}"))
}

/// The command line: at most one model path, and no flags (the bench takes
/// none; its knobs are environment variables).
pub(super) fn fixture_arg(args: impl IntoIterator<Item = String>) -> Result<Option<String>, String> {
    let mut args = args.into_iter();
    let first = args.next().map(operand::parse).transpose()?;
    if let Some(extra) = args.next() {
        return Err(format!("pass one model path, got another: {extra:?}"));
    }
    Ok(first)
}

/// Serial wall time over this one, or `None` when either is unknown or this
/// one is too short to divide by.
pub(super) fn speedup(serial_us: Option<u128>, us: u128) -> Option<f64> {
    let serial_us = serial_us?;
    (us > 0).then(|| serial_us as f64 / us as f64)
}
