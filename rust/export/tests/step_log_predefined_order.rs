// SPDX-License-Identifier: MPL-2.0
//! #15380. Replay old journals too, without any fields added for undo.
use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};
use serde_json::json;

fn save(order: &str) -> (String, Vec<String>) {
    let source = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#20=IFCWALL('0GUID00000000000000020',$,'Wall',$,$,$,$,$,.STANDARD.);\nENDSEC;\nEND-ISO-10303-21;\n";
    let mutations: Vec<_> = order.chars().map(|edit| match edit {
        'A' => json!({"type":"UPDATE_ATTRIBUTE","entityId":20,"attributeName":"PredefinedType","newValue":"ROOF"}),
        'T' => json!({"type":"UPDATE_ENTITY_TYPE","entityId":20,"entityType":"IfcSlab","predefinedType":"BASESLAB"}),
        'F' => json!({"type":"UPDATE_ENTITY_TYPE","entityId":20,"entityType":"IfcSlab","predefinedType":"FLOOR"}),
        'C' => json!({"type":"UPDATE_ENTITY_TYPE","entityId":20,"entityType":"IfcSlab","predefinedType":null}),
        'X' => json!({"type":"UPDATE_ENTITY_TYPE","entityId":20,"entityType":"IfcColumn"}),
        _ => unreachable!(),
    }).collect();
    let log = MutationLog::from_json(&json!({"mutations": mutations}).to_string()).unwrap();
    let (file, stats) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
    (file.lines().find(|s| s.starts_with("#20=")).unwrap().to_string(), stats.warnings)
}

#[test]
fn last_explicit_choice_survives_replay_15380() {
    // The journal sent on undo contains just the live prefix. Redo includes the next row again.
    for (order, expected) in [
        ("AT", "BASESLAB"), ("TA", "ROOF"), ("AC", "ROOF"), ("CA", "ROOF"),
        ("TC", "BASESLAB"), ("CT", "BASESLAB"), ("ATC", "BASESLAB"), ("ACT", "BASESLAB"),
        ("TAC", "ROOF"), ("TCA", "ROOF"), ("CAT", "BASESLAB"), ("CTA", "ROOF"),
        ("T", "BASESLAB"), ("TF", "FLOOR"),
    ] {
        let (line, warnings) = save(order);
        assert_eq!(line, format!("#20=IFCSLAB('0GUID00000000000000020',$,'Wall',$,$,$,$,$,.{expected}.);"), "{order}");
        assert!(!warnings.iter().any(|s| s.contains("PredefinedType")), "{warnings:?}");
    }
    assert!(save("").0.ends_with(",.STANDARD.);"));
}

#[test]
fn unsupported_carried_choice_is_reported_15380() {
    for (order, value) in [("AX", "ROOF"), ("TX", "BASESLAB")] {
        let (line, warnings) = save(order);
        assert!(!line.contains(value), "{line}");
        assert!(warnings.iter().any(|s| s.contains("#20") && s.contains("PredefinedType") && s.contains(value)), "{warnings:?}");
    }
}
