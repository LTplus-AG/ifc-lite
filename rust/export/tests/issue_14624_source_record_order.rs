// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14624: the mutation-log writer writes source records in the order of the
//! file, not by number, as `StepExporter` does (its half is
//! `packages/export/src/source-record-order.test.ts`). A reader lists an
//! element's property sets in the order of their relations in the file.

use ifc_lite_export::{export_step, export_step_with_log, LogExportStats, MutationLog, StepOptions};

/// Relation #40 stands before #20, storey #7 before #6, and #12 is there twice.
const SOURCE: &str = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#12=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('old'),$);\n\
#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAA1',$,'One',$,$,$,$,$,$);\n\
#2=IFCWALL('1AAAAAAAAAAAAAAAAAAAA2',$,'Two',$,$,$,$,$,$);\n\
#7=IFCBUILDINGSTOREY('1CCCCCCCCCCCCCCCCCCCC7',$,'Upper',$,$,$,$,$,.ELEMENT.,3.);\n\
#6=IFCBUILDINGSTOREY('1CCCCCCCCCCCCCCCCCCCC6',$,'Lower',$,$,$,$,$,.ELEMENT.,0.);\n\
#10=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('B'),$);\n\
#11=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDD00B',$,'Same',$,(#10));\n\
#13=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDD00C',$,'Same',$,(#12));\n\
#40=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE40',$,$,$,(#1,#2),#11);\n\
#20=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE20',$,$,$,(#1,#2),#13);\n\
#12=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('C'),$);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

const FILE_ORDER: [u32; 10] = [1, 2, 7, 6, 10, 11, 13, 40, 20, 12];

fn export(log: &str) -> (String, LogExportStats) {
    let log = MutationLog::from_json(log).expect("log parses");
    export_step_with_log(SOURCE.as_bytes(), &StepOptions::default(), &log).expect("exports")
}

/// The record numbers in the order they are written.
fn ids(output: &str) -> Vec<u32> {
    output.lines().filter_map(|line| line.strip_prefix('#')?.split_once('=')?.0.parse().ok()).collect()
}

#[test]
fn source_records_keep_the_order_of_the_file() {
    let (output, stats) = export(r#"{"mutations":[]}"#);
    assert_eq!(ids(&output), FILE_ORDER, "{output}");
    let plain = export_step(SOURCE.as_bytes(), &StepOptions::default()).expect("exports");
    assert_eq!(ids(&output), ids(&plain), "the plain writer's order");

    // The repeated number is written once, as and where its last record is.
    assert!(output.contains("IFCLABEL('C')") && !output.contains("IFCLABEL('old')"), "{output}");
    assert_eq!(stats.step.duplicate_records_dropped, 1);
    assert_eq!(stats.warnings.iter().filter(|w| w.starts_with("Entity #12 appears more than once")).count(), 1, "{:?}", stats.warnings);
}

#[test]
fn an_edited_record_stays_in_place_and_a_created_one_follows_the_source() {
    let (output, _) = export(
        r#"{"mutations":[
            {"type":"UPDATE_ATTRIBUTE","entityId":6,"attributeName":"Name","newValue":"Ground"},
            {"type":"DELETE_ENTITY","entityId":2},
            {"type":"CREATE_ENTITY","entityId":41,"attributeName":"IfcWall"}],
          "newEntities":[{"expressId":41,"type":"IfcWall",
            "attributes":["1AAAAAAAAAAAAAAAAAAAA3",null,"Three",null,null,null,null,null,null]}]}"#,
    );
    assert_eq!(ids(&output), [1, 7, 6, 10, 11, 13, 40, 20, 12, 41], "{output}");
    assert!(output.contains("#6=IFCBUILDINGSTOREY('1CCCCCCCCCCCCCCCCCCCC6',$,'Ground',"), "{output}");
}

/// `StepExporter` edits each record as it writes it, so it reports in file order.
#[test]
fn refused_edits_are_reported_in_the_order_of_the_file() {
    let (_, stats) = export(
        r#"{"mutations":[
            {"type":"UPDATE_ATTRIBUTE","entityId":6,"attributeName":"Elevation","newValue":"low"},
            {"type":"UPDATE_ATTRIBUTE","entityId":7,"attributeName":"Elevation","newValue":"high"}]}"#,
    );
    let refused: Vec<&str> = stats.warnings.iter().filter(|w| w.contains("Elevation not written")).filter_map(|w| w.split(':').next()).collect();
    assert_eq!(refused, ["entity #7", "entity #6"], "{:?}", stats.warnings);
}
