// SPDX-License-Identifier: MPL-2.0

//! #12656, the Rust twin of `edited-quantity-set-keeps-global-id.test.ts`: a
//! regenerated quantity set keeps the GlobalId of the source set it replaces,
//! and its relation the GlobalId of a withheld source relation, never one
//! still written.

use std::collections::HashSet;

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

const SOURCE: &str = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);\n\
#9=IFCWALL('0OSuGGYUFyIf0LtE29OSuI',$,'Wall B',$,$,$,$,$,$);\n\
#30=IFCQUANTITYLENGTH('Length',$,$,5.,$);\n\
#31=IFCQUANTITYAREA('Area',$,$,12.,$);\n\
#32=IFCELEMENTQUANTITY('1ownQsetGlobalId000001',$,'Qto_Own',$,$,(#30,#31));\n\
#33=IFCRELDEFINESBYPROPERTIES('1ownQrelGlobalId000001',$,$,$,(#8),#32);\n\
#40=IFCQUANTITYLENGTH('Height',$,$,3.,$);\n\
#41=IFCELEMENTQUANTITY('2sharedQsetGlobalId001',$,'Qto_Shared',$,$,(#40));\n\
#42=IFCRELDEFINESBYPROPERTIES('2sharedQrelGlobalId001',$,$,$,(#8,#9),#41);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

fn export(mutation: &str) -> String {
    let log = MutationLog::from_json(&format!(r#"{{"mutations":[{mutation}]}}"#)).expect("log");
    let (output, _) = export_step_with_log(SOURCE.as_bytes(), &StepOptions::default(), &log).expect("export");
    // A record's leading GlobalId: `#n=IFCTYPE('...'`, DATA records only.
    let guids: Vec<&str> = output
        .lines()
        .filter(|l| l.starts_with('#'))
        .filter_map(|l| l.split_once("('").map(|(_, rest)| &rest[..rest.find('\'').unwrap_or(0)]))
        .filter(|g| g.len() == 22)
        .collect();
    assert_eq!(guids.iter().collect::<HashSet<_>>().len(), guids.len(), "a GlobalId written twice:\n{output}");
    output
}

fn export_edit(set: &str, quantity: &str) -> String {
    export(&format!(
        r#"{{"type":"UPDATE_QUANTITY","entityId":8,"psetName":"{set}","propName":"{quantity}","newValue":7,"quantityType":0}}"#
    ))
}

/// The regenerated copy of set `name`: its line that is not source record `source`.
fn copy_of<'a>(output: &'a str, name: &str, source: u32) -> &'a str {
    let prefix = format!("#{source}=");
    output
        .lines()
        .find(|l| l.contains("=IFCELEMENTQUANTITY(") && l.contains(&format!("'{name}'")) && !l.starts_with(&prefix))
        .unwrap_or_else(|| panic!("no copy of {name}:\n{output}"))
}

/// The relation line whose RelatingPropertyDefinition is the record on `set_line`.
fn rel_of<'a>(output: &'a str, set_line: &str) -> &'a str {
    let needle = format!(",#{});", &set_line[1..set_line.find('=').unwrap()]);
    output
        .lines()
        .find(|l| l.contains("=IFCRELDEFINESBYPROPERTIES(") && l.contains(&needle))
        .unwrap_or_else(|| panic!("no relation for {set_line}:\n{output}"))
}

#[test]
fn an_edited_quantity_set_of_one_element_keeps_its_global_ids() {
    let output = export_edit("Qto_Own", "Length");
    let set = copy_of(&output, "Qto_Own", 32);
    assert!(set.contains("('1ownQsetGlobalId000001'"), "{output}");
    assert!(rel_of(&output, set).contains("('1ownQrelGlobalId000001'"), "{output}");
}

#[test]
fn deleting_one_quantity_keeps_them_too() {
    let output = export(r#"{"type":"DELETE_QUANTITY","entityId":8,"psetName":"Qto_Own","propName":"Area"}"#);
    let set = copy_of(&output, "Qto_Own", 32);
    assert!(!set.contains("#31"), "{output}");
    assert!(set.contains("('1ownQsetGlobalId000001'"), "{output}");
    assert!(rel_of(&output, set).contains("('1ownQrelGlobalId000001'"), "{output}");
}

#[test]
fn a_quantity_set_still_shared_keeps_its_global_ids_and_the_copy_gets_new_ones() {
    let output = export_edit("Qto_Shared", "Height");
    assert!(output.contains("#42=IFCRELDEFINESBYPROPERTIES('2sharedQrelGlobalId001',$,$,$,(#9),#41);"), "{output}");
    // The copy is related to #8; `export` rules out it repeating either GlobalId.
    let copy = copy_of(&output, "Qto_Shared", 41);
    assert!(rel_of(&output, copy).contains(",(#8),"), "{output}");
}
