// SPDX-License-Identifier: MPL-2.0

//! #14048: replaying a mutation log into the overlay must leave what
//! `importMutations` leaves in a view wired like the viewer's
//! (`applyMutationsBatch`, `property-overlay-ops.ts`,
//! `current-property-sets.ts`), and a merged export may only warn about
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
