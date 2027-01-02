// SPDX-License-Identifier: MPL-2.0
//! #15337. The TypeScript snapshot and Undo tests run this same matrix.
use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Deserialize)]
struct Sequence {
    name: String,
    index: usize,
    original: Value,
    token: String,
    edits: HashMap<char, (Value, Option<String>)>,
    prefixes: Vec<String>,
    endings: Vec<String>,
}

#[test]
fn issue_15337_save_last_writable_list_through_undo_and_redo() {
    let cases: Vec<Sequence> = serde_json::from_str(include_str!("fixtures/list_edit_sequences.json")).unwrap();
    for case in cases {
        let line = |id: u32, token: &str| {
            let mut args = ["$"; 8];
            args[case.index] = token;
            format!("#{id}=IFCPERSON({});", args.join(","))
        };
        let file = format!("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n", line(50, &case.token));
        let mut args = vec![Value::Null; 8];
        args[case.index] = case.original.clone();
        for prefix in &case.prefixes {
            for end in &case.endings {
                let order = format!("{prefix}{end}");
                let ops: Vec<char> = order.chars().collect();
                let n = ops.len();
                for (active, total) in (1..=n).map(|k| (k, k))
                    .chain((0..n).rev().map(|k| (k, n))).chain((1..=n).map(|k| (k, n))) {
                    let mut rows = Vec::new();
                    for (i, op) in ops[..total].iter().enumerate() {
                        let input = &case.edits[op].0;
                        let (kind, name) = if input.is_string() && *op != 'S' {
                            ("UPDATE_ATTRIBUTE", case.name.clone())
                        } else {
                            ("UPDATE_POSITIONAL_ATTRIBUTE", format!("@{}", case.index))
                        };
                        for id in [50, 51] {
                            let mut row = json!({"type":kind,"entityId":id,"attributeName":name,"newValue":input});
                            if i >= active { row["undone"] = json!(true); }
                            rows.push(row);
                        }
                    }
                    let log = MutationLog::from_json(&json!({
                        "newEntities":[{"expressId":51,"type":"IfcPerson","attributes":args}],
                        "mutations":rows
                    }).to_string()).unwrap();
                    let (out, stats) = export_step_with_log(file.as_bytes(), &StepOptions::default(), &log).unwrap();
                    let expected = ops[..active].iter().rev().find_map(|op| case.edits[op].1.as_deref()).unwrap_or(&case.token);
                    let refused = active > 0 && case.edits[&ops[active - 1]].1.is_none();
                    for id in [50, 51] {
                        let wanted = line(id, expected);
                        assert!(out.lines().any(|s| s == wanted), "{order} {active}/{total}: expected {wanted} in {out}");
                        let warning = format!("#{id}: attribute {} not written", case.name);
                        assert_eq!(stats.warnings.iter().filter(|s| s.contains(&warning)).count(), usize::from(refused),
                            "{order} {active}/{total} #{id}: {:?}", stats.warnings);
                    }
                }
            }
        }
    }
}

#[test]
fn issue_15337_list_follows_its_name_when_the_class_changes() {
    let case: Value = serde_json::from_str(include_str!("fixtures/list_edit_retype.json")).unwrap();
    let file = format!("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        case["source"].as_str().unwrap());
    for variant in case["cases"].as_array().unwrap() {
        let mut edits = case["edits"].as_array().unwrap().clone();
        edits.extend_from_slice(variant["after"].as_array().unwrap());
        let log = MutationLog::from_json(&json!({"mutations":edits}).to_string()).unwrap();
        let (out, stats) = export_step_with_log(file.as_bytes(), &StepOptions::default(), &log).unwrap();
        assert!(out.lines().any(|s| s == variant["expected"].as_str().unwrap()), "{variant}: {out}");
        assert_eq!(stats.warnings.iter().filter(|s| s.contains("RelatedObjects not written")).count(), 1);
    }
}
