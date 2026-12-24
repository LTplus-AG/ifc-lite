// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14634: the browser pre-passes and a file whose projects use different units.

use super::prepass_discovery::{discover_from_columns, ColumnsDiscovery};
use super::prepass_scan::{scan_serial, tail_meta};
use ifc_lite_core::{build_entity_index, EntityDecoder, ProjectUnitMap};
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
    scan_serial(file.as_bytes(), &Default::default(), false, &mut |_, _, mode, units| {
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

/// What the sharded pre-pass discovers from the host's columns.
fn sharded(file: &str) -> ColumnsDiscovery {
    let bytes = file.as_bytes();
    let scan = ifc_lite_processing::scan_shard_result(bytes, 0, bytes.len(), true);
    let classes = scan.classes.expect("classified scan");
    let ids: Vec<u32> = scan.records.iter().map(|&(id, _, _)| id).collect();
    let starts: Vec<u32> = scan.records.iter().map(|&(_, s, _)| s as u32).collect();
    let lengths: Vec<u32> = scan.records.iter().map(|&(_, s, e)| (e - s) as u32).collect();
    discover_from_columns(bytes, &ids, &starts, &lengths, &classes, &Default::default())
}

#[test]
fn the_sharded_pre_pass_notes_every_project() {
    let found = sharded(&model(".MILLI.", 10));
    assert_eq!((found.project_id, found.later_project_ids), (Some(1), vec![2]));
}

/// The units the last meta of the serial pre-pass was resolved with.
fn serial_units(file: &str) -> Option<ProjectUnitMap> {
    let mut last = None;
    scan_serial(file.as_bytes(), &Default::default(), false, &mut |_, _, _, units| {
        last = units.cloned();
        Ok(1.0)
    })
    .expect("scans");
    last
}

fn sharded_units(file: &str) -> Option<ProjectUnitMap> {
    let content = file.as_bytes();
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let mut last = None;
    tail_meta(content, &sharded(file), &mut decoder, None, &mut |_, _, _, units| {
        last = units.cloned();
        Ok(1.0)
    })
    .expect("resolves");
    last
}

/// As `build_prepass_once_data` reads them.
fn single_call_units(file: &str) -> Option<ProjectUnitMap> {
    let content = file.as_bytes();
    let (_, mut decoder, found) = crate::api::styling::combined_pre_pass_with_index(content);
    ifc_lite_processing::project_units::units_per_project(
        content,
        found.project_id,
        &found.later_project_ids,
        &mut decoder,
    )
}

#[test]
fn every_pre_pass_reads_the_same_units_from_a_file() {
    for walls in [10, 60] {
        for (second, scale) in [(".MILLI.", Some(0.001)), ("$", None)] {
            // Wall #100 stands in a site of the second project.
            let mixed = model(second, walls).replace(
                "ENDSEC;",
                "#7=IFCSITE('s',$,$,$,$,$,$,$,$,$,$,$,$,$);\n#8=IFCRELAGGREGATES('a',$,$,$,#2,(#7));\n\
                 #9=IFCRELCONTAINEDINSPATIALSTRUCTURE('c',$,$,$,(#100),#7);\nENDSEC;",
            );
            let undeclared = mixed.replace("#5=IFCUNITASSIGNMENT((#6));", "#5=IFCUNITASSIGNMENT(());");
            for (file, scale) in [(mixed, scale), (undeclared, None)] {
                let units = serial_units(&file);
                let read = |id| units.as_ref().and_then(|units| units.scales_for(id)).map(|s| s.length_unit_scale);
                assert_eq!((read(100), read(101)), (scale, None), "{walls} walls, prefix {second}");
                assert_eq!(sharded_units(&file), units, "sharded, {walls} walls, prefix {second}");
                assert_eq!(single_call_units(&file), units, "single call, {walls} walls, prefix {second}");
            }
        }
    }
}
