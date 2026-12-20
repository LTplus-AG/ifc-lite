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

const WALL_IFC2X3: &str = "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Wall',$,$,$,$,$);";
const WALL_IFC4: &str = "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Wall',$,$,$,$,$,.STANDARD.);";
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
    let log = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_ATTRIBUTE","entityId":2,"attributeName":"Name","newValue":"Edited"}]}"#,
    ).expect("log parses");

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
