// SPDX-License-Identifier: MPL-2.0

//! #12616, the Rust twin of `edited-set-keeps-global-id.test.ts`: a regenerated
//! set keeps the GlobalId of the source set it replaces, and its relation the
//! GlobalId of a withheld source relation, never one still written. A
//! regenerated quantity set does the same (#12656).

use std::collections::HashSet;

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

const SOURCE: &str = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);\n\
#9=IFCWALL('0OSuGGYUFyIf0LtE29OSuI',$,'Wall B',$,$,$,$,$,$);\n\
#30=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);\n\
#32=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own',$,(#30));\n\
#33=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#8),#32);\n\
#40=IFCPROPERTYSINGLEVALUE('S',$,IFCLABEL('s'),$);\n\
#41=IFCPROPERTYSET('2sharedSetGlobalId0001',$,'Pset_Shared',$,(#40));\n\
#42=IFCRELDEFINESBYPROPERTIES('2sharedRelGlobalId0001',$,$,$,(#8,#9),#41);\n\
#50=IFCPROPERTYSINGLEVALUE('T',$,IFCLABEL('t'),$);\n\
#51=IFCPROPERTYSET('3twoRelSetGlobalId0001',$,'Pset_TwoRels',$,(#50));\n\
#52=IFCRELDEFINESBYPROPERTIES('3twoRelRelAGlobalId001',$,$,$,(#8),#51);\n\
#53=IFCRELDEFINESBYPROPERTIES('3twoRelRelBGlobalId001',$,$,$,(#9),#51);\n\
#60=IFCPROPERTYSINGLEVALUE('D',$,IFCLABEL('d'),$);\n\
#61=IFCPROPERTYSET('4dupSetGlobalId0000001',$,'Pset_Dup',$,(#60));\n\
#62=IFCRELDEFINESBYPROPERTIES('4dupRelSharedGlobalId1',$,$,$,(#8,#9),#61);\n\
#63=IFCRELDEFINESBYPROPERTIES('4dupRelOwnGlobalId0001',$,$,$,(#8),#61);\n\
#70=IFCPROPERTYSINGLEVALUE('M',$,IFCLABEL('m'),$);\n\
#71=IFCPROPERTYSET('6badRelSetGlobalId0001',$,'Pset_BadRel',$,(#70));\n\
#72=IFCRELDEFINESBYPROPERTIES('not-a-global-id',$,$,$,(#8),#71);\n\
#73=IFCRELDEFINESBYPROPERTIES('6badRelRelGoodGlobalId',$,$,$,(#8),#71);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

fn export_edit(set: &str, prop: &str) -> String {
    export(
        SOURCE,
        &format!(
            r#"{{"type":"UPDATE_PROPERTY","entityId":8,"psetName":"{set}","propName":"{prop}","newValue":"x","valueType":0}}"#
        ),
    )
}

fn export(source: &str, mutation: &str) -> String {
    let log = MutationLog::from_json(&format!(r#"{{"mutations":[{mutation}]}}"#)).expect("log");
    export_log(source, &log)
}

/// The export of `log` over `source`, checked to write no GlobalId twice.
fn export_log(source: &str, log: &MutationLog) -> String {
    let (output, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), log).expect("export");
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

/// The first line of type `ty` containing `needle`.
fn line_of<'a>(output: &'a str, ty: &str, needle: &str) -> &'a str {
    output.lines().find(|l| l.contains(&format!("={ty}(")) && l.contains(needle)).unwrap_or_else(|| panic!("no {ty} with {needle}:\n{output}"))
}

/// The regenerated copy of set `name`: its line that is not source record `source`.
fn copy_of<'a>(output: &'a str, name: &str, source: u32) -> &'a str {
    let prefix = format!("#{source}=");
    output.lines().find(|l| l.contains(&format!("'{name}'")) && !l.starts_with(&prefix)).unwrap_or_else(|| panic!("no copy of {name}:\n{output}"))
}

/// The relation line whose RelatingPropertyDefinition is the record on `set_line`.
fn rel_of<'a>(output: &'a str, set_line: &str) -> &'a str {
    line_of(output, "IFCRELDEFINESBYPROPERTIES", &format!(",#{});", &set_line[1..set_line.find('=').unwrap()]))
}

#[test]
fn an_edited_set_of_one_element_keeps_its_global_ids() {
    let output = export_edit("Pset_Own", "A");
    let set = line_of(&output, "IFCPROPERTYSET", "'Pset_Own'");
    assert!(set.contains("('1ownSetGlobalId0000001'") && !set.starts_with("#32="), "{output}");
    assert!(rel_of(&output, set).contains("('1ownRelGlobalId0000001'"), "{output}");
}

#[test]
fn of_two_relations_the_withheld_one_gives_its_global_id() {
    let output = export_edit("Pset_Dup", "D");
    // TS also asserts #61 is still written with its GlobalId, and the copy gets
    // a new one; Rust withholds #61 there (#12647), whose PR adds both checks.
    let copy = copy_of(&output, "Pset_Dup", 61);
    assert!(rel_of(&output, copy).contains("('4dupRelOwnGlobalId0001'"), "{output}");
}

#[test]
fn of_two_elements_on_separate_relations_the_edited_one_keeps_its_relation_global_id() {
    let output = export_edit("Pset_TwoRels", "T");
    // As above: the set checks come with the #12647 fix.
    let copy = copy_of(&output, "Pset_TwoRels", 51);
    assert!(rel_of(&output, copy).contains("('3twoRelRelAGlobalId001'"), "{output}");
}

#[test]
fn a_set_still_shared_keeps_its_global_ids_and_the_copy_gets_new_ones() {
    let output = export_edit("Pset_Shared", "S");
    // #41 is written as it was, with #9's unedited value, and #42 relates #9 alone.
    let set = line_of(&output, "IFCPROPERTYSET", "'2sharedSetGlobalId0001'");
    assert!(set.starts_with("#41=") && set.ends_with(",(#40));"), "{output}");
    assert!(line_of(&output, "IFCPROPERTYSINGLEVALUE", "IFCLABEL('s')").starts_with("#40="), "{output}");
    assert!(line_of(&output, "IFCRELDEFINESBYPROPERTIES", "'2sharedRelGlobalId0001'").ends_with(",(#9),#41);"), "{output}");
    // The copy is related to #8; `export_edit` rules out it repeating either GlobalId.
    let copy = copy_of(&output, "Pset_Shared", 41);
    assert!(rel_of(&output, copy).contains(",(#8),"), "{output}");
}

#[test]
fn a_withheld_relation_with_a_malformed_global_id_gives_way_to_the_next_one() {
    let output = export_edit("Pset_BadRel", "M");
    let set = line_of(&output, "IFCPROPERTYSET", "'Pset_BadRel'");
    assert!(!set.starts_with("#71=") && output.contains("IFCLABEL('x')"), "{output}");
    assert!(set.contains("('6badRelSetGlobalId0001'"), "{output}");
    assert!(rel_of(&output, set).contains("('6badRelRelGoodGlobalId'"), "{output}");
}

const QTO_SOURCE: &str = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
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

fn export_quantity_edit(set: &str, quantity: &str) -> String {
    export(
        QTO_SOURCE,
        &format!(
            r#"{{"type":"UPDATE_QUANTITY","entityId":8,"psetName":"{set}","propName":"{quantity}","newValue":7,"quantityType":0}}"#
        ),
    )
}

#[test]
fn an_edited_quantity_set_of_one_element_keeps_its_global_ids() {
    let output = export_quantity_edit("Qto_Own", "Length");
    let set = copy_of(&output, "Qto_Own", 32);
    assert!(set.contains("('1ownQsetGlobalId000001'"), "{output}");
    assert!(rel_of(&output, set).contains("('1ownQrelGlobalId000001'"), "{output}");
}

#[test]
fn deleting_one_quantity_keeps_them_too() {
    let output = export(QTO_SOURCE, r#"{"type":"DELETE_QUANTITY","entityId":8,"psetName":"Qto_Own","propName":"Area"}"#);
    let set = copy_of(&output, "Qto_Own", 32);
    // Quantities are written at new ids, so check what the set's one member is.
    let members = &set[set.rfind(",(").unwrap() + 2..set.rfind("));").unwrap()];
    assert!(!members.contains(','), "{output}");
    assert!(output.contains(&format!("{members}=IFCQUANTITYLENGTH('Length'")), "{output}");
    assert!(set.contains("('1ownQsetGlobalId000001'"), "{output}");
    assert!(rel_of(&output, set).contains("('1ownQrelGlobalId000001'"), "{output}");
}

#[test]
fn a_quantity_set_still_shared_keeps_its_global_ids_and_the_copy_gets_new_ones() {
    let output = export_quantity_edit("Qto_Shared", "Height");
    assert!(output.contains("#42=IFCRELDEFINESBYPROPERTIES('2sharedQrelGlobalId001',$,$,$,(#9),#41);"), "{output}");
    // The copy is related to #8; `export` rules out it repeating either GlobalId.
    let copy = copy_of(&output, "Qto_Shared", 41);
    assert!(rel_of(&output, copy).contains(",(#8),"), "{output}");
}

/// #15104: #8 has no HasPropertySets. Its only link to #32 is relation
/// #33. As in the TypeScript writer, changing that set must fail before
/// allocating replacement GlobalIds. A no-op keeps both identities.
#[test]
fn a_type_objects_related_quantity_set_refuses_changes_and_keeps_ids_on_noop() {
    let source = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#8=IFCWALLTYPE('0OSuGGYUFyIf0LtE29OSuT',$,'Type',$,$,$,$,$,$,.STANDARD.);\n\
#30=IFCQUANTITYLENGTH('Length',$,$,5.,$);\n\
#32=IFCELEMENTQUANTITY('1typeQsetGlobalId00001',$,'Qto_Type',$,$,(#30));\n\
#33=IFCRELDEFINESBYPROPERTIES('1typeQrelGlobalId00001',$,$,$,(#8),#32);\n\
ENDSEC;\nEND-ISO-10303-21;\n";
    let edit = |value: u32| {
        MutationLog::from_json(&format!(
            r#"{{"mutations":[{{"type":"UPDATE_QUANTITY","entityId":8,"psetName":"Qto_Type","propName":"Length","newValue":{value},"quantityType":0}}]}}"#
        ))
        .expect("log")
    };
    let err = export_step_with_log(source.as_bytes(), &StepOptions::default(), &edit(7)).unwrap_err();
    assert_eq!(err.kind(), std::io::ErrorKind::InvalidInput);
    assert!(err.to_string().contains("Relationship-attached Type quantity edits are unsupported"), "{err}");

    let output = export_log(source, &edit(5));
    assert_eq!(output.matches("=IFCELEMENTQUANTITY(").count(), 1, "{output}");
    assert_eq!(output.matches("=IFCRELDEFINESBYPROPERTIES(").count(), 1, "{output}");
    assert!(output.contains("#32=IFCELEMENTQUANTITY('1typeQsetGlobalId00001',$,'Qto_Type',$,$,(#30));"), "{output}");
    assert!(output.contains("#33=IFCRELDEFINESBYPROPERTIES('1typeQrelGlobalId00001',$,$,$,(#8),#32);"), "{output}");
}

/// #9296: the edited set and its relation on a copy (#100) of #8 made this
/// session, linked to source set #32, with #8 deleted or edited too: the copy's
/// records get new GlobalIds and the original's keep `set_guid` and `rel_guid`.
/// The copy is edited first, so a missing guard would let it claim them.
struct CopyCase<'a> {
    source: &'a str,
    set_type: &'a str,
    set_name: &'a str,
    set_guid: &'a str,
    rel_guid: &'a str,
    /// The edit of entity `{0}`'s set to value `{1}`.
    edit: fn(u32, &str) -> String,
}

fn check_copy_gets_new_global_ids(case: &CopyCase<'_>) {
    for delete_original in [true, false] {
        let original = if delete_original {
            r#"{"type":"DELETE_ENTITY","entityId":8}"#.to_string()
        } else {
            (case.edit)(8, "6")
        };
        let copy_edit = (case.edit)(100, "7");
        let log = MutationLog::from_json(&format!(r##"{{
            "mutations":[
                {{"type":"CREATE_ENTITY","entityId":100,"attributeName":"IfcWall"}},
                {{"type":"CREATE_ENTITY","entityId":101,"attributeName":"IfcRelDefinesByProperties"}},
                {copy_edit},
                {original}
            ],
            "newEntities":[
                {{"expressId":100,"type":"IfcWall","attributes":["0copyWallGlobalId00001",null,"Copy",null,null,null,null,null,null]}},
                {{"expressId":101,"type":"IfcRelDefinesByProperties","attributes":["0copyRelGlobalId000001",null,null,null,["#100"],"#32"]}}
            ]
        }}"##)).expect("log");
        let output = export_log(case.source, &log);
        // The copy's set is the one its relation names.
        let copy_rel = line_of(&output, "IFCRELDEFINESBYPROPERTIES", ",(#100),#");
        let copy_set_id = copy_rel.rsplit(",#").next().unwrap().trim_end_matches(");");
        let prefix = format!("#{copy_set_id}={}(", case.set_type);
        let copy_set = output.lines().find(|l| l.starts_with(&prefix)).unwrap_or_else(|| panic!("no {prefix}:\n{output}"));
        assert!(copy_set.contains(&format!("'{}'", case.set_name)), "{output}");
        assert!(!copy_set.contains(case.set_guid) && !copy_rel.contains(case.rel_guid), "{output}");
        if delete_original {
            assert!(!output.contains(case.set_guid) && !output.contains(case.rel_guid), "{output}");
        } else {
            // The original is the same object: its edited set and relation keep their GlobalIds.
            let own_set = line_of(&output, case.set_type, &format!("'{}'", case.set_guid));
            assert!(rel_of(&output, own_set).contains(&format!("('{}',$,$,$,(#8),", case.rel_guid)), "{output}");
        }
    }
}

/// #9296: a copy this session created is a new object, so a set regenerated on
/// it gets new GlobalIds even when the source set it replaces is withheld.
#[test]
fn a_created_copy_never_keeps_a_source_set_global_id() {
    check_copy_gets_new_global_ids(&CopyCase {
        source: SOURCE,
        set_type: "IFCPROPERTYSET",
        set_name: "Pset_Own",
        set_guid: "1ownSetGlobalId0000001",
        rel_guid: "1ownRelGlobalId0000001",
        edit: |id, value| {
            format!(r#"{{"type":"UPDATE_PROPERTY","entityId":{id},"psetName":"Pset_Own","propName":"A","newValue":"{value}","valueType":0}}"#)
        },
    });
}

/// #9296 for quantity sets (#12656).
#[test]
fn a_created_copy_never_keeps_a_source_quantity_set_global_id() {
    check_copy_gets_new_global_ids(&CopyCase {
        source: QTO_SOURCE,
        set_type: "IFCELEMENTQUANTITY",
        set_name: "Qto_Own",
        set_guid: "1ownQsetGlobalId000001",
        rel_guid: "1ownQrelGlobalId000001",
        edit: |id, value| {
            format!(r#"{{"type":"UPDATE_QUANTITY","entityId":{id},"psetName":"Qto_Own","propName":"Length","newValue":{value},"quantityType":0}}"#)
        },
    });
}
