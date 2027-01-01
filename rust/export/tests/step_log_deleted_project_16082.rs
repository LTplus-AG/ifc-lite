// SPDX-License-Identifier: MPL-2.0
//! #16082: a save says so when elements or a map conversion of a deleted
//! IfcProject are then read in another length unit. The twin of
//! `deleted-project-units-16082.test.ts`, with the same file and lines.

#[path = "../../processing/tests/support/mixed_unit_projects.rs"]
mod mixed;

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};
use ifc_lite_processing::process_geometry;

/// The units, then the factor for the elements of the second project, and of the first.
const ORDERS: [(&str, &str, &str, &str); 2] = [("m", "mm", "1000", "0.001"), ("mm", "m", "0.001", "1000")];

/// 'nested m': a metre by way of two conversion based units, which this export
/// cannot rewrite but readers follow; with a degree and a franc.
fn nested(at: u32) -> String {
    let [list, outer, by, inner, of, metre, angle, franc, size] = [2, 3, 4, 5, 6, 7, 8, 9, 20].map(|n| format!("#{}", at + n));
    format!(
        "{list}=IFCUNITASSIGNMENT(({angle},{franc},{outer}));\n\
         {outer}=IFCCONVERSIONBASEDUNIT({size},.LENGTHUNIT.,'outer',{by});\n{by}=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.),{inner});\n\
         {inner}=IFCCONVERSIONBASEDUNIT({size},.LENGTHUNIT.,'inner',{of});\n{of}=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.),{metre});\n\
         {metre}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n{angle}=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n{franc}=IFCMONETARYUNIT('CHF');\n{size}=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);"
    )
}

/// A project with a site and two walls on it, its records from `at` on.
/// `map`: how it states a map conversion.
fn project(at: u32, name: &str, unit: &str, map: &str) -> String {
    let id = |n: u32| format!("#{}", at + n);
    let guid = |n: u32| format!("'{:0>22}'", at + n);
    let mut lines = vec![format!("{}=IFCPROJECT({},$,'{name}',$,$,$,$,({}),{});", id(1), guid(1), id(10), if unit == "none" { "$".into() } else { id(2) })];
    if unit == "nested m" {
        lines.push(nested(at));
    } else if unit != "none" {
        lines.push(format!("{}=IFCUNITASSIGNMENT(({}));", id(2), id(3)));
        let prefix = match unit { "mm" => ".MILLI.", "nm" => ".NANO.", _ => "$" };
        let si = if unit == "unreadable" { ".CUBIT." } else { ".METRE." };
        lines.push(match unit {
            "ft" | "survey ft" => format!(
                "{}=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'{unit}',{});\n{}=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE({}),{});\n{}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
                id(3), id(4), id(4), if unit == "ft" { "0.3048" } else { "0.3048006096" }, id(5), id(5)
            ),
            _ => format!("{}=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},{si});", id(3)),
        });
    }
    lines.extend([
        format!("{}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,{},$);", id(10), id(11)),
        format!("{}=IFCAXIS2PLACEMENT3D({},$,$);\n{}=IFCCARTESIANPOINT((0.,0.,0.));", id(11), id(12), id(12)),
        format!("{}=IFCSITE({},$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", id(40), guid(40)),
        format!("{}=IFCRELAGGREGATES({},$,$,$,{},({}));", id(41), guid(41), id(1), id(40)),
        format!("{}=IFCWALL({},$,'W1',$,$,$,$,$,$);\n{}=IFCWALL({},$,'W2',$,$,$,$,$,$);", id(42), guid(42), id(43), guid(43)),
        format!("{}=IFCRELCONTAINEDINSPATIALSTRUCTURE({},$,$,$,({},{}),{});", id(44), guid(44), id(42), id(43), id(40)),
    ]);
    match map {
        "record" => lines.push(format!("{}=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n{}=IFCMAPCONVERSION({},{},2600000.,1200000.,400.,$,$,1.);", id(30), id(32), id(10), id(30))),
        "set" => lines.push(format!("{}=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);\n{}=IFCPROPERTYSET({},$,'ePSet_MapConversion',$,({}));\n{}=IFCRELDEFINESBYPROPERTIES({},$,$,$,({}),{});", id(50), id(54), guid(54), id(50), id(55), guid(55), id(40), id(54))),
        _ => {}
    }
    lines.join("\n")
}

/// The lines about deleted projects, of a save after the edits `mutations`.
fn save(projects: &[String], mutations: &str) -> Vec<String> {
    save_with(projects, mutations, "")
}

/// [`save`], with the records the session created.
fn save_with(projects: &[String], mutations: &str, created: &str) -> Vec<String> {
    let text = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        projects.join("\n")
    );
    let log = MutationLog::from_json(&format!("{{\"mutations\":[{mutations}],\"newEntities\":[{created}]}}")).expect("edits");
    let (_, stats) = export_step_with_log(text.as_bytes(), &StepOptions::default(), &log).expect("export");
    stats.warnings.into_iter().filter(|w| w.starts_with("IfcProject ")).collect()
}

fn remove(ids: &[u32]) -> String {
    ids.iter().map(|id| format!("{{\"type\":\"DELETE_ENTITY\",\"entityId\":{id}}}")).collect::<Vec<_>>().join(",")
}

/// Project `id` deleted, and slot `index` of record `at` set to `value`.
fn remove_and_set(id: u32, at: u32, index: usize, value: &str) -> String {
    format!("{},{}", remove(&[id]), set(at, index, value))
}

fn set(at: u32, index: usize, value: &str) -> String {
    format!("{{\"type\":\"UPDATE_POSITIONAL_ATTRIBUTE\",\"entityId\":{at},\"attributeName\":\"@{index}\",\"newValue\":{value}}}")
}

/// The Eastings of map conversion set `name` of object `id` written.
fn eastings(id: u32, name: &str) -> String {
    format!("{{\"type\":\"UPDATE_PROPERTY\",\"entityId\":{id},\"psetName\":\"{name}\",\"propName\":\"Eastings\",\"newValue\":2600001}}")
}

fn unknown(project: &str) -> String {
    format!("IfcProject {project} was deleted, but its elements stay in the file. The length unit of their numbers or the one they are now read in cannot be read, so sizes may be wrong (elements affected: 3).")
}

fn unknown_conversion(project: &str) -> String {
    format!("IfcProject {project} was deleted, but its map conversion stays in the file. The length unit it is meant for or the one it is now used for cannot be read, so place and size on the map may be wrong.")
}

fn elements(project: &str, unit: &str, read_in: &str, factor: &str, total: u32) -> String {
    format!("IfcProject {project} was deleted, but its elements stay in the file. Their numbers are in {unit} and are now read in {read_in}, so they have {factor} times their real size (elements affected: {total}).")
}

fn conversion(project: &str, unit: &str, read_in: &str, factor: &str) -> String {
    format!("IfcProject {project} was deleted, but its map conversion stays in the file. It is meant for lengths in {unit} and is now used for lengths in {read_in}, so place and size on the map are wrong (factor {factor}).")
}

#[test]
fn a_save_names_the_project_both_units_the_factor_and_how_many_elements_16082() {
    for (a, b, second, first) in ORDERS {
        let file = [project(0, "A", a, ""), project(100, "B", b, "")];
        assert_eq!(save(&file, &remove(&[1])), [elements("#1 \"A\"", a, b, first, 3)]);
        assert_eq!(save(&file, &remove(&[101])), [elements("#101 \"B\"", b, a, second, 3)]);
        // Only what stays counts, and nothing is said once nothing does.
        assert_eq!(save(&file, &remove(&[101, 142])), [elements("#101 \"B\"", b, a, second, 2)]);
        assert!(save(&file, &remove(&[101, 140, 142, 143])).is_empty());
    }
}

#[test]
fn a_map_conversion_left_behind_is_named_as_a_record_or_a_property_set_16082() {
    for (a, b, second, first) in ORDERS {
        for map in ["record", "set"] {
            let file = [project(0, "A", a, ""), project(100, "B", b, map)];
            assert_eq!(save(&file, &remove(&[101])), [elements("#101 \"B\"", b, a, second, 3), conversion("#101 \"B\"", b, a, second)], "{map}");
            // The one of the project that stays is right.
            assert_eq!(save(&file, &remove(&[1])), [elements("#1 \"A\"", a, b, first, 3)], "{map}");
        }
    }
}

#[test]
fn a_save_is_silent_where_no_unit_changes_16082() {
    for unit in ["m", "mm"] {
        for other in [unit, "none"] {
            assert!(save(&[project(0, "A", unit, "record"), project(100, "B", other, "")], &remove(&[101])).is_empty());
        }
    }
    let mixed = [project(0, "A", "m", ""), project(100, "B", "mm", "record")];
    assert!(save(&mixed, &remove(&[142])).is_empty());
    assert!(save(&mixed, "").is_empty());
}

#[test]
fn a_deleted_first_or_only_project_takes_its_unit_along_16082() {
    // B declares no unit, so it was in millimetres through A and is now read in metres.
    assert_eq!(save(&[project(0, "A", "mm", ""), project(100, "B", "none", "")], &remove(&[1])), [elements("#1 \"A\"", "mm", "m", "1000", 6)]);
    assert_eq!(save(&[project(0, "A", "mm", "")], &remove(&[1])), [elements("#1 \"A\"", "mm", "m", "1000", 3)]);
    assert!(save(&[project(0, "A", "m", "")], &remove(&[1])).is_empty());
}

#[test]
fn a_unit_that_cannot_be_read_gives_no_factor_16082() {
    let file = [project(0, "A", "m", ""), project(100, "B", "unreadable", "record")];
    assert_eq!(save(&file, &remove(&[101])), [unknown("#101 \"B\""), unknown_conversion("#101 \"B\"")]);
    assert_eq!(save(&file, &remove(&[101, 140, 142, 143])), [unknown_conversion("#101 \"B\"")]);
    assert_eq!(save(&file, &remove(&[1])), [unknown("#1 \"A\"")]);
}

#[test]
fn a_unit_the_session_gave_to_the_project_that_is_left_counts_16082() {
    let three = [project(0, "A", "m", ""), project(100, "B", "m", ""), project(200, "C", "unreadable", "")];
    assert_eq!(save(&three, &remove_and_set(1, 101, 8, "\"#202\"")), [unknown("#1 \"A\"")]);
    // A list without a unit no longer says what the source list said.
    assert_eq!(save(&[project(0, "A", "m", ""), project(100, "B", "mm", "")], &remove_and_set(1, 102, 0, "[]")), [unknown("#1 \"A\"")]);
    let metres = [project(0, "A", "m", ""), project(100, "B", "m", "")];
    assert_eq!(save(&metres, &remove_and_set(1, 103, 2, "\".MILLI.\"")), [elements("#1 \"A\"", "m", "mm", "0.001", 3)]);
}

#[test]
fn very_small_and_very_close_factors_are_written_in_full_16082() {
    let nano = [project(0, "A", "m", ""), project(100, "B", "nm", "")];
    assert_eq!(save(&nano, &remove(&[101])), [elements("#101 \"B\"", "0.000000001 m", "m", "1000000000", 3)]);
    assert_eq!(save(&nano, &remove(&[1])), [elements("#1 \"A\"", "m", "0.000000001 m", "0.000000001", 3)]);
    let feet = [project(0, "A", "ft", ""), project(100, "B", "survey ft", "")];
    assert_eq!(save(&feet, &remove(&[1])), [elements("#1 \"A\"", "ft", "0.304801 m", "1.000002", 3)]);
}

#[test]
fn a_map_conversion_is_read_in_the_project_whose_context_it_names_when_saved_16082() {
    let own = [project(0, "A", "m", ""), project(100, "B", "mm", "record"), project(200, "C", "mm", "")];
    assert_eq!(save(&own, &remove_and_set(101, 132, 0, "\"#210\"")), [elements("#101 \"B\"", "mm", "m", "1000", 3)]);
    let first = [project(0, "A", "m", "record"), project(100, "C", "m", ""), project(200, "B", "mm", "")];
    assert_eq!(save(&first, &remove_and_set(1, 32, 0, "\"#210\"")), [conversion("#1 \"A\"", "m", "mm", "0.001")]);
}

#[test]
fn a_map_conversion_in_a_property_set_the_session_edited_is_named_16082() {
    for (a, b, second, _) in ORDERS {
        let edits = format!("{},{{\"type\":\"UPDATE_PROPERTY\",\"entityId\":140,\"psetName\":\"ePSet_MapConversion\",\"propName\":\"Eastings\",\"newValue\":2600001}}", remove(&[101]));
        assert_eq!(save(&[project(0, "A", a, ""), project(100, "B", b, "set")], &edits), [elements("#101 \"B\"", b, a, second, 3), conversion("#101 \"B\"", b, a, second)]);
    }
}

#[test]
fn only_the_length_unit_of_the_project_that_is_left_counts_as_changed_16082() {
    let file = [project(0, "A", "m", ""), project(100, "B", "nested m", "")];
    let after = |edits: &[String]| save(&file, &[&[remove(&[1])], edits].concat().join(","));
    assert_eq!(after(&[]), [""; 0]);
    assert!(after(&[set(108, 2, "\".MILLI.\""), set(109, 0, "\"EUR\"")]).is_empty());
    // Another list with the same length unit, and the value a record already has.
    assert!(after(&[set(102, 0, "[\"#103\"]"), set(107, 3, "\".METRE.\"")]).is_empty());
    // Now in millimetres by a way this export cannot follow, and a unit that became a length unit it cannot read.
    assert_eq!(after(&[set(107, 2, "\".MILLI.\"")]), [unknown("#1 \"A\"")]);
    assert_eq!(after(&[set(108, 1, "\".LENGTHUNIT.\"")]), [unknown("#1 \"A\"")]);
    // No longer a length unit: B states none, so it is read in metres.
    assert!(after(&[set(103, 1, "\".PLANEANGLEUNIT.\"")]).is_empty());
}

#[test]
fn a_map_conversion_the_session_itself_wrote_does_not_count_16082() {
    const PLAIN: &str = "ePSet_MapConversion";
    for (a, b, second, first) in ORDERS {
        let file = [project(0, "A", a, ""), project(100, "B", b, "set")];
        // The set of B is edited, and B stays. Neither a new wall nor a wall of A had a set of that name.
        let create = "{\"type\":\"CREATE_ENTITY\",\"entityId\":900,\"attributeName\":\"IfcWall\"}";
        let wall = "{\"expressId\":900,\"type\":\"IfcWall\",\"attributes\":[\"0000000000000000000900\",null,\"New\",null,null,null,null,null,null]}";
        let edits = [remove(&[1]), eastings(140, PLAIN), create.to_string(), eastings(900, PLAIN)].join(",");
        assert_eq!(save_with(&file, &edits, wall), [elements("#1 \"A\"", a, b, first, 3)]);
        let edits = [remove(&[1]), eastings(140, PLAIN), eastings(42, PLAIN)].join(",");
        assert_eq!(save(&file, &edits), [elements("#1 \"A\"", a, b, first, 3)]);
        // The other way round, the set of A is the edited one and the wall of deleted B got a new one.
        let other = [project(0, "A", a, "set"), project(100, "B", b, "")];
        let edits = [remove(&[101]), eastings(40, PLAIN), eastings(142, PLAIN)].join(",");
        assert_eq!(save(&other, &edits), [elements("#101 \"B\"", b, a, second, 3)]);
        // A second set of another name on the same object is new as well.
        let edits = [remove(&[101]), eastings(140, PLAIN), eastings(140, "ePSet_MapConversionScaled")].join(",");
        assert_eq!(save(&file, &edits), [elements("#101 \"B\"", b, a, second, 3), conversion("#101 \"B\"", b, a, second)]);
    }
}

#[test]
fn elements_given_to_another_project_are_followed_and_each_deleted_project_is_named_16082() {
    let three = [project(0, "A", "m", ""), project(100, "B", "mm", ""), project(200, "C", "m", "")];
    assert_eq!(save(&three, &remove_and_set(101, 141, 4, "\"#1\"")), [elements("#101 \"B\"", "mm", "m", "1000", 3)]);
    // Under C, in its own unit, nothing changes. A is the first project left, so its unit would be taken without an owner.
    let to_c = remove_and_set(101, 141, 4, "\"#201\"");
    assert!(save(&[project(0, "A", "m", ""), project(100, "B", "mm", ""), project(200, "C", "mm", "")], &to_c).is_empty());
    // B states no unit and was read in that of A, which stays.
    assert_eq!(save(&[project(0, "A", "m", ""), project(100, "B", "none", ""), project(200, "C", "mm", "")], &to_c), [elements("#101 \"B\"", "m", "mm", "0.001", 3)]);
    assert_eq!(save(&three, &remove(&[1, 201])), [elements("#1 \"A\"", "m", "mm", "0.001", 3), elements("#201 \"C\"", "m", "mm", "0.001", 3)]);
}

/// #14634: an edit saved into a file with both units changes no project's
/// size or place.
#[test]
fn an_edited_file_draws_each_project_as_before_once_saved_14634() {
    for units in mixed::ORDERS {
        let ifc = mixed::two_projects(units, |_, _, _| String::new());
        let walls = [0, 1].map(|project| mixed::project_id(project) + 100);
        let edits = walls.map(|wall| format!("{{\"type\":\"UPDATE_ATTRIBUTE\",\"entityId\":{wall},\"attributeName\":\"Name\",\"newValue\":\"Edited\"}}")).join(",");
        let log = MutationLog::from_json(&format!("{{\"mutations\":[{edits}]}}")).expect("edits");
        let (saved, _) = export_step_with_log(ifc.as_bytes(), &StepOptions::default(), &log).expect("export");
        assert_eq!(saved.matches("'Edited'").count(), 2, "{saved}");
        let boxes = |text: &str| {
            let meshes = process_geometry(text.as_bytes()).meshes;
            walls.map(|wall| {
                let mesh = meshes.iter().find(|mesh| mesh.express_id == wall).expect("a wall");
                let along = |axis: usize| mesh.positions.iter().skip(axis).step_by(3).map(move |&v| f64::from(v) + mesh.origin[axis]);
                [0, 1, 2].map(|axis| (along(axis).fold(f64::MAX, f64::min), along(axis).fold(f64::MIN, f64::max)))
            })
        };
        let (before, after) = (boxes(&ifc), boxes(&saved));
        assert_eq!(after, before, "{units:?}");
        for wall in after {
            let mut sizes = wall.map(|(low, high)| high - low);
            sizes.sort_by(f64::total_cmp);
            assert!(sizes.iter().zip([1.0, 2.0, 3.0]).all(|(size, metres)| (size - metres).abs() < 1e-3), "{units:?}: {sizes:?}");
        }
    }
}
