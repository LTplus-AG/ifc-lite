// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A spatial container too large to read keeps its place in the hierarchy (#14718).

use super::refused_tests::refusals_warned;
use crate::data_model::metadata::CONTAINER_HEAD_BYTES;
use crate::data_model::spatial::SPATIAL_TYPES;
use crate::data_model::{extract_data_model, extract_data_model_with, DataModel, DataModelEntities, DataModelOptions, EntityMetadata};

/// Enough attributes to pass the limit of 256.
fn wide() -> String {
    ",$".repeat(260)
}

/// Project #1, container #2 of `ty`, wall #10 in it. `head` is the container's
/// first three attributes, `pad` what follows its last one.
fn model(ty: &str, head: &str, pad: &str) -> String {
    let (project, container) = if ty == "IFCPROJECT" { (pad, "") } else { ("", pad) };
    let (root, child) = if ty == "IFCPROJECT" {
        (head, "'site',$,'Site'")
    } else {
        ("'proj',$,'Project'", head)
    };
    let child_type = if ty == "IFCPROJECT" { "IFCSITE" } else { ty };
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT({root},$,$,$,$,$,${project});\n\
         #2={child_type}({child},$,$,$,$,$,$,$,${container});\n\
         #10=IFCWALL('wall',$,'Good',$,$,$,$,$,$);\n\
         #20=IFCRELAGGREGATES('agg',$,$,$,#1,(#2));\n\
         #21=IFCRELCONTAINEDINSPATIALSTRUCTURE('con',$,$,$,(#10),#2);\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// Every node as (id, parent, type, name, children, elements), by id.
type Node = (u32, u32, String, Option<String>, Vec<u32>, Vec<u32>);
fn tree(model: &DataModel) -> Vec<Node> {
    let mut nodes: Vec<Node> = model.spatial_hierarchy.nodes.iter()
        .map(|n| (n.entity_id, n.parent_id, n.type_name.clone(), n.name.clone(), n.children_ids.clone(), n.element_ids.clone()))
        .collect();
    nodes.sort();
    nodes
}

fn row(model: &DataModel, id: u32) -> &EntityMetadata {
    model.entities.iter().find(|entity| entity.entity_id == id).expect("the container keeps its row")
}

/// GlobalId and Name of a refused storey whose first three attributes are `head`.
fn read(head: &str) -> (Option<String>, Option<String>) {
    let (extracted, _) = refusals_warned(|| extract_data_model(&model("IFCBUILDINGSTOREY", head, &wide())));
    let storey = row(&extracted, 2);
    (storey.global_id.clone(), storey.name.clone())
}

#[test]
fn what_is_under_a_refused_container_stays_in_the_hierarchy_14718() {
    for ty in SPATIAL_TYPES {
        let id = if ty == "IFCPROJECT" { 1 } else { 2 };
        for entities in [DataModelEntities::All, DataModelEntities::Rooted] {
            let extract = |pad: &str| {
                let file = model(ty, "'guid',$,'C'", pad);
                refusals_warned(|| extract_data_model_with(&file, DataModelOptions::for_entities(entities)).model)
            };
            let ((ordinary, silent), (refused, warnings)) = (extract(""), extract(&wide()));
            assert_eq!(silent, [""; 0], "{ty}");
            assert_eq!(tree(&refused), tree(&ordinary), "{ty}");
            let nodes = tree(&refused);
            assert_eq!(nodes.len(), 2, "{ty}: {nodes:?}");
            assert_eq!((&nodes[0].4, &nodes[1].5), (&vec![2], &vec![10]), "{ty}");
            let (kept, whole) = (row(&refused, id), row(&ordinary, id));
            assert_eq!((&kept.type_name, &kept.global_id, &kept.name), (&whole.type_name, &whole.global_id, &whole.name));
            assert_eq!(warnings, [format!(
                "STEP records left out of the data model: Entity #{id} holds more than 256 attributes, \
                 the most one STEP record may hold; refused, but it keeps its place in the hierarchy, \
                 with at most its GlobalId and Name"
            )]);
        }
    }
}

/// Its elevation is behind what is read, so it is unknown and never 0.
#[test]
fn a_refused_storey_has_no_elevation_14718() {
    let file = |pad: &str| model("IFCBUILDINGSTOREY", "'guid',$,'C'", pad).replace("$,$,$,$,$,$,$,$", "$,$,$,$,$,$,3.5,$");
    let elevation = |pad: &str| {
        let (extracted, _) = refusals_warned(|| extract_data_model(&file(pad)));
        extracted.spatial_hierarchy.nodes.iter().find(|n| n.entity_id == 2).expect("storey").elevation
    };
    assert_eq!(elevation(""), Some(3.5));
    assert_eq!(elevation(&wide()), None);
}

#[test]
fn a_refused_element_still_gets_no_row_14718() {
    let file = model("IFCBUILDINGSTOREY", "'guid',$,'C'", "")
        .replace("'Good',$,$,$,$,$,$", &format!("'Good',$,$,$,$,$,${}", wide()));
    let (extracted, warnings) = refusals_warned(|| extract_data_model(&file));
    assert!(extracted.entities.iter().all(|entity| entity.entity_id != 10));
    assert!(warnings[0].ends_with("; refused"), "{warnings:?}");
}

#[test]
fn a_refused_container_is_read_as_far_as_that_is_safe_14718() {
    let some = |text: &str| Some(text.to_string());
    assert_eq!(read("'g',$,'O''Brien, (2)'"), (some("g"), some("O'Brien, (2)")));
    assert_eq!(read(r"'g',#5,'\X2\00DC\X0\ber'"), (some("g"), some("Über")));
    assert_eq!(read("/* , */ 'g' , ( $ , $ ) , /* ' */ 'N'"), (some("g"), some("N")));
    assert_eq!(read("$,$,$"), (None, None));
    assert_eq!(read("'',$,''"), (None, None));
    // Not a string: left empty, not guessed.
    assert_eq!(read("#5,$,IFCLABEL('N')"), (None, None));

    // Only the head of the record is read, and a name it cuts is left out.
    let prefix = "#2=IFCBUILDINGSTOREY('g',$,'".len();
    let longest = CONTAINER_HEAD_BYTES - prefix - "',".len();
    let name = "n".repeat(longest);
    assert_eq!(read(&format!("'g',$,'{name}'")), (some("g"), Some(name.clone())));
    assert_eq!(read(&format!("'g',$,'{name}n'")), (some("g"), None));
    // Cut inside an escape, and a GlobalId that crosses the limit.
    let start = &name[..longest - 3];
    assert_eq!(read(&format!(r"'g',$,'{start}\X2\00DC\X0\'")), (some("g"), None));
    assert_eq!(read(&format!("'{name}{name}',$,'N'")), (None, None));
    // Cut between the two quotes that stand for one: not the end of the name.
    assert_eq!(read(&format!("'g',$,'{name}n'',$,'")), (some("g"), None));
}

/// A container with a syntax error has no row and so no class: it is neither a
/// node nor an element of the container that aggregates it.
#[test]
fn an_unreadable_container_is_not_listed_as_an_element_14614() {
    let file = model("IFCBUILDING", "'guid',$,'B'", "").replace("ENDSEC;\nEND-", "\
        #3=IFCBUILDINGSTOREY('s',!,'S',$,$,$,$,$,.ELEMENT.,$);\n\
        #11=IFCWALL('w',$,'Aggregated',$,$,$,$,$,$);\n\
        #22=IFCRELAGGREGATES('x',$,$,$,#2,(#3,#11));\nENDSEC;\nEND-");
    let (extracted, _) = refusals_warned(|| extract_data_model(&file));
    let nodes = tree(&extracted);
    assert_eq!(nodes.iter().map(|node| node.0).collect::<Vec<_>>(), [1, 2]);
    assert_eq!((&nodes[1].4, &nodes[1].5), (&vec![], &vec![10, 11]));
}

#[test]
fn zz_finding_unit() {
    for pad in [0, 260] {
        let pad = ",$".repeat(pad);
        let file = format!("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
            #1=IFCPROJECT('p',$,'P',$,$,$,$,$,#5{pad});\n#5=IFCUNITASSIGNMENT((#6));\n#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
            #2=IFCBUILDINGSTOREY('s',$,'S',$,$,$,$,$,.ELEMENT.,3000.);\n#20=IFCRELAGGREGATES('x',$,$,$,#1,(#2));\nENDSEC;\nEND-ISO-10303-21;\n");
        let model = extract_data_model(&file);
        let storey = model.spatial_hierarchy.nodes.iter().find(|n| n.entity_id == 2).unwrap();
        println!("RC UNIT pad={} elevation={:?}", pad.len() / 2, storey.elevation);
    }
}
