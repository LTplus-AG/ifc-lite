// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! An SI prefix that is not an `IfcSIPrefix` member is reported instead of
//! read as the base unit in silence (#14565).
//!
//! The cases are the shared length and plane-angle vectors: `unknownPrefix`
//! names the prefix each reader must report. The length cases hold the
//! TypeScript reader to the same in
//! `packages/parser/src/unit-scale.parity.test.ts`.
//!
//! The sink is process-wide, so this file is one test in its own binary.

use ifc_lite_core::{hold_reports, scan_report_events, EntityDecoder, UnitScales};

#[path = "support/report_sink.rs"]
mod report_sink;
use report_sink::{expect_none, expect_one, install};

fn text(lines: &serde_json::Value) -> String {
    match lines.as_array() {
        Some(lines) => lines
            .iter()
            .map(|line| line.as_str().expect("a line"))
            .collect::<Vec<_>>()
            .join("\n"),
        None => lines.as_str().expect("a file").to_string(),
    }
}

/// Resolve `file` as an import does and as the data model does, and expect one
/// report from each when `case` names an unknown prefix, or none.
fn check(case: &serde_json::Value, file: &str) -> bool {
    let name = case["name"].as_str().expect("a name");
    let unknown = case["unknownPrefix"].as_str();
    let expect = |reader: &str| {
        let context = format!("{name}, {reader}");
        match unknown {
            Some(prefix) => expect_one(&format!("Unrecognized SI prefix \"{prefix}\""), &context),
            None => expect_none(&context),
        }
    };
    let import = UnitScales::resolve(file.as_bytes(), None, &mut EntityDecoder::new(file));
    expect("import");
    UnitScales::resolve_complete(
        &mut EntityDecoder::new(file),
        import.project_id.expect("a project"),
    );
    expect("data model");
    unknown.is_some()
}

#[test]
fn an_unknown_si_prefix_is_reported_once_per_resolution() {
    install();

    let lengths: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/unit_scale_vectors.json")).expect("valid JSON");
    let cases = lengths["cases"].as_array().expect("cases");
    let reported = cases
        .iter()
        .filter(|case| check(case, &text(&case["ifc"])))
        .count();
    assert_eq!(reported, 4, "length cases with an unknown prefix");

    let angles: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/plane_angle_scale_vectors.json"))
            .expect("valid JSON");
    let source = text(&angles["source"]);
    let cases = angles["cases"].as_array().expect("cases");
    let reported = cases
        .iter()
        .filter(|case| check(case, &source.replace("{units}", &text(&case["units"]))))
        .count();
    assert_eq!(reported, 3, "angle cases with an unknown prefix");

    // A reader that may repeat the read gets the reports to emit itself.
    let file = source.replace("{units}", "#3=IFCSIUNIT(*,.LENGTHUNIT.,.BANANA.,.METRE.);");
    let read = || UnitScales::resolve(file.as_bytes(), None, &mut EntityDecoder::new(&file));
    let before = scan_report_events();
    let (_, held) = hold_reports(read);
    assert!(held.len() == 1 && held[0].contains("\"BANANA\""), "{held:?}");
    assert_eq!(scan_report_events(), before, "a held report is not emitted");
    expect_none("held");
    read();
    expect_one("BANANA", "after a held read");
}
