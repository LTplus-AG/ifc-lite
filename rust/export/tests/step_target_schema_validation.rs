// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Explicit target schema validation across all Rust STEP and merged export entry points.

use std::io::ErrorKind;

use ifc_lite_export::{
    export_merged, export_merged_models, export_merged_models_to_writer,
    export_merged_models_with_logs, export_merged_with_stats, export_step, export_step_json,
    export_step_to_writer, export_step_to_writer_with_diagnostics, export_step_with_diagnostics,
    export_step_with_log, export_step_with_log_to_writer, export_step_with_stats,
    try_export_merged, MergedModel, MergedOptions, MutationLog, StepOptions,
};

fn model(schema_token: &str, body_line: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
         FILE_NAME('m.ifc','2026-01-01T00:00:00',('A'),('O'),'App','System','');\n\
         FILE_SCHEMA(('{schema_token}'));\nENDSEC;\nDATA;\n\
         #1=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);\n{body_line}\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn headerless_model(body_line: &str) -> String {
    format!(
        "ISO-10303-21;\nDATA;\n#1=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);\n{body_line}\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn header_without_schema(body_line: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
         FILE_NAME('m.ifc','2026-01-01T00:00:00',('A'),('O'),'App','System','');\n\
         ENDSEC;\nDATA;\n#1=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);\n{body_line}\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

const WALL_IFC2X3: &str = "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Wall',$,$,$,$,$);";
const WALL_IFC4: &str = "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Wall',$,$,$,$,$,.STANDARD.);";
const WALL_IFC4_B: &str = "#2=IFCWALL('2wkd_mjInDCfOthy7w_A6V',#1,'WallB',$,$,$,$,$,.STANDARD.);";
const EDITED_WALL_IFC2X3: &str = "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Edited',$,$,$,$,$);";
const EDITED_WALL_IFC4: &str = "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Edited',$,$,$,$,$,.STANDARD.);";
const UNSUPPORTED_TARGETS: &[&str] = &[
    "BOGUS_SCHEMA", "", "   ", "IFC4FOO", "IFC4_BOGUS", "IFC4X99",
    "IFC2X2", "IFC3", "IFC6", "IFCX", "IFC4X4_DEV_20250101", "IFC4');\n#99=IFCWALL();",
];

fn schema_line(step: &str) -> &str {
    step.lines().find(|l| l.starts_with("FILE_SCHEMA(")).expect("a FILE_SCHEMA line")
}
fn step_opts(schema: Option<&str>) -> StepOptions {
    StepOptions { schema: schema.map(str::to_string), ..StepOptions::default() }
}
fn merged_opts(schema: Option<&str>) -> MergedOptions {
    MergedOptions { schema: schema.map(str::to_string), ..MergedOptions::default() }
}
fn assert_invalid_io<T>(res: std::io::Result<T>, ctx: impl std::fmt::Display) {
    let err = match res {
        Ok(_) => panic!("{ctx}: expected Err, got Ok"),
        Err(e) => e,
    };
    assert_eq!(err.kind(), ErrorKind::InvalidInput, "{ctx}: {err}");
    assert!(err.to_string().contains("unsupported target schema"), "{ctx}: {err}");
}
fn expect_ok<T, E: std::fmt::Display>(res: Result<T, E>, ctx: impl std::fmt::Display) -> T {
    match res {
        Ok(val) => val,
        Err(err) => panic!("{ctx}: expected Ok, got Err({err})"),
    }
}

#[test]
fn step_exporters_reject_unsupported_explicit_targets_before_output() {
    let sources = [
        ("IFC2X3", model("IFC2X3", WALL_IFC2X3)),
        ("IFC4", model("IFC4", WALL_IFC4)),
        ("IFC4X3_ADD2", model("IFC4X3_ADD2", WALL_IFC4)),
        ("IFC4X4_DEV_20250101", model("IFC4X4_DEV_20250101", WALL_IFC4)),
        ("IFC5", model("IFC5", WALL_IFC4)),
        ("headerless", format!("ISO-10303-21;\nDATA;\n{WALL_IFC4}\nENDSEC;\nEND-ISO-10303-21;\n")),
    ];
    let log = MutationLog::from_json(r#"{"mutations":[]}"#).expect("empty log parses");

    for (src_label, src) in &sources {
        let bytes = src.as_bytes();
        for &bad in UNSUPPORTED_TARGETS {
            let opts = step_opts(Some(bad));
            assert_invalid_io(export_step(bytes, &opts), format_args!("export_step({src_label}->{bad:?})"));
            assert_invalid_io(export_step_with_stats(bytes, &opts), format_args!("stats({src_label}->{bad:?})"));
            assert_invalid_io(export_step_with_diagnostics(bytes, &opts), format_args!("diag({src_label}->{bad:?})"));
            assert_invalid_io(export_step_with_log(bytes, &opts, &log), format_args!("log({src_label}->{bad:?})"));

            let mut sink = Vec::new();
            assert_invalid_io(export_step_to_writer(bytes, &opts, &mut sink), format_args!("writer({src_label}->{bad:?})"));
            assert!(sink.is_empty(), "export_step_to_writer must write 0 bytes on refusal");
            assert_invalid_io(export_step_to_writer_with_diagnostics(bytes, &opts, &mut sink), format_args!("diag_writer({src_label}->{bad:?})"));
            assert!(sink.is_empty(), "streaming diagnostics writer must write 0 bytes on refusal");
            assert_invalid_io(export_step_with_log_to_writer(bytes, &opts, &log, &mut sink), format_args!("log_writer({src_label}->{bad:?})"));
            assert!(sink.is_empty(), "export_step_with_log_to_writer must write 0 bytes on refusal");

            for payload in ["", r#"{"mutations":[]}"#, r#"{"attributeUpdates":[]}"#] {
                let err = export_step_json(bytes, Some(bad.to_string()), None, payload)
                    .expect_err("export_step_json must fail");
                assert!(err.contains("unsupported target schema"), "{src_label}->{bad:?} ({payload}): {err}");
            }
        }
    }
}

#[test]
fn merged_exporters_reject_unsupported_explicit_targets_before_output() {
    let ifc2x3 = model("IFC2X3", WALL_IFC2X3);
    let ifc4 = model("IFC4", WALL_IFC4);
    let headerless = headerless_model(WALL_IFC4);
    let log = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_ATTRIBUTE","entityId":2,"attributeName":"Name","newValue":"Edited"}]}"#,
    ).expect("log parses");

    for (label, slices) in [
        ("IFC2X3", vec![ifc2x3.as_bytes()]),
        ("IFC4", vec![ifc4.as_bytes()]),
        ("headerless", vec![headerless.as_bytes()]),
        ("mixed", vec![ifc2x3.as_bytes(), ifc4.as_bytes()]),
        ("empty", vec![]),
    ] {
        let models: Vec<MergedModel> = slices.iter().map(|s| MergedModel::new(s)).collect();
        let logs: Vec<Option<&MutationLog>> = slices.iter().map(|_| Some(&log)).collect();
        for &bad in UNSUPPORTED_TARGETS {
            let opts = merged_opts(Some(bad));
            for (out, stats) in [export_merged_models(&models, &opts), export_merged_with_stats(&slices, &opts)] {
                assert!(out.is_empty(), "{label}->{bad:?} must emit no output: {out}");
                assert_eq!(stats.written, 0);
                assert!(stats.warnings.iter().any(|w| w.contains("unsupported target schema")), "{:?}", stats.warnings);
            }
            assert!(export_merged(&slices, &opts).is_empty(), "export_merged({label}->{bad:?}) must return empty");
            assert_invalid_io(try_export_merged(&slices, &opts), format_args!("try_merged({label}->{bad:?})"));
            let mut sink = Vec::new();
            assert_invalid_io(export_merged_models_to_writer(&models, &opts, &mut sink), format_args!("merged_writer({label}->{bad:?})"));
            assert!(sink.is_empty(), "export_merged_models_to_writer must write 0 bytes on refusal");
            assert_invalid_io(export_merged_models_with_logs(&models, &logs, &opts), format_args!("merged_logs({label}->{bad:?})"));
        }
    }
}

#[test]
fn implicit_reexport_preserves_exact_source_file_schema() {
    let log = MutationLog::from_json(r#"{"mutations":[]}"#).expect("empty log parses");
    for (token, wall) in [
        ("IFC2X3", WALL_IFC2X3), ("IFC2X3_TC1", WALL_IFC2X3), ("IFC4", WALL_IFC4),
        ("IFC4_ADD2_TC1", WALL_IFC4), ("IFC4X1", WALL_IFC4), ("IFC4X3", WALL_IFC4),
        ("IFC4X3_ADD2", WALL_IFC4), ("IFC4X3_RC4", WALL_IFC4), ("IFC4X4_DEV_20250101", WALL_IFC4),
        ("IFC5", WALL_IFC4), ("CUSTOM_VENDOR_SCHEMA", WALL_IFC4),
    ] {
        let src = model(token, wall);
        let expected = format!("FILE_SCHEMA(('{token}'));");
        let outputs = [
            export_step(src.as_bytes(), &step_opts(None)).expect("implicit step"),
            export_step_with_log(src.as_bytes(), &step_opts(None), &log).expect("implicit log").0,
            export_step_json(src.as_bytes(), None, None, "").expect("implicit json"),
            export_merged_models(&[MergedModel::new(src.as_bytes())], &merged_opts(None)).0,
        ];
        for out in outputs {
            assert_eq!(schema_line(&out), expected, "implicit {token}");
            assert!(out.contains(wall), "implicit {token} must preserve untouched DATA");
        }
    }
}

#[test]
fn valid_explicit_targets_aliases_ifc5_and_draft_contracts_hold() {
    let ifc2x3 = model("IFC2X3", WALL_IFC2X3);
    let ifc4 = model("IFC4", WALL_IFC4);
    let ifc4x3_bare = model("IFC4X3", WALL_IFC4);
    let ifc4x3_add2 = model("IFC4X3_ADD2", WALL_IFC4);
    let ifc4x4_draft = model("IFC4X4_DEV_20250101", WALL_IFC4);
    let ifc5 = model("IFC5", WALL_IFC4);
    let log = MutationLog::from_json(r#"{"mutations":[]}"#).expect("empty log parses");

    for (target, want_header, want_9_slots) in [
        ("IFC4", "FILE_SCHEMA(('IFC4'));", true),
        (" ifc4 ", "FILE_SCHEMA(('IFC4'));", true),
        ("IFC4_ADD2_TC1", "FILE_SCHEMA(('IFC4_ADD2_TC1'));", true),
        ("IFC4X1", "FILE_SCHEMA(('IFC4X1'));", true),
        ("IFC4X3", "FILE_SCHEMA(('IFC4X3_ADD2'));", true),
        (" ifc4x3 ", "FILE_SCHEMA(('IFC4X3_ADD2'));", true),
        ("IFC4X3_ADD2", "FILE_SCHEMA(('IFC4X3_ADD2'));", true),
        ("ifc4x3_add2", "FILE_SCHEMA(('IFC4X3_ADD2'));", true),
        ("IFC5", "FILE_SCHEMA(('IFC5'));", false),
        ("ifc5", "FILE_SCHEMA(('IFC5'));", false),
    ] {
        let out = expect_ok(export_step(ifc2x3.as_bytes(), &step_opts(Some(target))), format_args!("IFC2X3->{target}"));
        assert_eq!(schema_line(&out), want_header, "IFC2X3->{target}");
        let wall = out.lines().find(|l| l.starts_with("#2=IFCWALL(")).expect("wall present");
        let want_wall = if want_9_slots { "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Wall',$,$,$,$,$,$);" } else { WALL_IFC2X3 };
        assert_eq!(wall, want_wall, "wall slots for {target}: {wall}");
        assert_eq!(schema_line(&expect_ok(export_step_with_log(ifc2x3.as_bytes(), &step_opts(Some(target)), &log), target).0), want_header);
        assert_eq!(schema_line(&expect_ok(try_export_merged(&[ifc2x3.as_bytes()], &merged_opts(Some(target))), target)), want_header);
    }

    for (src, target, want) in [
        (&ifc4, "IFC2X3", "FILE_SCHEMA(('IFC2X3'));"),
        (&ifc4, "ifc2x3_tc1", "FILE_SCHEMA(('IFC2X3_TC1'));"),
        (&ifc4, "IFC4X3", "FILE_SCHEMA(('IFC4X3_ADD2'));"),
        (&ifc4, "IFC4X3_ADD2", "FILE_SCHEMA(('IFC4X3_ADD2'));"),
        (&ifc4, "IFC5", "FILE_SCHEMA(('IFC5'));"),
        (&ifc4x3_bare, "IFC4X3", "FILE_SCHEMA(('IFC4X3'));"),
        (&ifc4x3_add2, "IFC4X3", "FILE_SCHEMA(('IFC4X3_ADD2'));"),
        (&ifc4x4_draft, "IFC4X3", "FILE_SCHEMA(('IFC4X4_DEV_20250101'));"),
        (&ifc4x4_draft, "IFC4X3_ADD2", "FILE_SCHEMA(('IFC4X4_DEV_20250101'));"),
        (&ifc4x4_draft, "IFC4", "FILE_SCHEMA(('IFC4'));"),
        (&ifc5, "IFC5", "FILE_SCHEMA(('IFC5'));"),
        (&ifc5, "IFC4", "FILE_SCHEMA(('IFC4'));"),
        (&ifc5, "IFC4X3", "FILE_SCHEMA(('IFC4X3_ADD2'));"),
    ] {
        assert_eq!(schema_line(&export_step(src.as_bytes(), &step_opts(Some(target))).unwrap()), want, "-> {target}");
    }
}

#[test]
fn facility_downgrade_valid_vs_invalid_targets() {
    for (facility, predefined) in [
        ("IFCBRIDGE", ".GIRDER."), ("IFCROAD", ".USERDEFINED."),
        ("IFCRAILWAY", ".NOTDEFINED."), ("IFCMARINEFACILITY", ".QUAY."),
    ] {
        let line = format!("#2={facility}('3wkd_mjInDCfOthy7w_A6V',#1,'Span',$,'Obj',$,$,'Long',.ELEMENT.,{predefined});");
        let src = model("IFC4X3_ADD2", &line);
        for bad in ["BOGUS_SCHEMA", "", "   "] {
            assert_invalid_io(export_step(src.as_bytes(), &step_opts(Some(bad))), format_args!("{facility}->{bad:?}"));
            assert_invalid_io(try_export_merged(&[src.as_bytes()], &merged_opts(Some(bad))), format_args!("merge {facility}->{bad:?}"));
        }
        for target in ["IFC4", "IFC2X3"] {
            let out = expect_ok(export_step(src.as_bytes(), &step_opts(Some(target))), format_args!("{facility}->{target}"));
            assert_eq!(schema_line(&out), format!("FILE_SCHEMA(('{target}'));"));
            assert!(out.contains("#2=IFCBUILDING('3wkd_mjInDCfOthy7w_A6V',#1,'Span',$,'Obj',$,$,'Long',.ELEMENT.,$,$,$);"));
            let merged = expect_ok(try_export_merged(&[src.as_bytes()], &merged_opts(Some(target))), format_args!("merge {facility}->{target}"));
            assert!(merged.contains("=IFCBUILDING('3wkd_mjInDCfOthy7w_A6V',#1,'Span',$,'Obj',$,$,'Long',.ELEMENT.,$,$,$);"));
        }
    }
}

#[test]
fn headerless_sources_honor_same_family_revisions_and_implicit_default() {
    let headerless = headerless_model(WALL_IFC4);
    let no_file_schema = header_without_schema(WALL_IFC4);
    let headered_ifc4 = model("IFC4", WALL_IFC4);
    let edit_json = r#"{"mutations":[{"type":"UPDATE_ATTRIBUTE","entityId":2,"attributeName":"Name","newValue":"Edited"}]}"#;
    let empty_log = MutationLog::from_json(r#"{"mutations":[]}"#).expect("empty log parses");
    let edit_log = MutationLog::from_json(edit_json).expect("edit log parses");

    for (label, src) in [("headerless", &headerless), ("no_file_schema", &no_file_schema)] {
        let bytes = src.as_bytes();

        // Implicit export without FILE_SCHEMA defaults to IFC4 and keeps DATA intact.
        let implicit_step = expect_ok(export_step(bytes, &step_opts(None)), format_args!("{label} implicit step"));
        assert_eq!(schema_line(&implicit_step), "FILE_SCHEMA(('IFC4'));", "{label} implicit step");
        assert!(implicit_step.contains(WALL_IFC4), "{label} implicit step body");
        if label == "no_file_schema" {
            assert!(
                implicit_step.contains("FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');"),
                "{label} must preserve source FILE_DESCRIPTION",
            );
        }
        let (implicit_log, _) = expect_ok(
            export_step_with_log(bytes, &step_opts(None), &empty_log),
            format_args!("{label} implicit log"),
        );
        assert_eq!(schema_line(&implicit_log), "FILE_SCHEMA(('IFC4'));", "{label} implicit log");
        assert!(implicit_log.contains(WALL_IFC4), "{label} implicit log body");
        let implicit_json = expect_ok(
            export_step_json(bytes, None, None, ""),
            format_args!("{label} implicit json"),
        );
        assert_eq!(schema_line(&implicit_json), "FILE_SCHEMA(('IFC4'));", "{label} implicit json");
        let (implicit_merged, implicit_stats) = expect_ok(
            export_merged_models_with_logs(&[MergedModel::new(bytes)], &[Some(&edit_log)], &merged_opts(None)),
            format_args!("{label} implicit merged_logs"),
        );
        assert_eq!(schema_line(&implicit_merged), "FILE_SCHEMA(('IFC4'));", "{label} implicit merged_logs");
        assert!(implicit_merged.contains(EDITED_WALL_IFC4), "{label} implicit merged_logs edit");
        assert_eq!(implicit_stats.models, 1);
        assert_eq!(implicit_stats.written, 2);
        assert!(implicit_stats.warnings.is_empty(), "{label} implicit warnings: {:?}", implicit_stats.warnings);

        // Same-family explicit revisions on sources lacking FILE_SCHEMA emit the
        // normalized revision token without running cross-family conversion.
        for (target, want_header) in [
            ("IFC4_ADD2_TC1", "FILE_SCHEMA(('IFC4_ADD2_TC1'));"),
            (" ifc4_add2_tc1 ", "FILE_SCHEMA(('IFC4_ADD2_TC1'));"),
            ("IFC4X1", "FILE_SCHEMA(('IFC4X1'));"),
            ("IFC4X2", "FILE_SCHEMA(('IFC4X2'));"),
        ] {
            let opts = step_opts(Some(target));
            let (out, stats, warnings) = expect_ok(
                export_step_with_diagnostics(bytes, &opts),
                format_args!("{label}->{target} diag"),
            );
            assert_eq!(schema_line(&out), want_header, "{label}->{target} diag");
            assert!(out.contains(WALL_IFC4), "{label}->{target} must not convert same-family wall");
            assert_eq!(stats.written, 2);
            assert_eq!(stats.attribute_values_dropped, 0);
            assert!(warnings.is_empty(), "{label}->{target} warnings: {warnings:?}");
            if label == "no_file_schema" {
                assert!(
                    out.contains("FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');"),
                    "{label}->{target} must preserve source FILE_DESCRIPTION",
                );
            }

            let mut sink = Vec::new();
            let writer_stats = expect_ok(
                export_step_to_writer(bytes, &opts, &mut sink),
                format_args!("{label}->{target} writer"),
            );
            let writer_out = String::from_utf8(sink).expect("writer UTF-8");
            assert_eq!(schema_line(&writer_out), want_header, "{label}->{target} writer");
            assert!(writer_out.contains(WALL_IFC4), "{label}->{target} writer body");
            assert_eq!(writer_stats.written, 2);

            let mut diag_sink = Vec::new();
            let (diag_writer_stats, diag_writer_warnings) = expect_ok(
                export_step_to_writer_with_diagnostics(bytes, &opts, &mut diag_sink),
                format_args!("{label}->{target} diag_writer"),
            );
            let diag_writer_out = String::from_utf8(diag_sink).expect("diag_writer UTF-8");
            assert_eq!(schema_line(&diag_writer_out), want_header, "{label}->{target} diag_writer");
            assert_eq!(diag_writer_stats.written, 2);
            assert!(diag_writer_warnings.is_empty(), "{label}->{target} diag_writer warnings: {diag_writer_warnings:?}");

            let (log_out, log_stats) = expect_ok(
                export_step_with_log(bytes, &opts, &edit_log),
                format_args!("{label}->{target} log"),
            );
            assert_eq!(schema_line(&log_out), want_header, "{label}->{target} log");
            assert!(log_out.contains(EDITED_WALL_IFC4), "{label}->{target} log edit");
            assert_eq!(log_stats.modified_entities, 1);
            assert_eq!(log_stats.written, 2);
            assert!(log_stats.warnings.is_empty(), "{label}->{target} log warnings: {:?}", log_stats.warnings);

            let mut log_sink = Vec::new();
            let log_writer_stats = expect_ok(
                export_step_with_log_to_writer(bytes, &opts, &edit_log, &mut log_sink),
                format_args!("{label}->{target} log_writer"),
            );
            let log_writer_out = String::from_utf8(log_sink).expect("log_writer UTF-8");
            assert_eq!(schema_line(&log_writer_out), want_header, "{label}->{target} log_writer");
            assert!(log_writer_out.contains(EDITED_WALL_IFC4), "{label}->{target} log_writer edit");
            assert_eq!(log_writer_stats.modified_entities, 1);

            let json_plain = expect_ok(
                export_step_json(bytes, Some(target.to_string()), None, ""),
                format_args!("{label}->{target} json plain"),
            );
            assert_eq!(schema_line(&json_plain), want_header, "{label}->{target} json plain");
            assert!(json_plain.contains(WALL_IFC4), "{label}->{target} json plain body");

            let json_log = expect_ok(
                export_step_json(bytes, Some(target.to_string()), None, edit_json),
                format_args!("{label}->{target} json log"),
            );
            assert_eq!(schema_line(&json_log), want_header, "{label}->{target} json log");
            assert!(json_log.contains(EDITED_WALL_IFC4), "{label}->{target} json log edit");

            let (merged_out, merged_stats) = expect_ok(
                export_merged_models_with_logs(&[MergedModel::new(bytes)], &[Some(&edit_log)], &merged_opts(Some(target))),
                format_args!("{label}->{target} merged_logs"),
            );
            assert_eq!(schema_line(&merged_out), want_header, "{label}->{target} merged_logs");
            assert!(merged_out.contains(EDITED_WALL_IFC4), "{label}->{target} merged_logs edit");
            assert_eq!(merged_stats.models, 1);
            assert_eq!(merged_stats.written, 2);
            assert!(merged_stats.warnings.is_empty(), "{label}->{target} merged_logs warnings: {:?}", merged_stats.warnings);
        }

        // Cross-family explicit targets on sources lacking FILE_SCHEMA convert from default IFC4.
        let (downgraded, down_stats) = expect_ok(
            export_step_with_stats(bytes, &step_opts(Some("IFC2X3_TC1"))),
            format_args!("{label}->IFC2X3_TC1"),
        );
        assert_eq!(schema_line(&downgraded), "FILE_SCHEMA(('IFC2X3_TC1'));", "{label}->IFC2X3_TC1");
        assert!(downgraded.contains(WALL_IFC2X3), "{label}->IFC2X3_TC1 trims wall to 8 slots: {downgraded}");
        assert_eq!(down_stats.attribute_values_dropped, 1, "{label}->IFC2X3_TC1 drops PredefinedType");

        let upgraded = expect_ok(export_step(bytes, &step_opts(Some("IFC4X3"))), format_args!("{label}->IFC4X3"));
        assert_eq!(schema_line(&upgraded), "FILE_SCHEMA(('IFC4X3_ADD2'));", "{label}->IFC4X3");
        assert!(upgraded.contains(WALL_IFC4), "{label}->IFC4X3 body");
    }

    // Contrast: a source that already declares FILE_SCHEMA(('IFC4')) keeps its authored
    // token on same-family STEP re-export (`declared_token`), while merged export declares
    // the explicit target token (`merged_header`).
    let same_family = step_opts(Some("IFC4_ADD2_TC1"));
    assert_eq!(
        schema_line(&expect_ok(export_step(headered_ifc4.as_bytes(), &same_family), "headered IFC4->IFC4_ADD2_TC1")),
        "FILE_SCHEMA(('IFC4'));",
    );
    assert_eq!(
        schema_line(&expect_ok(export_step_with_log(headered_ifc4.as_bytes(), &same_family, &edit_log), "headered log IFC4->IFC4_ADD2_TC1").0),
        "FILE_SCHEMA(('IFC4'));",
    );
    let (merged_same_family, merged_same_stats) = expect_ok(
        export_merged_models_with_logs(
            &[MergedModel::new(headered_ifc4.as_bytes())],
            &[Some(&edit_log)],
            &merged_opts(Some("IFC4_ADD2_TC1")),
        ),
        "headered merged_logs IFC4->IFC4_ADD2_TC1",
    );
    assert_eq!(schema_line(&merged_same_family), "FILE_SCHEMA(('IFC4_ADD2_TC1'));");
    assert!(merged_same_family.contains(EDITED_WALL_IFC4));
    assert_eq!(merged_same_stats.written, 2);
}

#[test]
fn export_merged_models_with_logs_honors_implicit_and_valid_explicit_targets() {
    let log_a = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_ATTRIBUTE","entityId":2,"attributeName":"Name","newValue":"Edited"}]}"#,
    ).expect("log_a parses");
    let log_b = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_ATTRIBUTE","entityId":2,"attributeName":"Name","newValue":"EditedB"}]}"#,
    ).expect("log_b parses");

    // 1. Implicit (`None`) preserves every source FILE_SCHEMA token verbatim, both
    //    unmutated (`None` log) and after baking a per-model mutation log.
    for (token, wall, edited_wall) in [
        ("IFC2X3", WALL_IFC2X3, EDITED_WALL_IFC2X3),
        ("IFC2X3_TC1", WALL_IFC2X3, EDITED_WALL_IFC2X3),
        ("IFC4", WALL_IFC4, EDITED_WALL_IFC4),
        ("IFC4_ADD2_TC1", WALL_IFC4, EDITED_WALL_IFC4),
        ("IFC4X1", WALL_IFC4, EDITED_WALL_IFC4),
        ("IFC4X3", WALL_IFC4, EDITED_WALL_IFC4),
        ("IFC4X3_ADD2", WALL_IFC4, EDITED_WALL_IFC4),
        ("IFC4X4_DEV_20250101", WALL_IFC4, EDITED_WALL_IFC4),
        ("IFC5", WALL_IFC4, EDITED_WALL_IFC4),
        ("CUSTOM_VENDOR_SCHEMA", WALL_IFC4, EDITED_WALL_IFC4),
    ] {
        let src = model(token, wall);
        let expected_header = format!("FILE_SCHEMA(('{token}'));");
        let single = [MergedModel::new(src.as_bytes())];

        let (plain_out, plain_stats) = expect_ok(
            export_merged_models_with_logs(&single, &[None], &merged_opts(None)),
            format_args!("implicit merged_logs none {token}"),
        );
        assert_eq!(schema_line(&plain_out), expected_header, "implicit none {token}");
        assert!(plain_out.contains(wall), "implicit none {token} body");
        assert_eq!(plain_stats.models, 1);
        assert_eq!(plain_stats.written, 2);
        assert!(plain_stats.warnings.is_empty(), "implicit none {token} warnings: {:?}", plain_stats.warnings);

        let (edited_out, edited_stats) = expect_ok(
            export_merged_models_with_logs(&single, &[Some(&log_a)], &merged_opts(None)),
            format_args!("implicit merged_logs edited {token}"),
        );
        assert_eq!(schema_line(&edited_out), expected_header, "implicit edited {token}");
        assert!(edited_out.contains(edited_wall), "implicit edited {token} body: {edited_out}");
        assert_eq!(edited_stats.models, 1);
        assert_eq!(edited_stats.written, 2);
        assert!(edited_stats.warnings.is_empty(), "implicit edited {token} warnings: {:?}", edited_stats.warnings);
    }

    // 2. Empty model list with implicit and valid explicit targets.
    for (target, want_header) in [
        (None, "FILE_SCHEMA(('IFC4'));"),
        (Some("IFC4_ADD2_TC1"), "FILE_SCHEMA(('IFC4_ADD2_TC1'));"),
        (Some("IFC4X3"), "FILE_SCHEMA(('IFC4X3_ADD2'));"),
    ] {
        let (out, stats) = expect_ok(
            export_merged_models_with_logs(&[], &[], &merged_opts(target)),
            format_args!("empty merged_logs->{target:?}"),
        );
        assert_eq!(schema_line(&out), want_header, "empty->{target:?}");
        assert_eq!(stats.models, 0);
        assert_eq!(stats.written, 0);
        assert!(stats.warnings.is_empty(), "empty->{target:?} warnings: {:?}", stats.warnings);
    }

    // 3. Multi-model mixed-schema merge with per-model logs under implicit `None`
    //    and every valid explicit target/revision, plus writer and stats entry points.
    let ifc2x3 = model("IFC2X3", WALL_IFC2X3);
    let ifc4_b = model("IFC4", WALL_IFC4_B);
    let slices = [ifc2x3.as_bytes(), ifc4_b.as_bytes()];
    let models = [MergedModel::new(ifc2x3.as_bytes()), MergedModel::new(ifc4_b.as_bytes())];
    let logs = [Some(&log_a), Some(&log_b)];

    let wall_a_9 = "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Edited',$,$,$,$,$,$);";
    let wall_b_8 = "#4=IFCWALL('2wkd_mjInDCfOthy7w_A6V',#3,'EditedB',$,$,$,$,$);";
    let wall_b_9 = "#4=IFCWALL('2wkd_mjInDCfOthy7w_A6V',#3,'EditedB',$,$,$,$,$,.STANDARD.);";

    let (mixed_implicit, mixed_implicit_stats) = expect_ok(
        export_merged_models_with_logs(&models, &logs, &merged_opts(None)),
        "mixed implicit merged_logs",
    );
    assert_eq!(schema_line(&mixed_implicit), "FILE_SCHEMA(('IFC2X3'));");
    assert!(mixed_implicit.contains(EDITED_WALL_IFC2X3));
    assert!(mixed_implicit.contains(wall_b_8));
    assert_eq!(mixed_implicit_stats.models, 2);
    assert_eq!(mixed_implicit_stats.written, 4);

    for (target, want_header, want_wall_a, want_wall_b) in [
        ("IFC2X3", "FILE_SCHEMA(('IFC2X3'));", EDITED_WALL_IFC2X3, wall_b_8),
        (" ifc2x3_tc1 ", "FILE_SCHEMA(('IFC2X3_TC1'));", EDITED_WALL_IFC2X3, wall_b_8),
        ("IFC4", "FILE_SCHEMA(('IFC4'));", wall_a_9, wall_b_9),
        (" ifc4_add2_tc1 ", "FILE_SCHEMA(('IFC4_ADD2_TC1'));", wall_a_9, wall_b_9),
        ("IFC4X1", "FILE_SCHEMA(('IFC4X1'));", wall_a_9, wall_b_9),
        ("IFC4X2", "FILE_SCHEMA(('IFC4X2'));", wall_a_9, wall_b_9),
        ("IFC4X3", "FILE_SCHEMA(('IFC4X3_ADD2'));", wall_a_9, wall_b_9),
        ("ifc4x3_add2", "FILE_SCHEMA(('IFC4X3_ADD2'));", wall_a_9, wall_b_9),
        ("IFC5", "FILE_SCHEMA(('IFC5'));", EDITED_WALL_IFC2X3, wall_b_9),
    ] {
        let opts = merged_opts(Some(target));
        let (out, stats) = expect_ok(
            export_merged_models_with_logs(&models, &logs, &opts),
            format_args!("mixed merged_logs->{target}"),
        );
        assert_eq!(schema_line(&out), want_header, "merged_logs->{target}");
        assert!(out.contains(want_wall_a), "merged_logs->{target} wall_a: {out}");
        assert!(out.contains(want_wall_b), "merged_logs->{target} wall_b: {out}");
        assert_eq!(stats.models, 2);
        assert_eq!(stats.written, 4);
        assert!(
            !stats.warnings.iter().any(|w| w.contains("unsupported target schema")),
            "merged_logs->{target} unexpected schema warning: {:?}",
            stats.warnings,
        );

        let mut sink = Vec::new();
        let writer_stats = expect_ok(
            export_merged_models_to_writer(&models, &opts, &mut sink),
            format_args!("mixed merged_writer->{target}"),
        );
        let writer_out = String::from_utf8(sink).expect("merged_writer UTF-8");
        assert_eq!(schema_line(&writer_out), want_header, "merged_writer->{target}");
        assert!(
            writer_out.contains(&want_wall_a.replace("'Edited'", "'Wall'")),
            "merged_writer->{target} wall_a: {writer_out}",
        );
        assert!(
            writer_out.contains(&want_wall_b.replace("'EditedB'", "'WallB'")),
            "merged_writer->{target} wall_b: {writer_out}",
        );
        assert_eq!(writer_stats.models, 2);
        assert_eq!(writer_stats.written, 4);

        let (stats_out, merged_stats) = export_merged_with_stats(&slices, &opts);
        assert_eq!(schema_line(&stats_out), want_header, "merged_with_stats->{target}");
        assert_eq!(merged_stats.models, 2);
        assert_eq!(merged_stats.written, 4);

        let plain_out = export_merged(&slices, &opts);
        assert_eq!(schema_line(&plain_out), want_header, "export_merged->{target}");
    }
}
