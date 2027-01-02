// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15076: Rust `step_log` parity with `StepExporter` for record-bound set
//! deletions across renames (including `setOverlay.after.deletedRecordIds`,
//! post-rename member edits/inserts, native member preservation, and reversed
//! source order).

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

const GUID_P1: &str = "2BBBBBBBBBBBBBBBBBB011";
const GUID_P2: &str = "2BBBBBBBBBBBBBBBBBB012";
const GUID_Q1: &str = "2BBBBBBBBBBBBBBBBBB015";
const GUID_Q2: &str = "2BBBBBBBBBBBBBBBBBB017";

fn source_model(reversed: bool) -> String {
    let p1 = "\
#101=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('fromP'),$);\n\
#102=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('oldP'),$);\n\
#11=IFCPROPERTYSET('2BBBBBBBBBBBBBBBBBB011',$,'P',$,(#101,#102));\n\
#21=IFCRELDEFINESBYPROPERTIES('2BBBBBBBBBBBBBBBBBB021',$,$,$,(#1),#11);\n";
    let p2 = "\
#103=IFCPROPERTYSINGLEVALUE('B','native desc',IFCLABEL('fromP2'),$);\n\
#104=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('keepP2'),$);\n\
#105=IFCPROPERTYBOUNDEDVALUE('Bound','bounded desc',IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(2.),$,$);\n\
#12=IFCPROPERTYSET('2BBBBBBBBBBBBBBBBBB012',$,'P2',$,(#103,#104,#105));\n\
#22=IFCRELDEFINESBYPROPERTIES('2BBBBBBBBBBBBBBBBBB022',$,$,$,(#1),#12);\n";
    let q1 = "\
#111=IFCQUANTITYLENGTH('L',$,$,5.,$);\n\
#112=IFCQUANTITYLENGTH('KeepQ',$,$,3.,$);\n\
#15=IFCELEMENTQUANTITY('2BBBBBBBBBBBBBBBBBB015',$,'Q',$,'m1',(#111,#112));\n\
#23=IFCRELDEFINESBYPROPERTIES('2BBBBBBBBBBBBBBBBBB023',$,$,$,(#1),#15);\n";
    let q2 = "\
#113=IFCQUANTITYLENGTH('L',$,$,1.,$);\n\
#114=IFCQUANTITYLENGTH('W',$,$,7.,$);\n\
#17=IFCELEMENTQUANTITY('2BBBBBBBBBBBBBBBBBB017',$,'Q2',$,'m2',(#113,#114));\n\
#24=IFCRELDEFINESBYPROPERTIES('2BBBBBBBBBBBBBBBBBB024',$,$,$,(#1),#17);\n";
    let (psets, qsets) = if reversed { (format!("{p2}{p1}"), format!("{q2}{q1}")) } else { (format!("{p1}{p2}"), format!("{q1}{q2}")) };
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');\n\
FILE_NAME('deleted-set-rename.ifc','2026-12-29T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCWALL('2BBBBBBBBBBBBBBBBBB001',$,'Wall',$,$,$,$,$,$);\n\
{psets}{qsets}ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn run(source: &str, mutations_json: &str) -> String {
    let log = MutationLog::from_json(&format!(r#"{{"mutations":[{mutations_json}]}}"#)).expect("log parses");
    let (out, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).expect("log applies");
    out
}

#[test]
fn deleted_property_set_stays_deleted_after_record_rename() {
    let src = source_model(false);
    for (with_overlay, rename) in [
        (
            r#","setOverlay":{"after":{"entityId":1,"deletedRecordIds":[11]}}"#,
            r#"{"type":"UPDATE_ATTRIBUTE","entityId":11,"attributeName":"Name","newValue":"R"}"#,
        ),
        (
            "",
            r#"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":11,"attributeName":"@2","newValue":"R"}"#,
        ),
    ] {
        let out = run(&src, &format!(r#"{{"type":"DELETE_PROPERTY_SET","entityId":1,"psetName":"P"{with_overlay}}},{rename}"#));
        assert!(!out.contains(GUID_P1), "deleted set #11 must stay withheld after rename:\n{out}");
        assert!(!out.contains("#101="), "deleted member #101 must stay withheld:\n{out}");
        assert!(out.contains(GUID_P2), "sibling set #12 must remain:\n{out}");
    }
}

#[test]
fn sibling_property_set_renamed_to_deleted_name_preserves_native_members_and_edits() {
    for reversed in [false, true] {
        let src = source_model(reversed);
        let out = run(
            &src,
            r#"{"type":"DELETE_PROPERTY_SET","entityId":1,"psetName":"P","setOverlay":{"after":{"entityId":1,"deletedRecordIds":[11]}}},{"type":"UPDATE_ATTRIBUTE","entityId":12,"attributeName":"Name","newValue":"P"},{"type":"UPDATE_PROPERTY","entityId":1,"psetName":"P","propName":"Shared","newValue":"edited","valueType":5},{"type":"CREATE_PROPERTY","entityId":1,"psetName":"P","propName":"Added","newValue":"fresh","valueType":5}"#,
        );
        assert!(out.contains(GUID_P2), "surviving set #12 GlobalId must remain:\n{out}");
        assert!(!out.contains(GUID_P1), "deleted set #11 must stay withheld:\n{out}");
        assert!(out.contains("IFCPROPERTYSINGLEVALUE('B','native desc',IFCLABEL('fromP2'),$);"), "untouched description must survive:\n{out}");
        assert!(out.contains("IFCPROPERTYBOUNDEDVALUE('Bound','bounded desc',IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(2.),$,$);"), "untouched bounded property must survive:\n{out}");
        assert!(out.contains("IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('edited'),$);"), "post-rename edit must apply:\n{out}");
        assert!(out.contains("IFCPROPERTYSINGLEVALUE('Added',$,IFCLABEL('fresh'),$);"), "post-rename insert must apply:\n{out}");
    }
}

#[test]
fn true_delete_then_recreate_does_not_reuse_deleted_members() {
    let src = source_model(false);
    let out = run(
        &src,
        r#"{"type":"DELETE_PROPERTY_SET","entityId":1,"psetName":"P","setOverlay":{"after":{"entityId":1,"deletedRecordIds":[11]}}},{"type":"CREATE_PROPERTY","entityId":1,"psetName":"P","propName":"Fresh","newValue":"only","valueType":5}"#,
    );
    assert!(!out.contains("IFCPROPERTYSINGLEVALUE('A'"), "deleted member A must not be reused:\n{out}");
    assert!(!out.contains("IFCLABEL('oldP')"), "deleted member Shared must not be reused:\n{out}");
    assert!(out.contains("IFCPROPERTYSINGLEVALUE('Fresh',$,IFCLABEL('only'),$);"), "recreated member must appear:\n{out}");
}

#[test]
fn deleted_quantity_set_and_renamed_sibling_with_edits_in_both_orders() {
    let del_then_rename_self = run(
        &source_model(false),
        r#"{"type":"DELETE_QUANTITY_SET","entityId":1,"psetName":"Q","setOverlay":{"after":{"entityId":1,"deletedRecordIds":[15]}}},{"type":"UPDATE_ATTRIBUTE","entityId":15,"attributeName":"Name","newValue":"R"}"#,
    );
    assert!(!del_then_rename_self.contains(GUID_Q1), "deleted qset #15 must stay withheld after rename:\n{del_then_rename_self}");
    assert!(del_then_rename_self.contains(GUID_Q2), "sibling qset #17 must remain:\n{del_then_rename_self}");

    for reversed in [false, true] {
        let src = source_model(reversed);
        let out = run(
            &src,
            r#"{"type":"DELETE_QUANTITY_SET","entityId":1,"psetName":"Q","setOverlay":{"after":{"entityId":1,"deletedRecordIds":[15]}}},{"type":"UPDATE_ATTRIBUTE","entityId":17,"attributeName":"Name","newValue":"Q"},{"type":"UPDATE_QUANTITY","entityId":1,"psetName":"Q","propName":"L","newValue":9,"quantityType":0},{"type":"CREATE_QUANTITY","entityId":1,"psetName":"Q","propName":"Added","newValue":4,"quantityType":0}"#,
        );
        assert!(out.contains(GUID_Q2), "surviving qset #17 GlobalId must remain:\n{out}");
        assert!(!out.contains(GUID_Q1), "deleted qset #15 must stay withheld:\n{out}");
        assert!(out.contains("IFCQUANTITYLENGTH('L',$,$,9.,$);"), "edited L must be 9:\n{out}");
        assert!(out.contains("IFCQUANTITYLENGTH('W',$,$,7.,$);"), "untouched W must survive:\n{out}");
        assert!(out.contains("IFCQUANTITYLENGTH('Added',$,$,4.,$);"), "inserted Added must be 4:\n{out}");
    }
}

#[test]
fn delete_quantity_set_with_recorded_ids_does_not_delete_previously_renamed_qset() {
    for reversed in [false, true] {
        let src = source_model(reversed);
        let out = run(
            &src,
            r#"{"type":"UPDATE_ATTRIBUTE","entityId":15,"attributeName":"Name","newValue":"R"},{"type":"UPDATE_ATTRIBUTE","entityId":17,"attributeName":"Name","newValue":"Q"},{"type":"DELETE_QUANTITY_SET","entityId":1,"psetName":"Q","setOverlay":{"after":{"entityId":1,"deletedRecordIds":[17]}}}"#,
        );
        assert!(out.contains(GUID_Q1), "renamed qset #15/R must survive:\n{out}");
        assert!(out.contains(&format!("IFCELEMENTQUANTITY('{GUID_Q1}',$,'R',")), "qset #15 must keep renamed Name 'R':\n{out}");
        assert!(out.contains("IFCQUANTITYLENGTH('KeepQ',$,$,3.,$);"), "qset #15 member KeepQ must survive:\n{out}");
        assert!(!out.contains(GUID_Q2), "deleted qset #17 must disappear:\n{out}");
        assert!(!out.contains("#17="), "deleted qset #17 record must disappear:\n{out}");
    }
}

#[test]
fn reattached_other_filled_set_keeps_relation_or_applies_later_property_edit() {
    let src = "\
ISO-10303-21;\n\
HEADER;\n\
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');\n\
FILE_NAME('reattach-other.ifc','2026-12-29T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\n\
ENDSEC;\n\
DATA;\n\
#1=IFCPROJECT('1A00000000000000000001',$,'Project',$,$,$,$,$,$);\n\
#10=IFCWALL('1A00000000000000000010',$,'Wall',$,$,$,$,$,$);\n\
#31=IFCPROPERTYSET('1A00000000000000000031',$,'P',$,(#33,#34));\n\
#32=IFCRELDEFINESBYPROPERTIES('1A00000000000000000032',$,$,$,(#10),#31);\n\
#33=IFCPROPERTYLISTVALUE('A',$,(IFCLABEL('x'),IFCLABEL('y')),$);\n\
#34=IFCPROPERTYSINGLEVALUE('C',$,IFCLABEL('c'),$);\n\
#41=IFCPROPERTYSET('1A00000000000000000041',$,'P',$,(#43));\n\
#42=IFCRELDEFINESBYPROPERTIES('1A00000000000000000042',$,$,$,(#60),#41);\n\
#43=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('other'),$);\n\
#60=IFCWALL('1A00000000000000000060',$,'Other wall',$,$,$,$,$,$);\n\
ENDSEC;\n\
END-ISO-10303-21;\n";

    let new_entities = r##"[{"expressId":61,"type":"IfcRelDefinesByProperties","attributes":["1A00000000000000000061",null,null,null,["#10"],"#41"],"creationId":"c1"}]"##;
    let kept_log = MutationLog::from_json(&format!(
        r#"{{"modelId":"m","mutations":[{{"id":"0","type":"DELETE_PROPERTY_SET","entityId":10,"psetName":"P","setOverlay":{{"after":{{"entityId":10,"deletedRecordIds":[31]}}}}}},{{"id":"c1","type":"CREATE_ENTITY","entityId":61,"attributeName":"IfcRelDefinesByProperties"}}],"newEntities":{new_entities}}}"#
    ))
    .expect("kept log parses");
    let (kept_out, _) = export_step_with_log(src.as_bytes(), &StepOptions::default(), &kept_log).expect("kept export succeeds");
    assert!(kept_out.contains("#61="), "reattached relation #61 must survive:\n{kept_out}");
    assert!(kept_out.contains("#41="), "shared filled set #41 must survive:\n{kept_out}");
    assert!(kept_out.contains("#42="), "other owner relation #42 must survive:\n{kept_out}");
    assert!(!kept_out.contains("#31="), "deleted set #31 must disappear:\n{kept_out}");
    assert!(!kept_out.contains("#32="), "deleted relation #32 must disappear:\n{kept_out}");
    assert_eq!(kept_out.matches("=IFCPROPERTYSET(").count(), 1, "must not duplicate #41:\n{kept_out}");

    let edited_log = MutationLog::from_json(&format!(
        r#"{{"modelId":"m","mutations":[{{"id":"0","type":"DELETE_PROPERTY_SET","entityId":10,"psetName":"P","setOverlay":{{"after":{{"entityId":10,"deletedRecordIds":[31]}}}}}},{{"id":"c1","type":"CREATE_ENTITY","entityId":61,"attributeName":"IfcRelDefinesByProperties"}},{{"id":"2","type":"UPDATE_PROPERTY","entityId":10,"psetName":"P","propName":"B","newValue":"b","valueType":5}}],"newEntities":{new_entities}}}"#
    ))
    .expect("edited log parses");
    let (edited_out, _) = export_step_with_log(src.as_bytes(), &StepOptions::default(), &edited_log).expect("edited export succeeds");
    assert!(!edited_out.contains("#31="), "deleted set #31 must disappear:\n{edited_out}");
    assert!(!edited_out.contains("#32="), "deleted relation #32 must disappear:\n{edited_out}");
    assert!(!edited_out.contains("#61="), "edited reattached relation #61 must be replaced:\n{edited_out}");
    assert!(edited_out.contains("#41="), "other owner set #41 must remain:\n{edited_out}");
    assert!(edited_out.contains("#42="), "other owner relation #42 must remain:\n{edited_out}");
    assert!(edited_out.contains("#43=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('other'),$);"), "untouched member #43 must be reused:\n{edited_out}");
    assert!(edited_out.contains("IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('b'),$);"), "later property write B must appear:\n{edited_out}");
    assert_eq!(edited_out.matches("=IFCPROPERTYSET(").count(), 2, "expected #41 for #60 plus regenerated set for #10:\n{edited_out}");
}
