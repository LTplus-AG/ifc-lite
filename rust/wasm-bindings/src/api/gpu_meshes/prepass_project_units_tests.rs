// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14634: the browser pre-passes and a file whose projects use different units.

use super::prepass_discovery::discover_from_columns;
use super::prepass_scan::scan_serial;
use ifc_lite_processing::stream_meta::MetaMode;

/// A metre project and one with the unit prefix `second`, and `walls` walls.
/// The second project comes last, long after the early meta.
fn model(second: &str, walls: u32) -> String {
    let mut file = String::from(
        "DATA;\n#1=IFCPROJECT('p1',$,'One',$,$,$,$,$,#3);\n#3=IFCUNITASSIGNMENT((#4));\n\
         #4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n",
    );
    for id in 100..100 + walls {
        file.push_str(&format!("#{id}=IFCWALL('wall',$,$,$,$,$,#9998,$,$);\n"));
    }
    file.push_str(&format!(
        "#2=IFCPROJECT('p2',$,'Two',$,$,$,$,$,#5);\n#5=IFCUNITASSIGNMENT((#6));\n\
         #6=IFCSIUNIT(*,.LENGTHUNIT.,{second},.METRE.);\nENDSEC;\n"
    ));
    file
}

/// Each meta the serial pre-pass asks for: whether it is the early one, and
/// how many other units it was handed.
fn metas(file: &str) -> Vec<(bool, usize)> {
    let mut metas = Vec::new();
    scan_serial(file.as_bytes(), &Default::default(), false, |_, _, mode, units| {
        let early = matches!(mode, MetaMode::StreamingPartial { .. });
        metas.push((early, units.map_or(0, |units| units.groups().len())));
        Ok(1.0)
    })
    .expect("scans");
    metas
}

#[test]
fn a_mixed_file_gets_its_meta_again_once_all_projects_are_known() {
    assert_eq!(metas(&model(".MILLI.", 60)), [(true, 0), (false, 1)]);
    assert_eq!(metas(&model(".MILLI.", 10)), [(false, 1)]);
}

#[test]
fn equal_units_keep_the_single_meta() {
    assert_eq!(metas(&model("$", 60)), [(true, 0)]);
    assert_eq!(metas(&model("$", 10)), [(false, 0)]);
}

#[test]
fn the_sharded_pre_pass_notes_every_project() {
    let file = model(".MILLI.", 10);
    let bytes = file.as_bytes();
    let scan = ifc_lite_processing::scan_shard_result(bytes, 0, bytes.len(), true);
    let classes = scan.classes.expect("classified scan");
    let ids: Vec<u32> = scan.records.iter().map(|&(id, _, _)| id).collect();
    let starts: Vec<u32> = scan.records.iter().map(|&(_, s, _)| s as u32).collect();
    let lengths: Vec<u32> = scan.records.iter().map(|&(_, s, e)| (e - s) as u32).collect();
    let found = discover_from_columns(bytes, &ids, &starts, &lengths, &classes, &Default::default());
    assert_eq!((found.project_id, found.later_project_ids), (Some(1), vec![2]));
}
