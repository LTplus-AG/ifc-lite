// SPDX-License-Identifier: MPL-2.0
//! #14634: a merge whose first file is itself an earlier merge result, with a
//! metre project and a millimetre project. The later file is in metres and
//! joins the metre project. Its elements must not end up in a storey of the
//! millimetre project, whose name or GlobalId happens to match.
//! `packages/export/src/merged-first-model-units.test.ts` checks the same.

use ifc_lite_export::{export_merged_with_stats, MergedOptions};

/// One project with its own unit, site, building, storey and wall; `place`
/// names the containers and `place_guid` starts their GlobalIds.
fn project(base: u32, tag: &str, prefix: &str, place: &str, place_guid: &str) -> String {
    let guid = |tag: &str, kind: &str| format!("{:0<22}", format!("{tag}{kind}"));
    let id = |n: u32| format!("#{}", base + n);
    [
        format!("{}=IFCPROJECT('{}',$,'{tag}',$,$,$,$,$,{});", id(0), guid(tag, "Proj"), id(1)),
        format!("{}=IFCUNITASSIGNMENT(({}));", id(1), id(2)),
        format!("{}=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);", id(2)),
        format!("{}=IFCSITE('{}',$,'Site {place}',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", id(3), guid(place_guid, "Site")),
        format!("{}=IFCBUILDING('{}',$,'Building {place}',$,$,$,$,$,.ELEMENT.,$,$,$);", id(4), guid(place_guid, "Bldg")),
        format!("{}=IFCBUILDINGSTOREY('{}',$,'Level {place}',$,$,$,$,$,.ELEMENT.,0.);", id(5), guid(place_guid, "Stor")),
        format!("{}=IFCRELAGGREGATES('{}',$,$,$,{},({}));", id(6), guid(tag, "Rela"), id(0), id(3)),
        format!("{}=IFCRELAGGREGATES('{}',$,$,$,{},({}));", id(7), guid(tag, "Relb"), id(3), id(4)),
        format!("{}=IFCRELAGGREGATES('{}',$,$,$,{},({}));", id(8), guid(tag, "Relc"), id(4), id(5)),
        format!("{}=IFCWALL('{}',$,'Wall {tag}',$,$,$,$,$,$);", id(9), guid(tag, "Wall")),
        format!("{}=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,({}),{});", id(10), guid(tag, "Reld"), id(9), id(5)),
    ]
    .join("\n")
}

fn file(projects: &[String]) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        projects.join("\n")
    )
}

fn refs(text: &str) -> Vec<u32> {
    let digits = |t: &str| t.chars().take_while(char::is_ascii_digit).collect::<String>().parse().ok();
    text.split('#').skip(1).filter_map(digits).collect()
}

/// The length unit record of the project that holds the element called `name`.
fn unit_of(step: &str, name: &str) -> String {
    let line_of = |id: u32| step.lines().find(|l| l.starts_with(&format!("#{id}="))).expect("a written record");
    let wall = step.lines().find(|l| l.contains(&format!("'{name}'"))).expect("the wall is written");
    let mut at = refs(wall)[0];
    let mut held = step.lines().filter(|l| l.contains("IFCRELCONTAINEDINSPATIALSTRUCTURE(")).map(refs);
    at = held.find(|r| r[1..r.len() - 1].contains(&at)).map(|r| r[r.len() - 1]).expect("a storey");
    while !line_of(at).contains("IFCPROJECT(") {
        let mut joins = step.lines().filter(|l| l.contains("IFCRELAGGREGATES(")).map(refs);
        at = joins.find(|r| r[2..].contains(&at)).map(|r| r[1]).expect("a parent");
    }
    let units = *refs(line_of(at)).last().unwrap();
    line_of(refs(line_of(units))[1]).to_string()
}

/// The later file's containers are named `place` and identified by `place_guid`.
fn assert_stays_in_metres(place: &str, place_guid: &str) {
    for (first, second) in [("$", ".MILLI."), (".MILLI.", "$")] {
        let earlier = file(&[project(1, "A", first, "one", "A"), project(101, "B", second, "two", "B")]);
        let later = file(&[project(1, "C", first, place, place_guid)]);
        let (step, stats) = export_merged_with_stats(&[earlier.as_bytes(), later.as_bytes()], &MergedOptions::default());
        let case = format!("first project {first}, later file named {place}/{place_guid}, {:?}", stats.warnings);
        let unit = |prefix: &str| format!("IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.)");
        assert!(unit_of(&step, "Wall B").contains(&unit(second)), "{case}: {}", unit_of(&step, "Wall B"));
        assert!(unit_of(&step, "Wall C").contains(&unit(first)), "{case}: {}", unit_of(&step, "Wall C"));
        let guids: Vec<&str> = step.lines().filter(|l| l.contains("STOREY(")).map(|l| l.split('\'').nth(1).unwrap()).collect();
        assert!(guids.iter().enumerate().all(|(i, guid)| !guids[..i].contains(guid)), "{case}: {guids:?}");
    }
}

#[test]
fn the_control_joins_the_project_in_its_own_units() {
    assert_stays_in_metres("one", "C");
}

#[test]
fn matching_names_do_not_join_a_project_in_other_units() {
    assert_stays_in_metres("two", "C");
}

#[test]
fn matching_global_ids_do_not_join_a_project_in_other_units() {
    assert_stays_in_metres("two", "B");
}
