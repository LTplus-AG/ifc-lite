// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Shares for the human table and the run's final verdict.

use ifc_lite_processing::ProcessingStats;

/// `part` as a percentage of `whole`, in the same unit; 0 for an empty whole.
pub(super) fn pct(part: f64, whole: f64) -> f64 {
    if whole == 0.0 {
        0.0
    } else {
        part / whole * 100.0
    }
}

/// The isolated index scan as a share of the kept run's total. Fractional, so
/// a sub-millisecond scan does not read as 0%.
pub(super) fn index_scan_share(index_ms: f64, stats: &ProcessingStats) -> f64 {
    pct(index_ms, stats.total_time_ms.max(1) as f64)
}

/// Whether the run succeeded, given how many fixtures were measured and the
/// explicit fixtures that could not be read. `Err` exits 1 before any JSON is
/// printed, so a consumer never parses an empty or partial report.
pub(super) fn verdict(measured: usize, missing: &[String]) -> Result<(), String> {
    if !missing.is_empty() {
        return Err(format!("fixture(s) not readable: {}", missing.join(", ")));
    }
    if measured == 0 {
        return Err("no fixtures measured (all missing?). Fetch with: pnpm fixtures <path>".into());
    }
    Ok(())
}
