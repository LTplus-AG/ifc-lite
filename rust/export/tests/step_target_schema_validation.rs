// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Explicit target schema validation across all Rust STEP and merged export
//! entry points.
//!
//! Unsupported explicit target labels (such as `BOGUS_SCHEMA`, `IFC4FOO`, or
//! empty/whitespace explicit values) must fail before any bytes are written
//! instead of defaulting to IFC4 (converting IFC2X3 records while writing
//! `FILE_SCHEMA(('BOGUS_SCHEMA'))`, or silently ignoring the target on IFC4).
//! Implicit re-exports (`schema: None`) preserve the source file's exact
//! `FILE_SCHEMA` token, and supported families, standard revisions (including
//! `IFC4X3_ADD2`), `IFC5`, and IFC 4.4 draft round-trip contracts stay intact.

use std::io::ErrorKind;

use ifc_lite_export::{
    export_merged, export_merged_models, export_merged_models_to_writer,
    export_merged_models_with_logs, export_merged_with_stats, export_step, export_step_json,
    export_step_to_writer, export_step_to_writer_with_diagnostics, export_step_with_diagnostics,
    export_step_with_log, export_step_with_log_to_writer, export_step_with_stats,
    try_export_merged, MergedModel, MergedOptions, MutationLog, StepOptions,
};

fn model(schema_token: &str, wall_line: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
         FILE_NAME('m.ifc','2026-01-01T00:00:00',('A'),('O'),'App','System','');\n\
         FILE_SCHEMA(('{schema_token}'));\nENDSEC;\nDATA;\n\
         #1=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);\n\
         {wall_line}\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

const WALL_IFC2X3: &str = "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Wall',$,$,$,$,$);";
const WALL_IFC4: &str = "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Wall',$,$,$,$,$,.STANDARD.);";

fn schema_line(step: &str) -> &str {
    step.lines().find(|l| l.starts_with("FILE_SCHEMA(")).expect("a FILE_SCHEMA line")
}

fn step_opts(schema: Option<&str>) -> StepOptions {
    StepOptions { schema: schema.map(str::to_string), ..StepOptions::default() }
}

fn merged_opts(schema: Option<&str>) -> MergedOptions {
    MergedOptions { schema: schema.map(str::to_string), ..MergedOptions::default() }
}

fn expect_err_with<T, E>(res: Result<T, E>, context: impl std::fmt::Display) -> E {
    match res {
        Ok(_) => panic!("{context}: expected Err, got Ok"),
        Err(err) => err,
    }
}

fn expect_ok_with<T, E: std::fmt::Display>(res: Result<T, E>, context: impl std::fmt::Display) -> T {
    match res {
        Ok(val) => val,
        Err(err) => panic!("{context}: expected Ok, got Err({err})"),
    }
}

const UNSUPPORTED_TARGETS: &[&str] = &[
    "BOGUS_SCHEMA",
    "",
    "   ",
    "IFC4FOO",
    "IFC4_BOGUS",
    "IFC4X99",
    "IFC2X2",
    "IFC3",
    "IFC6",
    "IFCX",
    "IFC4X4_DEV_20250101",
    "IFC4');\n#99=IFCWALL();",
];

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

            let err = expect_err_with(export_step(bytes, &opts), format_args!("export_step({src_label} -> {bad:?})"));
            assert_eq!(err.kind(), ErrorKind::InvalidInput, "{src_label} -> {bad:?}: {err}");
            assert!(err.to_string().contains("unsupported target schema"), "{err}");

            let err = expect_err_with(
                export_step_with_stats(bytes, &opts),
                format_args!("export_step_with_stats({src_label} -> {bad:?})"),
            );
            assert_eq!(err.kind(), ErrorKind::InvalidInput, "{err}");

            let err = expect_err_with(
                export_step_with_diagnostics(bytes, &opts),
                format_args!("export_step_with_diagnostics({src_label} -> {bad:?})"),
            );
            assert_eq!(err.kind(), ErrorKind::InvalidInput, "{err}");

            let mut sink = Vec::new();
            let err = expect_err_with(
                export_step_to_writer(bytes, &opts, &mut sink),
                format_args!("export_step_to_writer({src_label} -> {bad:?})"),
            );
            assert_eq!(err.kind(), ErrorKind::InvalidInput, "{err}");
            assert!(sink.is_empty(), "export_step_to_writer must write 0 bytes on refusal");

            let mut sink = Vec::new();
            let err = expect_err_with(
                export_step_to_writer_with_diagnostics(bytes, &opts, &mut sink),
                format_args!("export_step_to_writer_with_diagnostics({src_label} -> {bad:?})"),
            );
            assert_eq!(err.kind(), ErrorKind::InvalidInput, "{err}");
            assert!(sink.is_empty(), "streaming diagnostics writer must write 0 bytes on refusal");

            let err = expect_err_with(
                export_step_with_log(bytes, &opts, &log),
                format_args!("export_step_with_log({src_label} -> {bad:?})"),
            );
            assert_eq!(err.kind(), ErrorKind::InvalidInput, "{err}");
            assert!(err.to_string().contains("unsupported target schema"), "{err}");

            let mut sink = Vec::new();
            let err = expect_err_with(
                export_step_with_log_to_writer(bytes, &opts, &log, &mut sink),
                format_args!("export_step_with_log_to_writer({src_label} -> {bad:?})"),
            );
            assert_eq!(err.kind(), ErrorKind::InvalidInput, "{err}");
            assert!(sink.is_empty(), "export_step_with_log_to_writer must write 0 bytes on refusal");

            // Both json-bridge branches (plain + mutation log).
            for payload in ["", r#"{"mutations":[]}"#, r#"{"attributeUpdates":[]}"#] {
                let err = expect_err_with(
                    export_step_json(bytes, Some(bad.to_string()), None, payload),
                    format_args!("export_step_json({src_label} -> {bad:?}, {payload})"),
                );
                assert!(err.contains("unsupported target schema"), "{src_label} -> {bad:?}: {err}");
            }
        }
    }
}

#[test]
fn merged_exporters_reject_unsupported_explicit_targets_before_output() {
    let ifc2x3 = model("IFC2X3", WALL_IFC2X3);
    let ifc4 = model("IFC4", WALL_IFC4);
    let log = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_ATTRIBUTE","entityId":2,"attributeName":"Name","newValue":"Edited"}]}"#,
    )
    .expect("log parses");

    for (label, slices) in [
        ("IFC2X3", vec![ifc2x3.as_bytes()]),
        ("IFC4", vec![ifc4.as_bytes()]),
        ("mixed", vec![ifc2x3.as_bytes(), ifc4.as_bytes()]),
        ("empty", vec![]),
    ] {
        let models: Vec<MergedModel> = slices.iter().map(|s| MergedModel::new(s)).collect();
        let logs: Vec<Option<&MutationLog>> = slices.iter().map(|_| Some(&log)).collect();

        for &bad in UNSUPPORTED_TARGETS {
            let opts = merged_opts(Some(bad));

            let (out, stats) = export_merged_models(&models, &opts);
            assert!(out.is_empty(), "export_merged_models({label} -> {bad:?}) must emit no output: {out}");
            assert_eq!(stats.written, 0);
            assert!(
                stats.warnings.iter().any(|w| w.contains("unsupported target schema")),
                "{label} -> {bad:?}: {:?}",
                stats.warnings
            );

            let (out, stats) = export_merged_with_stats(&slices, &opts);
            assert!(out.is_empty(), "export_merged_with_stats({label} -> {bad:?}) must emit no output");
            assert_eq!(stats.written, 0);
            assert!(stats.warnings.iter().any(|w| w.contains("unsupported target schema")));

            let err = expect_err_with(
                try_export_merged(&slices, &opts),
                format_args!("try_export_merged({label} -> {bad:?})"),
            );
            assert_eq!(err.kind(), ErrorKind::InvalidInput, "{label} -> {bad:?}: {err}");
            assert!(err.to_string().contains("unsupported target schema"), "{err}");

            assert!(
                export_merged(&slices, &opts).is_empty(),
                "export_merged({label} -> {bad:?}) must return empty string"
            );

            let mut sink = Vec::new();
            let err = expect_err_with(
                export_merged_models_to_writer(&models, &opts, &mut sink),
                format_args!("export_merged_models_to_writer({label} -> {bad:?})"),
            );
            assert_eq!(err.kind(), ErrorKind::InvalidInput, "{err}");
            assert!(sink.is_empty(), "export_merged_models_to_writer must write 0 bytes on refusal");

            let err = expect_err_with(
                export_merged_models_with_logs(&models, &logs, &opts),
                format_args!("export_merged_models_with_logs({label} -> {bad:?})"),
            );
            assert_eq!(err.kind(), ErrorKind::InvalidInput, "{err}");
            assert!(err.to_string().contains("unsupported target schema"), "{err}");
        }
    }
}

#[test]
fn implicit_reexport_preserves_exact_source_file_schema() {
    let tokens = [
        ("IFC2X3", WALL_IFC2X3),
        ("IFC2X3_TC1", WALL_IFC2X3),
        ("IFC4", WALL_IFC4),
        ("IFC4_ADD2_TC1", WALL_IFC4),
        ("IFC4X1", WALL_IFC4),
        ("IFC4X3", WALL_IFC4),
        ("IFC4X3_ADD2", WALL_IFC4),
        ("IFC4X3_RC4", WALL_IFC4),
        ("IFC4X4_DEV_20250101", WALL_IFC4),
        ("IFC5", WALL_IFC4),
        ("CUSTOM_VENDOR_SCHEMA", WALL_IFC4),
    ];
    let log = MutationLog::from_json(r#"{"mutations":[]}"#).expect("empty log parses");

    for (token, wall) in tokens {
        let src = model(token, wall);
        let expected = format!("FILE_SCHEMA(('{token}'));");

        let out = export_step(src.as_bytes(), &step_opts(None)).expect("implicit step re-export");
        assert_eq!(schema_line(&out), expected, "export_step implicit {token}");
        assert!(out.contains(wall), "export_step implicit {token} must preserve untouched DATA");

        let (out, _) = export_step_with_log(src.as_bytes(), &step_opts(None), &log)
            .expect("implicit log re-export");
        assert_eq!(schema_line(&out), expected, "export_step_with_log implicit {token}");
        assert!(out.contains(wall), "export_step_with_log implicit {token} must preserve untouched DATA");

        let out = export_step_json(src.as_bytes(), None, None, "").expect("implicit json re-export");
        assert_eq!(schema_line(&out), expected, "export_step_json implicit {token}");
        assert!(out.contains(wall), "export_step_json implicit {token} must preserve untouched DATA");

        let (out, _) = export_merged_models(&[MergedModel::new(src.as_bytes())], &merged_opts(None));
        assert_eq!(schema_line(&out), expected, "export_merged_models implicit {token}");
        assert!(out.contains(wall), "export_merged_models implicit {token} must preserve untouched DATA");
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

    // IFC2X3 -> IFC4 / IFC4X3 / IFC4X3_ADD2 / IFC5 (and case/whitespace aliases).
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
        let out = expect_ok_with(
            export_step(ifc2x3.as_bytes(), &step_opts(Some(target))),
            format_args!("IFC2X3 -> {target}"),
        );
        assert_eq!(schema_line(&out), want_header, "IFC2X3 -> {target}");
        let wall = out.lines().find(|l| l.starts_with("#2=IFCWALL(")).expect("wall present");
        if want_9_slots {
            assert_eq!(
                wall,
                "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Wall',$,$,$,$,$,$);",
                "wall upgraded to 9 slots for {target}: {wall}"
            );
        } else {
            assert_eq!(wall, WALL_IFC2X3, "IFC5 preserves source wall slots for {target}: {wall}");
        }

        let (logged, _) = expect_ok_with(
            export_step_with_log(ifc2x3.as_bytes(), &step_opts(Some(target)), &log),
            format_args!("log IFC2X3 -> {target}"),
        );
        assert_eq!(schema_line(&logged), want_header, "log IFC2X3 -> {target}");

        let merged = expect_ok_with(
            try_export_merged(&[ifc2x3.as_bytes()], &merged_opts(Some(target))),
            format_args!("merge IFC2X3 -> {target}"),
        );
        assert_eq!(schema_line(&merged), want_header, "merge IFC2X3 -> {target}");
    }

    // IFC4 -> IFC2X3 / IFC2X3_TC1 / IFC4X3 / IFC4X3_ADD2 / IFC5.
    for (target, want_header) in [
        ("IFC2X3", "FILE_SCHEMA(('IFC2X3'));"),
        ("ifc2x3_tc1", "FILE_SCHEMA(('IFC2X3_TC1'));"),
        ("IFC4X3", "FILE_SCHEMA(('IFC4X3_ADD2'));"),
        ("IFC4X3_ADD2", "FILE_SCHEMA(('IFC4X3_ADD2'));"),
        ("IFC5", "FILE_SCHEMA(('IFC5'));"),
    ] {
        let out = export_step(ifc4.as_bytes(), &step_opts(Some(target))).expect("IFC4 conversion");
        assert_eq!(schema_line(&out), want_header, "IFC4 -> {target}");
    }

    // Same-family explicit targets keep source token on single-model re-export.
    assert_eq!(
        schema_line(&export_step(ifc4x3_bare.as_bytes(), &step_opts(Some("IFC4X3"))).unwrap()),
        "FILE_SCHEMA(('IFC4X3'));"
    );
    assert_eq!(
        schema_line(&export_step(ifc4x3_add2.as_bytes(), &step_opts(Some("IFC4X3"))).unwrap()),
        "FILE_SCHEMA(('IFC4X3_ADD2'));"
    );

    // IFC 4.4 draft contract: IFC4X3 / IFC4X3_ADD2 keeps the draft token; IFC4 converts.
    assert_eq!(
        schema_line(&export_step(ifc4x4_draft.as_bytes(), &step_opts(Some("IFC4X3"))).unwrap()),
        "FILE_SCHEMA(('IFC4X4_DEV_20250101'));"
    );
    assert_eq!(
        schema_line(&export_step(ifc4x4_draft.as_bytes(), &step_opts(Some("IFC4X3_ADD2"))).unwrap()),
        "FILE_SCHEMA(('IFC4X4_DEV_20250101'));"
    );
    assert_eq!(
        schema_line(&export_step(ifc4x4_draft.as_bytes(), &step_opts(Some("IFC4"))).unwrap()),
        "FILE_SCHEMA(('IFC4'));"
    );

    // IFC5 source converts to IFC4 / IFC4X3 / IFC2X3 and keeps IFC5 when targeting IFC5.
    assert_eq!(
        schema_line(&export_step(ifc5.as_bytes(), &step_opts(Some("IFC5"))).unwrap()),
        "FILE_SCHEMA(('IFC5'));"
    );
    assert_eq!(
        schema_line(&export_step(ifc5.as_bytes(), &step_opts(Some("IFC4"))).unwrap()),
        "FILE_SCHEMA(('IFC4'));"
    );
    assert_eq!(
        schema_line(&export_step(ifc5.as_bytes(), &step_opts(Some("IFC4X3"))).unwrap()),
        "FILE_SCHEMA(('IFC4X3_ADD2'));"
    );
}

#[test]
fn facility_downgrade_valid_vs_invalid_targets() {
    for (facility, predefined) in [
        ("IFCBRIDGE", ".GIRDER."),
        ("IFCROAD", ".USERDEFINED."),
        ("IFCRAILWAY", ".NOTDEFINED."),
        ("IFCMARINEFACILITY", ".QUAY."),
    ] {
        let line = format!("#2={facility}('3wkd_mjInDCfOthy7w_A6V',#1,'Span',$,'Obj',$,$,'Long',.ELEMENT.,{predefined});");
        let src = model("IFC4X3_ADD2", &line);

        for bad in ["BOGUS_SCHEMA", "", "   "] {
            let err = expect_err_with(export_step(src.as_bytes(), &step_opts(Some(bad))), format_args!("{facility} -> {bad:?}"));
            assert_eq!(err.kind(), ErrorKind::InvalidInput);
            let err = expect_err_with(try_export_merged(&[src.as_bytes()], &merged_opts(Some(bad))), format_args!("merge {facility} -> {bad:?}"));
            assert_eq!(err.kind(), ErrorKind::InvalidInput);
        }

        for target in ["IFC4", "IFC2X3"] {
            let out = expect_ok_with(export_step(src.as_bytes(), &step_opts(Some(target))), format_args!("{facility} -> {target}"));
            assert_eq!(schema_line(&out), format!("FILE_SCHEMA(('{target}'));"));
            assert!(
                out.contains("#2=IFCBUILDING('3wkd_mjInDCfOthy7w_A6V',#1,'Span',$,'Obj',$,$,'Long',.ELEMENT.,$,$,$);"),
                "{facility} -> {target} must reconcile to 12-slot IfcBuilding: {out}"
            );
            let merged = expect_ok_with(try_export_merged(&[src.as_bytes()], &merged_opts(Some(target))), format_args!("merge {facility} -> {target}"));
            assert!(merged.contains("=IFCBUILDING('3wkd_mjInDCfOthy7w_A6V',#1,'Span',$,'Obj',$,$,'Long',.ELEMENT.,$,$,$);"));
        }
    }
}
