// SPDX-License-Identifier: MPL-2.0
//! The export names each value it did not write as given and each edit it
//! refused, and names nothing the finished file does not hold (#15019). Twin of
//! packages/export/src/rounded-records.test.ts.

use ifc_lite_export::{export_merged_models_with_logs, export_step_with_log, MergedModel, MergedOptions, MutationLog, StepOptions};
use serde_json::{json, Value};

fn file(schema: &str) -> String {
    format!("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);\n#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);\n#20=IFCPROPERTYSINGLEVALUE('Layers',$,IFCINTEGER(4),$);\n#40=IFCQUANTITYLENGTH('Length',$,$,2.,$);\nENDSEC;\nEND-ISO-10303-21;\n")
}

fn log(mutation: Value, new_entities: Value) -> MutationLog {
    let mut mutations = vec![];
    if let Value::Object(mut fields) = mutation {
        fields.extend([("id".into(), json!("m1")), ("timestamp".into(), json!(0)), ("modelId".into(), json!("m"))]);
        mutations.push(Value::Object(fields));
    }
    serde_json::from_value(json!({ "mutations": mutations, "newEntities": new_entities })).unwrap()
}

fn typed(ty: &str, value: Value) -> Value {
    json!({ "typed": { "type": ty, "value": value } })
}

fn layers(value: Value) -> MutationLog {
    log(json!({ "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 20, "attributeName": "@2", "newValue": typed("IfcInteger", value) }), json!([]))
}

/// IFC2X3 has no `IfcPositiveInteger`, so a conversion drops the cells.
fn table_row() -> MutationLog {
    let cells = json!([typed("IfcInteger", json!(2.5)), typed("IfcPositiveInteger", json!(4))]);
    log(Value::Null, json!([{ "expressId": 50, "type": "IfcTableRow", "attributes": [cells, false] }]))
}

fn export(from: &str, to: &str, log: &MutationLog) -> (String, Vec<String>) {
    let options = StepOptions { schema: Some(to.into()), ..Default::default() };
    let (text, stats) = export_step_with_log(file(from).as_bytes(), &options, log).unwrap();
    (text, stats.warnings)
}

fn about<'w>(warnings: &'w [String], words: &str) -> Vec<&'w String> {
    warnings.iter().filter(|warning| warning.contains(words)).collect()
}

#[test]
fn an_integer_property_without_a_whole_number_is_named_15019() {
    let property = |value: Value| log(json!({ "type": "CREATE_PROPERTY", "entityId": 8, "psetName": "Pset_New", "propName": "N", "newValue": value, "valueType": 2 }), json!([]));
    for (value, shown) in [(json!(1e21), Some("1e+21")), (json!("many"), Some("\"many\"")), (Value::Null, None)] {
        let (text, warnings) = export("IFC4", "IFC4", &property(value));
        assert!(text.contains("IFCPROPERTYSINGLEVALUE('N',$,$,$)"), "{text}");
        let message = shown.map(|given| format!("Property 'N' in 'Pset_New' of #8 (0OSuGGYUFyIf0LtE29OSuH): {given} cannot be written as a whole number, so the property was written without a value."));
        assert_eq!(about(&warnings, "'Pset_New'"), message.iter().collect::<Vec<_>>());
    }
}

#[test]
fn a_changed_decimal_text_is_named_15019() {
    for (given, digits, named) in [("1.00000000000000001", "1", true), ("1.000", "1", false), ("12e1", "120", false)] {
        let (text, warnings) = export("IFC4", "IFC4", &layers(json!(given)));
        assert!(text.contains(&format!("#20=IFCPROPERTYSINGLEVALUE('Layers',$,IFCINTEGER({digits}),$);")), "{text}");
        let message = format!("Attribute NominalValue of #20 (IfcPropertySingleValue): \"{given}\" was written as {digits}, because this attribute holds whole numbers only.");
        assert_eq!(about(&warnings, "was written as"), if named { vec![&message] } else { vec![] });
    }
}

#[test]
fn a_value_that_the_conversion_drops_is_not_named_15019() {
    let (text, warnings) = export("IFC4", "IFC4", &table_row());
    assert!(text.contains("IFCTABLEROW((IFCINTEGER(3),IFCPOSITIVEINTEGER(4)),.F.)"), "{text}");
    assert_eq!(about(&warnings, "was written as 3").len(), 1, "{warnings:#?}");

    let (text, warnings) = export("IFC4", "IFC2X3", &table_row());
    assert!(text.contains("IFCTABLEROW($,.F.)"), "{text}");
    assert_eq!(about(&warnings, "was written as"), Vec::<&String>::new());
    // One that stays is named.
    let (text, warnings) = export("IFC4", "IFC4X3", &layers(json!(2.5)));
    assert!(text.contains("IFCINTEGER(3)"), "{text}");
    assert_eq!(about(&warnings, "was written as 3").len(), 1, "{warnings:#?}");
}

fn merge(schema: &str, logs: [Option<&MutationLog>; 2], included: Option<Vec<u32>>) -> (String, Vec<String>) {
    let source = file("IFC4");
    // The second model is another file: with the same GlobalIds the merge would unify them.
    let other = source.replace("0OSu", "1OSu");
    let models = [
        MergedModel { content: source.as_bytes(), id: "a".into(), included: None },
        MergedModel { content: other.as_bytes(), id: "b".into(), included },
    ];
    let options = MergedOptions { schema: Some(schema.into()), ..Default::default() };
    let (text, stats) = export_merged_models_with_logs(&models, &logs, &options).unwrap();
    (text, stats.warnings)
}

#[test]
fn a_merge_names_only_the_values_it_holds_15019() {
    let rounded = layers(json!(2.5));
    let message = "Model \"b\": Attribute NominalValue of #20 (IfcPropertySingleValue): 2.5 was written as 3, because this attribute holds whole numbers only.".to_string();
    for (included, held) in [(None, true), (Some(vec![8, 20]), true), (Some(vec![8]), false)] {
        let (text, warnings) = merge("IFC4", [None, Some(&rounded)], included);
        assert_eq!(text.contains("IFCINTEGER(3)"), held, "{text}");
        assert_eq!(about(&warnings, "was written as"), if held { vec![&message] } else { vec![] });
    }
    let (text, warnings) = merge("IFC2X3", [None, Some(&table_row())], None);
    assert!(text.contains("IFCTABLEROW($,.F.)"), "{text}");
    assert_eq!(about(&warnings, "was written as"), Vec::<&String>::new());
}

#[test]
fn a_merge_names_a_refused_edit_15019() {
    let edit = log(json!({ "type": "UPDATE_ATTRIBUTE", "entityId": 40, "attributeName": "LengthValue", "newValue": "long" }), json!([]));
    let message = "Model \"b\": entity #40: attribute LengthValue not written - \"long\" is not a number and the slot is REAL-typed".to_string();
    for schema in ["IFC4", "IFC4X3"] {
        let (text, warnings) = merge(schema, [None, Some(&edit)], None);
        assert_eq!(text.matches("IFCQUANTITYLENGTH('Length',$,$,2.,$)").count(), 2, "{text}");
        assert_eq!(about(&warnings, "not written"), [&message]);
    }
}

#[test]
fn a_merge_names_a_model_without_an_id_by_its_number_15029() {
    let edit = log(json!({ "type": "UPDATE_ATTRIBUTE", "entityId": 40, "attributeName": "LengthValue", "newValue": "long" }), json!([]));
    let source = file("IFC4");
    let other = source.replace("0OSu", "1OSu");
    let models = [&source, &other].map(|text| MergedModel { content: text.as_bytes(), id: String::new(), included: None });
    let options = MergedOptions { schema: Some("IFC4".into()), ..Default::default() };
    let (_, stats) = export_merged_models_with_logs(&models, &[Some(&edit), Some(&edit)], &options).unwrap();
    let message = |model| format!("Model {model}: entity #40: attribute LengthValue not written - \"long\" is not a number and the slot is REAL-typed");
    assert_eq!(about(&stats.warnings, "not written"), [&message(0), &message(1)]);
}
