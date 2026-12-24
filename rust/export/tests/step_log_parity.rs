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
    #[serde(default, rename = "renameWarnings")]
    rename_warnings: Option<Vec<String>>,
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
        if let Some(expected_rename) = &case.rename_warnings {
            let got_rename: Vec<String> = stats.warnings.iter().filter(|w| w.starts_with("Renamed set ")).cloned().collect();
            assert_eq!(&got_rename, expected_rename, "{}", case.name);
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

/// #15089 Step 1: Rust rename warnings match TS `computeSetClaims`, type-object
/// `HasPropertySets`-before-`rels_of` order, and skip tombstoned sibling sets.
#[test]
fn set_rename_warning_same_name_type_order_and_tombstone_15089() {
    let source = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);\n\
#30=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);\n\
#33=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Dup',$,(#30));\n\
#34=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#8),#33);\n\
#35=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('b'),$);\n\
#36=IFCPROPERTYSET('1ownSetGlobalId0000002',$,'Pset_Dup',$,(#35));\n\
#37=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000002',$,$,$,(#8),#36);\n\
#40=IFCPROPERTYSINGLEVALUE('Own',$,IFCLABEL('o'),$);\n\
#41=IFCPROPERTYSET('1typeOwnSetGuid0000001',$,'Pset_TypeDup',$,(#40));\n\
#42=IFCWALLTYPE('1typeObjGlobalId000001',$,'WallType',$,$,(#41),$,$,$,.STANDARD.);\n\
#43=IFCPROPERTYSINGLEVALUE('Rel',$,IFCLABEL('r'),$);\n\
#44=IFCPROPERTYSET('1typeRelSetGuid0000001',$,'Pset_TypeDup',$,(#43));\n\
#45=IFCRELDEFINESBYPROPERTIES('1typeRelLinkId00000001',$,$,$,(#42),#44);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    let rename_warnings = |log_json: &str| -> Vec<String> {
        let log = MutationLog::from_json(log_json).expect("log parses");
        let (_, stats) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).expect("export succeeds");
        stats.warnings.into_iter().filter(|w| w.starts_with("Renamed set ")).collect()
    };

    // 1. Type object: `HasPropertySets` (#41) precedes `rels_of` (#44), so a new unclaimed property
    // `Extra` belongs to #41: renaming #44 emits 0 warnings, renaming #41 emits 1 warning.
    assert_eq!(
        rename_warnings(r#"{"mutations":[
            {"type":"CREATE_PROPERTY","entityId":42,"psetName":"Pset_TypeDup","propName":"Extra","newValue":"x","valueType":0},
            {"type":"UPDATE_ATTRIBUTE","entityId":44,"attributeName":"Name","newValue":"Pset_TypeRelRenamed"}
        ]}"#),
        Vec::<String>::new(),
    );
    assert_eq!(
        rename_warnings(r#"{"mutations":[
            {"type":"CREATE_PROPERTY","entityId":42,"psetName":"Pset_TypeDup","propName":"Extra","newValue":"x","valueType":0},
            {"type":"UPDATE_ATTRIBUTE","entityId":41,"attributeName":"Name","newValue":"Pset_TypeOwnRenamed"}
        ]}"#),
        vec!["Renamed set \"Pset_TypeDup\" (#41) to \"Pset_TypeOwnRenamed\", leaving pending edits (Extra) on #42 under \"Pset_TypeDup\"."],
    );

    // 2. Tombstoned sibling (#33) is skipped so live #36 becomes first_id and owns new property `Extra`.
    assert_eq!(
        rename_warnings(r#"{"mutations":[
            {"type":"DELETE_ENTITY","entityId":33},
            {"type":"CREATE_PROPERTY","entityId":8,"psetName":"Pset_Dup","propName":"Extra","newValue":"x","valueType":0},
            {"type":"UPDATE_ATTRIBUTE","entityId":36,"attributeName":"Name","newValue":"Pset_LiveRenamed"}
        ]}"#),
        vec!["Renamed set \"Pset_Dup\" (#36) to \"Pset_LiveRenamed\", leaving pending edits (Extra) on #8 under \"Pset_Dup\"."],
    );
}
