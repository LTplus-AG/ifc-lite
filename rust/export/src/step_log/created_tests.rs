// SPDX-License-Identifier: MPL-2.0
//! An attribute set by name on a created record goes to the attribute of that
//! name in the schema of the file, or is named in the warnings (#15028).
//! Twin of `packages/export/src/named-attribute-slot.test.ts`.

use serde_json::{json, Value};

use super::super::attrs::schema_names;
use super::super::lines::split_args;
use crate::generated::step_log_tables::{NONE, SELECT_LEAVES, SELECT_SLOTS, SLOT_ROWS};
use crate::{export_merged_models_with_logs, export_step_with_log, MergedModel, MergedOptions, MutationLog, StepOptions};

const SCHEMAS: [&str; 3] = ["IFC2X3", "IFC4", "IFC4X3"];
const FIRST: usize = 100;

/// A record to create: its class, its attributes, and the one set by name afterwards.
struct Case {
    class: String,
    attributes: Vec<Value>,
    name: &'static str,
    value: String,
}

/// The created records as `schema` writes them, by id, and the warnings, alone or in a merge.
fn export(schema: &str, cases: &[Case], merge: bool) -> (Vec<Option<String>>, Vec<String>) {
    let numbered = || cases.iter().enumerate().map(|(i, case)| (FIRST + i, case));
    // An IFC2X3 file leaves out a grid placement nothing names, so each one is named here.
    let users: String = numbered().filter(|(_, case)| case.class == "IFCGRIDPLACEMENT").enumerate()
        .map(|(i, (id, _))| format!("#{}=IFCRELCONNECTSELEMENTS('g',$,$,$,#{id},#{id},#{id});\n", 2 + i)).collect();
    let file = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);\n{users}ENDSEC;\nEND-ISO-10303-21;\n"
    );
    let log: MutationLog = serde_json::from_value(json!({
        "mutations": numbered().map(|(id, case)| json!({
            "id": format!("m{id}"), "timestamp": 0, "modelId": "m", "type": "UPDATE_ATTRIBUTE",
            "entityId": id, "attributeName": case.name, "newValue": case.value,
        })).collect::<Vec<_>>(),
        "newEntities": numbered().map(|(id, case)| json!({ "expressId": id, "type": case.class, "attributes": case.attributes })).collect::<Vec<_>>(),
    })).unwrap();
    let (text, warnings) = if merge {
        let models = [MergedModel { content: file.as_bytes(), id: "a".into(), included: None }];
        let (text, stats) = export_merged_models_with_logs(&models, &[Some(&log)], &MergedOptions::default()).unwrap();
        (text, stats.warnings)
    } else {
        let (text, stats) = export_step_with_log(file.as_bytes(), &StepOptions::default(), &log).unwrap();
        (text, stats.warnings)
    };
    let args = |id: usize| {
        let line = text.lines().find_map(|line| line.strip_prefix(&format!("#{id}=")))?;
        Some(line.split_once('(')?.1.strip_suffix(");")?.to_string())
    };
    (numbered().map(|(id, _)| args(id)).collect(), warnings)
}

/// An unambiguous value for `(upper, index)` in `schema`: a bare `"7"` for
/// ordinary slots and single-measure SELECTs, or a qualified member token when
/// the slot is an ambiguous SELECT of measures (#14985).
fn test_value(upper: &str, index: usize, schema: usize) -> String {
    let bit = 1u8 << schema;
    if let Some(select) = SELECT_SLOTS
        .iter()
        .find(|r| r.0 == upper && usize::from(r.1) == index && (r.3 & bit) != 0)
        .map(|r| r.2)
    {
        let reals: Vec<&str> = SELECT_LEAVES
            .iter()
            .filter(|r| r.0 == select && (r.3 & bit) != 0 && r.2 == "REAL")
            .map(|r| r.1)
            .collect();
        if reals.len() > 1 {
            return format!("{}(7.)", reals[0].to_ascii_uppercase());
        }
    }
    "7".to_string()
}

/// Every attribute of every class whose attributes are not in the same order in all schemas that have it.
fn reordered(schema: usize) -> Vec<Case> {
    let declared = |lists: &[u16; 7], schema: usize| lists[4 + schema] != NONE;
    let mut cases = Vec::new();
    for (upper, lists, _) in SLOT_ROWS {
        let names = |schema: usize| schema_names(upper, SCHEMAS[schema]);
        let differs = (0..3).any(|other| declared(lists, schema) && declared(lists, other) && names(other) != names(schema));
        if differs {
            cases.extend(names(schema).iter().enumerate().map(|(index, name)| Case {
                class: (*upper).to_string(),
                attributes: vec![Value::Null; names(schema).len()],
                name,
                value: test_value(upper, index, schema),
            }));
        }
    }
    cases
}

#[test]
fn a_named_edit_of_a_created_record_goes_to_that_attribute_15028() {
    for (schema, label) in SCHEMAS.iter().enumerate() {
        let cases = reordered(schema);
        assert!(cases.len() > 100, "{label}: {} cases", cases.len());
        for merge in [false, true] {
            let (lines, warnings) = export(label, &cases, merge);
            let wrong: Vec<String> = cases.iter().zip(&lines).filter_map(|(case, line)| {
                let place = schema_names(&case.class, label).iter().position(|name| *name == case.name)?;
                let written = line.as_deref().and_then(split_args).unwrap_or_default();
                let set: Vec<usize> = written.iter().enumerate().filter(|(_, token)| *token != "$").map(|(index, _)| index).collect();
                (set != [place]).then(|| format!("{}.{}: {line:?}, not in {place}", case.class, case.name))
            }).collect();
            assert!(wrong.is_empty(), "{label}, merge: {merge}: {} of {}: {wrong:#?}", wrong.len(), cases.len());
            assert!(!warnings.iter().any(|w| w.contains("not written")), "{label}, merge: {merge}: {warnings:#?}");
        }
    }
}

#[test]
fn a_name_the_class_does_not_have_is_named_15028() {
    let task = || vec![json!("1000000000000000000001"), Value::Null, json!("New"), Value::Null, Value::Null, json!("T"), Value::Null, Value::Null, json!(false), json!(4)];
    for (schema, class, attributes, written) in [
        ("IFC2X3", "IfcTask", task(), "'1000000000000000000001',$,'New',$,$,'T',$,$,.F.,4"),
        ("IFC4", "IfcWall", vec![Value::Null; 9], "$,$,$,$,$,$,$,$,$"),
        ("IFC4X3", "IfcWall", vec![Value::Null; 9], "$,$,$,$,$,$,$,$,$"),
    ] {
        for merge in [false, true] {
            let cases = [Case { class: class.into(), attributes: attributes.clone(), name: "LongDescription", value: "text".into() }];
            let (lines, warnings) = export(schema, &cases, merge);
            assert_eq!(lines, [Some(written.to_string())], "{schema}, merge: {merge}");
            let model = if merge { "Model \"a\": " } else { "" };
            let expected = format!("{model}entity #{FIRST}: attribute LongDescription not written - \"text\" has no place, because {class} has no such attribute in {schema}");
            assert_eq!(warnings.iter().filter(|w| w.contains("not written")).collect::<Vec<_>>(), [&expected], "{schema}, merge: {merge}");
        }
    }
}
