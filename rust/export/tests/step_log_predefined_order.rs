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
        'R' => json!({"type":"UPDATE_ENTITY_TYPE","entityId":20,"entityType":"IfcSlab","predefinedType":"ROOF"}),
        'F' => json!({"type":"UPDATE_ENTITY_TYPE","entityId":20,"entityType":"IfcSlab","predefinedType":"FLOOR"}),
        'C' => json!({"type":"UPDATE_ENTITY_TYPE","entityId":20,"entityType":"IfcSlab","predefinedType":null}),
        'P' => json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":20,"attributeName":"@8","newValue":".COLUMN."}),
        'Q' => json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":20,"attributeName":"@8","newValue":".ROOF."}),
        'X' => json!({"type":"UPDATE_ENTITY_TYPE","entityId":20,"entityType":"IfcColumn"}),
        'V' => json!({"type":"UPDATE_ENTITY_TYPE","entityId":20,"entityType":"IfcWindow"}),
        'E' => json!({"type":"UPDATE_ENTITY_TYPE","entityId":20,"entityType":"IfcFurnishingElement"}),
        'J' => json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":20,"attributeName":"@8","newValue":".SKYLIGHT."}),
        'H' => json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":20,"attributeName":"@8","newValue":2.5}),
        'N' => json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":20,"attributeName":"@8","newValue":null}),
        'B' => json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":20,"attributeName":"@8","newValue":"roof"}),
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
fn incompatible_carried_choice_warns_instead_of_silent_write_15380() {
    for order in ["AX", "RX"] {
        let (line, warnings) = save(order);
        assert!(!line.contains(".ROOF."), "{order}: {line}");
        assert!(warnings.iter().any(|w| w.contains("#20") && w.contains("PredefinedType") && w.contains("ROOF")), "{order}: {warnings:?}");
    }
    // Positional PredefinedType clears the earlier class choice so a later retype carries no stale warning.
    let (line, warnings) = save("TPX");
    assert_eq!(line, "#20=IFCCOLUMN('0GUID00000000000000020',$,'Wall',$,$,$,$,$,.COLUMN.);");
    assert!(!warnings.iter().any(|w| w.contains("BASESLAB")), "{warnings:?}");
    // Class choice after a positional PredefinedType edit displaces slot 8 so BASESLAB wins (#15380).
    let (line, warnings) = save("PT");
    assert_eq!(line, "#20=IFCSLAB('0GUID00000000000000020',$,'Wall',$,$,$,$,$,.BASESLAB.);");
    assert!(!warnings.iter().any(|w| w.contains("PredefinedType")), "{warnings:?}");
}

#[test]
fn missing_slot_and_created_retype_warn_15380() {
    // IFC2X3 IfcColumn has no PredefinedType slot: an explicit class choice warns rather than silently vanishing.
    let ifc2x3 = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n\
#20=IFCWALL('0GUID00000000000000020',$,'Wall',$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n";
    let log = MutationLog::from_json(&json!({
        "mutations": [{"type":"UPDATE_ENTITY_TYPE","entityId":20,"entityType":"IfcColumn","predefinedType":"PILASTER"}]
    }).to_string()).unwrap();
    let (file, stats) = export_step_with_log(ifc2x3.as_bytes(), &StepOptions::default(), &log).unwrap();
    assert!(!file.contains("PILASTER"), "{file}");
    assert!(stats.warnings.iter().any(|w| w.contains("#20") && w.contains("PredefinedType") && w.contains("PILASTER")), "{:?}", stats.warnings);

    // Created slab with explicit ROOF retyped to IfcColumn refuses the carried ROOF with a warning.
    let ifc4 = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n";
    let created_log = MutationLog::from_json(&json!({
        "newEntities": [{"expressId":30,"type":"IFCSLAB","attributes":["0000000000000000000030",null,"Slab",null,null,null,null,null,".FLOOR."]}],
        "mutations": [
            {"type":"CREATE_ENTITY","entityId":30},
            {"type":"UPDATE_ENTITY_TYPE","entityId":30,"entityType":"IfcSlab","predefinedType":"ROOF"},
            {"type":"UPDATE_ENTITY_TYPE","entityId":30,"entityType":"IfcColumn"}
        ]
    }).to_string()).unwrap();
    let (file, stats) = export_step_with_log(ifc4.as_bytes(), &StepOptions::default(), &created_log).unwrap();
    let line = file.lines().find(|s| s.starts_with("#30=")).unwrap();
    assert!(line.starts_with("#30=IFCCOLUMN(") && !line.contains(".ROOF."), "{line}");
    assert!(stats.warnings.iter().any(|w| w.contains("#30") && w.contains("PredefinedType") && w.contains("ROOF")), "{:?}", stats.warnings);
}

#[test]
fn positional_choice_is_checked_against_the_final_class_15380() {
    for (order, class, expected) in [("QX", "COLUMN", "$"), ("CQX", "COLUMN", "$"), ("PX", "COLUMN", ".COLUMN."), ("QC", "SLAB", ".ROOF.")] {
        let (line, warnings) = save(order);
        assert_eq!(line, format!("#20=IFC{class}('0GUID00000000000000020',$,'Wall',$,$,$,$,$,{expected});"), "{order}");
        let refused = "entity #20: attribute PredefinedType not written - \".ROOF.\" is not a PredefinedType of IfcColumn in IFC4";
        assert_eq!(warnings.iter().filter(|w| *w == refused).count(), usize::from(expected == "$"), "{order}: {warnings:?}");
    }
    let source = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n";
    for (token, expected) in [(".ROOF.", "$"), (".COLUMN.", ".COLUMN.")] {
        let log = MutationLog::from_json(&json!({
            "newEntities": [{"expressId":30,"type":"IFCSLAB","attributes":["0000000000000000000030",null,"Slab",null,null,null,null,null,".FLOOR."]}],
            "mutations": [
                {"type":"CREATE_ENTITY","entityId":30},
                {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":30,"attributeName":"@8","newValue":token},
                {"type":"UPDATE_ENTITY_TYPE","entityId":30,"entityType":"IfcColumn"}
            ]
        }).to_string()).unwrap();
        let (file, stats) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
        let line = file.lines().find(|s| s.starts_with("#30=")).unwrap();
        assert_eq!(line, format!("#30=IFCCOLUMN('0000000000000000000030',$,'Slab',$,$,$,$,$,{expected});"));
        assert_eq!(stats.warnings.iter().any(|w| w.contains("#30") && w.contains("ROOF")), expected == "$", "{:?}", stats.warnings);
    }
}

#[test]
fn slot_edit_follows_predefined_type_to_another_slot_15380() {
    for (order, class, slots) in [
        ("JV", "WINDOW", "$,$,.SKYLIGHT.,$,$"),
        ("NV", "WINDOW", "$,$,$,$,$"),
        ("JVH", "WINDOW", "2.5,$,.SKYLIGHT.,$,$"),
        ("QEC", "SLAB", ".ROOF."),
        ("CB", "SLAB", ".ROOF."),
    ] {
        let (line, warnings) = save(order);
        assert_eq!(line, format!("#20=IFC{class}('0GUID00000000000000020',$,'Wall',$,$,$,$,$,{slots});"), "{order}");
        assert!(!warnings.iter().any(|w| w.contains("not written")), "{order}: {warnings:?}");
    }
    let source = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n";
    let log = MutationLog::from_json(&json!({
        "newEntities": [{"expressId":30,"type":"IFCWALL","attributes":["0000000000000000000030",null,"Made",null,null,null,null,null,null]}],
        "mutations": [
            {"type":"CREATE_ENTITY","entityId":30},
            {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":30,"attributeName":"@8","newValue":".SKYLIGHT."},
            {"type":"UPDATE_ENTITY_TYPE","entityId":30,"entityType":"IfcWindow"},
            {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":30,"attributeName":"@8","newValue":2.5}
        ]
    }).to_string()).unwrap();
    let (file, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
    let line = file.lines().find(|s| s.starts_with("#30=")).unwrap();
    assert_eq!(line, "#30=IFCWINDOW('0000000000000000000030',$,'Made',$,$,$,$,$,2.5,$,.SKYLIGHT.,$,$);");
}

#[test]
fn uppercase_retype_warnings_use_canonical_class_name_15380() {
    let ifc4 = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#20=IFCWALL('0GUID00000000000000020',$,'Wall',$,$,$,$,$,.STANDARD.);\nENDSEC;\nEND-ISO-10303-21;\n";
    let log4 = MutationLog::from_json(&json!({
        "mutations": [
            {"type":"UPDATE_ATTRIBUTE","entityId":20,"attributeName":"PredefinedType","newValue":"ROOF"},
            {"type":"UPDATE_ENTITY_TYPE","entityId":20,"entityType":"IFCCOLUMN"}
        ]
    }).to_string()).unwrap();
    let (_, stats4) = export_step_with_log(ifc4.as_bytes(), &StepOptions::default(), &log4).unwrap();
    assert!(
        stats4.warnings.iter().any(|w| w == r#"entity #20: attribute PredefinedType not written - "ROOF" is not a PredefinedType of IfcColumn in IFC4"#),
        "{:?}",
        stats4.warnings,
    );

    let ifc2x3 = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n\
#20=IFCWALL('0GUID00000000000000020',$,'Wall',$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n";
    let log2x3 = MutationLog::from_json(&json!({
        "mutations": [
            {"type":"UPDATE_ENTITY_TYPE","entityId":20,"entityType":"IFCCOLUMN","predefinedType":"PILASTER"}
        ]
    }).to_string()).unwrap();
    let (_, stats2x3) = export_step_with_log(ifc2x3.as_bytes(), &StepOptions::default(), &log2x3).unwrap();
    assert!(
        stats2x3.warnings.iter().any(|w| w == r#"entity #20: attribute PredefinedType not written - "PILASTER" cannot be written — IfcColumn has no PredefinedType attribute in IFC2X3"#),
        "{:?}",
        stats2x3.warnings,
    );
}
