// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14614: which container or whole an element belongs to, for the files
//! `packages/parser/test/spatial-owner-parity.test.ts` runs too. The data model
//! and the quick metadata must list and place every element as the parser does.

mod common;

use common::quick_metadata::{bootstrap, tree};
use ifc_lite_processing::data_model::extract_data_model;
use ifc_lite_processing::QuickMetadataSpatialNode;
use std::collections::BTreeMap;

type Lists = BTreeMap<u32, Vec<u32>>;

/// Project 1 > building 2 > storey 3 > room 5, and storey 4 > room 6; building 7.
fn file(records: &str) -> String {
    let guid = |id: u32| format!("'{id:022}'");
    let node = |id: u32, class: &str, rest: &str| format!("#{id}={class}({},$,'N{id}',$,$,$,$,$,{rest});\n", guid(id));
    let spatial = [
        node(1, "IFCPROJECT", "$"),
        node(2, "IFCBUILDING", ".ELEMENT.,$,$,$"),
        node(7, "IFCBUILDING", ".ELEMENT.,$,$,$"),
        node(3, "IFCBUILDINGSTOREY", ".ELEMENT.,0."),
        node(4, "IFCBUILDINGSTOREY", ".ELEMENT.,0."),
        node(5, "IFCSPACE", ".ELEMENT.,$,$"),
        node(6, "IFCSPACE", ".ELEMENT.,$,$"),
        link(10, "aggregates", 1, &[2]),
        link(11, "aggregates", 2, &[3, 4]),
        link(12, "aggregates", 3, &[5]),
        link(13, "aggregates", 4, &[6]),
    ]
    .concat();
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('m','2026',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{spatial}{records}ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn beam(id: u32) -> String {
    format!("#{id}=IFCBEAM('{id:022}',$,'B{id}',$,$,$,$,$,$);\n")
}

fn link(id: u32, kind: &str, whole: u32, parts: &[u32]) -> String {
    let parts: Vec<String> = parts.iter().map(|part| format!("#{part}")).collect();
    let parts = parts.join(",");
    match kind {
        "aggregates" => format!("#{id}=IFCRELAGGREGATES('{id:022}',$,$,$,#{whole},({parts}));\n"),
        "nests" => format!("#{id}=IFCRELNESTS('{id:022}',$,$,$,#{whole},({parts}));\n"),
        "contains" => format!("#{id}=IFCRELCONTAINEDINSPATIALSTRUCTURE('{id:022}',$,$,$,({parts}),#{whole});\n"),
        other => panic!("unknown link {other}"),
    }
}

/// The elements each container of the data model lists, and the storey of `element`.
fn data_model(ifc: &str, element: u32) -> (Lists, Option<u32>) {
    let hierarchy = extract_data_model(ifc.as_bytes()).spatial_hierarchy;
    let storeys: Vec<u32> =
        hierarchy.element_to_storey.iter().filter(|(id, _)| *id == element).map(|(_, storey)| *storey).collect();
    assert!(storeys.len() < 2, "one row per element: {storeys:?}");
    assert!(hierarchy.nodes.iter().all(|node| node.entity_id < 10), "a beam is listed, it is no node of the tree");
    let held = hierarchy.nodes.into_iter().filter(|node| !node.element_ids.is_empty());
    (held.map(|node| (node.entity_id, node.element_ids)).collect(), storeys.first().copied())
}

/// The elements each container of the quick metadata lists.
fn quick_metadata(ifc: &str) -> Lists {
    fn collect(node: &QuickMetadataSpatialNode, lists: &mut Lists) {
        assert!(node.summary.express_id < 10, "a beam is listed, it is no node of the tree");
        if !node.elements.is_empty() {
            lists.insert(node.summary.express_id, node.elements.iter().map(|element| element.express_id).collect());
        }
        node.children.iter().for_each(|child| collect(child, lists));
    }
    let mut lists = Lists::new();
    collect(tree(&bootstrap(ifc)), &mut lists);
    lists
}

#[test]
fn an_element_has_the_storey_and_the_container_the_parser_gives_it() {
    let vectors: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/element_owner_vectors.json")).expect("the shared cases");
    let id = |value: &serde_json::Value| value.as_u64().expect("an express id") as u32;
    let mut wrong = Vec::new();
    for case in vectors["cases"].as_array().expect("cases") {
        let mut records: String = (20..25).map(beam).collect();
        for (at, row) in case["links"].as_array().expect("links").iter().enumerate() {
            let row = row.as_array().expect("a link");
            let parts: Vec<u32> = row[2..].iter().map(id).collect();
            records += &link(30 + at as u32, row[0].as_str().expect("a kind"), id(&row[1]), &parts);
        }
        let lists: Lists = case["lists"].as_object().expect("lists").iter()
            .map(|(container, ids)| (container.parse().expect("an id"), ids.as_array().expect("ids").iter().map(id).collect()))
            .collect();
        let expected = (lists, case["storey"].as_u64().map(|storey| storey as u32));
        let ifc = file(&records);
        let (model, quick) = (data_model(&ifc, 20), quick_metadata(&ifc));
        if model != expected || quick != expected.0 {
            wrong.push(format!("{}\n  wanted {expected:?}\n  data model {model:?}\n  quick metadata {quick:?}", case["name"]));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// Every part has a second parent on the ring, so each needs a cycle check.
#[test]
fn a_storey_that_aggregates_every_part_of_a_ring_holds_them_all() {
    let ids: Vec<u32> = (1000..2500).collect();
    let mut records: String = ids.iter().map(|&id| beam(id)).collect();
    for (at, &id) in ids.iter().enumerate() {
        records += &link(10_000 + id, "aggregates", id, &[ids[(at + 1) % ids.len()]]);
    }
    records += &link(30, "aggregates", 3, &ids);
    let ifc = file(&records);
    let expected = Lists::from([(3, ids)]);
    assert_eq!(quick_metadata(&ifc), expected);
    assert_eq!(data_model(&ifc, 1700), (expected, Some(3)));
}

/// One element aggregated by many containers picks its first declared whole
/// without quadratic parent re-scans.
#[test]
fn a_shared_part_under_many_containers_goes_to_the_first_in_linear_work() {
    let rooms: Vec<u32> = (1000..3000).collect();
    let mut records = beam(20);
    for &room in &rooms {
        records += &format!("#{room}=IFCSPACE('{room:022}',$,'R{room}',$,$,$,$,$,.ELEMENT.,$,$);\n");
    }
    records += &link(30, "aggregates", 3, &rooms);
    for (at, &room) in rooms.iter().enumerate() {
        records += &link(10_000 + at as u32, "aggregates", room, &[20]);
    }
    let ifc = file(&records);

    let hierarchy = extract_data_model(ifc.as_bytes()).spatial_hierarchy;
    let listed: Vec<(u32, Vec<u32>)> = hierarchy
        .nodes
        .into_iter()
        .filter(|node| !node.element_ids.is_empty())
        .map(|node| (node.entity_id, node.element_ids))
        .collect();
    assert_eq!(listed, vec![(1000, vec![20])]);
    assert_eq!(
        hierarchy.element_to_storey.into_iter().filter(|&(id, _)| id == 20).collect::<Vec<_>>(),
        vec![(20, 3)],
    );

    fn collect_quick(node: &QuickMetadataSpatialNode, out: &mut Lists) {
        if !node.elements.is_empty() {
            out.insert(node.summary.express_id, node.elements.iter().map(|e| e.express_id).collect());
        }
        node.children.iter().for_each(|child| collect_quick(child, out));
    }
    let mut quick_lists = Lists::new();
    collect_quick(tree(&bootstrap(&ifc)), &mut quick_lists);
    assert_eq!(quick_lists, Lists::from([(1000, vec![20])]));
}
