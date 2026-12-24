// SPDX-License-Identifier: MPL-2.0
//! Text that is no number is refused in an attribute that holds whole numbers,
//! as in a REAL one: the attribute keeps its value and a warning names the edit
//! (#15053). Twin of `packages/export/src/text-in-number-attribute.test.ts`.

use ifc_lite_export::{export_merged_models_with_logs, export_step_with_log, MergedModel, MergedOptions, MutationLog, StepOptions};
use serde_json::{json, Value};

fn file(schema: &str, count: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);\n#2=IFCOWNERHISTORY($,$,$,$,7,$,$,1);\n#3=IFCQUANTITYCOUNT('N',$,$,{count},$);\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// Every named edit sets `value`: on the two records of the file and on two created ones.
const EDITS: [(u32, &str); 4] = [(2, "LastModifiedDate"), (4, "LastModifiedDate"), (3, "CountValue"), (5, "CountValue")];

fn export(schema: &str, count: &str, value: &str, merge: bool) -> (String, Vec<String>) {
    let edits: Vec<Value> = EDITS
        .iter()
        .map(|(id, name)| json!({ "id": format!("m{id}"), "timestamp": 0, "modelId": "m", "type": "UPDATE_ATTRIBUTE", "entityId": id, "attributeName": name, "newValue": value }))
        .collect();
    let log: MutationLog = serde_json::from_value(json!({ "mutations": edits, "newEntities": [
        { "expressId": 4, "type": "IfcOwnerHistory", "attributes": [null, null, null, null, 7, null, null, 1] },
        { "expressId": 5, "type": "IfcQuantityCount", "attributes": ["C", null, null, 4, null] },
    ] }))
    .unwrap();
    let content = file(schema, count);
    if merge {
        let models = [MergedModel { content: content.as_bytes(), id: "a".into(), included: None }];
        let options = MergedOptions { schema: Some(schema.into()), ..Default::default() };
        let (text, stats) = export_merged_models_with_logs(&models, &[Some(&log)], &options).unwrap();
        return (text, stats.warnings);
    }
    let options = StepOptions { schema: Some(schema.into()), ..Default::default() };
    let (text, stats) = export_step_with_log(content.as_bytes(), &options, &log).unwrap();
    (text, stats.warnings)
}

#[test]
fn text_is_refused_and_a_number_or_no_value_is_written_15053() {
    // The schema, the count in the file, the value set, then the date and the count written; `None` is a refusal.
    let cases = [
        ("IFC4", "4.", "many", None),
        ("IFC4", "$", "many", None),
        ("IFC4X3", "4", "many", None),
        ("IFC4X3", "4", "#1", None),
        ("IFC4X3", "4", "NaN", None),
        ("IFC4", "4.", "Infinity", None),
        ("IFC4X3", "4", ".T.", None),
        ("IFC4", "4.", "3", Some(("3", "3."))),
        ("IFC4", "$", "3", Some(("3", "3."))),
        ("IFC4X3", "$", " 3 ", Some(("3", "3"))),
        ("IFC4", "4.", "2.5", Some(("3", "2.5"))),
        ("IFC4X3", "4", "2.5", Some(("3", "3"))),
        ("IFC4", "4.", "$", Some(("$", "$"))),
        ("IFC4X3", "4", "*", Some(("*", "*"))),
        ("IFC4X3", "4", "", Some(("$", "$"))),
    ];
    for merge in [false, true] {
        for (schema, count, value, written) in cases {
            let what = format!("{schema}, count {count}, set to {value:?}, merge: {merge}");
            let (text, warnings) = export(schema, count, value, merge);
            let (date, number) = written.unwrap_or(("7", count));
            for id in [2, 4] {
                assert!(text.contains(&format!("#{id}=IFCOWNERHISTORY($,$,$,$,{date},$,$,1);")), "{what}: {text}");
            }
            assert!(text.contains(&format!("#3=IFCQUANTITYCOUNT('N',$,$,{number},$);")), "{what}: {text}");
            let created = text.split("IFCQUANTITYCOUNT('C',$,$,").nth(1).and_then(|rest| rest.split(',').next()).unwrap();
            let expected = written.map_or("4", |(_, number)| number);
            match expected.parse::<f64>() {
                Ok(expected) => assert_eq!(created.parse::<f64>().ok(), Some(expected), "{what}: {text}"),
                Err(_) => assert_eq!(created, expected, "{what}: {text}"),
            }

            let refused: Vec<&String> = warnings.iter().filter(|w| w.contains("not written")).collect();
            assert_eq!(refused.len(), if written.is_none() { 4 } else { 0 }, "{what}: {warnings:?}");
            for (id, name) in EDITS.iter().filter(|_| written.is_none()) {
                let message = format!("entity #{id}: attribute {name} not written - {} is not a number and the slot holds numbers only", json!(value));
                assert!(refused.iter().any(|w| w.ends_with(&message)), "{what}: {message}: {warnings:?}");
            }
        }
    }
}
