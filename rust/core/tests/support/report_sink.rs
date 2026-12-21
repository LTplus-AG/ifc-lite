// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The report-sink capture the scan-report test binaries share (#3395, #3791).
//!
//! `set_report_sink` takes a plain `fn(&str)` and installs it in a
//! process-wide `OnceLock`, so the buffer is a static and a binary can install
//! it exactly once. Each including file is its own test binary and runs its
//! cases in one test, in a fixed order, rather than racing for the sink.

#![allow(dead_code)]

use std::sync::Mutex;

static REPORTS: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn capture(message: &str) {
    REPORTS.lock().unwrap().push(message.to_string());
}

/// The text the #3395 refusal report must carry for one refused record.
pub const OVERSIZED: &str = "skipped 1 record";
/// The text the #3695 report must carry: the model may be short.
pub const MALFORMED: &str = "incomplete";

/// `#4294967297` is `u32::MAX + 2`, so a regression that wraps yields `1` and
/// collides with a REAL entity rather than merely erroring.
pub const WITH_OVERSIZED: &str = "#1=IFCWALL('a');\n#4294967297=IFCWALL('b');\n#2=IFCDOOR('c');\n";

pub fn install() {
    assert!(
        ifc_lite_core::set_report_sink(capture),
        "this test binary must own the sink; another test installed one first"
    );
}

/// Take what was reported since the last call.
pub fn drain() -> Vec<String> {
    std::mem::take(&mut *REPORTS.lock().unwrap())
}

/// Exactly one report since the last drain, carrying `needle`.
pub fn expect_one(needle: &str, context: &str) {
    let reports = drain();
    assert_eq!(reports.len(), 1, "{context}: expected exactly one report, got {reports:?}");
    assert!(reports[0].contains(needle), "{context}: the report must say {needle:?}: {}", reports[0]);
}

/// Nothing reported since the last drain.
pub fn expect_none(context: &str) {
    assert_eq!(drain(), Vec::<String>::new(), "{context}: expected no report");
}
