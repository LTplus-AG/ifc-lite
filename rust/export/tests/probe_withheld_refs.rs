// SPDX-License-Identifier: MPL-2.0
//! Probe: does a conversion to an older schema leave a reference to a record it withheld?

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};
use serde_json::{json, Value};
use std::collections::BTreeSet;

const DATA: &str = "#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);\n\
#5=IFCSPACE('0OSuGGYUFyIf0LtE29OSu5',$,'Space',$,$,$,$,$,.ELEMENT.,$,$);\n\
#6=IFCRELSPACEBOUNDARY('0OSuGGYUFyIf0LtE29OSu6',$,$,$,#5,$,$,.VIRTUAL.,.NOTDEFINED.);\n\
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);\n\
#10=IFCCARTESIANPOINT((0.,0.,0.));\n\
#11=IFCCARTESIANPOINT((1.,0.,0.));\n\
#12=IFCSTYLEDITEM(#10,(#13),$);\n\
#13=IFCSURFACESTYLE('S',.BOTH.,(#14));\n\
#14=IFCSURFACESTYLESHADING(#15,$);\n\
#15=IFCCOLOURRGB($,1.,0.,0.);\n\
#16=IFCPRESENTATIONLAYERASSIGNMENT('Layer',$,(#12,#11),$);\n";

fn log(mutations: Value, new_entities: Value) -> MutationLog {
    serde_json::from_value(json!({ "mutations": mutations, "newEntities": new_entities })).unwrap()
}

/// The references in the DATA section that name no record of it.
fn dangling(name: &str, from: &str, to: &str, log: &MutationLog) -> Vec<String> {
    let file = format!("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('{from}'));\nENDSEC;\nDATA;\n{DATA}ENDSEC;\nEND-ISO-10303-21;\n");
    let options = StepOptions { schema: Some(to.into()), ..Default::default() };
    let (text, stats) = export_step_with_log(file.as_bytes(), &options, log).unwrap();
    let lines: Vec<&str> = text.lines().filter(|line| line.starts_with('#')).collect();
    for line in &lines { println!("PROBE {name} {from}>{to} {line}"); }
    for warning in &stats.warnings { println!("PROBE {name} {from}>{to} WARNING {warning}"); }
    let ids: BTreeSet<&str> = lines.iter().map(|line| line.split('=').next().unwrap()).collect();
    let mut found = Vec::new();
    for line in &lines {
        for (at, _) in line.match_indices('#').skip(1) {
            let end = line[at + 1..].find(|c: char| !c.is_ascii_digit()).map_or(line.len(), |n| at + 1 + n);
            if !ids.contains(&line[at..end]) { found.push(format!("{from}>{to}: {} in {line}", &line[at..end])); }
        }
    }
    found
}

const DOWNGRADES: [(&str, &str); 3] = [("IFC4X3", "IFC4"), ("IFC4X3", "IFC2X3"), ("IFC4", "IFC2X3")];

/// The finding: a boundary without an element, and a created relationship that names it.
#[test]
fn a_boundary_without_an_element() {
    let entities = json!([
        { "expressId": 60, "type": "IfcRelAssociatesDocument", "attributes": ["0OSuGGYUFyIf0LtE29OS60", null, null, null, ["#6"], "#61"] },
        { "expressId": 61, "type": "IfcDocumentReference", "attributes": [null, null, "Doc", null, null] },
    ]);
    let found: Vec<_> = DOWNGRADES.iter().flat_map(|(from, to)| dangling("boundary", from, to, &log(json!([]), entities.clone()))).collect();
    assert!(found.is_empty(), "{found:#?}");
}

fn delete_point() -> Value {
    json!([{ "id": "m1", "timestamp": 0, "modelId": "m", "type": "DELETE_ENTITY", "entityId": 10 }])
}

/// The nearest case that can happen: a style withheld after a deletion, still named by a layer of the file.
#[test]
fn a_withheld_style_of_the_file() {
    let found: Vec<_> = DOWNGRADES.iter().flat_map(|(from, to)| dangling("source-style", from, to, &log(delete_point(), json!([])))).collect();
    assert!(found.is_empty(), "{found:#?}");
}

/// The same with a style and a layer created in the session.
#[test]
fn a_withheld_created_style() {
    let entities = json!([
        { "expressId": 60, "type": "IfcStyledItem", "attributes": ["#10", ["#13"], null] },
        { "expressId": 61, "type": "IfcPresentationLayerAssignment", "attributes": ["New", null, ["#60", "#11"], null] },
    ]);
    let found: Vec<_> = DOWNGRADES.iter().flat_map(|(from, to)| dangling("created-style", from, to, &log(delete_point(), entities.clone()))).collect();
    assert!(found.is_empty(), "{found:#?}");
}
