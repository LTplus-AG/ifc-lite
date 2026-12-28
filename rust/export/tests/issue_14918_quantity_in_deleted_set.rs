// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14918: writing a quantity into a deleted quantity set starts a new set
//! containing only the newly written quantity, without restoring old members
//! or their units.

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};
use serde_json::json;

fn walls_source() -> String {
    let raw: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/step_log_parity_vectors.json")).expect("parity fixture parses");
    raw["sources"]["walls"]
        .as_array()
        .expect("sources.walls is an array")
        .iter()
        .map(|line| line.as_str().expect("source line is a string"))
        .collect::<Vec<_>>()
        .join("\n")
        + "\n"
}

fn export_with(source: &str, mutations: serde_json::Value) -> (String, Vec<String>) {
    let log = MutationLog::from_json(&json!({ "mutations": mutations }).to_string()).expect("log parses");
    let (out, stats) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).expect("export succeeds");
    (out, stats.warnings)
}

fn entity_id_of(out: &str, needle: &str) -> u32 {
    let line = out
        .lines()
        .find(|line| line.contains(needle))
        .unwrap_or_else(|| panic!("expected line containing `{needle}` in:\n{out}"));
    line.strip_prefix('#')
        .and_then(|rest| rest.split('=').next())
        .and_then(|digits| digits.parse::<u32>().ok())
        .unwrap_or_else(|| panic!("could not parse entity id from `{line}`"))
}

#[test]
fn new_quantity_in_deleted_walls_set_starts_clean_set_14918() {
    let (out, warnings) = export_with(
        &walls_source(),
        json!([
            { "type": "DELETE_QUANTITY_SET", "entityId": 21, "psetName": "Qto_WallBaseQuantities" },
            { "type": "CREATE_QUANTITY", "entityId": 21, "psetName": "Qto_WallBaseQuantities", "propName": "Added", "newValue": 2, "quantityType": 0 }
        ]),
    );
    assert!(warnings.is_empty(), "unexpected warnings: {warnings:?}");
    for old in ["#36=", "#37=", "#38=", "#39=", "#40=", "'Length'", "'NetSideArea'", "'NetVolume'"] {
        assert!(!out.contains(old), "deleted member/set `{old}` leaked back into:\n{out}");
    }
    let qty_id = entity_id_of(&out, "=IFCQUANTITYLENGTH('Added',$,$,2.,$);");
    let set_pattern = format!("=IFCELEMENTQUANTITY('1aB2c3D4e5F6g7H8i9J0kL',#5,'Qto_WallBaseQuantities',$,$,(#{qty_id}));");
    let set_id = entity_id_of(&out, &set_pattern);
    let rel_pattern = format!("=IFCRELDEFINESBYPROPERTIES('0zY9x8W7v6U5t4S3r2Q1pO',#5,$,$,(#21),#{set_id});");
    assert!(out.contains(&rel_pattern), "expected replacement relation `{rel_pattern}` in:\n{out}");
}

#[test]
fn quantity_named_like_deleted_member_starts_clean_set_14918() {
    let (out, warnings) = export_with(
        &walls_source(),
        json!([
            { "type": "DELETE_QUANTITY_SET", "entityId": 21, "psetName": "Qto_WallBaseQuantities" },
            { "type": "CREATE_QUANTITY", "entityId": 21, "psetName": "Qto_WallBaseQuantities", "propName": "Length", "newValue": 2, "quantityType": 0 }
        ]),
    );
    assert!(warnings.is_empty(), "unexpected warnings: {warnings:?}");
    for old in ["#36=", "#37=", "#38=", "#39=", "#40=", "5000.", "'NetSideArea'", "'NetVolume'"] {
        assert!(!out.contains(old), "deleted member/set `{old}` leaked back into:\n{out}");
    }
    let qty_id = entity_id_of(&out, "=IFCQUANTITYLENGTH('Length',$,$,2.,$);");
    let set_pattern = format!("=IFCELEMENTQUANTITY('1aB2c3D4e5F6g7H8i9J0kL',#5,'Qto_WallBaseQuantities',$,$,(#{qty_id}));");
    let set_id = entity_id_of(&out, &set_pattern);
    let rel_pattern = format!("=IFCRELDEFINESBYPROPERTIES('0zY9x8W7v6U5t4S3r2Q1pO',#5,$,$,(#21),#{set_id});");
    assert!(out.contains(&rel_pattern), "expected replacement relation `{rel_pattern}` in:\n{out}");
}

const UNIT_FIXTURE: &str = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#8);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#8=IFCUNITASSIGNMENT((#2,#3));
#30=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#31=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
#20=IFCWALL('0WallGlobalId000000020',$,'Wall',$,$,$,$,$,$);
#40=IFCELEMENTQUANTITY('0QuantitySetGlobalId40',$,'Q','Own text','Own method',(#50,#51));
#42=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000042',$,$,$,(#20),#40);
#50=IFCQUANTITYLENGTH('Length',$,#30,10.,$);
#51=IFCQUANTITYAREA('Area',$,#31,15.,$);
ENDSEC;
END-ISO-10303-21;
";

#[test]
fn rewritten_same_value_quantity_does_not_inherit_deleted_unit_14918() {
    let (out, warnings) = export_with(
        UNIT_FIXTURE,
        json!([
            { "type": "DELETE_QUANTITY_SET", "entityId": 20, "psetName": "Q" },
            { "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "Length", "newValue": 10, "quantityType": 0 }
        ]),
    );
    assert!(warnings.is_empty(), "unexpected warnings: {warnings:?}");
    for old in ["#40=", "#42=", "#50=", "#51=", "'Area'"] {
        assert!(!out.contains(old), "deleted record `{old}` leaked back into:\n{out}");
    }
    // Same value 10. must NOT reuse #50 or its explicit #30 unit.
    let qty_id = entity_id_of(&out, "=IFCQUANTITYLENGTH('Length',$,$,10.,$);");
    let set_pattern = format!("=IFCELEMENTQUANTITY('0QuantitySetGlobalId40',$,'Q','Own text','Own method',(#{qty_id}));");
    let set_id = entity_id_of(&out, &set_pattern);
    let rel_pattern = format!("=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000042',$,$,$,(#20),#{set_id});");
    assert!(out.contains(&rel_pattern), "expected replacement relation `{rel_pattern}` in:\n{out}");
}

#[test]
fn pre_delete_edits_updates_and_member_deletes_in_recreated_set_14918() {
    // Member added before deleting the set must not survive into the recreated set;
    // updating one recreated member and deleting another leaves only the surviving edit.
    let (out, warnings) = export_with(
        UNIT_FIXTURE,
        json!([
            { "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "BeforeDelete", "newValue": 1, "quantityType": 0 },
            { "type": "DELETE_QUANTITY_SET", "entityId": 20, "psetName": "Q" },
            { "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "A", "newValue": 3, "quantityType": 0 },
            { "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "B", "newValue": 4, "quantityType": 1 },
            { "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "A", "newValue": 5, "quantityType": 0 },
            { "type": "DELETE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "B" }
        ]),
    );
    assert!(warnings.is_empty(), "unexpected warnings: {warnings:?}");
    for absent in ["'BeforeDelete'", "'Length'", "'Area'", "'B'"] {
        assert!(!out.contains(absent), "stale member `{absent}` leaked into:\n{out}");
    }
    let qty_id = entity_id_of(&out, "=IFCQUANTITYLENGTH('A',$,$,5.,$);");
    let set_pattern = format!("=IFCELEMENTQUANTITY('0QuantitySetGlobalId40',$,'Q','Own text','Own method',(#{qty_id}));");
    assert!(out.contains(&set_pattern), "expected `{set_pattern}` in:\n{out}");

    // Deleting the last recreated quantity leaves no Q set at all.
    let (empty_out, empty_warnings) = export_with(
        UNIT_FIXTURE,
        json!([
            { "type": "DELETE_QUANTITY_SET", "entityId": 20, "psetName": "Q" },
            { "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "Length", "newValue": 5, "quantityType": 0 },
            { "type": "DELETE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "Length" }
        ]),
    );
    assert!(empty_warnings.is_empty(), "unexpected warnings: {empty_warnings:?}");
    assert!(!empty_out.contains("IFCELEMENTQUANTITY("), "expected no Q set after deleting its only recreated member:\n{empty_out}");
}

#[test]
fn double_delete_and_shared_set_recreate_14918() {
    let (out, warnings) = export_with(
        UNIT_FIXTURE,
        json!([
            { "type": "DELETE_QUANTITY_SET", "entityId": 20, "psetName": "Q" },
            { "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "First", "newValue": 1, "quantityType": 0 },
            { "type": "DELETE_QUANTITY_SET", "entityId": 20, "psetName": "Q" },
            { "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "Second", "newValue": 2, "quantityType": 0 }
        ]),
    );
    assert!(warnings.is_empty(), "unexpected warnings: {warnings:?}");
    assert!(!out.contains("'First'"), "deleted recreated member leaked:\n{out}");
    assert!(!out.contains("'Length'"), "original member leaked:\n{out}");
    let qty_id = entity_id_of(&out, "=IFCQUANTITYLENGTH('Second',$,$,2.,$);");
    let set_pattern = format!("=IFCELEMENTQUANTITY('0QuantitySetGlobalId40',$,'Q','Own text','Own method',(#{qty_id}));");
    assert!(out.contains(&set_pattern), "expected `{set_pattern}` in:\n{out}");

    // Shared set: recreating Q for #20 leaves #21 on the original #40/#50/#51.
    let shared = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#20=IFCWALL('0WallGlobalId000000020',$,'Wall A',$,$,$,$,$,$);
#21=IFCWALL('0WallGlobalId000000021',$,'Wall B',$,$,$,$,$,$);
#40=IFCELEMENTQUANTITY('0QuantitySetGlobalId40',$,'Q',$,$,(#50,#51));
#42=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000042',$,$,$,(#20,#21),#40);
#50=IFCQUANTITYLENGTH('Length',$,$,10.,$);
#51=IFCQUANTITYAREA('Area',$,$,15.,$);
ENDSEC;
END-ISO-10303-21;
";
    let (shared_out, shared_warnings) = export_with(
        shared,
        json!([
            { "type": "DELETE_QUANTITY_SET", "entityId": 20, "psetName": "Q" },
            { "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "OnlyA", "newValue": 9, "quantityType": 0 }
        ]),
    );
    assert!(shared_warnings.is_empty(), "unexpected warnings: {shared_warnings:?}");
    assert!(shared_out.contains("#40=IFCELEMENTQUANTITY('0QuantitySetGlobalId40',$,'Q',$,$,(#50,#51));"), "shared #40 must remain for #21:\n{shared_out}");
    assert!(shared_out.contains("(#21),#40);"), "shared relation must keep #21:\n{shared_out}");
    let only_a = entity_id_of(&shared_out, "=IFCQUANTITYLENGTH('OnlyA',$,$,9.,$);");
    let new_set_id = entity_id_of(&shared_out, &format!("'Q',$,$,(#{only_a}));"));
    assert!(shared_out.contains(&format!("(#20),#{new_set_id});")), "wall #20 must link to its new Q set:\n{shared_out}");
}

#[test]
fn unit_bearing_quantity_in_deleted_set_keeps_its_written_unit_14673() {
    // Metre project (#2) with millimetre unit (#30): writing `10 mm` into deleted set Q
    // must keep #30. The array write must use #3 (m²), not the deleted member’s #31 (mm²).
    for (label, mutations, expected_member) in [
        (
            "CREATE_QUANTITY with unit",
            json!([
                { "type": "DELETE_QUANTITY_SET", "entityId": 20, "psetName": "Q" },
                { "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "Length", "newValue": 10, "quantityType": 0, "unit": "mm" }
            ]),
            "=IFCQUANTITYLENGTH('Length',$,#30,10.,$);",
        ),
        (
            "UPDATE_QUANTITY with unit",
            json!([
                { "type": "DELETE_QUANTITY_SET", "entityId": 20, "psetName": "Q" },
                { "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "Length", "newValue": 10, "quantityType": 0 },
                { "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "Length", "newValue": 10, "quantityType": 0, "unit": "mm" }
            ]),
            "=IFCQUANTITYLENGTH('Length',$,#30,10.,$);",
        ),
        (
            "createQuantitySet member with unit",
            json!([
                { "type": "DELETE_QUANTITY_SET", "entityId": 20, "psetName": "Q" },
                { "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Q", "newValue": [{ "name": "Area", "value": 15, "quantityType": 1, "unit": "m²" }] }
            ]),
            "=IFCQUANTITYAREA('Area',$,#3,15.,$);",
        ),
    ] {
        let (out, warnings) = export_with(UNIT_FIXTURE, mutations);
        assert!(warnings.is_empty(), "{label}: {warnings:?}");
        for old in ["#40=", "#42=", "#50=", "#51="] {
            assert!(!out.contains(old), "{label}: stale record {old} in {out}");
        }
        let id = entity_id_of(&out, expected_member);
        let set = entity_id_of(&out, &format!("=IFCELEMENTQUANTITY('0QuantitySetGlobalId40',$,'Q','Own text','Own method',(#{id}));"));
        assert!(out.contains(&format!("=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000042',$,$,$,(#20),#{set});")), "{label}: {out}");
    }

    // Control: whitespace-only unit string is treated as unitless and succeeds.
    let (out, warnings) = export_with(
        UNIT_FIXTURE,
        json!([
            { "type": "DELETE_QUANTITY_SET", "entityId": 20, "psetName": "Q" },
            { "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Q", "propName": "Length", "newValue": 10, "quantityType": 0, "unit": "  " }
        ]),
    );
    assert!(warnings.is_empty(), "unexpected warnings: {warnings:?}");
    assert!(out.contains("=IFCQUANTITYLENGTH('Length',$,$,10.,$);"), "expected unitless quantity in:\n{out}");
}
