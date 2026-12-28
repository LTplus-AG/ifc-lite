// SPDX-License-Identifier: MPL-2.0
//! A value that cannot be written stops the export only if it is still there
//! once all edits of the record are applied (#15053). Twin of
//! `packages/export/src/replaced-unwritable-value.test.ts`.

use ifc_lite_export::{export_merged_models_with_logs, export_step_with_log, MergedModel, MergedOptions, MutationLog, StepOptions};
use serde_json::{json, Value};

const FILE: &str = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
    #1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);\n#2=IFCOWNERHISTORY($,$,$,$,7,$,$,1);\nENDSEC;\nEND-ISO-10303-21;\n";
const CREATED: u32 = 3;

fn edit(id: u32, kind: &str, name: &str, value: Value) -> Value {
    json!({ "id": format!("{kind}{name}"), "timestamp": 0, "modelId": "m", "type": kind, "entityId": id, "attributeName": name, "newValue": value })
}

fn place(id: u32, slot: u32, value: Value) -> Value {
    edit(id, "UPDATE_POSITIONAL_ATTRIBUTE", &format!("@{slot}"), value)
}

fn date(id: u32, value: &str) -> Value {
    edit(id, "UPDATE_ATTRIBUTE", "LastModifiedDate", json!(value))
}

fn history(date: Value) -> Value {
    json!({ "expressId": CREATED, "type": "IfcOwnerHistory", "attributes": [null, null, null, null, date, null, null, 1] })
}

fn export(created: &[Value], edits: &[&Value], merge: bool) -> std::io::Result<String> {
    let log: MutationLog = serde_json::from_value(json!({ "mutations": edits, "newEntities": created })).unwrap();
    if merge {
        let models = [MergedModel { content: FILE.as_bytes(), id: "a".into(), included: None }];
        return export_merged_models_with_logs(&models, &[Some(&log)], &MergedOptions::default()).map(|(text, _)| text);
    }
    export_step_with_log(FILE.as_bytes(), &StepOptions::default(), &log).map(|(text, _)| text)
}

#[test]
fn a_replaced_value_does_not_stop_the_export_and_one_that_stays_does_15053() {
    let flight = json!({ "expressId": CREATED, "type": "IfcStairFlight",
        "attributes": ["0OSuGGYUFyIf0LtE29OSuF", null, "Flight", null, null, null, null, null, 1e21, null, null, null, null] });
    let retype = json!({ "id": "r", "timestamp": 0, "modelId": "m", "type": "UPDATE_ENTITY_TYPE", "entityId": CREATED, "entityType": "IfcStairFlight", "predefinedType": "WINDER" });
    let cleared = "IFCOWNERHISTORY($,$,$,$,$,$,$,1)";
    // What sets the value, the later edit that replaces it, and the record then written.
    let cases = [
        ("a payload, cleared by place", vec![history(json!(1e21))], vec![], place(CREATED, 4, Value::Null), CREATED, cleared),
        ("a payload, set by name", vec![history(json!(1e21))], vec![], date(CREATED, "5"), CREATED, "IFCOWNERHISTORY($,$,$,$,5,$,$,1)"),
        ("a created record's edit by name", vec![history(json!(3))], vec![date(CREATED, "1e21")], place(CREATED, 4, Value::Null), CREATED, cleared),
        ("a source record's edit by name", vec![], vec![date(2, "1e21")], place(2, 4, Value::Null), 2, cleared),
        ("a retyped payload", vec![flight], vec![retype], place(CREATED, 8, Value::Null), CREATED,
            "IFCSTAIRFLIGHT('0OSuGGYUFyIf0LtE29OSuF',$,'Flight',$,$,$,$,$,$,$,$,$,.WINDER.)"),
    ];
    for merge in [false, true] {
        for (what, created, set, replace, id, written) in &cases {
            let edits: Vec<&Value> = set.iter().chain([replace]).collect();
            let text = export(created, &edits, merge).unwrap_or_else(|error| panic!("{what}, merge: {merge}: {error}"));
            assert!(text.contains(&format!("#{id}={written};")), "{what}, merge: {merge}: {text}");

            let error = export(created, &edits[..set.len()], merge).unwrap_err().to_string();
            assert!(error.contains("below 1e21"), "{what}, merge: {merge}: {error}");
        }
        let (other, unknown) = (place(CREATED, 7, json!(2)), edit(CREATED, "UPDATE_ATTRIBUTE", "NoSuchName", json!("5")));
        let error = export(&[history(json!(1e21))], &[&other, &unknown], merge).unwrap_err().to_string();
        assert!(error.contains("below 1e21"), "merge: {merge}: {error}");
    }
}
