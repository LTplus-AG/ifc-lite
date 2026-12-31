// SPDX-License-Identifier: MPL-2.0
//! #14820. Same model and operations as negative-quantities.test.ts.
use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};
use serde_json::{json, Value};

fn export(schema: &str, mutations: Value) -> (String, Vec<String>) {
    export_kind(schema, "Length", mutations)
}

fn export_kind(schema: &str, kind: &str, mutations: Value) -> (String, Vec<String>) {
    let formula = if schema == "IFC2X3" { "" } else { ",$" };
    let entity = kind.to_ascii_uppercase();
    let original = if kind == "Count" && schema == "IFC4X3" { "12" } else { "12." };
    let source = format!(
        "ISO-10303-21;
HEADER;
FILE_SCHEMA(('{schema}'));
ENDSEC;
DATA;
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,${formula});
#10=IFCQUANTITY{entity}('Original',$,$,{original}{formula});
#11=IFCQUANTITYAREA('Legacy',$,$,-9.{formula});
#12=IFCELEMENTQUANTITY('1ownSetGlobalId0000001',$,'Base',$,$,(#10,#11));
#13=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#8),#12);
ENDSEC;
END-ISO-10303-21;"
    );
    let log = MutationLog::from_json(&json!({"mutations": mutations}).to_string()).unwrap();
    let (text, stats) =
        export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
    (text, stats.warnings)
}

fn edit(name: &str, ty: usize, value: i32) -> Value {
    json!({"type":"UPDATE_QUANTITY","entityId":8,"psetName":"Base","propName":name,
        "newValue":value,"quantityType":ty})
}

// #15502 and #14820: a displaced edit must neither win nor produce a warning.
#[test]
fn newest_count_value_supersedes_the_other_spelling_14820() {
    let named = |n: f64| json!({"type":"UPDATE_ATTRIBUTE","entityId":10,"attributeName":"CountValue","newValue":n.to_string()});
    let slot = |n: f64| json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":10,"attributeName":"@3","newValue":n});
    for first in [-0.25, 8.0] {
        for edits in [json!([named(first), slot(0.0)]), json!([slot(first), named(0.0)])] {
            let (text, warnings) = export_kind("IFC4X3", "Count", edits);
            assert!(text.contains("#10=IFCQUANTITYCOUNT('Original',$,$,0,$);"), "{text}");
            assert!(warnings.is_empty(), "{warnings:?}");
        }
    }
}

#[test]
fn refused_count_value_does_not_revive_a_displaced_edit_14820() {
    let named = |n: f64| json!({"type":"UPDATE_ATTRIBUTE","entityId":10,"attributeName":"CountValue","newValue":n.to_string()});
    let slot = |n: f64| json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":10,"attributeName":"@3","newValue":n});
    for first in [named(8.0), slot(8.0)] {
        for last in [named(-0.25), slot(-0.25)] {
            let (text, warnings) = export_kind("IFC4X3", "Count", json!([first, last]));
            assert!(text.contains("#10=IFCQUANTITYCOUNT('Original',$,$,12,$);"), "{first} then {last}: {text}");
            assert_eq!(warnings.len(), 1, "{warnings:?}");
            assert!(warnings[0].contains("CountValue"));
            assert!(warnings[0].contains("-0.25 is negative"));
        }
    }
}

#[test]
fn direct_edits_refuse_negative_fractions_but_keep_zero_14820() {
    use ifc_lite_core::EntityDecoder;

    for schema in ["IFC2X3", "IFC4", "IFC4X3"] {
        for kind in ["Length", "Area", "Volume", "Count", "Weight", "Time"] {
            let attribute = format!("{kind}Value");
            for value in [-0.25, 0.0] {
                for mutation in [
                    json!({"type":"UPDATE_ATTRIBUTE","entityId":10,"attributeName":attribute,"newValue":value.to_string()}),
                    json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":10,"attributeName":"@3","newValue":value}),
                ] {
                    let (text, warnings) = export_kind(schema, kind, json!([mutation]));
                    let mut reader = EntityDecoder::new(text.as_bytes());
                    let member = reader.decode_by_id(10).unwrap();
                    let expected = if value < 0.0 { 12.0 } else { 0.0 };
                    assert_eq!(member.get_float(3), Some(expected), "{schema} {mutation}: {text}");
                    assert_eq!(warnings.len(), usize::from(value < 0.0), "{schema} {mutation}: {warnings:?}");
                    if value < 0.0 {
                        assert!(warnings[0].contains("#10"));
                        assert!(warnings[0].contains(&attribute));
                        assert!(warnings[0].contains(&format!(
                            "-0.25 is negative, and IfcQuantity{kind} must be at least 0"
                        )));
                    }
                }
            }
        }
    }
}

#[test]
fn refuse_negative_edits_and_additions_without_changing_siblings() {
    let kinds = ["Length", "Area", "Volume", "Count", "Weight", "Time"];
    for schema in ["IFC2X3", "IFC4", "IFC4X3"] {
        for (ty, kind) in kinds.iter().enumerate() {
            let (text, warnings) = export(
                schema,
                json!([
                    edit("Original", ty, -2), edit("Extra", ty, -2), edit("Valid", 5, 7),
                    {"type":"CREATE_QUANTITY","entityId":8,"psetName":"Mixed","newValue":[
                        {"name":"Bad","value":-2,"quantityType":ty},
                        {"name":"Zero","value":0,"quantityType":ty}]},
                    {"type":"CREATE_QUANTITY","entityId":8,"psetName":"Invalid","newValue":[
                        {"name":"Only","value":-2,"quantityType":ty}]}
                ]),
            );
            assert!(!text.contains(",-2."), "{schema} {kind}: {text}");
            for refused in ["'Extra'", "'Bad'", "'Only'"] {
                assert!(!text.contains(refused), "{schema} {kind}: {text}");
            }
            assert!(!text.contains("'Invalid'"));
            assert!(text.contains("IFCQUANTITYLENGTH('Original',$,$,12."));
            assert!(text.contains("IFCQUANTITYAREA('Legacy',$,$,-9."));
            assert!(text.contains("IFCQUANTITYTIME('Valid',$,$,7."));
            assert!(text.contains(&format!("IFCQUANTITY{}('Zero',$,$,0", kind.to_uppercase())));
            assert_eq!(warnings.len(), 4, "{warnings:?}");
            for (set, name) in [
                ("Base", "Original"),
                ("Base", "Extra"),
                ("Mixed", "Bad"),
                ("Invalid", "Only"),
            ] {
                assert!(warnings.contains(&format!("Element #8, set '{set}': Quantity '{name}': -2 is negative, and IfcQuantity{kind} must be at least 0")));
            }
        }
    }
}

#[test]
fn signed_number_in_ifc4x3() {
    let (text, warnings) = export("IFC4X3", json!([edit("Original", 6, -2)]));
    assert!(warnings.is_empty());
    assert!(text.contains("IFCQUANTITYNUMBER('Original',$,$,-2."));
}

#[test]
fn seeded_edits_undo_and_redo() {
    // The Rust writer receives the active journal after undo/redo.
    let (mut undo, mut redo) = (Vec::new(), Vec::new());
    let mut seed = 14820_u32;
    for _ in 0..64 {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        match seed >> 30 {
            0 if !undo.is_empty() => redo.push(undo.pop().unwrap()),
            1 if !redo.is_empty() => undo.push(redo.pop().unwrap()),
            _ => {
                undo.push((seed % 17) as i32 - 8);
                redo.clear();
            }
        }
        let value = *undo.last().unwrap_or(&12);
        let (text, warnings) = export(
            "IFC4",
            Value::Array(undo.iter().map(|&v| edit("Original", 0, v)).collect()),
        );
        let expected = if value < 0 { 12 } else { value };
        assert!(
            text.contains(&format!("IFCQUANTITYLENGTH('Original',$,$,{expected}.")),
            "{text}"
        );
        assert_eq!(warnings.len(), usize::from(value < 0));
    }
}

#[test]
fn preserve_sibling_type_change_at_same_value() {
    let (text, warnings) = export("IFC4", json!([edit("Original", 1, 12), edit("Extra", 5, -2)]));
    assert!(text.contains("IFCQUANTITYAREA('Original',$,$,12."));
    assert!(!text.contains("'Extra'"));
    assert_eq!(warnings.len(), 1);
}

const MILLIMETRE_SOURCE: &[u8] = b"ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);
#10=IFCQUANTITYLENGTH('Original',$,#30,12.,'a+b');
#12=IFCELEMENTQUANTITY('1ownSetGlobalId0000001',$,'Base',$,$,(#10));
#13=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#8),#12);
#30=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
ENDSEC;
END-ISO-10303-21;";

#[test]
fn refused_addition_keeps_a_unit_only_edit_14820() {
    use ifc_lite_core::{EntityDecoder, EntityScanner};

    let mut metres = edit("Original", 0, 12);
    metres["unit"] = json!("METRE");
    let mut inherit = edit("Original", 0, 12);
    inherit["unitRemoved"] = json!(true);
    let member = |edits: Value, refused: bool| {
        let log = MutationLog::from_json(&json!({"mutations":edits}).to_string()).unwrap();
        let (saved, stats) = export_step_with_log(MILLIMETRE_SOURCE, &StepOptions::default(), &log).unwrap();
        assert_eq!(stats.warnings.len(), usize::from(refused), "{:?}", stats.warnings);
        if refused {
            assert!(stats.warnings[0].contains("Quantity 'Extra': -2 is negative"));
        }
        // The old member may still be present in the file. Follow the wall's set.
        let mut scanner = EntityScanner::new(saved.as_bytes());
        let mut reader = EntityDecoder::new(saved.as_bytes());
        let rel = std::iter::from_fn(|| scanner.next_entity())
            .find(|(_, ty, _, _)| *ty == "IFCRELDEFINESBYPROPERTIES").unwrap().0;
        let set = reader.decode_by_id(rel).unwrap().get_ref(5).unwrap();
        let members = reader.decode_by_id(set).unwrap().get_refs(5).unwrap();
        assert_eq!(members.len(), 1, "{saved}");
        let q = reader.decode_by_id(members[0]).unwrap();
        assert_eq!(q.get_string(0), Some("Original"));
        let unit = match q.get(2) {
            Some(ifc_lite_core::AttributeValue::Null) => None,
            _ => Some(q.get_ref(2).expect("expected a unit reference or $")),
        };
        (q.get_float(3), unit)
    };
    // Naming METRE selects the assigned #2. Only unitRemoved requests
    // inheritance ($). Neither edit may retain the source millimetres (#30).
    for (change, expected) in [(metres, Some(2)), (inherit, None)] {
        let alone = member(json!([change]), false);
        assert_eq!(alone, (Some(12.0), expected));
        assert_eq!(member(json!([change, edit("Extra", 5, -2)]), true), alone);
    }
}

#[test]
fn rejected_unit_edit_keeps_the_native_member_and_formula_with_an_accepted_sibling() {
    use ifc_lite_core::{EntityDecoder, EntityScanner};
    let mut invalid = edit("Original", 0, -2);
    invalid["unit"] = json!("METRE");
    let log = MutationLog::from_json(&json!({"mutations":[invalid, edit("Valid", 0, 7)]}).to_string()).unwrap();
    let (saved, stats) = export_step_with_log(MILLIMETRE_SOURCE, &StepOptions::default(), &log).unwrap();
    assert_eq!(stats.warnings.len(), 1);
    let mut scanner = EntityScanner::new(saved.as_bytes());
    let mut reader = EntityDecoder::new(saved.as_bytes());
    let rel = std::iter::from_fn(|| scanner.next_entity())
        .find(|(_, ty, _, _)| *ty == "IFCRELDEFINESBYPROPERTIES").unwrap().0;
    let set = reader.decode_by_id(rel).unwrap().get_ref(5).unwrap();
    let members = reader.decode_by_id(set).unwrap().get_refs(5).unwrap();
    assert_eq!(members.len(), 2);
    assert!(members.contains(&10), "{saved}");
    let original = reader.decode_by_id(10).unwrap();
    assert_eq!(original.get_ref(2), Some(30));
    assert_eq!(original.get_float(3), Some(12.0));
    assert_eq!(original.get_string(4), Some("a+b"));
    let valid = reader.decode_by_id(*members.iter().find(|&&id| id != 10).unwrap()).unwrap();
    assert_eq!(valid.get_string(0), Some("Valid"));
    assert_eq!(valid.get_float(3), Some(7.0));
}

#[test]
fn repeating_a_negative_of_the_file_is_not_refused_14820() {
    let (text, warnings) = export("IFC4", json!([edit("Legacy", 1, -9)]));
    assert!(warnings.is_empty(), "{warnings:?}");
    assert!(text.contains("IFCQUANTITYAREA('Legacy',$,$,-9."), "{text}");
}

#[test]
fn a_refused_edit_of_a_type_owned_set_keeps_the_file_records_14820() {
    let source = "ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#20),$,$,$,.STANDARD.);
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);
ENDSEC;
END-ISO-10303-21;";
    let log = json!({"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length",
        "newValue":-2,"quantityType":0}]});
    let log = MutationLog::from_json(&log.to_string()).unwrap();
    let (text, stats) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
    assert_eq!(
        stats.warnings,
        ["Element #10, set 'Q1': Quantity 'Length': -2 is negative, and IfcQuantityLength must be at least 0"]
    );
    assert!(text.contains("'Type A',$,$,(#20),"), "{text}");
    assert!(text.contains("#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));"), "{text}");
    assert!(text.contains("#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);"), "{text}");
    assert_eq!(text.matches("=IFCELEMENTQUANTITY(").count(), 1, "{text}");
}

const STATED_UNIT_SOURCE: &str = "ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#3=IFCUNITASSIGNMENT((#2));
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);
#10=IFCQUANTITYAREA('Original',$,$,12.,$);
#11=IFCQUANTITYAREA('Legacy',$,#30,-9.,$);
#12=IFCELEMENTQUANTITY('1ownSetGlobalId0000001',$,'Base',$,$,(#10,#11));
#13=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#8),#12);
#30=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
#31=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);
ENDSEC;
END-ISO-10303-21;";

fn save(source: &str, mutations: Value) -> (String, Vec<String>) {
    let log = MutationLog::from_json(&json!({"mutations": mutations}).to_string()).unwrap();
    let (text, stats) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
    (text, stats.warnings)
}

/// Name, value and unit record of each quantity of the one set a relation gives.
fn related_quantities(saved: &str) -> Vec<(String, Option<f64>, Option<u32>)> {
    use ifc_lite_core::{EntityDecoder, EntityScanner};
    let mut scanner = EntityScanner::new(saved.as_bytes());
    let mut reader = EntityDecoder::new(saved.as_bytes());
    let rel = std::iter::from_fn(|| scanner.next_entity())
        .find(|(_, ty, _, _)| *ty == "IFCRELDEFINESBYPROPERTIES").unwrap().0;
    let set = reader.decode_by_id(rel).unwrap().get_ref(5).unwrap();
    let members = reader.decode_by_id(set).unwrap().get_refs(5).unwrap();
    members.iter().map(|&id| {
        let q = reader.decode_by_id(id).unwrap();
        (q.get_string(0).unwrap().to_string(), q.get_float(3), q.get_ref(2))
    }).collect()
}

fn rename_set(name: &str) -> Value {
    json!({"type":"UPDATE_ATTRIBUTE","entityId":12,"attributeName":"Name","newValue":name})
}

fn edit_in(set: &str, name: &str, ty: usize, value: i32) -> Value {
    let mut row = edit(name, ty, value);
    row["psetName"] = json!(set);
    row
}

#[test]
fn a_repeated_negative_of_the_file_takes_a_unit_edit_14820() {
    let mut changed = edit("Legacy", 1, -9);
    changed["unit"] = json!("cm²");
    let mut removed = edit("Legacy", 1, -9);
    removed["unitRemoved"] = json!(true);
    for (unit_edit, unit) in [(changed, Some(31)), (removed, None)] {
        for refused_sibling in [false, true] {
            let mut edits = vec![unit_edit.clone()];
            if refused_sibling {
                edits.push(edit("Extra", 1, -2));
            }
            let (text, warnings) = save(STATED_UNIT_SOURCE, Value::Array(edits));
            assert_eq!(warnings.len(), usize::from(refused_sibling), "{warnings:?}");
            assert_eq!(
                related_quantities(&text),
                [("Original".to_string(), Some(12.0), None), ("Legacy".to_string(), Some(-9.0), unit)],
                "{unit_edit}: {text}"
            );
        }
    }
}

#[test]
fn a_refused_unit_edit_of_a_file_negative_keeps_its_unit_14820() {
    let mut refused = edit("Legacy", 1, -2);
    refused["unit"] = json!("cm²");
    let (text, warnings) = save(STATED_UNIT_SOURCE, json!([refused, edit("Original", 1, 7)]));
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert!(warnings[0].contains("Quantity 'Legacy': -2 is negative"));
    let legacy = related_quantities(&text).into_iter().find(|(name, _, _)| name == "Legacy");
    assert_eq!(legacy, Some(("Legacy".to_string(), Some(-9.0), Some(30))), "{text}");
}

#[test]
fn a_refused_edit_alone_leaves_a_renamed_set_in_place_14820() {
    let (text, warnings) = save(STATED_UNIT_SOURCE, json!([rename_set("Renamed"), edit_in("Renamed", "Original", 1, -2)]));
    assert_eq!(
        warnings,
        ["Element #8, set 'Renamed': Quantity 'Original': -2 is negative, and IfcQuantityArea must be at least 0"]
    );
    assert!(text.contains("#12=IFCELEMENTQUANTITY('1ownSetGlobalId0000001',$,'Renamed',$,$,(#10,#11));"), "{text}");
    assert!(text.contains("#13=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#8),#12);"), "{text}");
    assert_eq!(text.matches("=IFCELEMENTQUANTITY(").count(), 1, "{text}");
}

#[test]
fn a_renamed_set_can_repeat_a_negative_of_the_file_14820() {
    let edits = json!([rename_set("Renamed"), edit_in("Renamed", "Legacy", 1, -9), edit_in("Renamed", "Original", 1, 7)]);
    let (text, warnings) = save(STATED_UNIT_SOURCE, edits);
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(
        related_quantities(&text),
        [("Original".to_string(), Some(7.0), None), ("Legacy".to_string(), Some(-9.0), Some(30))],
        "{text}"
    );
}

const TYPE_SOURCE: &str = "ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#20),$,$,$,.STANDARD.);
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21,#22));
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);
#22=IFCQUANTITYAREA('Legacy',$,#30,-9.,$);
#30=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
#31=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);
ENDSEC;
END-ISO-10303-21;";

fn type_edit(set: &str, name: &str, ty: usize, value: i32) -> Value {
    let mut row = edit_in(set, name, ty, value);
    row["entityId"] = json!(10);
    row
}

type OwnedRow = (u32, String, Option<f64>, Option<u32>);

/// Id, name, value and unit record of each quantity of the one set type #10 owns.
fn owned_quantities(saved: &str) -> Vec<OwnedRow> {
    let mut reader = ifc_lite_core::EntityDecoder::new(saved.as_bytes());
    let sets = reader.decode_by_id(10).unwrap().get_refs(5).unwrap();
    assert_eq!(sets.len(), 1, "{saved}");
    let members = reader.decode_by_id(sets[0]).unwrap().get_refs(5).unwrap();
    members.iter().map(|&id| {
        let q = reader.decode_by_id(id).unwrap();
        (id, q.get_string(0).unwrap().to_string(), q.get_float(3), q.get_ref(2))
    }).collect()
}

const LEGACY_REFUSED: &str =
    "Element #10, set 'Q1': Quantity 'Legacy': -2 is negative, and IfcQuantityArea must be at least 0";

#[test]
fn a_type_owned_set_keeps_a_negative_of_the_file_next_to_an_accepted_edit_14820() {
    let mut refused_unit = type_edit("Q1", "Legacy", 1, -2);
    refused_unit["unit"] = json!("cm²");
    let mut refused_removal = type_edit("Q1", "Legacy", 1, -2);
    refused_removal["unitRemoved"] = json!(true);
    let cases: [(Value, &[&str]); 4] = [
        (type_edit("Q1", "Legacy", 1, -9), &[]),
        (type_edit("Q1", "Legacy", 1, -2), &[LEGACY_REFUSED]),
        (refused_unit, &[LEGACY_REFUSED]),
        (refused_removal, &[LEGACY_REFUSED]),
    ];
    for (legacy, refusals) in cases {
        let (text, warnings) = save(TYPE_SOURCE, json!([legacy, type_edit("Q1", "Length", 0, 5)]));
        assert_eq!(warnings, refusals, "{legacy}");
        let rows = owned_quantities(&text);
        assert_eq!(rows.len(), 2, "{legacy}: {text}");
        assert_eq!((rows[0].1.as_str(), rows[0].2, rows[0].3), ("Length", Some(5.0), None), "{legacy}: {text}");
        // The record of the file itself, so with its unit.
        assert_eq!(rows[1], (22, "Legacy".to_string(), Some(-9.0), Some(30)), "{legacy}: {text}");
    }
}

#[test]
fn a_repeated_negative_of_a_type_owned_set_takes_a_unit_edit_14820() {
    let mut changed = type_edit("Q1", "Legacy", 1, -9);
    changed["unit"] = json!("cm²");
    let mut removed = type_edit("Q1", "Legacy", 1, -9);
    removed["unitRemoved"] = json!(true);
    for (unit_edit, unit) in [(changed, Some(31)), (removed, None)] {
        for refused_sibling in [false, true] {
            let mut edits = vec![unit_edit.clone()];
            if refused_sibling {
                edits.push(type_edit("Q1", "Extra", 1, -2));
            }
            let (text, warnings) = save(TYPE_SOURCE, Value::Array(edits));
            assert_eq!(warnings.len(), usize::from(refused_sibling), "{warnings:?}");
            let rows = owned_quantities(&text);
            assert_eq!(rows.len(), 2, "{unit_edit}: {text}");
            assert_eq!(rows[0], (21, "Length".to_string(), Some(4.0), None), "{unit_edit}: {text}");
            assert_eq!((rows[1].1.as_str(), rows[1].2, rows[1].3), ("Legacy", Some(-9.0), unit), "{unit_edit}: {text}");
        }
    }
}

#[test]
fn refused_additions_to_a_type_leave_its_own_sets_in_place_14820() {
    let created = json!({"type":"CREATE_QUANTITY","entityId":10,"psetName":"Invalid","newValue":[
        {"name":"Only","value":-2,"quantityType":1}]});
    let (text, warnings) = save(TYPE_SOURCE, json!([type_edit("Q1", "Extra", 1, -2), created]));
    assert_eq!(warnings.len(), 2, "{warnings:?}");
    for (set, name) in [("Q1", "Extra"), ("Invalid", "Only")] {
        assert!(warnings.contains(&format!(
            "Element #10, set '{set}': Quantity '{name}': -2 is negative, and IfcQuantityArea must be at least 0"
        )), "{warnings:?}");
    }
    assert!(text.contains("'Type A',$,$,(#20),"), "{text}");
    assert!(text.contains("#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21,#22));"), "{text}");
    assert_eq!(text.matches("=IFCELEMENTQUANTITY(").count(), 1, "{text}");
}

#[test]
fn oversized_negative_ifc4x3_count_is_refused_14820() {
    let oversized = format!("-{}", "9".repeat(309));
    for (label, edit) in [
        ("named", json!({"type":"UPDATE_ATTRIBUTE","entityId":10,"attributeName":"CountValue","newValue":oversized})),
        ("positional", json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":10,"attributeName":"@3","newValue":oversized})),
    ] {
        let (text, warnings) = export_kind("IFC4X3", "Count", json!([edit]));
        assert!(text.contains("#10=IFCQUANTITYCOUNT('Original',$,$,12,$);"), "{label}: {text}");
        assert!(!text.contains(&oversized), "{label}: {text}");
        assert_eq!(warnings.len(), 1, "{label}: {warnings:?}");
        assert!(warnings[0].contains("CountValue"), "{label}: {warnings:?}");
        assert!(warnings[0].contains("-Infinity is negative, and IfcQuantityCount must be at least 0"), "{label}: {warnings:?}");
    }
}
