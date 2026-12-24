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
