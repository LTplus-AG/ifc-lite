// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14614: the elements a storey, building or room aggregates directly are rows
//! of the quick-metadata bootstrap tree, unless something contains them.

mod common;

use common::quick_metadata::{bootstrap, child, tree};
use ifc_lite_processing::QuickMetadataSpatialNode;

const FILE: &str = "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('issue-14614 aggregated elements'),'2;1');
FILE_NAME('agg.ifc','2026-12-23T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('14614Project0000000001',$,'P',$,$,$,$,$,$);
#21=IFCBUILDING('14614Building000000001',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#30=IFCBUILDINGSTOREY('14614Storey00000000001',$,'S',$,$,$,$,$,.ELEMENT.,1.);
#31=IFCSPACE('14614Space000000000001',$,'R',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#40=IFCBEAM('14614Beam0000000000001',$,'B1',$,$,$,$,$,$);
#41=IFCBEAM('14614Beam0000000000002',$,'B2',$,$,$,$,$,$);
#42=IFCBEAM('14614Beam0000000000003',$,'B3',$,$,$,$,$,$);
#43=IFCBEAM('14614Beam0000000000004',$,'B4',$,$,$,$,$,$);
#90=IFCRELAGGREGATES('14614Agg1000000000001',$,$,$,#1,(#21));
#91=IFCRELAGGREGATES('14614Agg2000000000002',$,$,$,#21,(#30,#40));
#92=IFCRELAGGREGATES('14614Agg3000000000003',$,$,$,#30,(#31,#41,#42,#41));
#93=IFCRELAGGREGATES('14614Agg4000000000004',$,$,$,#42,(#43));
#94=IFCRELAGGREGATES('14614Agg5000000000005',$,$,$,#31,(#43,#41));
#95=IFCRELCONTAINEDINSPATIALSTRUCTURE('14614Cont000000000001',$,$,$,(#42),#31);
ENDSEC;
END-ISO-10303-21;
";

fn rows(node: &QuickMetadataSpatialNode) -> Vec<u32> {
    let rows: Vec<u32> = node.elements.iter().map(|e| e.express_id).collect();
    assert_eq!(node.summary.element_count, Some(rows.len()));
    rows
}

#[test]
fn a_structure_lists_the_elements_it_aggregates_unless_something_contains_them() {
    let bootstrap = bootstrap(FILE);
    let building = child(tree(&bootstrap), 21);
    let storey = child(building, 30);
    assert_eq!(rows(building), [40]);
    assert_eq!(rows(storey), [41], "named twice, one row; #42 is contained in the room");
    assert_eq!(rows(child(storey, 31)), [42], "#43 is a part of #42 and #41 is the storey's");
}

#[test]
fn an_element_with_several_wholes_is_a_row_of_the_first_that_is_not_its_part() {
    let links = "#91=IFCRELAGGREGATES('14614Agg2000000000002',$,$,$,#21,(#30));
#92=IFCRELAGGREGATES('14614Agg3000000000003',$,$,$,#41,(#40));
#93=IFCRELAGGREGATES('14614Agg4000000000004',$,$,$,#40,(#41));
#94=IFCRELNESTS('14614Nst1000000000005',$,$,$,#43,(#42));
#95=IFCRELAGGREGATES('14614Agg5000000000006',$,$,$,#30,(#31,#40,#42));
ENDSEC;";
    let (head, _) = FILE.split_once("#91=").expect("links");
    let bootstrap = bootstrap(&format!("{head}{links}\nEND-ISO-10303-21;\n"));
    let storey = child(child(tree(&bootstrap), 21), 30);
    assert_eq!(rows(storey), [40], "#41 is a part of #40, and #43 nests #42 first");
}

fn fixture(extra: &str, rel: &str, members: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('proj',$,'Project',$,$,$,$,$,$);\n\
         #2=IFCBUILDING('guid',$,'B',$,$,$,$,$,$);\n\
         #10=IFCWALL('wall',$,'Good',$,$,$,$,$,$);\n\
         #20=IFCRELAGGREGATES('agg',$,$,$,#1,(#2));\n\
         #21=IFCRELCONTAINEDINSPATIALSTRUCTURE('con',$,$,$,(#10),#2);\n\
         {extra}\
         #11=IFCWALL('w',$,'Aggregated',$,$,$,$,$,$);\n\
         #22={rel}('x',$,$,$,#2,({members}));\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

#[test]
fn dropped_or_unreadable_aggregated_and_nested_children_do_not_become_placeholder_elements() {
    use ifc_lite_processing::data_model::extract_data_model;

    let dropped_cases = [
        ("extra_token", "#3=IFCBUILDINGSTOREY foo('s',$,'S',$,$,$,$,$,.ELEMENT.,$);\n"),
        ("no_open_paren", "#3=IFCBUILDINGSTOREY's',$,'S',$,$,$,$,$,.ELEMENT.,$);\n"),
        ("complex_instance", "#3=(IFCBUILDINGSTOREY('s',$,'S'));\n"),
        ("missing_semicolon", "#3=IFCBUILDINGSTOREY('s',$,'S',$,$,$,$,$,.ELEMENT.,$)\n"),
        ("dangling_ref", ""),
    ];
    for (name, extra) in dropped_cases {
        for rel in ["IFCRELAGGREGATES", "IFCRELNESTS"] {
            let ifc = fixture(extra, rel, "#3,#11");
            let full = extract_data_model(&ifc);
            let full_b = full.spatial_hierarchy.nodes.iter().find(|n| n.entity_id == 2).expect("#2");
            assert_eq!(full_b.children_ids, Vec::<u32>::new(), "full children {name}/{rel}");
            assert_eq!(full_b.element_ids, vec![10, 11], "full elements {name}/{rel}");

            let quick = bootstrap(&ifc);
            let quick_b = child(tree(&quick), 2);
            assert!(quick_b.children.is_empty(), "quick children {name}/{rel}");
            assert_eq!(rows(quick_b), [10, 11], "quick elements {name}/{rel}");
        }
    }

    // Head-only quick scan keeps the valid-header `!` storey as a spatial node,
    // never as a placeholder product element, across both aggregates and nests.
    let bang = "#3=IFCBUILDINGSTOREY('s',!,'S',$,$,$,$,$,.ELEMENT.,$);\n";
    let bang_agg = fixture(bang, "IFCRELAGGREGATES", "#3,#11");
    let full_agg = extract_data_model(&bang_agg);
    let full_agg_b = full_agg.spatial_hierarchy.nodes.iter().find(|n| n.entity_id == 2).expect("#2");
    assert!(full_agg_b.children_ids.is_empty());
    assert_eq!(full_agg_b.element_ids, vec![10, 11]);
    let quick_agg = bootstrap(&bang_agg);
    let quick_agg_b = child(tree(&quick_agg), 2);
    assert_eq!(
        quick_agg_b.children.iter().map(|c| (c.summary.express_id, c.summary.type_name.as_str(), c.summary.kind.as_str())).collect::<Vec<_>>(),
        [(3, "IFCBUILDINGSTOREY", "spatial")]
    );
    assert_eq!(rows(quick_agg_b), [10, 11]);

    let quick_nests = bootstrap(&fixture(bang, "IFCRELNESTS", "#3,#11"));
    let quick_nests_b = child(tree(&quick_nests), 2);
    assert!(quick_nests_b.children.is_empty());
    assert_eq!(rows(quick_nests_b), [10, 11]);
}

#[test]
fn duplicate_id_ownership_and_non_geometry_elements_are_preserved() {
    // Last-wins duplicate ID: spatial overwritten by wall -> element.
    let quick = bootstrap(&fixture(
        "#3=IFCBUILDINGSTOREY('s',$,'S',$,$,$,$,$,.ELEMENT.,$);\n\
         #3=IFCWALL('w3',$,'W3',$,$,$,$,$,$);\n",
        "IFCRELAGGREGATES",
        "#3,#11",
    ));
    let b = child(tree(&quick), 2);
    assert!(b.children.is_empty());
    assert_eq!(rows(b), [10, 3, 11]);
    assert_eq!(b.elements[1].type_name, "IFCWALL");

    // Last-wins duplicate ID: wall overwritten by spatial -> spatial child, not element.
    let quick = bootstrap(&fixture(
        "#3=IFCWALL('w3',$,'W3',$,$,$,$,$,$);\n\
         #3=IFCBUILDINGSTOREY('s',$,'S',$,$,$,$,$,.ELEMENT.,$);\n",
        "IFCRELAGGREGATES",
        "#3,#11",
    ));
    let b = child(tree(&quick), 2);
    assert_eq!(b.children.len(), 1);
    assert_eq!((b.children[0].summary.express_id, b.children[0].summary.type_name.as_str()), (3, "IFCBUILDINGSTOREY"));
    assert_eq!(rows(b), [10, 11]);

    // Last-wins duplicate ID: wall overwritten by malformed spatial header -> dropped.
    let quick = bootstrap(&fixture(
        "#3=IFCWALL('w3',$,'W3',$,$,$,$,$,$);\n\
         #3=IFCBUILDINGSTOREY foo('s',$,'S',$,$,$,$,$,.ELEMENT.,$);\n",
        "IFCRELAGGREGATES",
        "#3,#11",
    ));
    let b = child(tree(&quick), 2);
    assert!(b.children.is_empty());
    assert_eq!(rows(b), [10, 11]);

    // Last-wins duplicate ID: malformed spatial header overwritten by wall -> element.
    let quick = bootstrap(&fixture(
        "#3=IFCBUILDINGSTOREY foo('s',$,'S',$,$,$,$,$,.ELEMENT.,$);\n\
         #3=IFCWALL('w3',$,'W3',$,$,$,$,$,$);\n",
        "IFCRELAGGREGATES",
        "#3,#11",
    ));
    let b = child(tree(&quick), 2);
    assert!(b.children.is_empty());
    assert_eq!(rows(b), [10, 3, 11]);
    assert_eq!(b.elements[1].type_name, "IFCWALL");

    // Legitimate non-geometry / non-cached elements stay listed via aggregates and nests.
    let extra = "\
        #12=IFCELEMENTASSEMBLY('a',$,'Asm',$,$,$,$,$,$,.USERDEFINED.);\n\
        #13=IFCGRID('g',$,'Grid',$,$,$,$,$,$);\n\
        #14=IFCDISTRIBUTIONPORT('p',$,'Port',$,$,$,$,$);\n\
        #15=IFCVIRTUALELEMENT('v',$,'Virt',$,$,$,$);\n";
    for rel in ["IFCRELAGGREGATES", "IFCRELNESTS"] {
        let quick = bootstrap(&fixture(extra, rel, "#11,#12,#13,#14,#15"));
        let b = child(tree(&quick), 2);
        assert!(b.children.is_empty(), "{rel}");
        assert_eq!(rows(b), [10, 11, 12, 13, 14, 15], "{rel}");
    }
}
