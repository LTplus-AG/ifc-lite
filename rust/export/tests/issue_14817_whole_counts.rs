// SPDX-License-Identifier: MPL-2.0
//! `IfcCountMeasure` is an INTEGER in IFC4X3 and a NUMBER before it: a count is
//! written for the schema of the finished file, and a fraction that cannot stay
//! is rounded and named (#14817). Twin of
//! packages/export/src/quantity-count-value.test.ts.

use ifc_lite_export::{export_merged_models_with_logs, export_step_with_log, MergedModel, MergedOptions, MutationLog, StepOptions};
use serde_json::json;

fn file(schema: &str) -> String {
    format!("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);\n#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);\n#20=IFCPROPERTYSINGLEVALUE('Layers',$,IFCINTEGER(4),$);\n#30=IFCQUANTITYCOUNT('Holes',$,$,7,$);\nENDSEC;\nEND-ISO-10303-21;\n")
}

fn log(mutation: serde_json::Value) -> MutationLog {
    let mut mutation = mutation;
    for (key, value) in [("id", json!("m1")), ("timestamp", json!(0)), ("modelId", json!("m"))] {
        mutation[key] = value;
    }
    serde_json::from_value(json!({ "mutations": [mutation] })).unwrap()
}

fn count(value: f64) -> MutationLog {
    log(json!({ "type": "CREATE_QUANTITY", "entityId": 8, "psetName": "Qto_New", "propName": "N", "newValue": value, "quantityType": 3 }))
}

fn positional(id: u32, slot: &str, value: serde_json::Value) -> MutationLog {
    log(json!({ "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": id, "attributeName": slot, "newValue": value }))
}

fn export(from: &str, to: &str, log: &MutationLog) -> (String, Vec<String>) {
    let options = StepOptions { schema: Some(to.into()), ..Default::default() };
    let (text, stats) = export_step_with_log(file(from).as_bytes(), &options, log).unwrap();
    (text, stats.warnings)
}

const ROUNDED: &str = "Quantity 'N' in 'Qto_New' of #8 (0OSuGGYUFyIf0LtE29OSuH): 2.5 was written as 3, because this quantity holds whole numbers only.";

fn rounded(warnings: &[String]) -> Vec<&String> {
    warnings.iter().filter(|w| w.ends_with("holds whole numbers only.")).collect()
}

#[test]
fn a_count_follows_the_schema_of_the_finished_file_14817() {
    for (from, to, value, written, message) in [
        ("IFC4X3", "IFC4X3", 3.0, "3", None),
        ("IFC4X3", "IFC4X3", 2.5, "3", Some(ROUNDED)),
        ("IFC4", "IFC4X3", 2.5, "3", Some(ROUNDED)),
        ("IFC4", "IFC4", 3.0, "3.", None),
        ("IFC4", "IFC4", 2.5, "2.5", None),
        ("IFC4X3", "IFC4", 2.5, "2.5", None),
    ] {
        let (text, warnings) = export(from, to, &count(value));
        assert!(text.contains(&format!("IFCQUANTITYCOUNT('N',$,$,{written},$)")), "{from} to {to}: {text}");
        assert_eq!(rounded(&warnings), message.iter().collect::<Vec<_>>(), "{from} to {to}");
    }
}

#[test]
fn a_count_without_a_whole_number_is_refused_by_name_14817() {
    let error = export_step_with_log(file("IFC4X3").as_bytes(), &StepOptions::default(), &count(1e21)).unwrap_err().to_string();
    assert!(error.contains("quantity 'N'") && error.contains("below 1e21"), "{error}");
}

#[test]
fn a_typed_value_set_on_a_record_is_whole_and_named_14817() {
    let typed = |ty: &str, value: f64| positional(20, "@2", json!({ "typed": { "type": ty, "value": value } }));
    let message = "Attribute NominalValue of #20 (IfcPropertySingleValue): 2.5 was written as 3, because this attribute holds whole numbers only.";
    for (schema, ty, value, written, named) in [
        ("IFC4X3", "IfcCountMeasure", 3.0, "IFCCOUNTMEASURE(3)", false),
        ("IFC4X3", "IfcCountMeasure", 2.5, "IFCCOUNTMEASURE(3)", true),
        ("IFC4", "IfcCountMeasure", 2.5, "IFCCOUNTMEASURE(2.5)", false),
        // The fraction used to be cut off without a word (#14819).
        ("IFC4", "IfcInteger", 2.5, "IFCINTEGER(3)", true),
    ] {
        let (text, warnings) = export(schema, schema, &typed(ty, value));
        assert!(text.contains(&format!("#20=IFCPROPERTYSINGLEVALUE('Layers',$,{written},$);")), "{schema}: {text}");
        assert_eq!(rounded(&warnings).iter().any(|w| *w == message), named, "{schema} {ty}: {warnings:#?}");
    }
}

#[test]
fn a_count_set_by_slot_or_by_name_is_whole_14817() {
    let by_name = log(json!({ "type": "UPDATE_ATTRIBUTE", "entityId": 30, "attributeName": "CountValue", "newValue": "2.5" }));
    for (edit, given) in [(positional(30, "@3", json!(2.5)), "2.5"), (positional(30, "@3", json!("2.5")), "\"2.5\""), (by_name, "\"2.5\"")] {
        let (text, warnings) = export("IFC4X3", "IFC4X3", &edit);
        assert!(text.contains("#30=IFCQUANTITYCOUNT('Holes',$,$,3,$);"), "{text}");
        let message = format!("Attribute CountValue of #30 (IfcQuantityCount): {given} was written as 3, because this attribute holds whole numbers only.");
        assert_eq!(rounded(&warnings), [&message]);
    }
}

#[test]
fn a_count_from_1e21_set_in_its_slot_is_refused_14817() {
    let by_name = log(json!({ "type": "UPDATE_ATTRIBUTE", "entityId": 30, "attributeName": "CountValue", "newValue": "1.E21" }));
    for edit in [positional(30, "@3", json!(1e21)), positional(30, "@3", json!("1.E21")), by_name] {
        let error = export_step_with_log(file("IFC4X3").as_bytes(), &StepOptions::default(), &edit).unwrap_err().to_string();
        assert!(error.contains("Cannot write 1e+21 as a STEP INTEGER") && error.contains("below 1e21"), "{error}");
        // IFC4 holds a count as a NUMBER, so the value stands there.
        assert!(export_step_with_log(file("IFC4").as_bytes(), &StepOptions::default(), &edit).is_ok());
    }
}

#[test]
fn a_regenerated_count_property_is_whole_14817() {
    let edit = log(json!({ "type": "CREATE_PROPERTY", "entityId": 8, "psetName": "Pset_New", "propName": "N", "newValue": 2.5, "valueType": 1, "dataType": "IfcCountMeasure" }));
    let (text, warnings) = export("IFC4X3", "IFC4X3", &edit);
    assert!(text.contains("IFCPROPERTYSINGLEVALUE('N',$,IFCCOUNTMEASURE(3),$)"), "{text}");
    assert_eq!(rounded(&warnings).len(), 1, "{warnings:#?}");
    let (text, warnings) = export("IFC4", "IFC4", &edit);
    assert!(text.contains("IFCCOUNTMEASURE(2.5)") && rounded(&warnings).is_empty(), "{text}");
}

#[test]
fn a_merge_writes_a_count_for_the_merged_file_and_names_a_rounded_one_14817() {
    let property = log(json!({ "type": "CREATE_PROPERTY", "entityId": 8, "psetName": "Pset_New", "propName": "N", "newValue": 2.5, "valueType": 1, "dataType": "IfcCountMeasure" }));
    // Without a target the merged file has the schema of its first model.
    for (from, to, whole) in [
        ("IFC4X3", Some("IFC4X3"), true), ("IFC4", Some("IFC4X3"), true), ("IFC4X3", None, true),
        ("IFC4X3", Some("IFC4"), false), ("IFC4", Some("IFC4"), false), ("IFC4", None, false),
    ] {
        let source = file(from);
        let models = [MergedModel { content: source.as_bytes(), id: "a".into(), included: None }];
        let options = MergedOptions { schema: to.map(Into::into), ..Default::default() };
        let written = if whole { "3" } else { "2.5" };
        let (text, stats) = export_merged_models_with_logs(&models, &[Some(&count(2.5))], &options).unwrap();
        assert!(text.contains(&format!("IFCQUANTITYCOUNT('N',$,$,{written},$)")), "{from} to {to:?}: {text}");
        let named = whole.then(|| format!("Model \"a\": {ROUNDED}"));
        assert_eq!(rounded(&stats.warnings), named.iter().collect::<Vec<_>>(), "{from} to {to:?}");

        let (text, stats) = export_merged_models_with_logs(&models, &[Some(&property)], &options).unwrap();
        assert!(text.contains(&format!("IFCCOUNTMEASURE({written})")), "{from} to {to:?}: {text}");
        assert_eq!(rounded(&stats.warnings).len(), usize::from(whole), "{from} to {to:?}");
    }
}

#[test]
fn negative_count_by_name_or_slot_is_refused_before_rounding_14820() {
    let named = log(json!({"type":"UPDATE_ATTRIBUTE","entityId":30,"attributeName":"CountValue","newValue":"-2.5"}));
    for edit in [named, positional(30, "@3", json!(-2.5)), positional(30, "@3", json!("-2.5"))] {
        let (text, warnings) = export("IFC4X3", "IFC4X3", &edit);
        assert!(text.contains("#30=IFCQUANTITYCOUNT('Holes',$,$,7,$);"), "{text}");
        assert!(rounded(&warnings).is_empty());
        assert!(warnings.iter().any(|w| w.contains("#30") && w.contains("CountValue")
            && w.contains("-2.5 is negative") && w.contains("IfcQuantityCount")), "{warnings:?}");
    }
}
