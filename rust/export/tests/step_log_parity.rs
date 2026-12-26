// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Rust half of the mutation-log STEP parity pin (#5941). The TypeScript half
//! is `packages/export/src/step-log.parity.test.ts`; both read
//! `fixtures/step_log_parity_vectors.json`, whose `expected` files the
//! TypeScript `StepExporter` wrote. The contract is byte identity, generated
//! GlobalIds aside (see the fixture's `about`).

use std::collections::BTreeMap;

use ifc_lite_export::{
    export_merged_models_with_logs, export_step_with_log, export_step_with_log_to_writer, MergedModel, MergedOptions,
    MutationLog, StepOptions, UnitReconciliation,
};
use serde::Deserialize;

#[derive(Deserialize)]
struct Case {
    name: String,
    #[allow(dead_code)] // documentation for the reader of the fixture
    why: String,
    source: String,
    #[serde(default)]
    schema: Option<String>,
    log: serde_json::Value,
    expected: Vec<String>,
    #[serde(default, rename = "wholeWarnings")]
    whole_warnings: Vec<String>,
    #[serde(default)]
    warnings: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct RefusedCase {
    name: String,
    source: String,
    log: serde_json::Value,
    error: String,
}

#[derive(Deserialize)]
struct MergedInput {
    source: String,
    log: serde_json::Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MergedCase {
    name: String,
    #[allow(dead_code)] // documentation for the reader of the fixture
    why: String,
    #[serde(default)]
    schema: Option<String>,
    #[serde(default)]
    unit_reconciliation: Option<String>,
    models: Vec<MergedInput>,
    expected: Vec<String>,
    /// Every warning about one of the models, sorted (#14870).
    #[serde(default)]
    warnings: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    time_stamp: String,
    sources: BTreeMap<String, Vec<String>>,
    cases: Vec<Case>,
    #[serde(default)]
    merged_cases: Vec<MergedCase>,
    #[serde(default)]
    refused_cases: Vec<RefusedCase>,
    #[serde(default)]
    refused_by_both_cases: Vec<RefusedCase>,
}

fn fixture() -> Fixture {
    serde_json::from_str(include_str!("fixtures/step_log_parity_vectors.json")).expect("fixture parses")
}

/// Replace the GlobalId of every record above `max_id` with `<GUID>`, unless it
/// is one of the source's: a regenerated set keeps the GlobalId of the one it
/// replaces in both writers (#12616).
fn normalise(out: &str, max_id: u32, source_guids: &std::collections::HashSet<String>) -> Vec<String> {
    out.lines()
        .map(|line| {
            let Some(rest) = line.strip_prefix('#') else { return line.to_string() };
            let Some((id, body)) = rest.split_once('=') else { return line.to_string() };
            let Ok(id) = id.parse::<u32>() else { return line.to_string() };
            match body.split_once("('") {
                Some((_, tail)) if id > max_id && is_guid_then_quote(tail) && !source_guids.contains(&tail[..22]) => {
                    line.replacen(&tail[..22], "<GUID>", 1)
                }
                _ => line.to_string(),
            }
        })
        .collect()
}

/// `[0-9A-Za-z_$]{22}'`, the shape the TypeScript half normalises.
fn is_guid_then_quote(tail: &str) -> bool {
    let b = tail.as_bytes();
    b.len() > 22 && b[22] == b'\'' && b[..22].iter().all(|c| c.is_ascii_alphanumeric() || *c == b'_' || *c == b'$')
}

/// The warnings for values rounded, or left out, where only whole numbers can
/// stand (#14870), sorted: the two writers walk the edits in another order.
fn whole(warnings: &[String]) -> Vec<String> {
    let endings = [
        "holds whole numbers only.",
        "cannot be written as a whole number, so the property was written without a value.",
        "is not a finite number, so the property was written without a value.",
        "is not a finite number, so the attribute was written without a value.",
    ];
    let mut found: Vec<String> = warnings.iter().filter(|w| endings.iter().any(|end| w.ends_with(end))).cloned().collect();
    found.sort();
    found
}

fn max_id(source: &[String]) -> u32 {
    source
        .iter()
        .filter_map(|l| l.strip_prefix('#')?.split_once('=')?.0.parse().ok())
        .max()
        .unwrap_or(0)
}

#[test]
fn rust_writer_matches_typescript_step_exporter() {
    let fx = fixture();
    assert!(!fx.cases.is_empty(), "the fixture must carry cases");
    let mut failures = Vec::new();
    for case in &fx.cases {
        let source = &fx.sources[&case.source];
        let content = format!("{}\n", source.join("\n"));
        let log = MutationLog::from_json(&case.log.to_string()).expect("log parses");
        let opts = StepOptions {
            time_stamp: Some(fx.time_stamp.clone()),
            schema: case.schema.clone(),
            ..StepOptions::default()
        };
        let (out, stats) = export_step_with_log(content.as_bytes(), &opts, &log).expect("export succeeds");
        assert_eq!(whole(&stats.warnings), whole(&case.whole_warnings), "{}", case.name);
        if let Some(expected_warnings) = &case.warnings {
            let mut got_warnings = stats.warnings.clone();
            got_warnings.sort();
            let mut want = expected_warnings.clone();
            want.sort();
            assert_eq!(got_warnings, want, "{}", case.name);
        }
        let got = normalise(&out, max_id(source), &guids_in(source));
        if got != case.expected {
            let first = got.iter().zip(&case.expected).position(|(a, b)| a != b).unwrap_or(got.len().min(case.expected.len()));
            failures.push(format!(
                "{}: first difference at line {}\n  rust: {:?}\n  ts:   {:?}",
                case.name,
                first + 1,
                got.get(first),
                case.expected.get(first)
            ));
        }
    }
    assert!(failures.is_empty(), "{} of {} cases diverge:\n{}", failures.len(), fx.cases.len(), failures.join("\n"));
}

#[test]
fn streaming_writer_writes_the_same_bytes() {
    let fx = fixture();
    for case in fx.cases.iter().take(5) {
        let content = format!("{}\n", fx.sources[&case.source].join("\n"));
        let log = MutationLog::from_json(&case.log.to_string()).unwrap();
        let opts = StepOptions { time_stamp: Some(fx.time_stamp.clone()), ..StepOptions::default() };
        let (whole, _) = export_step_with_log(content.as_bytes(), &opts, &log).unwrap();
        let mut streamed = Vec::new();
        export_step_with_log_to_writer(content.as_bytes(), &opts, &log, &mut streamed).unwrap();
        assert_eq!(whole.as_bytes(), streamed.as_slice(), "{}", case.name);
    }
}

#[test]
fn a_repeated_export_is_byte_identical_including_generated_ids() {
    let fx = fixture();
    let case = fx.cases.iter().find(|c| c.name == "update-property-in-existing-set").unwrap();
    let content = format!("{}\n", fx.sources[&case.source].join("\n"));
    let log = MutationLog::from_json(&case.log.to_string()).unwrap();
    let opts = StepOptions::default();
    let a = export_step_with_log(content.as_bytes(), &opts, &log).unwrap().0;
    let b = export_step_with_log(content.as_bytes(), &opts, &log).unwrap().0;
    assert_eq!(a, b);
}

/// Every quoted 22-character GlobalId-shaped token in the sources.
fn source_guids(fx: &Fixture) -> std::collections::HashSet<String> {
    guids_in(fx.sources.values().flatten())
}

/// Every quoted 22-character GlobalId-shaped token in `lines`.
fn guids_in<'a>(lines: impl IntoIterator<Item = &'a String>) -> std::collections::HashSet<String> {
    let mut out = std::collections::HashSet::new();
    for line in lines {
        for part in line.split('\'').skip(1).step_by(2) {
            if part.len() == 22 && part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'$') {
                out.insert(part.to_string());
            }
        }
    }
    out
}

#[test]
fn merged_export_bakes_each_log_as_the_typescript_merge_does() {
    let fx = fixture();
    assert!(!fx.merged_cases.is_empty(), "the fixture must carry merged cases");
    let known = source_guids(&fx);
    for case in &fx.merged_cases {
        let contents: Vec<String> =
            case.models.iter().map(|m| format!("{}\n", fx.sources[&m.source].join("\n"))).collect();
        let logs: Vec<MutationLog> =
            case.models.iter().map(|m| MutationLog::from_json(&m.log.to_string()).unwrap()).collect();
        let models: Vec<MergedModel> = contents
            .iter()
            .enumerate()
            .map(|(i, c)| {
                let mut m = MergedModel::new(c.as_bytes());
                m.id = format!("m{i}");
                m
            })
            .collect();
        let log_refs: Vec<Option<&MutationLog>> = logs.iter().map(Some).collect();
        let unit_reconciliation = match case.unit_reconciliation.as_deref() {
            Some("assume-shared") => UnitReconciliation::AssumeShared,
            Some("normalize") => UnitReconciliation::Normalize,
            _ => UnitReconciliation::Auto,
        };
        let opts = MergedOptions {
            schema: Some(case.schema.clone().unwrap_or_else(|| "IFC4".into())),
            unit_reconciliation,
            ..MergedOptions::default()
        };
        let (out, stats) = export_merged_models_with_logs(&models, &log_refs, &opts).expect("merge succeeds");
        // The TypeScript merge names a model by its name alone. Here an edited one is `Model "m0"`, another `Model 0`.
        let mut warnings: Vec<String> = stats
            .warnings
            .iter()
            .filter_map(|w| {
                let model = w.strip_prefix("Model ")?;
                match model.strip_prefix('"') {
                    Some(named) => Some(named.replacen("\": ", ": ", 1)),
                    None => model.starts_with(|c: char| c.is_ascii_digit()).then(|| format!("m{model}")),
                }
            })
            .collect();
        warnings.sort();
        assert_eq!(warnings, case.warnings, "{}", case.name);
        let data = &out[out.find("DATA;\n").expect("a DATA section")..];
        let got: Vec<String> = data
            .lines()
            .map(|line| match line.split_once("('") {
                Some((head, tail)) if head.starts_with('#') && is_guid_then_quote(tail) && !known.contains(&tail[..22]) => {
                    line.replacen(&tail[..22], "<GUID>", 1)
                }
                _ => line.to_string(),
            })
            .collect();
        assert_eq!(got, case.expected, "{}", case.name);
    }
}

#[test]
fn merged_export_with_undone_only_log_uses_source_records_and_diagnostics_15105() {
    let fx = fixture();
    let source = fx.sources["replay-overlay"].join("\n").replacen(
        "#22=IFCPROPERTYSET",
        "#21=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('last'),$);\n#22=IFCPROPERTYSET",
        1,
    );
    let mut model = MergedModel::new(source.as_bytes());
    model.id = "west".into();
    let models = [model];
    let opts = MergedOptions::default();
    let log = MutationLog::from_json(r#"{
        "mutations": [{"type":"DELETE_PROPERTY_SET","entityId":1,"psetName":"Pset_A","undone":true}]
    }"#).expect("raw journal parses");

    let (original, original_stats) = export_merged_models_with_logs(&models, &[None], &opts).expect("direct merge");
    let (with_undo, undo_stats) = export_merged_models_with_logs(&models, &[Some(&log)], &opts).expect("merge with undone edit");
    // A needless bake consumes the repeated record before the direct merge can report it.
    assert!(original_stats.warnings.iter().any(|warning| warning.starts_with("Model 0: Entity #21 appears more than once")));
    assert_eq!(undo_stats.warnings, original_stats.warnings);
    assert_eq!(with_undo.split_once("DATA;\n").unwrap().1, original.split_once("DATA;\n").unwrap().1);
}

#[test]
fn logs_the_typescript_replay_would_save_without_an_edit_are_refused() {
    let fx = fixture();
    assert!(!fx.refused_cases.is_empty(), "the fixture must carry refused cases");
    for case in &fx.refused_cases {
        let content = format!("{}\n", fx.sources[&case.source].join("\n"));
        let log = MutationLog::from_json(&case.log.to_string()).expect("log parses");
        let err = export_step_with_log(content.as_bytes(), &StepOptions::default(), &log)
            .expect_err(&format!("{} is refused", case.name));
        assert!(err.to_string().contains(&case.error), "{}: {err}", case.name);
    }
}

/// IFC2X3 has no Formula slot; IFC4 retains it (#7378).
#[test]
fn generated_quantity_arity_matches_the_declared_schema() {
    let fx = fixture();
    for (case_name, schema, quantity_name, expected) in [
        ("ifc2x3-edits", "IFC2X3", "Length", "IFCQUANTITYLENGTH('Length',$,$,6.);"),
        ("create-quantity-set", "IFC4", "L", "IFCQUANTITYLENGTH('L',$,$,3.,$);"),
    ] {
        // Generation follows the source family; target-schema conversion is a
        // separate contract and does not pad optional fields on upgrade.
        let case = fx.cases.iter().find(|c| c.name == case_name).expect("source-family control");
        let source = format!("{}\n", fx.sources[&case.source].join("\n"));
        let log = MutationLog::from_json(&case.log.to_string()).expect("log parses");
        let options = StepOptions { schema: Some(schema.to_string()), ..StepOptions::default() };
        let (out, _) = export_step_with_log(source.as_bytes(), &options, &log).expect("export succeeds");
        let marker = format!("=IFCQUANTITYLENGTH('{quantity_name}'");
        let quantities: Vec<_> = out.lines().filter(|line| line.contains(&marker)).collect();
        assert_eq!(quantities.len(), 1, "one regenerated quantity in {schema}");
        assert!(quantities[0].ends_with(expected), "{schema}: {}", quantities[0]);
        assert!(out.contains(&format!("FILE_SCHEMA(('{schema}'));")));
    }
}

/// #7682: logs BOTH writers refuse (the TypeScript half throws the same
/// message, `step-log.parity.test.ts`).
#[test]
fn logs_both_writers_refuse_are_refused_with_the_shared_message() {
    let fx = fixture();
    assert!(!fx.refused_by_both_cases.is_empty(), "the fixture must carry refusedByBothCases");
    let mut failures = Vec::new();
    for case in &fx.refused_by_both_cases {
        let content = format!("{}\n", fx.sources[&case.source].join("\n"));
        let log = MutationLog::from_json(&case.log.to_string()).expect("log parses");
        let mut out = Vec::new();
        match export_step_with_log_to_writer(content.as_bytes(), &StepOptions::default(), &log, &mut out) {
            Err(err) if out.is_empty() && err.to_string().contains(&case.error) => {}
            Err(err) => failures.push(format!("{}: {err} after writing {} bytes", case.name, out.len())),
            Ok(_) => failures.push(format!("{}: expected refusal, wrote {} bytes", case.name, out.len())),
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// #13362 code review round 21 finding 5: deleting a property set and recreating
/// it under the same name keeps the source GlobalIds while blocking member,
/// unit, enumeration, and unwritable-edit reuse from the deleted set.
#[test]
fn delete_and_recreate_property_set_blocks_deleted_member_unit_and_enum_reuse_13362() {
    let source = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);\n\
#20=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#30=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(10.),#20);\n\
#31=IFCPROPERTYENUMERATION('States',(IFCLABEL('NEW'),IFCLABEL('OLD')),$);\n\
#32=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#31);\n\
#33=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own',$,(#30,#32));\n\
#34=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#8),#33);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    let log = MutationLog::from_json(
        r#"{"mutations":[
            {"type":"DELETE_PROPERTY_SET","entityId":8,"psetName":"Pset_Own"},
            {"type":"CREATE_PROPERTY_SET","entityId":8,"psetName":"Pset_Own","newValue":[
                {"name":"A","value":42,"type":1},
                {"name":"Status","value":"NEW","type":5}
            ]}
        ]}"#,
    )
    .expect("log parses");
    let (out, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).expect("export succeeds");
    assert!(out.contains("IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own',$,("), "{out}");
    assert!(out.contains("IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#8),"), "{out}");
    assert!(out.contains("=IFCPROPERTYSINGLEVALUE('A',$,IFCREAL(42.),$);"), "{out}");
    assert!(!out.contains("#20);"), "{out}");
    assert!(out.contains("=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('NEW'),$);"), "{out}");
    assert!(!out.contains("IFCPROPERTYENUMERATEDVALUE('Status'"), "{out}");
    assert!(!out.contains("#30=") && !out.contains("#32="), "{out}");

    let unwritable_deleted = MutationLog::from_json(
        r#"{"mutations":[
            {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":30,"attributeName":"@2","newValue":{"typed":{"type":"IFC;BAD","value":1}}},
            {"type":"DELETE_PROPERTY_SET","entityId":8,"psetName":"Pset_Own"},
            {"type":"CREATE_PROPERTY_SET","entityId":8,"psetName":"Pset_Own","newValue":[
                {"name":"A","value":42,"type":1}
            ]}
        ]}"#,
    )
    .expect("unwritable log parses");
    let (out2, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &unwritable_deleted)
        .expect("deleted member unwritable edit must not refuse export");
    assert!(out2.contains("=IFCPROPERTYSINGLEVALUE('A',$,IFCREAL(42.),$);"), "{out2}");
    assert!(!out2.contains("#20);"), "{out2}");
}

/// #13362 code review round 22 finding 2: a deleted-then-recreated property set
/// keeps refusing set-level unwritable edits (e.g. `HasProperties` `@4`) while
/// still skipping member-level unwritable edits (even on `@0` Name).
#[test]
fn delete_and_recreate_property_set_refuses_unwritable_set_line_edit_13362() {
    let source = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);\n\
#20=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#30=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(10.),#20);\n\
#31=IFCPROPERTYENUMERATION('States',(IFCLABEL('NEW'),IFCLABEL('OLD')),$);\n\
#32=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#31);\n\
#33=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own',$,(#30,#32));\n\
#34=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#8),#33);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    // Case 1: Set-level unwritable edit (`@4`) on #33 + DELETE_PROPERTY_SET + CREATE_PROPERTY_SET must refuse.
    let set_unwritable = MutationLog::from_json(
        r#"{"mutations":[
            {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":33,"attributeName":"@4","newValue":{"typed":{"type":"IFC;BAD","value":1}}},
            {"type":"DELETE_PROPERTY_SET","entityId":8,"psetName":"Pset_Own"},
            {"type":"CREATE_PROPERTY_SET","entityId":8,"psetName":"Pset_Own","newValue":[
                {"name":"A","value":42,"type":1}
            ]}
        ]}"#,
    )
    .expect("set-level unwritable log parses");
    let err = export_step_with_log(source.as_bytes(), &StepOptions::default(), &set_unwritable)
        .expect_err("set-level unwritable edit on deleted+recreated set must refuse export");
    assert!(err.to_string().contains("Cannot write \"IFC;BAD\" as a STEP type name"), "{err}");

    // Case 2: Member-level `@0` Name unwritable edit on #30 + DELETE_PROPERTY_SET + CREATE_PROPERTY_SET still succeeds.
    let member_name_unwritable = MutationLog::from_json(
        r#"{"mutations":[
            {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":30,"attributeName":"@0","newValue":{"typed":{"type":"IFC;BAD","value":1}}},
            {"type":"DELETE_PROPERTY_SET","entityId":8,"psetName":"Pset_Own"},
            {"type":"CREATE_PROPERTY_SET","entityId":8,"psetName":"Pset_Own","newValue":[
                {"name":"A","value":42,"type":1}
            ]}
        ]}"#,
    )
    .expect("member-name unwritable log parses");
    let (out, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &member_name_unwritable)
        .expect("deleted member @0 unwritable edit must not refuse export");
    assert!(out.contains("=IFCPROPERTYSINGLEVALUE('A',$,IFCREAL(42.),$);"), "{out}");
    assert!(!out.contains("#20);"), "{out}");

    // Case 3: Set-level unwritable edit (`@4`) on #33 + DELETE_PROPERTY_SET without recreate withholds #33 cleanly.
    let delete_only = MutationLog::from_json(
        r#"{"mutations":[
            {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":33,"attributeName":"@4","newValue":{"typed":{"type":"IFC;BAD","value":1}}},
            {"type":"DELETE_PROPERTY_SET","entityId":8,"psetName":"Pset_Own"}
        ]}"#,
    )
    .expect("delete-only log parses");
    let (out_del, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &delete_only)
        .expect("delete without recreate withholds set without error");
    assert!(!out_del.contains("#33="), "{out_del}");
}

/// #13362 code review round 23 nit 2: conflicting same-named property sets on
/// one host keep refusing a set-level unwritable edit (`@4`) when deleted then
/// recreated.
#[test]
fn delete_and_recreate_conflicting_property_sets_refuses_unwritable_set_line_edit_13362() {
    let source = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);\n\
#20=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#30=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(10.),#20);\n\
#33=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own',$,(#30));\n\
#34=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#8),#33);\n\
#35=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('keep'),$);\n\
#36=IFCPROPERTYSET('1ownSetGlobalId0000002',$,'Pset_Own',$,(#35));\n\
#37=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000002',$,$,$,(#8),#36);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    for bad_set_id in [33, 36] {
        let log = MutationLog::from_json(&format!(
            r#"{{"mutations":[
                {{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":{bad_set_id},"attributeName":"@4","newValue":{{"typed":{{"type":"IFC;BAD","value":1}}}}}},
                {{"type":"DELETE_PROPERTY_SET","entityId":8,"psetName":"Pset_Own"}},
                {{"type":"CREATE_PROPERTY_SET","entityId":8,"psetName":"Pset_Own","newValue":[
                    {{"name":"A","value":42,"type":1}}
                ]}}
            ]}}"#
        ))
        .expect("conflicting set-level unwritable log parses");
        let err = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log)
            .expect_err(&format!("set #{bad_set_id} @4 unwritable edit on conflicting deleted+recreated set must refuse export"));
        assert!(err.to_string().contains("Cannot write \"IFC;BAD\" as a STEP type name"), "{err}");
    }
}

/// #15062: the Rust STEP writer reads project length units with session edits
/// applied (renames, unit-type changes, and newly assigned unit sets).
#[test]
fn session_edited_length_units_follow_renames_and_repurposing_15062() {
    let source = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#11);\n\
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#4=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
#5=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.45),#3);\n\
#10=IFCCONVERSIONBASEDUNIT(#4,.LENGTHUNIT.,'CUBIT',#5);\n\
#11=IFCUNITASSIGNMENT((#10));\n\
#20=IFCWALL('0000000000000000000020',$,'W',$,$,$,$,$,$);\n\
#21=IFCPROPERTYSINGLEVALUE('P',$,IFCLENGTHMEASURE(1.),#10);\n\
#22=IFCPROPERTYSINGLEVALUE('Q',$,IFCLENGTHMEASURE(1.),#10);\n\
#23=IFCPROPERTYSET('0000000000000000000023',$,'Pset_A',$,(#21,#22));\n\
#24=IFCRELDEFINESBYPROPERTIES('0000000000000000000024',$,$,$,(#20),#23);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    // Case 1: Renaming #10 from CUBIT to ELL lets ELL resolve to #10 while CUBIT gets no unit.
    let renamed = MutationLog::from_json(
        r#"{"mutations":[
            {"type":"UPDATE_ATTRIBUTE","entityId":10,"attributeName":"Name","newValue":"ELL"},
            {"type":"UPDATE_PROPERTY","entityId":20,"psetName":"Pset_A","propName":"P","newValue":3,"valueType":1,"dataType":"IfcLengthMeasure","unit":"ELL"},
            {"type":"UPDATE_PROPERTY","entityId":20,"psetName":"Pset_A","propName":"Q","newValue":3,"valueType":1,"dataType":"IfcLengthMeasure","unit":"CUBIT"}
        ]}"#,
    )
    .expect("renamed log parses");
    let (out_renamed, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &renamed)
        .expect("renamed unit export succeeds");
    assert!(out_renamed.contains("IFCPROPERTYSINGLEVALUE('P',$,IFCLENGTHMEASURE(3.),#10);"), "{out_renamed}");
    assert!(out_renamed.contains("IFCPROPERTYSINGLEVALUE('Q',$,IFCLENGTHMEASURE(3.),$);"), "{out_renamed}");

    // Case 2: Turning #10 into an AREAUNIT stops a length property from resolving to #10.
    let repurposed = MutationLog::from_json(
        r#"{"mutations":[
            {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":10,"attributeName":"@1","newValue":".AREAUNIT."},
            {"type":"UPDATE_PROPERTY","entityId":20,"psetName":"Pset_A","propName":"P","newValue":4,"valueType":1,"dataType":"IfcLengthMeasure","unit":"CUBIT"}
        ]}"#,
    )
    .expect("repurposed log parses");
    let (out_repurposed, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &repurposed)
        .expect("repurposed unit export succeeds");
    assert!(out_repurposed.contains("IFCPROPERTYSINGLEVALUE('P',$,IFCLENGTHMEASURE(4.),$);"), "{out_repurposed}");

    // Case 3: Renaming a 0.45 m CUBIT to FOOT without resizing to 0.3048 m must NOT match FOOT;
    // resizing its measure to 0.3048 m lets FOOT resolve to #10, while US SURVEY FOOT still rejects 0.3048 m.
    let wrong_size_foot = MutationLog::from_json(
        r#"{"mutations":[
            {"type":"UPDATE_ATTRIBUTE","entityId":10,"attributeName":"Name","newValue":"FOOT"},
            {"type":"UPDATE_PROPERTY","entityId":20,"psetName":"Pset_A","propName":"P","newValue":5,"valueType":1,"dataType":"IfcLengthMeasure","unit":"FOOT"}
        ]}"#,
    )
    .expect("wrong-size foot log parses");
    let (out_wrong_foot, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &wrong_size_foot)
        .expect("wrong-size foot export succeeds");
    assert!(out_wrong_foot.contains("IFCPROPERTYSINGLEVALUE('P',$,IFCLENGTHMEASURE(5.),$);"), "{out_wrong_foot}");

    let right_size_foot = MutationLog::from_json(
        r#"{"mutations":[
            {"type":"UPDATE_ATTRIBUTE","entityId":10,"attributeName":"Name","newValue":"FOOT"},
            {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":5,"attributeName":"@0","newValue":{"typed":{"type":"IFCLENGTHMEASURE","value":0.3048}}},
            {"type":"UPDATE_PROPERTY","entityId":20,"psetName":"Pset_A","propName":"P","newValue":6,"valueType":1,"dataType":"IfcLengthMeasure","unit":"FOOT"}
        ]}"#,
    )
    .expect("right-size foot log parses");
    let (out_right_foot, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &right_size_foot)
        .expect("right-size foot export succeeds");
    assert!(out_right_foot.contains("IFCPROPERTYSINGLEVALUE('P',$,IFCLENGTHMEASURE(6.),#10);"), "{out_right_foot}");

    let survey_foot_mismatch = MutationLog::from_json(
        r#"{"mutations":[
            {"type":"UPDATE_ATTRIBUTE","entityId":10,"attributeName":"Name","newValue":"US SURVEY FOOT"},
            {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":5,"attributeName":"@0","newValue":{"typed":{"type":"IFCLENGTHMEASURE","value":0.3048}}},
            {"type":"UPDATE_PROPERTY","entityId":20,"psetName":"Pset_A","propName":"P","newValue":7,"valueType":1,"dataType":"IfcLengthMeasure","unit":"US SURVEY FOOT"}
        ]}"#,
    )
    .expect("survey-foot mismatch log parses");
    let (out_survey_mismatch, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &survey_foot_mismatch)
        .expect("survey-foot mismatch export succeeds");
    assert!(out_survey_mismatch.contains("IFCPROPERTYSINGLEVALUE('P',$,IFCLENGTHMEASURE(7.),$);"), "{out_survey_mismatch}");

    // Case 4: Standard length symbols (`ft`, `mm`) go through the same scale check,
    // rejecting a 0.45 m CUBIT renamed to `ft` or `mm` while accepting a 0.3048 m `ft`.
    let wrong_size_symbol_ft = MutationLog::from_json(
        r#"{"mutations":[
            {"type":"UPDATE_ATTRIBUTE","entityId":10,"attributeName":"Name","newValue":"ft"},
            {"type":"UPDATE_PROPERTY","entityId":20,"psetName":"Pset_A","propName":"P","newValue":8,"valueType":1,"dataType":"IfcLengthMeasure","unit":"ft"}
        ]}"#,
    )
    .expect("wrong-size ft symbol log parses");
    let (out_wrong_ft_sym, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &wrong_size_symbol_ft)
        .expect("wrong-size ft symbol export succeeds");
    assert!(out_wrong_ft_sym.contains("IFCPROPERTYSINGLEVALUE('P',$,IFCLENGTHMEASURE(8.),$);"), "{out_wrong_ft_sym}");

    let wrong_size_symbol_mm = MutationLog::from_json(
        r#"{"mutations":[
            {"type":"UPDATE_ATTRIBUTE","entityId":10,"attributeName":"Name","newValue":"mm"},
            {"type":"UPDATE_PROPERTY","entityId":20,"psetName":"Pset_A","propName":"P","newValue":9,"valueType":1,"dataType":"IfcLengthMeasure","unit":"mm"}
        ]}"#,
    )
    .expect("wrong-size mm symbol log parses");
    let (out_wrong_mm_sym, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &wrong_size_symbol_mm)
        .expect("wrong-size mm symbol export succeeds");
    assert!(out_wrong_mm_sym.contains("IFCPROPERTYSINGLEVALUE('P',$,IFCLENGTHMEASURE(9.),$);"), "{out_wrong_mm_sym}");

    let right_size_symbol_ft = MutationLog::from_json(
        r#"{"mutations":[
            {"type":"UPDATE_ATTRIBUTE","entityId":10,"attributeName":"Name","newValue":"ft"},
            {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":5,"attributeName":"@0","newValue":{"typed":{"type":"IFCLENGTHMEASURE","value":0.3048}}},
            {"type":"UPDATE_PROPERTY","entityId":20,"psetName":"Pset_A","propName":"P","newValue":10,"valueType":1,"dataType":"IfcLengthMeasure","unit":"ft"}
        ]}"#,
    )
    .expect("right-size ft symbol log parses");
    let (out_right_ft_sym, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &right_size_symbol_ft)
        .expect("right-size ft symbol export succeeds");
    assert!(out_right_ft_sym.contains("IFCPROPERTYSINGLEVALUE('P',$,IFCLENGTHMEASURE(10.),#10);"), "{out_right_ft_sym}");

    // Case 5: Spaced plural `milli metres` matches assigned MILLIMETRE #3 (and rejects wrong-size #10),
    // while arbitrarily split `milli me tre` is rejected (`$`), matching TS `named-units.ts`.
    let spaced_spellings = MutationLog::from_json(
        r##"{"mutations":[
            {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":3,"attributeName":"@2","newValue":".MILLI."},
            {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":11,"attributeName":"@0","newValue":["#3"]},
            {"type":"UPDATE_PROPERTY","entityId":20,"psetName":"Pset_A","propName":"P","newValue":11,"valueType":1,"dataType":"IfcLengthMeasure","unit":"milli metres"},
            {"type":"UPDATE_PROPERTY","entityId":20,"psetName":"Pset_A","propName":"Q","newValue":12,"valueType":1,"dataType":"IfcLengthMeasure","unit":"milli me tre"}
        ]}"##,
    )
    .expect("spaced spellings log parses");
    let (out_spaced, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &spaced_spellings)
        .expect("spaced spellings export succeeds");
    assert!(out_spaced.contains("IFCPROPERTYSINGLEVALUE('P',$,IFCLENGTHMEASURE(11.),#3);"), "{out_spaced}");
    assert!(out_spaced.contains("IFCPROPERTYSINGLEVALUE('Q',$,IFCLENGTHMEASURE(12.),$);"), "{out_spaced}");
}

#[test]
fn empty_source_set_ownership_15105() {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct EmptySetCase {
        name: String,
        source: String,
        edits: Vec<serde_json::Value>,
        occurrence: Vec<String>,
        owner_type: Vec<String>,
        owner_type_slot: Option<String>,
        visibility_roots: Option<Vec<u32>>,
        expected_peer: Option<Vec<String>>,
        expected_session: Option<serde_json::Value>,
        #[serde(default)]
        repeat_export: bool,
        #[serde(default)]
        owned_source_atoms: Vec<String>,
        keep_guids: Vec<String>,
        #[serde(default)]
        keep_records: Vec<String>,
        #[serde(default)]
        omit_records: Vec<String>,
        #[serde(default)]
        isolated_occurrence: bool,
        #[serde(default)]
        new_entities: Vec<serde_json::Value>,
    }
    #[derive(Deserialize)]
    struct EmptySetFixture {
        header: Vec<String>,
        footer: Vec<String>,
        sources: BTreeMap<String, Vec<String>>,
        cases: Vec<EmptySetCase>,
    }
    fn references(slot: &str) -> impl Iterator<Item = &str> {
        let slot = slot.strip_prefix("IFCPROPERTYSETDEFINITIONSET").unwrap_or(slot);
        slot.trim_matches(['(', ')']).split(',').map(str::trim).filter(|part| part.starts_with('#'))
    }
    #[derive(Deserialize)]
    struct ChronologicalCases {
        sources: BTreeMap<String, Vec<String>>,
        cases: Vec<EmptySetCase>,
    }
    let mut fixture: EmptySetFixture =
        serde_json::from_str(include_str!("fixtures/empty_source_set_ownership.json")).expect("fixture parses");
    let chronological: ChronologicalCases =
        serde_json::from_str(include_str!("fixtures/attachment_ownership_sequences.json")).expect("chronological cases parse");
    fixture.sources.extend(chronological.sources);
    fixture.cases.extend(chronological.cases);
    let mut failures = Vec::new();
    for case in &fixture.cases {
        let source = [fixture.header.as_slice(), &fixture.sources[&case.source], fixture.footer.as_slice()].concat().join("\n");
        let edits: Vec<_> = case.edits.iter().enumerate().map(|(timestamp, edit)| {
            let mut edit = edit.clone();
            if edit.get("id").is_none() {
                edit["id"] = timestamp.to_string().into();
            }
            edit["timestamp"] = timestamp.into();
            edit["modelId"] = "model".into();
            edit
        }).collect();
        let log = MutationLog::from_json(&serde_json::json!({"modelId":"model","mutations":edits,"newEntities":case.new_entities}).to_string())
            .expect("set edit log parses");
        let result = if let Some(roots) = &case.visibility_roots {
            let models = [MergedModel { content: source.as_bytes(), id: "model".into(), included: Some(roots.clone()) }];
            export_merged_models_with_logs(&models, &[Some(&log)], &MergedOptions::default()).map(|(text, _)| text)
        } else {
            export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).map(|(text, _)| text)
        };
        let text = match result {
            Ok(result) => result,
            Err(error) => {
                failures.push(format!("{}: export failed: {error:?}", case.name));
                continue;
            }
        };
        if case.repeat_export {
            let options = StepOptions::default();
            for run in 2..=6 {
                let repeated = export_step_with_log(source.as_bytes(), &options, &log)
                    .expect("repeated chronological export");
                assert_eq!(text, repeated.0, "{} (run {run})", case.name);
            }
        }
        let rows: BTreeMap<_, _> = text.lines().filter_map(|line| {
            let (id, text) = line.split_once('=')?;
            if !id.starts_with('#') {
                return None;
            }
            let (kind, slots) = text.strip_suffix(");")?.split_once('(')?;
            let args = ifc_lite_core::parser::split_top_level_args_str(slots);
            Some((id, (kind, args)))
        }).collect();
        let sets_of = |owner| rows.values().filter(|(kind, slots)| {
            *kind == "IFCRELDEFINESBYPROPERTIES" && references(slots[4]).any(|id| id == owner)
        }).flat_map(|(_, slots)| references(slots[5])).collect::<Vec<_>>();
        let occurrence = sets_of("#10");
        let owner_type_slot = rows.get("#50").and_then(|(_, slots)| slots.get(5)).map(|slot| slot.trim());
        let owner_type: Vec<_> = owner_type_slot.map(|slot| references(slot).collect()).unwrap_or_default();
        let members_of = |sets: &[&str]| {
            let mut result = Vec::new();
            for id in sets {
                let Some((kind, slots)) = rows.get(id) else {
                    result.push(format!("missing set {id}"));
                    continue;
                };
                let members: Vec<_> = references(slots[if *kind == "IFCPROPERTYSET" { 4 } else { 5 }]).collect();
                match members.as_slice() {
                    [] => result.push("empty".to_string()),
                    [member] if case.expected_session.is_none() => match rows.get(member) {
                        Some(("IFCPROPERTYSINGLEVALUE", slots)) => result.push(slots[2].to_string()),
                        Some(("IFCQUANTITYLENGTH", slots)) => result.push(format!(",{}", slots[3].trim().parse::<f64>().expect("quantity value"))),
                        _ => result.push(format!("missing member {member}")),
                    },
                    _ => {
                        let mut entries: Vec<_> = members.iter().map(|member| match rows.get(member) {
                            Some(("IFCPROPERTYSINGLEVALUE", slots)) if slots[3].starts_with('#') => {
                                format!("{}={}@{}", slots[0], slots[2], slots[3])
                            }
                            Some(("IFCPROPERTYSINGLEVALUE", slots)) => format!("{}={}", slots[0], slots[2]),
                            Some(("IFCQUANTITYLENGTH", slots)) => format!("{}=,{}", slots[0], slots[3].trim().parse::<f64>().expect("quantity value")),
                            Some((kind, slots)) => format!("{}={kind}({})", slots[0], slots[2]),
                            None => format!("missing member {member}"),
                        }).collect();
                        entries.sort();
                        result.push(entries.join(", "));
                    }
                }
            }
            result.sort();
            result
        };
        let sorted = |values: &[String]| { let mut copy = values.to_vec(); copy.sort(); copy };
        let got = (members_of(&occurrence), members_of(&owner_type));
        let want = (sorted(&case.occurrence), sorted(&case.owner_type));
        if let Some(names) = case.expected_session.as_ref().and_then(|s| s["setNames"].as_array()) {
            let (sets, values) = if case.expected_session.as_ref().is_some_and(|s| s["ownerKind"] == "type") {
                (&owner_type, &case.owner_type)
            } else {
                (&occurrence, &case.occurrence)
            };
            let mut named = sets.iter().filter_map(|id| {
                let (_, slots) = rows.get(id)?;
                Some((slots[2].to_string(), members_of(&[*id]).join("")))
            }).collect::<Vec<_>>();
            let mut expected = names.iter().zip(values).map(|(name, value)| {
                (format!("'{}'", name.as_str().expect("set name")), value.clone())
            }).collect::<Vec<_>>();
            named.sort();
            expected.sort();
            if named != expected {
                failures.push(format!("{}: named set contents {named:?}, expected {expected:?}", case.name));
            }
        }
        let unique = |sets: &[&str]| sets.iter().collect::<std::collections::HashSet<_>>().len() == sets.len();
        let separated = !case.isolated_occurrence || {
            let peer = sets_of("#11");
            members_of(&peer) == want.0 && peer.iter().all(|id| !occurrence.contains(id))
        };
        let kept_atoms = case.owned_source_atoms.is_empty() || {
            let ids: Vec<_> = occurrence.iter().chain(&owner_type).copied().collect();
            matches!(ids.as_slice(), [id] if rows.get(id).is_some_and(|(_, slots)| {
                case.owned_source_atoms.iter().all(|atom| references(slots[4]).any(|member| member == atom))
            }))
        };
        if got != want || !unique(&occurrence) || !unique(&owner_type) || !separated || !kept_atoms
            || case.expected_peer.as_ref().is_some_and(|peer| members_of(&sets_of("#11")) != sorted(peer))
            || case.owner_type_slot.as_deref().is_some_and(|slot| Some(slot) != owner_type_slot)
            || case.omit_records.iter().any(|id| rows.contains_key(id.as_str()))
            || case.keep_records.iter().any(|row| !text.lines().any(|line| line.starts_with(row)))
            || case.keep_guids.iter().any(|guid| text.matches(format!("'{guid}'").as_str()).count() != 1)
        {
            failures.push(format!(
                "{}: expected {want:?} and slot {:?}, got {got:?} and slot {owner_type_slot:?}\n{text}",
                case.name, case.owner_type_slot
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
