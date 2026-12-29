// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14048: duplicate records must not inflate or contradict the quick-metadata
//! bootstrap tree. An element named twice under one storey is one row, and a
//! spatial node whose express id is reused shows its last record, the one the
//! entity index (and every other reader) resolves the id to.

mod common;

use common::quick_metadata::{bootstrap, child, tree};

const FILE: &str = "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('issue-14048 duplicate rows'),'2;1');
FILE_NAME('dup.ifc','2026-12-19T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('14048Project0000000001',$,'P',$,$,$,$,$,$);
#21=IFCBUILDING('14048Building000000001',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#30=IFCBUILDINGSTOREY('14048StoreyOld00000001',$,'Old',$,$,$,$,$,.ELEMENT.,1.);
#30=IFCBUILDINGSTOREY('14048StoreyNew00000001',$,'New',$,$,$,$,$,.ELEMENT.,2.);
#40=IFCWALL('14048Wall0000000000001',$,'W1',$,$,$,$,$,$);
#41=IFCWALL('14048Wall0000000000002',$,'W2',$,$,$,$,$,$);
#90=IFCRELAGGREGATES('14048Agg1000000000001',$,$,$,#1,(#21));
#91=IFCRELAGGREGATES('14048Agg2000000000002',$,$,$,#21,(#30));
#92=IFCRELCONTAINEDINSPATIALSTRUCTURE('14048Cont000000000001',$,$,$,(#40,#40,#41),#30);
#93=IFCRELCONTAINEDINSPATIALSTRUCTURE('14048Cont000000000002',$,$,$,(#41),#30);
#94=IFCRELREFERENCEDINSPATIALSTRUCTURE('14048Ref0000000000001',$,$,$,(#40),#30);
ENDSEC;
END-ISO-10303-21;
";

#[test]
fn an_element_named_twice_under_one_storey_is_one_row_14048() {
    let bootstrap = bootstrap(FILE);
    let storey = child(child(tree(&bootstrap), 21), 30);
    let rows: Vec<u32> = storey.elements.iter().map(|e| e.express_id).collect();
    assert_eq!(rows, [40, 41], "each wall once, in first-named order");
    assert_eq!(storey.summary.element_count, Some(2));
}

#[test]
fn a_reused_spatial_id_shows_its_last_record_14048() {
    let bootstrap = bootstrap(FILE);
    let storey = child(child(tree(&bootstrap), 21), 30);
    assert_eq!(storey.summary.name, "New");
    assert_eq!(storey.summary.elevation, Some(2.0));
}

#[test]
fn the_last_record_owns_the_spatial_or_element_role_14203() {
    let space = "#40=IFCSPACE('14048Space000000000001',$,'Room',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);";
    let wall = FILE.lines().find(|line| line.starts_with("#40=")).unwrap();
    for (records, spatial) in [(format!("{space}\n{wall}"), false), (format!("{wall}\n{space}"), true)] {
        let result = bootstrap(&FILE.replace(wall, &records));
        let storey = child(child(tree(&result), 21), 30);
        let ids: Vec<_> = storey.elements.iter().map(|row| row.express_id).collect();
        if spatial {
            assert_eq!(child(storey, 40).summary.name, "Room");
            assert_eq!(ids, [41]);
        } else {
            assert!(storey.children.is_empty());
            assert_eq!(ids, [40, 41]);
            assert_eq!(storey.elements[0].type_name, "IFCWALL");
        }
        assert_eq!(storey.summary.element_count, Some(ids.len()));
    }
}

#[test]
fn overwritten_relationships_and_spatial_records_do_not_survive_the_scan_14203() {
    // Supersede both ways of naming #40, including with a record the scan
    // normally skips. #93 must still put #41 in the original storey.
    let replaced = FILE.replace("\nENDSEC;\nEND-ISO", "
#92=IFCRELAGGREGATES('14048Replacement000001',$,$,$,#1,());
#94=IFCCARTESIANPOINT((0.,0.,0.));
ENDSEC;
END-ISO");
    let result = bootstrap(&replaced);
    let storey = child(child(tree(&result), 21), 30);
    assert_eq!(storey.elements.iter().map(|row| row.express_id).collect::<Vec<_>>(), [41]);

    let result = bootstrap(&FILE.replace("#90=", "#30=IFCCARTESIANPOINT((1.,2.,3.));\n#90="));
    assert!(child(tree(&result), 21).children.is_empty());
}
