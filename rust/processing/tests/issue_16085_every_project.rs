// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #16085: the data model holds the spatial tree of every `IfcProject` of a
//! file, as `packages/parser/test/spatial-hierarchy-several-projects.test.ts`
//! asks of the parser.

use ifc_lite_processing::data_model::{extract_data_model, SpatialHierarchyData};

/// Project n01 > building n03 > storey n04 with the walls n10 and up.
fn project(n: u32, unit: &str, elevation: &str, walls: u32) -> String {
    let id = |k: u32| n * 100 + k;
    let walls: Vec<u32> = (0..walls).map(|wall| id(10 + wall)).collect();
    let refs = walls.iter().map(|wall| format!("#{wall}")).collect::<Vec<_>>().join(",");
    let mut text = format!(
        "#{}=IFCPROJECT('{:022}',$,'P{n}',$,$,$,$,$,#{});\n#{}=IFCUNITASSIGNMENT((#{}));\n#{}=IFCSIUNIT(*,.LENGTHUNIT.,{unit},.METRE.);\n",
        id(1), id(1), id(2), id(2), id(9), id(9),
    );
    text += &format!("#{}=IFCBUILDING('{:022}',$,'B{n}',$,$,$,$,$,.ELEMENT.,$,$,$);\n", id(3), id(3));
    text += &format!("#{}=IFCBUILDINGSTOREY('{:022}',$,'S{n}',$,$,$,$,$,.ELEMENT.,{elevation});\n", id(4), id(4));
    text += &format!("#{}=IFCRELAGGREGATES('{:022}',$,$,$,#{},(#{}));\n", id(5), id(5), id(1), id(3));
    text += &format!("#{}=IFCRELAGGREGATES('{:022}',$,$,$,#{},(#{}));\n", id(6), id(6), id(3), id(4));
    for wall in &walls {
        text += &format!("#{wall}=IFCWALL('{wall:022}',$,'W{wall}',$,$,$,$,$,$);\n");
    }
    text + &format!("#{}=IFCRELCONTAINEDINSPATIALSTRUCTURE('{:022}',$,$,$,({refs}),#{});\n", id(7), id(7), id(4))
}

fn hierarchy(extra: &str) -> SpatialHierarchyData {
    hierarchy_with(&project(2, ".MILLI.", "4000.", 3), extra)
}

fn hierarchy_with(second: &str, extra: &str) -> SpatialHierarchyData {
    let first = project(1, "$", "3.", 2);
    let file = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('m','2027',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{first}{second}{extra}ENDSEC;\nEND-ISO-10303-21;\n"
    );
    extract_data_model(file.as_bytes()).spatial_hierarchy
}

/// `(id, parent, level, children, elements)`.
type Node = (u32, u32, u16, Vec<u32>, Vec<u32>);

/// Every node, by id.
fn nodes(hierarchy: &SpatialHierarchyData) -> Vec<Node> {
    let mut nodes: Vec<_> = hierarchy.nodes.iter()
        .map(|node| (node.entity_id, node.parent_id, node.level, node.children_ids.clone(), node.element_ids.clone()))
        .collect();
    nodes.sort();
    nodes
}

fn both() -> Vec<Node> {
    vec![
        (101, 0, 0, vec![103], vec![]),
        (103, 101, 1, vec![104], vec![]),
        (104, 103, 2, vec![], vec![110, 111]),
        (201, 0, 0, vec![203], vec![]),
        (203, 201, 1, vec![204], vec![]),
        (204, 203, 2, vec![], vec![210, 211, 212]),
    ]
}

#[test]
fn every_project_has_its_storeys_and_walls_in_its_own_unit() {
    let hierarchy = hierarchy("");
    assert_eq!(nodes(&hierarchy), both());
    assert_eq!(hierarchy.project_id, 101, "the first project stays the named one");

    let mut storeys = hierarchy.element_to_storey.clone();
    storeys.sort_unstable();
    assert_eq!(storeys, [(110, 104), (111, 104), (210, 204), (211, 204), (212, 204)]);

    let elevation = |id: u32| hierarchy.nodes.iter().find(|node| node.entity_id == id).and_then(|node| node.elevation);
    assert!((elevation(104).expect("metres") - 3.0).abs() < 1e-9);
    assert!((elevation(204).expect("millimetres") - 4.0).abs() < 1e-9);
}

#[test]
fn a_project_that_another_one_aggregates_is_still_a_root() {
    let aggregated = hierarchy("#300=IFCRELAGGREGATES('0000000000000000000300',$,$,$,#101,(#201));\n");
    assert_eq!(nodes(&aggregated), both());
}

/// The parser's test of the same file gives the same elevations.
#[test]
fn a_later_project_has_elevations_only_in_a_unit_geometry_draws_it_in() {
    let second = project(2, ".MILLI.", "4000.", 3);
    let unit = "IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)";
    let factor = "#300=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.001),#109);\n";
    for (name, from, to, metres) in [
        ("unknown", unit, "IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'ODD',$)", None),
        ("offset", unit, "IFCCONVERSIONBASEDUNITWITHOFFSET($,.LENGTHUNIT.,'LOCAL',#300,1.)", None),
        ("no offset", unit, "IFCCONVERSIONBASEDUNITWITHOFFSET($,.LENGTHUNIT.,'LOCAL',#300,0.)", Some(4.0)),
        ("left out", "$,#202);", "$,$);", Some(4000.0)),
    ] {
        assert!(second.contains(from), "{name}");
        let hierarchy = hierarchy_with(&second.replace(from, to), factor);
        assert_eq!(nodes(&hierarchy), both(), "{name}");
        let elevation = |id: u32| hierarchy.nodes.iter().find(|node| node.entity_id == id).and_then(|node| node.elevation);
        assert_eq!(elevation(204), metres, "{name}");
        assert_eq!(elevation(104), Some(3.0), "{name}");
    }
}
