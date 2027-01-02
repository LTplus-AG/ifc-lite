// SPDX-License-Identifier: MPL-2.0
//! Positional edits and created-entity payloads refuse non-numeric values in
//! INTEGER, REAL and count attributes, alone and in a merge (#15069).
//! Twin of `packages/export/src/positional-and-created-number-slot.test.ts`.

use ifc_lite_export::{export_merged_models_with_logs, export_step_with_log, MergedModel, MergedOptions, MutationLog, StepOptions};
use serde_json::{json, Value};

fn file(schema: &str, count: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);\n\
         #2=IFCOWNERHISTORY($,$,$,$,7,$,$,1);\n\
         #3=IFCBUILDINGSTOREY('0OSuGGYUFyIf0LtE29OSuH',$,'S',$,$,$,$,$,.ELEMENT.,3.);\n\
         #4=IFCQUANTITYCOUNT('N',$,$,{count},$);\n\
         #5=IFCCARTESIANPOINT((1.,2.,3.));\n\
         #6=IFCSITE('0OSuGGYUFyIf0LtE29OSuI',$,'Site',$,$,$,$,$,.ELEMENT.,(47,22,8),$,$,$,$);\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn run_export(content: &str, schema: &str, log_json: Value, merge: bool) -> (String, Vec<String>) {
    let log: MutationLog = serde_json::from_value(log_json).unwrap();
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
fn created_quantity_values_are_checked_before_formatting_or_rounding_14820() {
    let content = file("IFC4X3", "4");
    let created = json!([
        {"expressId":7, "type":"IfcQuantityCount", "attributes":["Whole",null,null,-1,null]},
        {"expressId":8, "type":"IfcQuantityCount", "attributes":["Fraction",null,null,-0.25,null]},
        {"expressId":9, "type":"IfcQuantityLength", "attributes":["Length",null,null,{"real":-2},null]},
        {"expressId":10, "type":"IfcQuantityCount", "attributes":["Zero",null,null,0,null]},
        {"expressId":11, "type":"IfcQuantityNumber", "attributes":["Signed",null,null,-0.5,null]}
    ]);
    let edits: Vec<_> = created.as_array().unwrap().iter().map(|row| json!({
        "type":"CREATE_ENTITY", "entityId":row["expressId"], "attributeName":row["type"]
    })).collect();
    for merge in [false, true] {
        let log = json!({"mutations":edits, "newEntities":created});
        let (text, warnings) = run_export(&content, "IFC4X3", log, merge);
        for expected in [
            "IFCQUANTITYCOUNT('Whole',$,$,$,$);",
            "IFCQUANTITYCOUNT('Fraction',$,$,$,$);",
            "IFCQUANTITYLENGTH('Length',$,$,$,$);",
            "IFCQUANTITYCOUNT('Zero',$,$,0,$);",
            "IFCQUANTITYNUMBER('Signed',$,$,-0.5,$);",
        ] {
            assert!(text.contains(expected), "merge={merge}: {text}");
        }
        assert_eq!(warnings.iter().filter(|w| w.contains("not written")).count(), 3, "{warnings:?}");
        assert!(!warnings.iter().any(|w| w.contains("was written as")), "{warnings:?}");
        for (id, kind, value) in [(7, "Count", "-1"), (8, "Count", "-0.25"), (9, "Length", "-2")] {
            let reason = format!("entity #{id}: attribute {kind}Value not written - {value} is negative, and IfcQuantity{kind} must be at least 0");
            assert!(warnings.iter().any(|w| w.ends_with(&reason)), "{warnings:?}");
        }
    }
}

#[test]
fn issue_example_refuses_positional_and_creation_text_alone_and_merged_15069() {
    let content = file("IFC4", "4.");
    let log = json!({
        "mutations": [
            { "id": "m1", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 2, "attributeName": "@4", "newValue": "many" },
            { "id": "m2", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 3, "attributeName": "@9", "newValue": "high" },
            { "id": "m3", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 7, "attributeName": "IfcOwnerHistory" },
            { "id": "m4", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 8, "attributeName": "IfcBuildingStorey" }
        ],
        "newEntities": [
            { "expressId": 7, "type": "IfcOwnerHistory", "attributes": [null, null, null, null, "many", null, null, 1] },
            { "expressId": 8, "type": "IfcBuildingStorey", "attributes": ["1OSuGGYUFyIf0LtE29OSuH", null, "C", null, null, null, null, null, ".ELEMENT.", "high"] }
        ]
    });
    for merge in [false, true] {
        let (text, warnings) = run_export(&content, "IFC4", log.clone(), merge);
        assert!(text.contains("#2=IFCOWNERHISTORY($,$,$,$,7,$,$,1);"), "merge={merge}: {text}");
        assert!(text.contains("#3=IFCBUILDINGSTOREY('0OSuGGYUFyIf0LtE29OSuH',$,'S',$,$,$,$,$,.ELEMENT.,3.);"), "merge={merge}: {text}");
        assert!(text.contains("#7=IFCOWNERHISTORY($,$,$,$,$,$,$,1);"), "merge={merge}: {text}");
        assert!(text.contains("#8=IFCBUILDINGSTOREY('1OSuGGYUFyIf0LtE29OSuH',$,'C',$,$,$,$,$,.ELEMENT.,$);"), "merge={merge}: {text}");
        assert!(!text.contains("'many'") && !text.contains("'high'"), "merge={merge}: {text}");
        let refused: Vec<&String> = warnings.iter().filter(|w| w.contains("not written")).collect();
        assert_eq!(refused.len(), 4, "merge={merge}: {warnings:?}");
        for expected in [
            "entity #2: attribute LastModifiedDate not written - \"many\" is not a number and the slot holds numbers only",
            "entity #3: attribute Elevation not written - \"high\" is not a number and the slot is REAL-typed",
            "entity #7: attribute LastModifiedDate not written - \"many\" is not a number and the slot holds numbers only",
            "entity #8: attribute Elevation not written - \"high\" is not a number and the slot is REAL-typed",
        ] {
            assert!(refused.iter().any(|w| w.ends_with(expected)), "merge={merge}: missing {expected} in {warnings:?}");
        }
    }
}

#[test]
fn bad_values_refused_and_valid_controls_kept_across_schemas_15069() {
    let cases: [(&str, &str, Value); 10] = [
        ("IFC4", "4.", json!("many")),
        ("IFC4", "$", json!("many")),
        ("IFC4X3", "4", json!("many")),
        ("IFC4X3", "4", json!("#1")),
        ("IFC4X3", "4", json!(".T.")),
        ("IFC4X3", "4", json!("NaN")),
        ("IFC4", "4.", json!("Infinity")),
        ("IFC4", "4.", json!("")),
        ("IFC4", "4.", json!(true)),
        ("IFC2X3", "4.", json!("many")),
    ];
    for merge in [false, true] {
        for (schema, count, bad) in &cases {
            let content = file(schema, count);
            let log = json!({
                "mutations": [
                    { "id": "m1", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 2, "attributeName": "@4", "newValue": bad },
                    { "id": "m2", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 3, "attributeName": "@9", "newValue": bad },
                    { "id": "m3", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 4, "attributeName": "@3", "newValue": bad },
                    { "id": "m4", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 7, "attributeName": "IfcQuantityCount" }
                ],
                "newEntities": [
                    { "expressId": 7, "type": "IfcQuantityCount", "attributes": if *schema == "IFC2X3" { json!(["C", null, null, bad]) } else { json!(["C", null, null, bad, null]) } }
                ]
            });
            let (text, warnings) = run_export(&content, schema, log, merge);
            assert!(text.contains("#2=IFCOWNERHISTORY($,$,$,$,7,$,$,1);"), "{schema} {bad} merge={merge}: {text}");
            assert!(text.contains("#3=IFCBUILDINGSTOREY('0OSuGGYUFyIf0LtE29OSuH',$,'S',$,$,$,$,$,.ELEMENT.,3.);"), "{schema} {bad} merge={merge}: {text}");
            assert!(text.contains(&format!("#4=IFCQUANTITYCOUNT('N',$,$,{count},$);")), "{schema} {bad} merge={merge}: {text}");
            let expected_created = if *schema == "IFC2X3" {
                "#7=IFCQUANTITYCOUNT('C',$,$,$);"
            } else {
                "#7=IFCQUANTITYCOUNT('C',$,$,$,$);"
            };
            assert!(text.contains(expected_created), "{schema} {bad} merge={merge}: {text}");
            let refused: Vec<&String> = warnings.iter().filter(|w| w.contains("not written")).collect();
            assert_eq!(refused.len(), 4, "{schema} {bad} merge={merge}: {warnings:?}");
            for expected in [
                format!("entity #2: attribute LastModifiedDate not written - {bad} is not a number and the slot holds numbers only"),
                format!("entity #3: attribute Elevation not written - {bad} is not a number and the slot is REAL-typed"),
                format!("entity #4: attribute CountValue not written - {bad} is not a number and the slot holds numbers only"),
                format!("entity #7: attribute CountValue not written - {bad} is not a number and the slot holds numbers only"),
            ] {
                assert!(refused.iter().any(|w| w.ends_with(&expected)), "{schema} {bad} merge={merge}: missing {expected} in {warnings:?}");
            }
        }
    }

    // Valid controls: numeric text, $ and * keep working without warnings.
    let content = file("IFC4", "$");
    let controls = json!({
        "mutations": [
            { "id": "m1", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 2, "attributeName": "@4", "newValue": " 3 " },
            { "id": "m2", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 3, "attributeName": "@9", "newValue": "3" },
            { "id": "m3", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 4, "attributeName": "@3", "newValue": "2.5" },
            { "id": "m4", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 7, "attributeName": "IfcOwnerHistory" },
            { "id": "m5", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 8, "attributeName": "IfcBuildingStorey" },
            { "id": "m6", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 8, "attributeName": "@9", "newValue": "$" }
        ],
        "newEntities": [
            { "expressId": 7, "type": "IfcOwnerHistory", "attributes": [null, null, null, null, "$", null, null, "*"] },
            { "expressId": 8, "type": "IfcBuildingStorey", "attributes": ["2OSuGGYUFyIf0LtE29OSuH", null, "OK", null, null, null, null, null, ".ELEMENT.", "4.5"] }
        ]
    });
    for merge in [false, true] {
        let (text, warnings) = run_export(&content, "IFC4", controls.clone(), merge);
        assert!(text.contains("#2=IFCOWNERHISTORY($,$,$,$,3,$,$,1);"), "merge={merge}: {text}");
        assert!(text.contains("#3=IFCBUILDINGSTOREY('0OSuGGYUFyIf0LtE29OSuH',$,'S',$,$,$,$,$,.ELEMENT.,3.);"), "merge={merge}: {text}");
        assert!(text.contains("#4=IFCQUANTITYCOUNT('N',$,$,2.5,$);"), "merge={merge}: {text}");
        assert!(text.contains("#7=IFCOWNERHISTORY($,$,$,$,$,$,$,*);"), "merge={merge}: {text}");
        assert!(text.contains("#8=IFCBUILDINGSTOREY('2OSuGGYUFyIf0LtE29OSuH',$,'OK',$,$,$,$,$,.ELEMENT.,$);"), "merge={merge}: {text}");
        assert!(warnings.iter().all(|w| !w.contains("not written")), "merge={merge}: {warnings:?}");
    }
}

#[test]
fn lists_with_non_numeric_text_are_refused_without_leaking_rounding_notes_15069() {
    let content = file("IFC4", "4.");
    let log = json!({
        "mutations": [
            { "id": "m1", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 5, "attributeName": "@0", "newValue": [1, "high", 3] },
            { "id": "m2", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 6, "attributeName": "@9", "newValue": [47, 2.5, "many"] },
            { "id": "m3", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 7, "attributeName": "IfcCartesianPoint" },
            { "id": "m4", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 8, "attributeName": "IfcSite" }
        ],
        "newEntities": [
            { "expressId": 7, "type": "IfcCartesianPoint", "attributes": [["high", 0, 0]] },
            { "expressId": 8, "type": "IfcSite", "attributes": ["3OSuGGYUFyIf0LtE29OSuI", null, "New", null, null, null, null, null, ".ELEMENT.", [47, 2.5, "many"]] }
        ]
    });
    for merge in [false, true] {
        let (text, warnings) = run_export(&content, "IFC4", log.clone(), merge);
        assert!(text.contains("#5=IFCCARTESIANPOINT((1.,2.,3.));"), "merge={merge}: {text}");
        assert!(text.contains("#6=IFCSITE('0OSuGGYUFyIf0LtE29OSuI',$,'Site',$,$,$,$,$,.ELEMENT.,(47,22,8),$,$,$,$);"), "merge={merge}: {text}");
        assert!(text.contains("#7=IFCCARTESIANPOINT($);"), "merge={merge}: {text}");
        assert!(text.contains("#8=IFCSITE('3OSuGGYUFyIf0LtE29OSuI',$,'New',$,$,$,$,$,.ELEMENT.,$);"), "merge={merge}: {text}");
        assert!(warnings.iter().all(|w| !w.contains("was written as")), "merge={merge}: {warnings:?}");
        assert_eq!(warnings.iter().filter(|w| w.contains("not written")).count(), 4, "merge={merge}: {warnings:?}");
    }
}

#[test]
fn null_dollar_and_star_inside_numeric_lists_are_refused_while_whole_slot_omissions_work_15069() {
    let content = file("IFC4", "4.");
    let log = json!({
        "mutations": [
            { "id": "m1", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 5, "attributeName": "@0", "newValue": [1, null, 3] },
            { "id": "m2", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 6, "attributeName": "@9", "newValue": [47, 2.5, "*"] },
            { "id": "m3", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 7, "attributeName": "IfcCartesianPoint" },
            { "id": "m4", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 8, "attributeName": "IfcCartesianPoint" },
            { "id": "m5", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 9, "attributeName": "IfcCartesianPoint" },
            { "id": "m6", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 10, "attributeName": "IfcCartesianPointList3D" },
            { "id": "m7", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 11, "attributeName": "IfcCartesianPoint" },
            { "id": "m8", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 12, "attributeName": "IfcSite" }
        ],
        "newEntities": [
            { "expressId": 7, "type": "IfcCartesianPoint", "attributes": [[1, null, 3]] },
            { "expressId": 8, "type": "IfcCartesianPoint", "attributes": [[1, "$", 3]] },
            { "expressId": 9, "type": "IfcCartesianPoint", "attributes": [[1, "*", 3]] },
            { "expressId": 10, "type": "IfcCartesianPointList3D", "attributes": [[[1, 2, 3], [4, null, 6]]] },
            { "expressId": 11, "type": "IfcCartesianPoint", "attributes": [null] },
            { "expressId": 12, "type": "IfcSite", "attributes": ["5OSuGGYUFyIf0LtE29OSuI", null, "Whole", null, null, null, null, null, ".ELEMENT.", "$"] }
        ]
    });
    for merge in [false, true] {
        let (text, warnings) = run_export(&content, "IFC4", log.clone(), merge);
        assert!(text.contains("#5=IFCCARTESIANPOINT((1.,2.,3.));"), "merge={merge}: {text}");
        assert!(text.contains("#6=IFCSITE('0OSuGGYUFyIf0LtE29OSuI',$,'Site',$,$,$,$,$,.ELEMENT.,(47,22,8),$,$,$,$);"), "merge={merge}: {text}");
        assert!(text.contains("#7=IFCCARTESIANPOINT($);"), "merge={merge}: {text}");
        assert!(text.contains("#8=IFCCARTESIANPOINT($);"), "merge={merge}: {text}");
        assert!(text.contains("#9=IFCCARTESIANPOINT($);"), "merge={merge}: {text}");
        assert!(text.contains("#10=IFCCARTESIANPOINTLIST3D($);"), "merge={merge}: {text}");
        assert!(text.contains("#11=IFCCARTESIANPOINT($);"), "merge={merge}: {text}");
        assert!(text.contains("#12=IFCSITE('5OSuGGYUFyIf0LtE29OSuI',$,'Whole',$,$,$,$,$,.ELEMENT.,$);"), "merge={merge}: {text}");
        assert!(!text.contains("(1.,$,3.)") && !text.contains("(1.,*,3.)"), "merge={merge}: {text}");
        assert!(warnings.iter().all(|w| !w.contains("was written as")), "merge={merge}: {warnings:?}");
        let prefix = if merge { "Model \"a\": " } else { "" };
        let refused: Vec<&String> = warnings.iter().filter(|w| w.contains("not written")).collect();
        assert_eq!(refused.len(), 6, "merge={merge}: {warnings:?}");
        assert!(warnings.iter().any(|w| *w == format!("{prefix}entity #7: attribute Coordinates not written - null is not a number and the slot is REAL-typed")), "merge={merge}: {warnings:?}");
        assert!(warnings.iter().any(|w| *w == format!("{prefix}entity #8: attribute Coordinates not written - \"$\" is not a number and the slot is REAL-typed")), "merge={merge}: {warnings:?}");
        assert!(warnings.iter().any(|w| *w == format!("{prefix}entity #9: attribute Coordinates not written - \"*\" is not a number and the slot is REAL-typed")), "merge={merge}: {warnings:?}");
        assert!(warnings.iter().any(|w| *w == format!("{prefix}entity #10: attribute CoordList not written - null is not a number and the slot is REAL-typed")), "merge={merge}: {warnings:?}");
    }
}

#[test]
fn literal_markers_are_refused_in_numeric_slots_and_preserved_outside_15069() {
    let content = file("IFC4", "4.");
    let log = json!({
        "mutations": [
            { "id": "m0", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 3, "attributeName": "@2", "newValue": { "literal": "#12" } },
            { "id": "m1", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 3, "attributeName": "@9", "newValue": { "literal": "high" } },
            { "id": "m2", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 2, "attributeName": "@4", "newValue": { "literal": "3" } },
            { "id": "m3", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 4, "attributeName": "@3", "newValue": { "literal": "$" } },
            { "id": "m4", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 5, "attributeName": "@0", "newValue": [{ "literal": "high" }, 0, 0] },
            { "id": "m5", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 6, "attributeName": "@9", "newValue": [47, 2.5, { "literal": "many" }] },
            { "id": "m6", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 7, "attributeName": "IfcBuildingStorey" },
            { "id": "m7", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 8, "attributeName": "IfcCartesianPoint" }
        ],
        "newEntities": [
            { "expressId": 7, "type": "IfcBuildingStorey", "attributes": ["4OSuGGYUFyIf0LtE29OSuH", null, { "literal": "$name" }, null, null, null, null, null, ".ELEMENT.", { "literal": "high" }] },
            { "expressId": 8, "type": "IfcCartesianPoint", "attributes": [[{ "literal": "high" }, 0, 0]] }
        ]
    });
    for merge in [false, true] {
        let (text, warnings) = run_export(&content, "IFC4", log.clone(), merge);
        assert!(text.contains("#2=IFCOWNERHISTORY($,$,$,$,7,$,$,1);"), "merge={merge}: {text}");
        assert!(text.contains("#3=IFCBUILDINGSTOREY('0OSuGGYUFyIf0LtE29OSuH',$,'#12',$,$,$,$,$,.ELEMENT.,3.);"), "merge={merge}: {text}");
        assert!(text.contains("#4=IFCQUANTITYCOUNT('N',$,$,4.,$);"), "merge={merge}: {text}");
        assert!(text.contains("#5=IFCCARTESIANPOINT((1.,2.,3.));"), "merge={merge}: {text}");
        assert!(text.contains("#6=IFCSITE('0OSuGGYUFyIf0LtE29OSuI',$,'Site',$,$,$,$,$,.ELEMENT.,(47,22,8),$,$,$,$);"), "merge={merge}: {text}");
        assert!(text.contains("#7=IFCBUILDINGSTOREY('4OSuGGYUFyIf0LtE29OSuH',$,'$name',$,$,$,$,$,.ELEMENT.,$);"), "merge={merge}: {text}");
        assert!(text.contains("#8=IFCCARTESIANPOINT($);"), "merge={merge}: {text}");
        assert!(!text.contains("'high'") && !text.contains("'many'"), "merge={merge}: {text}");
        assert!(warnings.iter().all(|w| !w.contains("was written as")), "merge={merge}: {warnings:?}");
        let refused: Vec<&String> = warnings.iter().filter(|w| w.contains("not written")).collect();
        assert_eq!(refused.len(), 7, "merge={merge}: {warnings:?}");
        for expected in [
            "entity #3: attribute Elevation not written - \"high\" is not a number and the slot is REAL-typed",
            "entity #2: attribute LastModifiedDate not written - \"3\" is not a number and the slot holds numbers only",
            "entity #4: attribute CountValue not written - \"$\" is not a number and the slot holds numbers only",
            "entity #5: attribute Coordinates not written - \"high\" is not a number and the slot is REAL-typed",
            "entity #6: attribute RefLatitude not written - \"many\" is not a number and the slot holds numbers only",
            "entity #7: attribute Elevation not written - \"high\" is not a number and the slot is REAL-typed",
            "entity #8: attribute Coordinates not written - \"high\" is not a number and the slot is REAL-typed",
        ] {
            assert!(refused.iter().any(|w| w.ends_with(expected)), "merge={merge}: missing {expected} in {warnings:?}");
        }
    }
}

#[test]
fn non_real_xsd_slots_keep_refs_and_identifiers_alone_and_merged_15069() {
    let ifc4x3 = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);\n\
         #2=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #3=IFCOFFSETCURVEBYDISTANCES(#2,(#2),$);\n\
         #4=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,('u'),'a.png');\n\
         #5=IFCBLOBTEXTURE(.T.,.T.,'DIFFUSE',$,('u'),'PNG',\"00\");\n\
         #6=IFCPIXELTEXTURE(.T.,.T.,'DIFFUSE',$,('u'),1,1,1,(\"00\"));\n\
         #7=IFCSURFACETEXTURE(.T.,.T.,'DIFFUSE',$,('u'));\n\
         ENDSEC;\nEND-ISO-10303-21;\n";
    let log = json!({
        "mutations": [
            { "id": "m1", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 3, "attributeName": "@1", "newValue": ["#12", "#13"] },
            { "id": "m2", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 4, "attributeName": "@4", "newValue": ["a", "b"] },
            { "id": "m3", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 5, "attributeName": "@4", "newValue": ["a", "b"] },
            { "id": "m4", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 6, "attributeName": "@4", "newValue": ["a", "b"] },
            { "id": "m5", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 7, "attributeName": "@4", "newValue": ["a", "b"] },
            { "id": "m6", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 11, "attributeName": "IfcOffsetCurveByDistances" },
            { "id": "m7", "timestamp": 0, "modelId": "m", "type": "UPDATE_ATTRIBUTE", "entityId": 11, "attributeName": "OffsetValues", "newValue": "#7" },
            { "id": "m8", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 12, "attributeName": "IfcImageTexture" }
        ],
        "newEntities": [
            { "expressId": 11, "type": "IfcOffsetCurveByDistances", "attributes": ["#2", ["#12", "#13"], null] },
            { "expressId": 12, "type": "IfcImageTexture", "attributes": [true, true, "DIFFUSE", null, ["a", "b"], "b.png"] }
        ]
    });
    for merge in [false, true] {
        let (text, warnings) = run_export(ifc4x3, "IFC4X3", log.clone(), merge);
        assert!(text.contains("#3=IFCOFFSETCURVEBYDISTANCES(#2,(#12,#13),$);"), "merge={merge}: {text}");
        assert!(text.contains("#4=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,('a','b'),'a.png');"), "merge={merge}: {text}");
        assert!(text.contains("#5=IFCBLOBTEXTURE(.T.,.T.,'DIFFUSE',$,('a','b'),'PNG',\"00\");"), "merge={merge}: {text}");
        assert!(text.contains("#6=IFCPIXELTEXTURE(.T.,.T.,'DIFFUSE',$,('a','b'),1,1,1,(\"00\"));"), "merge={merge}: {text}");
        assert!(text.contains("#7=IFCSURFACETEXTURE(.T.,.T.,'DIFFUSE',$,('a','b'));"), "merge={merge}: {text}");
        assert!(text.contains("#11=IFCOFFSETCURVEBYDISTANCES(#2,(#12,#13),$);"), "merge={merge}: {text}");
        assert!(text.contains("#12=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,('a','b'),'b.png');"), "merge={merge}: {text}");
        let refused: Vec<&String> = warnings.iter().filter(|w| w.contains("not written")).collect();
        assert_eq!(refused.len(), 1, "merge={merge}: {warnings:?}");
        assert!(refused[0].ends_with("entity #11: attribute OffsetValues not written - \"#7\" is not a number and the slot is REAL-typed. An earlier value may be missing if the edit history is incomplete."), "merge={merge}: {warnings:?}");
    }

    let ifc4 = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);\n\
         #2=IFCCARTESIANPOINTLIST3D(((0.,0.,0.)));\n\
         #3=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,('u'),'a.png');\n\
         ENDSEC;\nEND-ISO-10303-21;\n";
    let log4 = json!({
        "mutations": [
            { "id": "m1", "timestamp": 0, "modelId": "m", "type": "UPDATE_POSITIONAL_ATTRIBUTE", "entityId": 3, "attributeName": "@4", "newValue": ["a", "b"] },
            { "id": "m2", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 11, "attributeName": "IfcImageTexture" },
            { "id": "m3", "timestamp": 0, "modelId": "m", "type": "CREATE_ENTITY", "entityId": 12, "attributeName": "IfcTriangulatedIrregularNetwork" }
        ],
        "newEntities": [
            { "expressId": 11, "type": "IfcImageTexture", "attributes": [true, true, "DIFFUSE", null, ["c", "d"], "b.png"] },
            { "expressId": 12, "type": "IfcTriangulatedIrregularNetwork", "attributes": ["#2", null, null, [[1, 2, 3]], [1]] }
        ]
    });
    for merge in [false, true] {
        let (text, warnings) = run_export(ifc4, "IFC4", log4.clone(), merge);
        assert!(text.contains("#3=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,('a','b'),'a.png');"), "merge={merge}: {text}");
        assert!(text.contains("#11=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,('c','d'),'b.png');"), "merge={merge}: {text}");
        assert!(text.contains("#12=IFCTRIANGULATEDIRREGULARNETWORK(#2,$,$,((1,2,3)),(1));"), "merge={merge}: {text}");
        assert!(warnings.iter().all(|w| !w.contains("not written")), "merge={merge}: {warnings:?}");
    }
}
