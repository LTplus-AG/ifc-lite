// SPDX-License-Identifier: MPL-2.0
//! Shared IFC4.3 stratum alias witnesses for the Rust and TypeScript STEP writers (#15337).

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Fixture {
    schema: String,
    classes: Vec<String>,
    source: Vec<String>,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    description: String,
    edits: Vec<Value>,
}

#[test]
fn issue_15337_last_description_write_wins_for_stratum_aliases() {
    let fixture: Fixture = serde_json::from_str(include_str!("fixtures/stratum_attribute_order.json"))
        .expect("shared fixture parses");
    let options = StepOptions {
        schema: Some(fixture.schema),
        ..StepOptions::default()
    };
    for class in fixture.classes {
        let source = fixture.source.join("\n").replace("=CLASS(", &format!("={class}("));
        for case in &fixture.cases {
            let log = MutationLog::from_json(&serde_json::json!({ "mutations": case.edits }).to_string())
                .expect("edits parse");
            let (content, _) = export_step_with_log(source.as_bytes(), &options, &log).expect("export succeeds");
            let row = content.lines().find(|line| line.starts_with("#50=")).expect("stratum survives");
            assert!(
                row.contains(&format!(",'Stratum','{}',", case.description)),
                "{class}: newest Description {} missing from {row}",
                case.description
            );
        }
    }
}

#[test]
fn issue_15337_last_attribute_edit_wins_across_log_spellings() {
    let source = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#50=IFCWALL('0Wall00000000000000050',$,'Wall','As drawn',$,$,$,$,$);\n\
ENDSEC;\nEND-ISO-10303-21;\n";
    for (positional, positional_step) in [(serde_json::json!("Peer text"), "'Peer text'"), (serde_json::Value::Null, "$")] {
        let named = serde_json::json!({"type":"UPDATE_ATTRIBUTE","entityId":50,"attributeName":"Description","newValue":"My newer text"});
        let by_slot = serde_json::json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":50,"attributeName":"@3","newValue":positional});
        for (edits, expected) in [([by_slot.clone(), named.clone()], "'My newer text'"), ([named, by_slot], positional_step)] {
            let log = MutationLog::from_json(&serde_json::json!({"mutations": edits}).to_string()).expect("log parses");
            let (out, _) = export_step_with_log(source, &StepOptions::default(), &log).expect("export succeeds");
            let row = format!("#50=IFCWALL('0Wall00000000000000050',$,'Wall',{expected},$,$,$,$,$);");
            assert!(out.lines().any(|line| line == row), "{out}");
        }
    }
}

#[test]
fn issue_15337_named_ref_list_wraps_single_ref_and_refuses_invalid_list() {
    let source = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#11=IFCEXTRUDEDAREASOLID($,$,$,1.);\n\
#14=IFCSURFACESTYLE('Old',.BOTH.,());\n\
#15=IFCSTYLEDITEM(#11,(#14),$);\n\
#18=IFCSURFACESTYLE('New',.BOTH.,());\n\
ENDSEC;\nEND-ISO-10303-21;\n";
    for (input, expected_styles) in [("#0018", "(#18)"), ("(#14, #0018)", "(#14,#18)")] {
        let log = MutationLog::from_json(&serde_json::json!({
            "mutations": [{"type":"UPDATE_ATTRIBUTE","entityId":15,"attributeName":"Styles","newValue":input}]
        }).to_string()).expect("log parses");
        let (out, stats) = export_step_with_log(source, &StepOptions::default(), &log).expect("export succeeds");
        assert!(out.lines().any(|line| line == format!("#15=IFCSTYLEDITEM(#11,{expected_styles},$);")), "{out}");
        assert!(stats.warnings.is_empty(), "{:?}", stats.warnings);
    }
    let bad = MutationLog::from_json(&serde_json::json!({
        "mutations": [{"type":"UPDATE_ATTRIBUTE","entityId":15,"attributeName":"Styles","newValue":"not-a-list"}]
    }).to_string()).expect("log parses");
    let (out, stats) = export_step_with_log(source, &StepOptions::default(), &bad).expect("export succeeds");
    assert!(out.lines().any(|line| line == "#15=IFCSTYLEDITEM(#11,(#14),$);"), "{out}");
    assert!(stats.warnings.iter().any(|w| w.contains("not a valid STEP reference list")), "{:?}", stats.warnings);
}

#[test]
fn issue_15337_named_styles_in_a_mixed_select_keep_the_list() {
    for schema in ["IFC2X3", "IFC4"] {
        let source = format!("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n\
#14=IFCSURFACESTYLE('Old',.BOTH.,());\n\
#16=IFCPRESENTATIONSTYLEASSIGNMENT((#14));\n\
#18=IFCSURFACESTYLE('New',.BOTH.,());\n\
ENDSEC;\nEND-ISO-10303-21;\n");
        let options = StepOptions { schema: Some(schema.to_string()), ..StepOptions::default() };
        for input in ["#18", "(#18)"] {
            let log = MutationLog::from_json(&serde_json::json!({"mutations":[
                {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":16,"attributeName":"@0","newValue":["#14","#18"]},
                {"type":"UPDATE_ATTRIBUTE","entityId":16,"attributeName":"Styles","newValue":input}
            ]}).to_string()).unwrap();
            let (out, stats) = export_step_with_log(source.as_bytes(), &options, &log).unwrap();
            assert!(out.contains("#16=IFCPRESENTATIONSTYLEASSIGNMENT((#18));"), "{out}");
            assert!(!stats.warnings.iter().any(|w| w.contains("Styles")), "{:?}", stats.warnings);
        }
    }
}

#[test]
fn issue_15337_schema_fallback_and_list_clears() {
    #[derive(Deserialize)]
    struct Edit {
        schemas: Vec<String>,
        record: String,
        name: String,
        before: String,
        inputs: Vec<String>,
        after: Option<String>,
    }
    let cases: Vec<Edit> = serde_json::from_str(include_str!("fixtures/aggregate_edit_cases.json")).unwrap();
    for edit in cases {
        let line = |token: &str| format!("#50={};", edit.record.replace('@', token));
        for schema in edit.schemas {
            let source = format!("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n", line(&edit.before));
            for input in &edit.inputs {
                let log = MutationLog::from_json(&serde_json::json!({"mutations":[
                    {"type":"UPDATE_ATTRIBUTE","entityId":50,"attributeName":edit.name,"newValue":input}
                ]}).to_string()).unwrap();
                let (out, stats) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
                let expected = line(edit.after.as_deref().unwrap_or(&edit.before));
                assert!(out.lines().any(|row| row == expected), "{schema} {input}: {out}");
                let refusal = format!("#50: attribute {} not written", edit.name);
                assert_eq!(stats.warnings.iter().filter(|w| w.contains(&refusal)).count(), usize::from(edit.after.is_none()), "{schema} {input}: {:?}", stats.warnings);
            }
        }
    }
}

#[test]
fn issue_15337_refused_scalar_keeps_the_other_spelling_and_warns_once() {
    let file = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#50=IFCEXTRUDEDAREASOLID(#1,$,#2,1.);\nENDSEC;\nEND-ISO-10303-21;\n";
    let named = |v: &str| serde_json::json!({"type":"UPDATE_ATTRIBUTE","entityId":50,"attributeName":"Depth","newValue":v});
    let slot = |v: Value| serde_json::json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":50,"attributeName":"@3","newValue":v});
    let check = |edits: &[Value], expected: &str, refused: Option<&str>| {
        let log = MutationLog::from_json(&serde_json::json!({"mutations":edits}).to_string()).unwrap();
        let (out, stats) = export_step_with_log(file, &StepOptions::default(), &log).unwrap();
        let row = format!("#50=IFCEXTRUDEDAREASOLID(#1,$,#2,{expected});");
        assert!(out.contains(&row), "{edits:?}: {out}");
        let warnings: Vec<_> = stats.warnings.iter().filter(|s| s.contains("Depth not written")).collect();
        assert_eq!(warnings.len(), usize::from(refused.is_some()), "{edits:?}: {warnings:?}");
        if let Some(text) = refused {
            assert!(warnings[0].contains(text), "{edits:?}: {warnings:?}");
        }
    };
    for [first, second, third] in [
        [slot(Value::from(2)), named("bad"), slot(Value::from("bad2"))],
        [named("2"), slot(Value::from("bad")), named("bad2")],
        [slot(Value::from(2)), slot(Value::from("bad")), named("bad2")],
        [named("2"), named("bad"), slot(Value::from("bad2"))],
    ] {
        let mut edits = vec![first, second];
        check(&edits, "2.", Some("bad"));
        edits.push(third);
        check(&edits, "2.", Some("bad2"));
        for replacement in [named("3"), slot(Value::from(3))] {
            edits.push(replacement);
            check(&edits, "3.", None);
            edits.pop();
        }
    }
}

#[test]
fn issue_15337_refused_list_preserves_the_live_predefined_set_guard() {
    let file = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#10=IFCDOORTYPE('0DoorType0000000000010',$,'Door',$,$,(#20),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,.F.,$);\n\
#20=IFCPROPERTYSET('0Ordinary0000000000020',$,'Other',$,(#21));\n\
#21=IFCPROPERTYSINGLEVALUE('Keep',$,IFCREAL(1.),$);\n\
#30=IFCDOORLININGPROPERTIES('0DoorLiningGlobalId030',$,'Lining',$,0.1,0.05,$,$,$,$,$,$,$,$,$,$,$);\n\
ENDSEC;\nEND-ISO-10303-21;\n";
    for first in [
        serde_json::json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":10,"attributeName":"@5","newValue":["#30"]}),
        serde_json::json!({"type":"UPDATE_ATTRIBUTE","entityId":10,"attributeName":"HasPropertySets","newValue":"#30"}),
    ] {
        let log = MutationLog::from_json(&serde_json::json!({"mutations":[first,
            {"type":"UPDATE_ATTRIBUTE","entityId":10,"attributeName":"HasPropertySets","newValue":"bad"},
            {"type":"UPDATE_PROPERTY","entityId":10,"psetName":"Lining","propName":"LiningDepth","newValue":4,"valueType":1}
        ]}).to_string()).unwrap();
        let err = export_step_with_log(file, &StepOptions::default(), &log).expect_err("the live lining is read-only");
        assert!(err.to_string().contains("Cannot edit \"Lining\": it is a predefined property set"), "{err}");
    }
}
