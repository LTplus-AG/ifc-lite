// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #3791, streaming half: `parse_stream` walks `EntityScanner` to
//! exhaustion and then emits `Completed`, so both ways a scan can come back
//! short of what the file declares — a refused oversized instance name
//! (#3395) and a record with no terminator (#3695) — used to reach the
//! caller as a successful parse with a smaller `entity_count`.
//!
//! Both directions are asserted through the same sink, because "it reported"
//! is only evidence if the same harness stays silent on an intact file: a
//! sink that fired on every scan would pass a one-directional check.

#[path = "support/report_sink.rs"]
mod report_sink;

use futures_util::StreamExt;
use ifc_lite_core::{parse_stream, ParseEvent, StreamConfig};
use report_sink::{expect_none, expect_one, install, MALFORMED, OVERSIZED, WITH_OVERSIZED};

/// `#2`'s string literal never closes, so `find_entity_end` runs off the end
/// of the buffer and the scan stops there — #3 is never seen.
const WITH_UNTERMINATED_STRING: &str = "#1=IFCWALL('a');\n#2=IFCWALL('b);\n#3=IFCDOOR('c');\n";
/// Same three records, all intact. `#4294967295` is `u32::MAX` itself, which
/// is representable and must survive untouched.
const INTACT: &str = "#1=IFCWALL('a');\n#4294967295=IFCWALL('b');\n#3=IFCDOOR('c');\n";

/// Drive `parse_stream` to exhaustion and return the `Completed` entity count.
async fn stream_entity_count(content: &str) -> usize {
    let mut stream = parse_stream(content, StreamConfig::default());
    let mut completed = None;
    while let Some(event) = stream.next().await {
        if let ParseEvent::Completed { entity_count, .. } = event {
            completed = Some(entity_count);
        }
    }
    completed.expect("parse_stream must always end with Completed")
}

/// One test, not three: the sink is a process-wide `OnceLock`, so the cases
/// have to share a binary and run in a fixed order rather than race for it.
#[tokio::test]
async fn parse_stream_reports_both_ways_a_scan_comes_back_short() {
    install();

    // ── A refused oversized instance name (#3395) ──
    assert_eq!(
        stream_entity_count(WITH_OVERSIZED).await,
        2,
        "the oversized record is skipped, so the stream really is one short"
    );
    expect_one(OVERSIZED, "parse_stream, refused id");

    // ── A record with no terminator (#3695) ──
    assert_eq!(
        stream_entity_count(WITH_UNTERMINATED_STRING).await,
        1,
        "the scan stops at the unterminated string, so #3 never arrives"
    );
    expect_one(MALFORMED, "parse_stream, malformed stop");

    // ── The other direction, through the same sink ──
    assert_eq!(
        stream_entity_count(INTACT).await,
        3,
        "u32::MAX must load and nothing may be dropped"
    );
    expect_none("an intact file");
}
