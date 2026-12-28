// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! An edited property keeps the unit and measure type it had in the file only
//! while the measure keeps its kind (#14996). The TypeScript half, with the
//! same model and the same results, is
//! `packages/export/src/property-unit-on-type-change.test.ts`.

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};
use serde_json::{json, Value};

const STRING: u8 = 0;
const REAL: u8 = 1;
const INTEGER: u8 = 2;
const BOOLEAN: u8 = 3;
const LOGICAL: u8 = 4;
const LABEL: u8 = 5;
const IDENTIFIER: u8 = 6;
const TEXT: u8 = 7;

const FILE: &str = "\
ISO-10303-21;\n\
HEADER;\n\
FILE_DESCRIPTION((''),'2;1');\n\
FILE_NAME('t.ifc','',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\n\
ENDSEC;\n\
DATA;\n\
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);\n\
#2=IFCUNITASSIGNMENT((#3,#4));\n\
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#4=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);\n\
#31=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);\n\
#20=IFCPROPERTYSET('0000000000000000000020',$,'Pset_Custom',$,(#21,#23,#24,#25,#26,#27,#28,#29));\n\
#21=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(42.),#31);\n\
#23=IFCPROPERTYSINGLEVALUE('Blank',$,$,#31);\n\
#24=IFCPROPERTYLISTVALUE('Lengths',$,(IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(20.)),#31);\n\
#25=IFCPROPERTYSINGLEVALUE('PlainReal',$,IFCREAL(45.),#31);\n\
#26=IFCPROPERTYBOUNDEDVALUE('Range',$,IFCLENGTHMEASURE(9.),IFCLENGTHMEASURE(1.),#31,$);\n\
#27=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('old'),#31);\n\
#28=IFCPROPERTYSINGLEVALUE('Flag',$,IFCBOOLEAN(.T.),#31);\n\
#29=IFCPROPERTYSINGLEVALUE('State',$,IFCLOGICAL(.T.),#31);\n\
#22=IFCRELDEFINESBYPROPERTIES('0000000000000000000022',$,$,$,(#10),#20);\n\
ENDSEC;\n\
END-ISO-10303-21;\n";

/// One `UPDATE_PROPERTY` of the change log.
fn edit(name: &str, value: Value, value_type: u8, data_type: Option<&str>, unit: Option<&str>) -> Value {
    let mut edit = json!({
        "id": "m1", "type": "UPDATE_PROPERTY", "timestamp": 0, "modelId": "m", "entityId": 10,
        "psetName": "Pset_Custom", "propName": name, "oldValue": null, "newValue": value, "valueType": value_type,
    });
    if let Some(data_type) = data_type {
        edit["dataType"] = json!(data_type);
    }
    if let Some(unit) = unit {
        edit["unit"] = json!(unit);
    }
    edit
}

/// `NominalValue,Unit` of property `name` after the edits.
fn written(name: &str, edits: &[Value]) -> String {
    let log: MutationLog = serde_json::from_value(json!({ "mutations": edits })).expect("log parses");
    let options = StepOptions { schema: Some("IFC4".into()), ..StepOptions::default() };
    let (text, _) = export_step_with_log(FILE.as_bytes(), &options, &log).expect("exports");
    let start = format!("IFCPROPERTYSINGLEVALUE('{name}',$,");
    let line = text.lines().rfind(|line| line.contains(&start)).unwrap_or_else(|| panic!("no {name} in:\n{text}"));
    let rest = &line[line.find(&start).expect("found above") + start.len()..];
    rest.strip_suffix(");").expect("record ends").to_string()
}

fn edited(name: &str, value: Value, value_type: u8, data_type: Option<&str>, unit: Option<&str>) -> String {
    written(name, &[edit(name, value, value_type, data_type, unit)])
}

#[test]
fn a_new_number_stays_in_the_unit_of_the_file() {
    assert_eq!(edited("Width", json!(45), REAL, None, None), "IFCLENGTHMEASURE(45.),#31");
    // The caller sees a whole number; the property is still a length.
    assert_eq!(edited("Width", json!(45), INTEGER, None, None), "IFCLENGTHMEASURE(45.),#31");
    assert_eq!(edited("Width", json!(5), REAL, Some("IFCPOSITIVELENGTHMEASURE"), None), "IFCPOSITIVELENGTHMEASURE(5.),#31");
    assert_eq!(edited("PlainReal", json!(48), INTEGER, None, None), "IFCREAL(48.),#31");
    assert_eq!(edited("Lengths", json!(5), INTEGER, None, None), "IFCLENGTHMEASURE(5.),#31");
    assert_eq!(edited("Range", json!(5), REAL, None, None), "IFCLENGTHMEASURE(5.),#31");
}

#[test]
fn another_kind_of_value_leaves_the_unit_behind() {
    assert_eq!(edited("Width", json!(5), REAL, Some("IFCMASSMEASURE"), None), "IFCMASSMEASURE(5.),$");
    assert_eq!(edited("Width", json!(5), INTEGER, Some("IFCINTEGER"), None), "IFCINTEGER(5),$");
    assert_eq!(edited("Width", json!(5), REAL, Some("IFCREAL"), None), "IFCREAL(5.),$");
    assert_eq!(edited("Width", json!("wide"), LABEL, None, None), "IFCLABEL('wide'),$");
    assert_eq!(edited("Width", json!(true), BOOLEAN, None, None), "IFCBOOLEAN(.T.),$");
    assert_eq!(edited("Lengths", json!("wide"), LABEL, None, None), "IFCLABEL('wide'),$");
    assert_eq!(edited("Range", json!("wide"), STRING, None, None), "IFCLABEL('wide'),$");
}

#[test]
fn a_number_for_an_empty_value_is_in_its_unit() {
    assert_eq!(edited("Blank", json!(4.5), REAL, None, None), "IFCREAL(4.5),#31");
    assert_eq!(edited("Blank", json!(45), REAL, Some("IFCLENGTHMEASURE"), None), "IFCLENGTHMEASURE(45.),#31");
    assert_eq!(edited("Blank", json!("none"), LABEL, None, None), "IFCLABEL('none'),$");
}

/// Whatever the property held before: a length, a plain number, nothing, or a
/// value of the same type to which the file gives a unit.
#[test]
fn a_value_that_is_no_number_takes_over_no_unit() {
    let values = [
        (json!("new"), STRING, "IFCLABEL('new'),$"),
        (json!("new"), LABEL, "IFCLABEL('new'),$"),
        (json!("new"), IDENTIFIER, "IFCIDENTIFIER('new'),$"),
        (json!("new"), TEXT, "IFCTEXT('new'),$"),
        (json!(false), BOOLEAN, "IFCBOOLEAN(.F.),$"),
        (json!(false), LOGICAL, "IFCLOGICAL(.F.),$"),
        (json!(null), LOGICAL, "IFCLOGICAL(.U.),$"),
    ];
    for name in ["Width", "PlainReal", "Lengths", "Range", "Blank", "Note", "Flag", "State"] {
        for (value, value_type, expected) in &values {
            assert_eq!(edited(name, value.clone(), *value_type, None, None), *expected, "{name}, type {value_type}");
        }
    }
    // The same when the edit states the type the file has.
    assert_eq!(edited("Note", json!("new"), STRING, Some("IFCLABEL"), None), "IFCLABEL('new'),$");
    assert_eq!(edited("Flag", json!(false), BOOLEAN, Some("IFCBOOLEAN"), None), "IFCBOOLEAN(.F.),$");
}

#[test]
fn text_takes_over_no_unit_from_an_earlier_edit() {
    for name in ["Width", "Blank"] {
        let number = edit(name, json!(5), REAL, Some("IFCLENGTHMEASURE"), Some("METRE"));
        let text = edit(name, json!("none"), LABEL, None, None);
        assert_eq!(written(name, std::slice::from_ref(&number)), "IFCLENGTHMEASURE(5.),#3", "{name}");
        assert_eq!(written(name, &[number, text]), "IFCLABEL('none'),$", "{name}");
    }
}

#[test]
fn a_cleared_value_is_still_in_its_unit() {
    assert_eq!(edited("Width", json!(null), REAL, None, None), "$,#31");
    assert_eq!(edited("Blank", json!(null), STRING, None, None), "$,#31");
    // Whatever it held before, and whether the caller calls the empty value a text or a number.
    for name in ["Width", "PlainReal", "Lengths", "Range", "Blank", "Note", "Flag", "State"] {
        for value_type in [STRING, LABEL, IDENTIFIER, TEXT, REAL, INTEGER] {
            assert_eq!(edited(name, json!(null), value_type, None, None), "$,#31", "{name}, type {value_type}");
        }
    }
    // Only a cleared text keeps it, not a text that holds something.
    assert_eq!(edited("Width", json!("wide"), STRING, None, None), "IFCLABEL('wide'),$");
}

#[test]
fn a_cleared_value_leaves_its_unit_only_for_another_kind_of_measure() {
    // A text type names no measure, and the same kind of measure has the same unit.
    assert_eq!(edited("Width", json!(null), STRING, Some("IFCLABEL"), None), "$,#31");
    assert_eq!(edited("Width", json!(null), STRING, Some("IFCPOSITIVELENGTHMEASURE"), None), "$,#31");
    assert_eq!(edited("Blank", json!(null), STRING, Some("IFCLENGTHMEASURE"), None), "$,#31");
    assert_eq!(edited("Width", json!(null), REAL, Some("IFCMASSMEASURE"), None), "$,$");
    assert_eq!(edited("Width", json!(null), STRING, Some("IFCMASSMEASURE"), None), "$,$");
}

#[test]
fn a_unit_named_by_the_edit_is_written() {
    assert_eq!(edited("Width", json!(1), REAL, None, Some("METRE")), "IFCLENGTHMEASURE(1.),#3");
    // Also beside text, as the shared vectors have it (#15062).
    assert_eq!(edited("Note", json!("new"), LABEL, None, Some("METRE")), "IFCLABEL('new'),#3");
}
