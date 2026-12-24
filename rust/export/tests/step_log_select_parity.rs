// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Rust half of the shared schema-aware SELECT qualification parity suite
//! (#14981). Both this test and `packages/export/src/select-qualification-parity.test.ts`
//! read `fixtures/select_qualification_parity.json` and assert the same exported
//! STEP records.

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParityCase {
    name: String,
    #[serde(default)]
    schema: Option<String>,
    source: Vec<String>,
    log: serde_json::Value,
    expected_lines: Vec<String>,
    forbidden_substrings: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    time_stamp: String,
    cases: Vec<ParityCase>,
}

#[test]
fn rust_step_writer_matches_select_qualification_parity_examples() {
    let fx: Fixture =
        serde_json::from_str(include_str!("fixtures/select_qualification_parity.json")).expect("fixture parses");
    assert!(!fx.cases.is_empty(), "shared parity fixture must carry cases");

    for case in &fx.cases {
        let content = format!("{}\n", case.source.join("\n"));
        let log = MutationLog::from_json(&case.log.to_string()).expect("mutation log parses");
        let opts = StepOptions {
            time_stamp: Some(fx.time_stamp.clone()),
            schema: case.schema.clone(),
            ..StepOptions::default()
        };
        let (out, _) = export_step_with_log(content.as_bytes(), &opts, &log)
            .unwrap_or_else(|e| panic!("{}: export failed: {e}", case.name));
        let lines: Vec<&str> = out.lines().collect();

        for expected in &case.expected_lines {
            assert!(
                lines.iter().any(|l| *l == expected.as_str()),
                "{}: missing expected line {expected:?}\nactual output:\n{out}",
                case.name
            );
        }
        for forbidden in &case.forbidden_substrings {
            assert!(
                !out.contains(forbidden.as_str()),
                "{}: output contains forbidden substring {forbidden:?}\nactual output:\n{out}",
                case.name
            );
        }
    }
}
