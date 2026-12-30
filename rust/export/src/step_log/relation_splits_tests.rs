// SPDX-License-Identifier: MPL-2.0
//! #14625: what a relation naming several sets becomes when an edit takes an
//! element off some of them. The files both writers save for such relations are
//! pinned by `tests/fixtures/step_log_parity_vectors.json`; the cases here are
//! the ones a file does not show.

use super::*;

fn relation(related: &[u32], set_ids: &[u32]) -> DefinedRelation {
    DefinedRelation { related: related.to_vec(), set_ids: set_ids.to_vec() }
}

fn split(from: &DefinedRelation, detached: &[(u32, &[u32])], gone: &[u32], by_set: bool) -> Option<RelationSplit> {
    let detached: DetachedBySet = detached.iter().map(|(set, ids)| (*set, ids.iter().copied().collect())).collect();
    split_relation(from, &detached, &|id| !gone.contains(&id), &mut |_| "G".to_string(), by_set)
}

#[test]
fn a_relation_is_read_in_every_spelling_14625() {
    for definition in ["(#12,#22)", "IFCPROPERTYSETDEFINITIONSET((#12,#22,#12))", " ( #12 /* a */ , #22 ) "] {
        let line = format!("#40=IFCRELDEFINESBYPROPERTIES('g',#5,$,$,(#1,#2),{definition});");
        assert_eq!(read_relation(&line), Some(relation(&[1, 2], &[12, 22])), "{definition}");
    }
    for definition in ["#12", "(#12)", "/* set */ #12 /* end */"] {
        let line = format!("#40=IFCRELDEFINESBYPROPERTIES('g',#5,$,$,(#1,#2),{definition});");
        assert_eq!(read_relation(&line), Some(relation(&[1, 2], &[12])), "{definition}");
    }
    assert_eq!(read_relation("#40=IFCRELDEFINESBYPROPERTIES('g',#5,$,$,(#1),$);"), None);
}

#[test]
fn elements_that_lost_the_same_sets_share_a_relation_14625() {
    let got = split(&relation(&[1, 2, 3, 4], &[12, 22]), &[(12, &[1, 3]), (22, &[4])], &[], false).expect("elements are left");
    assert_eq!(got.leaving, HashSet::from([1, 3, 4]));
    assert_eq!(got.set_ids, None, "the untouched element keeps the relation with every set");
    let parts: Vec<DefinedRelation> = got.parts.into_iter().map(|(_, part)| part).collect();
    assert_eq!(parts, vec![relation(&[1, 3], &[22]), relation(&[4], &[12])]);
}

#[test]
fn an_element_that_is_not_written_gets_no_relation_14625() {
    assert_eq!(split(&relation(&[1, 2], &[12, 22]), &[(12, &[1])], &[1, 2], false), None);
    let got = split(&relation(&[1, 2], &[12, 22]), &[(12, &[1])], &[2], false).expect("#1 is left");
    // With no untouched element, the original serves the edited one.
    assert_eq!((got.set_ids, got.parts.len()), (Some(vec![22]), 0));
}

#[test]
fn ifc2x3_gets_one_relation_for_each_set_that_has_elements_14625() {
    let got = split(&relation(&[1, 2], &[12, 22, 32]), &[(12, &[1, 2]), (22, &[1])], &[], true).expect("elements are left");
    assert_eq!((got.leaving, got.set_ids), (HashSet::from([1]), Some(vec![22])));
    assert_eq!(got.parts, vec![("G".to_string(), relation(&[1, 2], &[32]))]);
}

/// Walls #1 to #4, the sets #11 `A` and #13 (named `second`), the quantity sets #15 `Q` and #16 `Q`, and `relations`.
fn model(second: &str, relations: &[&str]) -> String {
    let walls: Vec<String> = (1..5).map(|i| format!("#{i}=IFCWALL('1AAAAAAAAAAAAAAAAAAAA{i}',$,'W',$,$,$,$,$,$);")).collect();
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{}\n\
#10=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);\n#11=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDDD11',$,'A',$,(#10));\n\
#12=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('b'),$);\n#13=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDDD13',$,{second},$,(#12));\n\
#14=IFCQUANTITYLENGTH('L',$,$,5.,$);\n#15=IFCELEMENTQUANTITY('1DDDDDDDDDDDDDDDDDDD15',$,'Q',$,$,(#14));\n\
#16=IFCELEMENTQUANTITY('1DDDDDDDDDDDDDDDDDDD16',$, /* the name, */ 'Q',$,$,(#14));\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        walls.join("\n"),
        relations.join("\n")
    )
}

fn rel(id: u32, related: &str, definition: &str) -> String {
    format!("#{id}=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE{id}',$,$,$,({related}),{definition});")
}

/// Export with `mutations`: the output, and its warnings that say `about`.
fn export(source: &str, schema: &str, mutations: &str, about: &str) -> (String, Vec<String>) {
    let log = crate::MutationLog::from_json(&format!(r#"{{"mutations":[{mutations}]}}"#)).expect("log parses");
    let opts = crate::StepOptions { schema: Some(schema.into()), ..Default::default() };
    let (text, stats) = crate::export_step_with_log(source.as_bytes(), &opts, &log).expect("exports");
    (text, stats.warnings.into_iter().filter(|w| w.contains(about)).collect())
}

#[test]
fn a_later_relation_keeps_the_order_of_same_name_sets_14834() {
    for (second, first_id, second_id) in [("'A'", 11, 13), ("/* the name, */ 'A'", 11, 13), ("'B'", 15, 16)] {
        let first = format!("#{first_id}");
        let later = format!("#{second_id}");
        let relations = [rel(20, "#2", &later), rel(30, "#1", &first), rel(40, "#1", &later)];
        let (text, warnings) = export(&model(second, &[&relations[0], &relations[1], &relations[2]]),
            "IFC2X3", "", "changed places");
        assert!(!text.contains("#20="), "{text}");
        assert!(text.lines().any(|line| line.starts_with("#30=") && line.ends_with(&format!(",(#1),{first});"))), "{text}");
        assert!(text.lines().any(|line| line.starts_with("#40=") && line.ends_with(&format!(",(#2,#1),{later});"))), "{text}");
        assert!(warnings.is_empty(), "{warnings:?}");
    }
}

#[test]
fn two_sets_in_opposite_orders_warn_about_the_affected_wall_14635() {
    let message = |sets: &str| format!("IFC2X3 lets only one relation name a set, so the {sets} changed places on #2. All of them were written, but an edit by that name can now reach a different one.");
    for (second, first, later, warnings) in [
        ("'A'", "#11", "#13", vec![message("property sets named \"A\"")]),
        ("/* the name, */ 'A'", "#11", "#13", vec![message("property sets named \"A\"")]),
        ("'B'", "#11", "#13", vec![]),
        ("'B'", "#15", "#16", vec![message("quantity sets named \"Q\"")]),
    ] {
        let relations = [rel(20, "#1", first), rel(21, "#1", later), rel(22, "#2", later), rel(23, "#2", first)];
        let (text, actual) = export(&model(second, &[&relations[0], &relations[1], &relations[2], &relations[3]]),
            "IFC2X3", "", "changed places");
        assert!(text.lines().any(|line| line.starts_with("#20=") && line.ends_with(&format!(",(#1,#2),{first});"))), "{text}");
        assert!(text.lines().any(|line| line.starts_with("#21=") && line.ends_with(&format!(",(#1,#2),{later});"))), "{text}");
        assert_eq!(actual, warnings);
    }
}

#[test]
fn created_relations_keep_overlay_order_for_carriers_and_warnings_15532() {
    // Wall #1 reads a then b, wall #2 reads b then a. By number both would read a then b.
    let rows = [(103, 1, 11), (101, 1, 13), (102, 2, 13), (100, 2, 11)];
    let mutations = rows.map(|(id, _, _)| serde_json::json!({"type": "CREATE_ENTITY", "entityId": id}));
    let entities = rows.map(|(id, wall, set)| serde_json::json!({
        "expressId": id, "type": "IfcRelDefinesByProperties",
        "attributes": [format!("1AAAAAAAAAAAAAAAAAA{id}"), null, null, null, [format!("#{wall}")], format!("#{set}")]
    }));
    let payload = serde_json::json!({"mutations": mutations, "newEntities": entities});
    let log = crate::MutationLog::from_json(&payload.to_string()).expect("log parses");
    let opts = crate::StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let (text, stats) = crate::export_step_with_log(model("'A'", &[]).as_bytes(), &opts, &log).expect("exports");
    let lines: Vec<_> = text.lines().filter(|line| line.contains("=IFCRELDEFINESBYPROPERTIES(")).collect();
    assert_eq!(lines.len(), 2, "{text}");
    assert!(lines[0].starts_with("#103=") && lines[0].ends_with(",(#1,#2),#11);"), "{text}");
    assert!(lines[1].starts_with("#101=") && lines[1].ends_with(",(#1,#2),#13);"), "{text}");
    let swaps: Vec<_> = stats.warnings.iter().filter(|w| w.contains("changed places")).collect();
    assert_eq!(swaps.len(), 1, "{swaps:?}");
    assert!(swaps[0].contains("changed places on #2."), "{swaps:?}");
}

#[test]
fn joined_relation_reports_edited_identity_and_history_15532() {
    let source = model("'B'", &[
        &rel(20, "#1", "#11"), &rel(21, "#2", "#11"),
        "#90=IFCPERSON($,'p',$,$,$,$,$,$);",
        "#91=IFCORGANIZATION($,'o',$,$,$);",
        "#92=IFCPERSONANDORGANIZATION(#90,#91,$);",
        "#93=IFCAPPLICATION(#91,'1','a','a');",
        "#94=IFCOWNERHISTORY(#92,#93,$,.ADDED.,$,$,$,0);",
        "#95=IFCOWNERHISTORY(#92,#93,$,.ADDED.,$,$,$,1);",
    ]);
    let edits = r##"{"type":"UPDATE_ATTRIBUTE","entityId":21,"attributeName":"GlobalId","newValue":"1AAAAAAAAAAAAAAAAAA021"},
        {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":21,"attributeName":"@1","newValue":"#95"}"##;
    let (text, warnings) = export(&source, "IFC2X3", edits, "was joined");
    assert!(!text.contains("#21=") && text.contains(",(#1,#2),#11);"), "{text}");
    assert_eq!(warnings, [
        r##"IFC2X3 lets only one relation name a set, so #21 was joined with another relation. Its edited GlobalId "1AAAAAAAAAAAAAAAAAA021" and OwnerHistory "#95" were not written."##
    ]);
}

#[test]
fn an_edited_name_of_a_relation_that_goes_is_named_14635() {
    let edit = |id: u32, name: &str, value: &str| format!(r#"{{"type":"UPDATE_ATTRIBUTE","entityId":{id},"attributeName":"{name}","newValue":"{value}"}}"#);
    let source = model("'B'", &[&rel(20, "#1", "#11"), &rel(21, "#2", "#11"), &rel(22, "#3", "#11")]);
    let edits = [edit(20, "Name", "kept"), edit(21, "Name", "mine"), edit(22, "Name", "x"), edit(22, "Description", "y")].join(",");
    let (text, warnings) = export(&source, "IFC2X3", &edits, "was joined");
    assert_eq!(
        warnings,
        [
            "IFC2X3 lets only one relation name a set, so #21 was joined with another relation. Its edited Name \"mine\" was not written.",
            "IFC2X3 lets only one relation name a set, so #22 was joined with another relation. Its edited Name \"x\" and Description \"y\" were not written.",
        ]
    );
    assert_eq!(text.matches("=IFCRELDEFINESBYPROPERTIES(").count(), 1, "{text}");
    assert!(text.contains("'kept',$,(#1,#2,#3),#11);"), "{text}");
}

#[test]
fn a_reference_in_a_comment_gives_no_element_a_set_14635() {
    let source = model("'B'", &[&rel(20, "#1", "#11"), &rel(21, "#2 /* formerly #3 */", "#11")]);
    assert!(export(&source, "IFC2X3", "", "").0.contains(",(#1,#2),#11);"));
}

/// Edit wall #1 and give back the GlobalId of the relation written for the set it keeps.
fn name_of_the_split(source: &str, more: &str) -> String {
    let edit = r#"{"type":"UPDATE_PROPERTY","entityId":1,"psetName":"A","propName":"N","newValue":"x","valueType":0}"#;
    let text = export(source, "IFC4", &format!("{edit}{more}"), "").0;
    let line = text.lines().find(|l| l.contains(",(#1),#13);")).unwrap_or_else(|| panic!("{text}"));
    line.split('\'').nth(1).expect("a GlobalId").to_string()
}

#[test]
fn a_split_passes_over_the_global_id_of_every_rooted_record_14648() {
    let source = |extra: &str| model("'B'", &[&rel(40, "#1,#2", "IFCPROPERTYSETDEFINITIONSET((#11,#13))"), extra]);
    let seed = "rel-split|1EEEEEEEEEEEEEEEEEEE40|1|13";
    let (derived, next) = (crate::deterministic_global_id(seed), crate::deterministic_global_id(&format!("{seed}|1")));
    assert_eq!(name_of_the_split(&source(""), ""), derived);
    for class in ["IFCGROUP('{}',$,$,$,$)", "IFCRELAGGREGATES('{}',$,$,$,#3,(#4))", "IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#3),#13)"] {
        assert_eq!(name_of_the_split(&source(&format!("#41={};", class.replace("{}", &derived))), ""), next, "{class}");
    }
    // Edited in the session, by name and by position.
    for (kind, name) in [("UPDATE_ATTRIBUTE", "GlobalId"), ("UPDATE_POSITIONAL_ATTRIBUTE", "@0")] {
        let edit = format!(r#",{{"type":"{kind}","entityId":2,"attributeName":"{name}","newValue":"{derived}"}}"#);
        assert_eq!(name_of_the_split(&source(""), &edit), next, "{kind}");
    }
    // Marked as literal text (`stepString`), in an edited slot and on a created record.
    let literal = format!(r#",{{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":2,"attributeName":"@0","newValue":{{"literal":"{derived}"}}}}"#);
    assert_eq!(name_of_the_split(&source(""), &literal), next);
    for guid in [format!(r#""{derived}""#), format!(r#"{{"literal":"{derived}"}}"#)] {
        let log = format!(
            r#"{{"mutations":[{{"type":"CREATE_ENTITY","entityId":50}},{{"type":"UPDATE_PROPERTY","entityId":1,"psetName":"A","propName":"N","newValue":"x","valueType":0}}],"newEntities":[{{"expressId":50,"type":"IfcGroup","attributes":[{guid},null,null,null,null]}}]}}"#
        );
        let log = crate::MutationLog::from_json(&log).expect("log parses");
        let (text, _) = crate::export_step_with_log(source("").as_bytes(), &crate::StepOptions::default(), &log).expect("exports");
        assert!(text.contains(&format!("'{next}',$,$,$,(#1),#13);")), "{guid}: {text}");
        assert!(text.contains(&format!("=IFCGROUP('{derived}',")), "{guid}: {text}");
    }
    // Only a Name that reads like one, or a record that is deleted.
    assert_eq!(name_of_the_split(&source(&format!("#41=IFCPROPERTYSINGLEVALUE('{derived}',$,IFCLABEL('x'),$);")), ""), derived);
    let group = source(&format!("#41=IFCGROUP('{derived}',$,$,$,$);"));
    assert_eq!(name_of_the_split(&group, r#",{"type":"DELETE_ENTITY","entityId":41}"#), derived);
}
