// SPDX-License-Identifier: MPL-2.0
//! #14625. Editing one wall's property must leave its other sets attached and
//! leave all three original sets on the unedited wall.
use ifc_lite_core::{slot, EntityDecoder, EntityScanner, IfcType};
use serde::Deserialize;
use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

const MODEL: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('src.ifc','2024-05-01T10:00:00',('Author'),('Org'),'Tool 1.0','Tool','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAA1',#9,'Wall 1',$,$,$,$,$,$);
#2=IFCWALL('1AAAAAAAAAAAAAAAAAAAA2',#9,'Wall 2',$,$,$,$,$,$);
#3=IFCWALL('1AAAAAAAAAAAAAAAAAAAA3',#9,'Wall 3',$,$,$,$,$,$);
#5=IFCPERSON($,'Doe','Jane',$,$,$,$,$);
#6=IFCORGANIZATION($,'Org',$,$,$);
#7=IFCPERSONANDORGANIZATION(#5,#6,$);
#8=IFCAPPLICATION(#6,'1.0','Tool','Tool');
#9=IFCOWNERHISTORY(#7,#8,$,.ADDED.,$,$,$,1714557600);
#10=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI60'),$);
#11=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('kept'),$);
#12=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDDD12',#9,'Pset_A',$,(#10,#11));
#20=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('o'),$);
#22=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDDD22',#9,'Pset_B',$,(#20));
#30=IFCQUANTITYLENGTH('Length',$,$,5.,$);
#31=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#32=IFCELEMENTQUANTITY('1DDDDDDDDDDDDDDDDDDD32',#9,'Qto_C',$,$,(#30,#31));
#40=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE40',#9,'defs',$,(#1,#2),IFCPROPERTYSETDEFINITIONSET((#12,#22,#32)));
ENDSEC;
END-ISO-10303-21;
"#;

#[test]
fn editing_one_property_preserves_the_other_owner_and_sets_14625() {
    let log = MutationLog::from_json(r#"{"modelId":"model","mutations":[{"id":"m1","timestamp":0,"modelId":"model","type":"UPDATE_PROPERTY","entityId":1,"psetName":"Pset_A","propName":"Fire","newValue":"EI90","valueType":0}],"exportedAt":0}"#).unwrap();
    let (text, _) = export_step_with_log(MODEL.as_bytes(), &StepOptions::default(), &log).unwrap();
    let links: Vec<_> = text.lines().filter(|line| line.contains("=IFCRELDEFINESBYPROPERTIES(")).collect();
    assert_eq!(links.len(), 3, "{text}");
    assert!(links.iter().any(|line| line.ends_with(",(#2),IFCPROPERTYSETDEFINITIONSET((#12,#22,#32)));")), "{text}");
    assert!(links.iter().any(|line| line.ends_with(",(#1),IFCPROPERTYSETDEFINITIONSET((#22,#32)));")), "{text}");
    let edited = text.lines().find(|line| line.contains("=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI90')")).unwrap();
    let fire = edited.split_once('=').unwrap().0;
    let copy = text.lines().find(|line| line.contains("=IFCPROPERTYSET(")
        && line.contains(",'Pset_A',") && line.ends_with(&format!(",({fire},#11));"))).unwrap();
    let set = copy.split_once('=').unwrap().0;
    assert_ne!(set, "#12");
    assert!(links.iter().any(|line| line.ends_with(&format!(",(#1),{set});"))), "{text}");
    assert!(text.lines().any(|line| line.starts_with("#10=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI60')")), "{text}");
}

#[test]
fn same_name_quantities_keep_their_multi_set_relation_order_15056() {
    #[derive(Deserialize)]
    struct Case {
        sets: Vec<u32>,
        members: Vec<String>,
    }
    #[derive(Deserialize)]
    struct OrderFixture {
        source: Vec<String>,
        cases: Vec<Case>,
    }
    let fixture: OrderFixture =
        serde_json::from_str(include_str!("fixtures/step_log_quantity_order_vectors.json")).expect("fixture parses");
    let log = MutationLog::from_json(r#"{"mutations":[
        {"type":"UPDATE_QUANTITY","entityId":1,"psetName":"Qto_C","propName":"Edited","newValue":7,"quantityType":0}
    ]}"#).expect("log parses");
    for case in fixture.cases {
        let definitions = case.sets.iter().map(|id| format!("#{id}")).collect::<Vec<_>>().join(",");
        let source = format!("{}\n#40=IFCRELDEFINESBYPROPERTIES('1AAAAAAAAAAAAAAAAAA040',$,$,$,(#1),IFCPROPERTYSETDEFINITIONSET(({definitions})));\nENDSEC;\nEND-ISO-10303-21;\n", fixture.source.join("\n"));
        let (step, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).expect("export");
        let quantities: std::collections::HashMap<_, _> = step.lines().filter_map(|line| {
            let (id, value) = line.split_once("=IFCQUANTITYLENGTH('")?;
            let (name, rest) = value.split_once("',$,$,")?;
            Some((id, (name, rest.split_once(',')?.0)))
        }).collect();
        let sets: std::collections::HashMap<_, _> = step.lines().filter_map(|line| {
            let (id, value) = line.split_once("=IFCELEMENTQUANTITY(")?;
            let (_, member) = value.rsplit_once(",(")?;
            Some((id, member.strip_suffix("));")?))
        }).collect();
        let attached: Vec<_> = step.lines().filter_map(|line| {
            let (_, definition) = line.split_once(",(#1),")?;
            let set = definition.strip_suffix(");")?;
            quantities.get(sets.get(set)?).copied()
        }).collect();
        assert_eq!(attached.iter().map(|q| q.0).collect::<Vec<_>>(), case.members, "{step}");
        assert!(attached.contains(&("Edited", "7.")), "{step}");
    }
}

#[test]
fn trailing_empty_quantity_set_stays_after_the_edit_for_both_owners_14625() {
    let source = MODEL.replace(
        "#40=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE40',#9,'defs',$,(#1,#2),IFCPROPERTYSETDEFINITIONSET((#12,#22,#32)));",
        "#33=IFCQUANTITYLENGTH('Middle',$,$,1.,$);\n\
         #34=IFCELEMENTQUANTITY('1DDDDDDDDDDDDDDDDDDD34',#9,'Qto_C','middle',$,(#33));\n\
         #35=IFCELEMENTQUANTITY('1DDDDDDDDDDDDDDDDDDD35',#9,'Qto_C','last',$,());\n\
         #40=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE40',#9,'defs',$,(#1,#2),IFCPROPERTYSETDEFINITIONSET((#32,#34,#35)));",
    );
    let log = MutationLog::from_json(r#"{"mutations":[
        {"type":"UPDATE_QUANTITY","entityId":1,"psetName":"Qto_C","propName":"Middle","newValue":7,"quantityType":0}
    ]}"#).unwrap();
    let (step, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
    assert!(step.contains(",(#2),IFCPROPERTYSETDEFINITIONSET((#32,#34,#35)));"), "{step}");
    assert!(step.contains("#33=IFCQUANTITYLENGTH('Middle',$,$,1.,$);"), "{step}");
    assert!(step.contains("#34=IFCELEMENTQUANTITY('1DDDDDDDDDDDDDDDDDDD34',#9,'Qto_C','middle',$,(#33));"), "{step}");
    let rows: std::collections::HashMap<_, _> = step.lines().filter_map(|line| line.split_once('=')).collect();
    let sets: Vec<_> = step.lines().filter_map(|line| {
        let (_, tail) = line.split_once(",(#1),")?;
        Some(rows[tail.strip_suffix(");")?])
    }).collect();
    assert_eq!(sets.len(), 3, "{step}");
    assert_eq!(sets[0], rows["#32"]);
    let (_, member) = sets[1].split_once(",'Qto_C','middle',$,(").unwrap();
    assert_eq!(rows[member.strip_suffix("));").unwrap()], "IFCQUANTITYLENGTH('Middle',$,$,7.,$);");
    assert!(sets[2].ends_with(",'Qto_C','last',$,());"), "{step}");
}

// #14625 and the shared attachment from #15076. Relation #40 keeps #11 alive.
#[test]
fn removing_one_definition_retains_the_other_attachment_14625() {
    let source = r#"ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('1AAAAAAAAAAAAAAAAAA001',$,'Wall 1',$,$,$,$,$,$);
#2=IFCWALL('1AAAAAAAAAAAAAAAAAA002',$,'Wall 2',$,$,$,$,$,$);
#10=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI60'),$);
#11=IFCPROPERTYSET('1AAAAAAAAAAAAAAAAAA011',$,'P',$,(#10));
#12=IFCRELDEFINESBYPROPERTIES('1AAAAAAAAAAAAAAAAAA012',$,$,$,(#1),IFCPROPERTYSETDEFINITIONSET((#11,#31)));
#30=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('New'),$);
#31=IFCPROPERTYSET('1AAAAAAAAAAAAAAAAAA031',$,'P2',$,(#30));
#40=IFCRELDEFINESBYPROPERTIES('1AAAAAAAAAAAAAAAAAA040',$,$,$,(#2),#11);
ENDSEC;
END-ISO-10303-21;
"#;
    for edit in ["", r#"{"type":"UPDATE_ATTRIBUTE","entityId":12,"attributeName":"Name","newValue":"Edited"},"#] {
        let log = MutationLog::from_json(&format!(r#"{{"mutations":[{edit}
            {{"type":"DELETE_PROPERTY_SET","entityId":1,"psetName":"P"}}
        ]}}"#)).unwrap();
        let (step, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
        let relation = step.lines().find(|line| line.starts_with("#12=")).unwrap();
        assert!(relation.ends_with(",(#1),#31);"), "{step}");
        assert_eq!(relation.contains("'Edited'"), !edit.is_empty());
        assert!(step.contains("#40=IFCRELDEFINESBYPROPERTIES('1AAAAAAAAAAAAAAAAAA040',$,$,$,(#2),#11);"));
        assert!(step.contains("#11=IFCPROPERTYSET('1AAAAAAAAAAAAAAAAAA011',$,'P',$,(#10));"));
    }
}

// #14625 companion to #15076: deleting P on #1 and then renaming #11 to R must
// drop #11 from #1's multi-set relation (typed or bare) while #40 keeps #11 as R.
#[test]
fn removing_one_definition_then_renaming_it_retains_the_other_attachment_14625() {
    for defs in ["IFCPROPERTYSETDEFINITIONSET((#11,#31))", "(#11,#31)"] {
        let source = format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
             #1=IFCWALL('1AAAAAAAAAAAAAAAAAA001',$,'Wall 1',$,$,$,$,$,$);\n\
             #2=IFCWALL('1AAAAAAAAAAAAAAAAAA002',$,'Wall 2',$,$,$,$,$,$);\n\
             #10=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI60'),$);\n\
             #11=IFCPROPERTYSET('1AAAAAAAAAAAAAAAAAA011',$,'P',$,(#10));\n\
             #12=IFCRELDEFINESBYPROPERTIES('1AAAAAAAAAAAAAAAAAA012',$,$,$,(#1),{defs});\n\
             #30=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('New'),$);\n\
             #31=IFCPROPERTYSET('1AAAAAAAAAAAAAAAAAA031',$,'P2',$,(#30));\n\
             #40=IFCRELDEFINESBYPROPERTIES('1AAAAAAAAAAAAAAAAAA040',$,$,$,(#2),#11);\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        );
        for overlay in ["", r#","setOverlay":{"after":{"entityId":1,"deletedRecordIds":[11]}}"#] {
            for rename in [
                r#"{"type":"UPDATE_ATTRIBUTE","entityId":11,"attributeName":"Name","newValue":"R"}"#,
                r#"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":11,"attributeName":"@2","newValue":"R"}"#,
            ] {
                let log = MutationLog::from_json(&format!(
                    r#"{{"mutations":[{{"type":"DELETE_PROPERTY_SET","entityId":1,"psetName":"P"{overlay}}},{rename}]}}"#
                ))
                .unwrap();
                let (step, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
                // A third relation could silently reattach #11 to wall #1.
                assert_eq!(
                    step.lines().filter(|line| line.contains("=IFCRELDEFINESBYPROPERTIES(")).count(),
                    2,
                    "{step}"
                );
                let relation = step.lines().find(|line| line.starts_with("#12=")).unwrap();
                assert!(relation.ends_with(",(#1),#31);"), "{step}");
                assert!(step.contains("#40=IFCRELDEFINESBYPROPERTIES('1AAAAAAAAAAAAAAAAAA040',$,$,$,(#2),#11);"), "{step}");
                assert!(step.contains("#11=IFCPROPERTYSET('1AAAAAAAAAAAAAAAAAA011',$,'R',$,(#10));"), "{step}");
                assert!(step.contains("#31=IFCPROPERTYSET('1AAAAAAAAAAAAAAAAAA031',$,'P2',$,(#30));"), "{step}");
            }
        }
    }
}

#[test]
fn newly_attached_owner_inherits_untouched_quantities_14625() {
    // The replay base has no quantities on #3. The effective relationship
    // gives it both members, unless the log explicitly removes Height.
    for delete_height in [false, true] {
        let delete = if delete_height {
            r#",{"type":"DELETE_QUANTITY","entityId":3,"psetName":"Qto_C","propName":"Height"}"#
        } else {
            ""
        };
        let log = MutationLog::from_json(&format!(r##"{{"mutations":[
            {{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":40,"attributeName":"@4","newValue":["#1","#2","#3"]}},
            {{"type":"UPDATE_QUANTITY","entityId":3,"psetName":"Qto_C","propName":"Length","newValue":7,"quantityType":0}}
            {delete}
        ]}}"##)).unwrap();
        let (step, _) = export_step_with_log(MODEL.as_bytes(), &StepOptions::default(), &log).unwrap();
        let rows: std::collections::HashMap<_, _> = step.lines().filter_map(|line| line.split_once('=')).collect();
        assert!(rows["#40"].ends_with(",(#1,#2),IFCPROPERTYSETDEFINITIONSET((#12,#22,#32)));"), "{step}");
        assert!(rows["#32"].ends_with(",'Qto_C',$,$,(#30,#31));"), "{step}");
        assert_eq!(rows["#30"], "IFCQUANTITYLENGTH('Length',$,$,5.,$);");
        assert_eq!(rows["#31"], "IFCQUANTITYLENGTH('Height',$,$,3.,$);");
        let links: Vec<_> = step.lines().filter(|line| line.contains("=IFCRELDEFINESBYPROPERTIES(")).collect();
        assert_eq!(links.len(), 3, "{step}");
        assert!(links.iter().any(|line| line.ends_with(",(#3),IFCPROPERTYSETDEFINITIONSET((#12,#22)));")), "{step}");
        let set = links.iter().find_map(|line| {
            let (_, tail) = line.split_once(",(#3),")?;
            tail.strip_suffix(");").filter(|id| id.starts_with('#'))
        }).unwrap();
        let (_, members) = rows[set].split_once(",'Qto_C',$,$,(").unwrap();
        let ids: Vec<_> = members.strip_suffix("));").unwrap().split(',').collect();
        assert_eq!(rows[ids[0]], "IFCQUANTITYLENGTH('Length',$,$,7.,$);");
        let expected: &[&str] = if delete_height { &[] } else { &["#31"] };
        assert_eq!(&ids[1..], expected, "{step}");
    }
}

// #15532: both cases leave the original multi-set relationship on wall #2 only.
// Return the new set on wall #1, if it has one.
fn removed_owner_set(step: &str) -> Option<u32> {
    let mut scanner = EntityScanner::new(step);
    let mut decoder = EntityDecoder::new(step);
    let mut original = None;
    let mut added = None;
    while let Some((id, _, _, _)) = scanner.next_entity() {
        let rel = decoder.decode_by_id(id).expect("exported record decodes");
        if rel.ifc_type != IfcType::IfcRelDefinesByProperties {
            continue;
        }
        let owners = rel
            .ref_list_at(slot::IfcRelDefinesByProperties::RELATED_OBJECTS)
            .expect("related walls");
        let mut definitions = rel
            .get_refs(slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index())
            .expect("related definitions");
        if id == 40 {
            assert_eq!(owners, [2]);
            definitions.sort_unstable();
            assert!(original.replace(definitions).is_none());
        } else {
            assert_eq!(owners, [1]);
            assert_eq!(definitions.len(), 1);
            assert!(added.replace(definitions[0]).is_none());
        }
    }
    assert_eq!(original, Some(vec![12, 22, 32]));
    added
}

// Only the untouched source records have a byte-preservation contract.
fn original_quantity_rows(step: &str) -> std::collections::BTreeMap<u32, &str> {
    let mut scanner = EntityScanner::new(step);
    let mut rows = std::collections::BTreeMap::new();
    while let Some((id, _, start, end)) = scanner.next_entity() {
        if (30..=32).contains(&id) {
            rows.insert(id, &step[start..end]);
        }
    }
    rows
}

#[test]
fn quantity_written_after_removing_owner_stays_on_that_wall_15532() {
    #[derive(Deserialize)]
    struct Case {
        log: MutationLog,
        quantities: Vec<(String, f64)>,
    }
    let case: Case = serde_json::from_str(include_str!(
        "fixtures/step_log_removed_quantity_owner.json"
    ))
    .unwrap();
    let (step, _) =
        export_step_with_log(MODEL.as_bytes(), &StepOptions::default(), &case.log).unwrap();
    assert_eq!(original_quantity_rows(&step), original_quantity_rows(MODEL));

    let id = removed_owner_set(&step).expect("wall #1 lost its write after leaving #40");
    assert_ne!(id, 32);
    let mut decoder = EntityDecoder::new(&step);
    let set = decoder.decode_by_id(id).expect("wall #1's quantity set");
    assert_eq!(set.ifc_type, IfcType::IfcElementQuantity);
    assert_eq!(set.string_at(slot::IfcElementQuantity::NAME), Some("Qto_C"));
    let ids = set
        .ref_list_at(slot::IfcElementQuantity::QUANTITIES)
        .expect("quantity members");
    assert_eq!(ids.len(), case.quantities.len());
    for (id, (name, expected)) in ids.into_iter().zip(case.quantities) {
        let member = decoder.decode_by_id(id).expect("quantity member");
        assert_eq!(member.ifc_type, IfcType::IfcQuantityLength);
        assert_eq!(
            member.string_at(slot::IfcQuantityLength::NAME),
            Some(name.as_str())
        );
        let value = member
            .real_at(slot::IfcQuantityLength::LENGTH_VALUE)
            .expect("length value");
        assert!(
            (value - expected).abs() < 1e-9,
            "{name}: got {value}, expected {expected}"
        );
    }
}

#[test]
fn deleting_a_quantity_after_removing_owner_does_not_restore_the_set_15532() {
    let log = MutationLog::from_json(
        r##"{"mutations":[
        {"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":40,"attributeName":"@4","newValue":["#2"]},
        {"type":"DELETE_QUANTITY","entityId":1,"psetName":"Qto_C","propName":"Length"}
    ]}"##,
    )
    .unwrap();
    let (step, _) = export_step_with_log(MODEL.as_bytes(), &StepOptions::default(), &log).unwrap();
    assert_eq!(removed_owner_set(&step), None);
    assert_eq!(original_quantity_rows(&step), original_quantity_rows(MODEL));
}

#[test]
fn ifc2x3_created_relation_joins_the_existing_carrier_without_conversion_14625() {
    // IFC2X3 PropertyDefinitionOf is SET [0:1]. The new list shares #12
    // with a source relation that the journal never touched.
    let (prefix, _) = MODEL.split_once("#30=").unwrap();
    let source = format!("{}#40=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE40',#9,'defs',$,(#1),#12);\nENDSEC;\nEND-ISO-10303-21;\n",
        prefix.replace("IFC4", "IFC2X3").replace(",$,$,$,$,$,$);", ",$,$,$,$,$);"));
    let log = MutationLog::from_json(r##"{
        "mutations":[{"type":"CREATE_ENTITY","entityId":60}],
        "newEntities":[{"expressId":60,"type":"IfcRelDefinesByProperties",
            "attributes":["1EEEEEEEEEEEEEEEEEEE60","#9",null,null,["#3"],["#12","#22"]]}]
    }"##).unwrap();
    let (step, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
    assert!(step.contains("FILE_SCHEMA(('IFC2X3'));"), "{step}");
    let links: Vec<_> = step.lines().filter(|line| line.contains("=IFCRELDEFINESBYPROPERTIES(")).collect();
    assert_eq!(links.len(), 2, "{step}");
    assert!(links.iter().any(|line| line.starts_with("#40=") && line.ends_with(",(#1,#3),#12);")), "{step}");
    assert!(links.iter().any(|line| line.starts_with("#60=") && line.ends_with(",(#3),#22);")), "{step}");
}
