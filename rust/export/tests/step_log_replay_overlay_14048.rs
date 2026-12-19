// SPDX-License-Identifier: MPL-2.0

//! #14048: replaying a mutation log into the overlay must leave what
//! `importMutations` leaves in a view wired like the viewer's
//! (`applyMutationsBatch`, `property-overlay-ops.ts`,
//! `current-property-sets.ts`, `predefinedSetRefusal`), and a merged export may only warn about
//! georeferencing edits a log actually requests (`hasGeorefEdits`).

use ifc_lite_export::{
    export_merged_models_with_logs, export_step_with_log, MergedModel, MergedOptions, MutationLog, StepOptions,
};

const IFC4: &str = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCWALL('0WallGlobalId000000001',$,'Wall',$,$,$,$,$,$);\n\
#2=IFCPROJECT('0ProjectGlobalId000002',$,'Project',$,$,$,$,$,#11);\n\
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#11=IFCUNITASSIGNMENT((#10));\n\
#20=IFCPROPERTYSINGLEVALUE('Empty',$,$,$);\n\
#21=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('k'),$);\n\
#22=IFCPROPERTYSET('0PsetGlobalId000000022',$,'Pset_A',$,(#20,#21));\n\
#23=IFCRELDEFINESBYPROPERTIES('0RelGlobalId0000000023',$,$,$,(#1),#22);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

const IFC2X3_STYLES: &str = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n\
#30=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('EI30'),$);\n\
#31=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('k'),$);\n\
#32=IFCPROPERTYSET('0DoorSetGlobalId000032',$,'Pset_DoorCommon',$,(#30,#31));\n\
#33=IFCDOORSTYLE('0DoorStyleGlobalId0033',$,'Door style',$,$,(#32),$,$,.SINGLE_SWING_LEFT.,.WOOD.,.F.,.F.);\n\
#40=IFCPROPERTYSINGLEVALUE('Glazing',$,IFCLABEL('double'),$);\n\
#41=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('k'),$);\n\
#42=IFCPROPERTYSET('0WindowSetGlobalId0042',$,'Pset_WindowCommon',$,(#40,#41));\n\
#43=IFCWINDOWSTYLE('0WindowStyleGlobalId43',$,'Window style',$,$,(#42),$,$,.NOTDEFINED.,.SINGLE_PANEL.,.F.,.F.);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

fn export(source: &str, mutations: &str) -> String {
    let log = MutationLog::from_json(&format!(r#"{{"mutations":[{mutations}]}}"#)).expect("log");
    export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).expect("export").0
}

fn data(output: &str) -> Vec<&str> {
    output.lines().filter(|l| l.starts_with('#')).collect()
}

/// `CREATE_PROPERTY` with a `unit`: `applyMutationsBatch` hands it to
/// `setProperty`, and the regenerated member names the project's length unit.
#[test]
fn a_created_property_keeps_the_unit_its_mutation_names() {
    let create = |unit: &str| {
        export(
            IFC4,
            &format!(
                r#"{{"type":"CREATE_PROPERTY","entityId":1,"psetName":"Pset_New","propName":"Height","newValue":3.0,"valueType":1{unit}}}"#
            ),
        )
    };
    let with_unit = create(r#","unit":"METRE""#);
    assert!(with_unit.contains("IFCPROPERTYSINGLEVALUE('Height',$,IFCREAL(3.),#10);"), "{with_unit}");
    // Control: without a unit the member names none.
    let without = create("");
    assert!(without.contains("IFCPROPERTYSINGLEVALUE('Height',$,IFCREAL(3.),$);"), "{without}");
}

/// `deleteProperty` of a present member whose value is `$`: `readPropertyValue`
/// gives `null`, not `undefined`, so the member is deleted.
#[test]
fn deleting_a_property_whose_base_value_is_null_deletes_it() {
    let output = export(IFC4, r#"{"type":"DELETE_PROPERTY","entityId":1,"psetName":"Pset_A","propName":"Empty"}"#);
    let records = data(&output);
    assert!(!output.contains("'Empty'"), "{output}");
    let set = records.iter().find(|l| l.contains("'Pset_A'")).expect("Pset_A is still written");
    let keep = records.iter().find(|l| l.contains("'Keep'")).expect("the sibling is kept");
    let keep_id = keep.split_once('=').expect("a record").0;
    assert!(set.ends_with(&format!(",({keep_id}));")), "{output}");
}

/// `setProperty` after `deletePropertySet` re-creates the set: the masked base
/// set no longer counts as present (`psetExistsInBase = !setMasked && …`).
#[test]
fn a_property_added_after_its_set_was_deleted_is_written() {
    let output = export(
        IFC4,
        r#"{"type":"DELETE_PROPERTY_SET","entityId":1,"psetName":"Pset_A"},
           {"type":"CREATE_PROPERTY","entityId":1,"psetName":"Pset_A","propName":"Bar","newValue":"new","valueType":0}"#,
    );
    let records = data(&output);
    assert!(output.contains("IFCPROPERTYSINGLEVALUE('Bar',$,IFCLABEL('new'),$);"), "{output}");
    // The deleted set's members do not come back with it.
    assert!(!output.contains("'Empty'") && !output.contains("'Keep'"), "{output}");
    let bar = records.iter().find(|l| l.contains("'Bar'")).expect("Bar");
    let bar_id = bar.split_once('=').expect("a record").0;
    let set = records.iter().find(|l| l.contains("'Pset_A'")).expect("Pset_A is written");
    assert!(set.ends_with(&format!(",({bar_id}));")), "{output}");
    let set_id = set.split_once('=').expect("a record").0;
    assert!(records.iter().any(|l| l.contains("IFCRELDEFINESBYPROPERTIES(") && l.ends_with(&format!(",(#1),{set_id});"))), "{output}");
}

/// `IfcDoorStyle` and `IfcWindowStyle` are type objects (`IfcTypeObject`
/// subtypes), so their own `HasPropertySets` are their property base and a
/// member delete there is not a no-op.
#[test]
fn a_style_type_objects_own_set_takes_a_member_delete() {
    let output = export(
        IFC2X3_STYLES,
        r#"{"type":"DELETE_PROPERTY","entityId":33,"psetName":"Pset_DoorCommon","propName":"FireRating"},
           {"type":"DELETE_PROPERTY","entityId":43,"psetName":"Pset_WindowCommon","propName":"Glazing"}"#,
    );
    let records = data(&output);
    assert!(!output.contains("'FireRating'") && !output.contains("'Glazing'"), "{output}");
    for (style, set_name) in [("IFCDOORSTYLE(", "'Pset_DoorCommon'"), ("IFCWINDOWSTYLE(", "'Pset_WindowCommon'")] {
        let set = records.iter().find(|l| l.contains(set_name)).expect("the edited set");
        let set_id = set.split_once('=').expect("a record").0;
        let owner = records.iter().find(|l| l.contains(style)).expect("the style");
        assert!(owner.contains(&format!(",({set_id}),")), "{style} names its regenerated set:\n{output}");
        let member = set.rsplit_once(",(").expect("a member list").1.trim_end_matches("));");
        let member = records.iter().find(|l| l.starts_with(&format!("{member}="))).expect("the member");
        assert!(member.contains("'Keep'"), "{output}");
    }
}

/// The viewer reads a set through the session's edits (`effectiveMetadataRecord`):
/// once `Pset_A` is renamed `Next`, an edit addressed to `Pset_A` finds no set,
/// so the renamed set keeps both members, the `$` one included.
#[test]
fn an_edit_after_a_set_rename_addresses_the_renamed_set() {
    let rename = r#"{"type":"UPDATE_ATTRIBUTE","entityId":22,"attributeName":"Name","newValue":"Next"}"#;
    for member in ["Empty", "Keep"] {
        let delete = format!(r#"{{"type":"DELETE_PROPERTY","entityId":1,"psetName":"Pset_A","propName":"{member}"}}"#);
        let output = export(IFC4, &format!("{rename},{delete}"));
        assert!(
            data(&output).contains(&"#22=IFCPROPERTYSET('0PsetGlobalId000000022',$,'Next',$,(#20,#21));"),
            "{member}: {output}"
        );
        assert!(output.contains("#20=IFCPROPERTYSINGLEVALUE('Empty',$,$,$);"), "{member}: {output}");
        assert!(output.contains("#21=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('k'),$);"), "{member}: {output}");
    }
}

/// `findSourceProjectLengthUnit` reads the project as the view does: once it is
/// deleted there is no length unit, whichever order the two records come in.
#[test]
fn a_deleted_project_leaves_a_created_property_without_a_unit() {
    let delete = r#"{"type":"DELETE_ENTITY","entityId":2}"#;
    let create = r#"{"type":"CREATE_PROPERTY","entityId":1,"psetName":"Pset_New","propName":"Height","newValue":3.0,"valueType":1,"unit":"METRE"}"#;
    for log in [format!("{delete},{create}"), format!("{create},{delete}")] {
        let output = export(IFC4, &log);
        assert!(!output.contains("IFCPROJECT("), "{log}: {output}");
        assert!(output.contains("IFCPROPERTYSINGLEVALUE('Height',$,IFCREAL(3.),$);"), "{log}: {output}");
    }
}

/// A type object's own set is read through the session's edits too: a member
/// renamed `Next` is deleted by that name and leaves the file.
#[test]
fn a_style_type_objects_renamed_member_is_deleted_by_its_new_name() {
    let output = export(
        IFC2X3_STYLES,
        r#"{"type":"UPDATE_ATTRIBUTE","entityId":30,"attributeName":"Name","newValue":"Next"},
           {"type":"DELETE_PROPERTY","entityId":33,"psetName":"Pset_DoorCommon","propName":"Next"}"#,
    );
    let records = data(&output);
    assert!(!records.iter().any(|l| l.starts_with("#30=")), "{output}");
    let set = records.iter().find(|l| l.contains("'Pset_DoorCommon'")).expect("the regenerated set");
    assert!(set.contains("'0DoorSetGlobalId000032'") && set.ends_with(",(#31));"), "{output}");
}

/// `predefinedSetRefusal`: a door lining set's values are its record's own
/// attributes, so an edit of one is refused as read-only, not written as a
/// second `Lining` set.
#[test]
fn an_edit_of_a_predefined_set_is_refused() {
    let lining = IFC2X3_STYLES.replace(",(#32),$,$,.SINGLE", ",(#32,#34),$,$,.SINGLE").replace(
        "ENDSEC;\nEND",
        "#34=IFCDOORLININGPROPERTIES('0DoorLiningGlobalId034',$,'Lining',$,0.1,0.05,$,$,$,$,$,$,$,$,$);\nENDSEC;\nEND",
    );
    let edit = |set: &str, name: &str| {
        let log = format!(
            r#"{{"mutations":[{{"type":"UPDATE_PROPERTY","entityId":33,"psetName":"{set}","propName":"{name}","newValue":4,"valueType":1}}]}}"#
        );
        export_step_with_log(lining.as_bytes(), &StepOptions::default(), &MutationLog::from_json(&log).expect("log"))
    };
    let err = edit("Lining", "LiningDepth").expect_err("a predefined set is read-only");
    assert!(
        err.to_string().contains(
            "Cannot edit \"Lining\": it is a predefined property set (its values are attributes of the IFC record), which is read-only."
        ),
        "{err}"
    );
    // Control: the ordinary set beside it stays editable.
    let (output, _) = edit("Pset_DoorCommon", "Keep").expect("an ordinary set is editable");
    assert!(output.contains("IFCPROPERTYSINGLEVALUE('Keep',$,IFCREAL(4.),$);"), "{output}");
}

fn merged_warnings(log: &str) -> Vec<String> {
    let log = MutationLog::from_json(log).expect("log");
    let models = [MergedModel::new(IFC4.as_bytes())];
    let (_, stats) =
        export_merged_models_with_logs(&models, &[Some(&log)], &MergedOptions::default()).expect("merge succeeds");
    stats.warnings
}

/// `hasGeorefEdits`: an empty `georefMutations` requests nothing, so the merge
/// has nothing to report as dropped.
#[test]
fn a_merged_export_reports_only_georeferencing_edits_a_log_requests() {
    let edit = r#"{"type":"UPDATE_PROPERTY","entityId":1,"psetName":"Pset_A","propName":"Keep","newValue":"x","valueType":0}"#;
    let dropped = |w: &Vec<String>| w.iter().any(|w| w.contains("carried georeferencing edits"));
    for log in [
        r#"{"mutations":[],"georefMutations":{}}"#.to_string(),
        format!(r#"{{"mutations":[{edit}],"georefMutations":{{}}}}"#),
        format!(r#"{{"mutations":[{edit}],"georefMutations":{{"projectedCRS":{{}},"mapConversion":{{}}}}}}"#),
    ] {
        let warnings = merged_warnings(&log);
        assert!(!dropped(&warnings), "{log}: {warnings:?}");
    }
    // Control: a requested edit is still reported.
    let requested = format!(r#"{{"mutations":[{edit}],"georefMutations":{{"projectedCRS":{{"name":"EPSG:2056"}}}}}}"#);
    let warnings = merged_warnings(&requested);
    assert!(dropped(&warnings), "{warnings:?}");
}
