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

/// A project with a site and two walls on it, its records from `at` on.
/// `map`: how it states a map conversion.
fn project(at: u32, name: &str, unit: &str, map: &str) -> String {
    let id = |n: u32| format!("#{}", at + n);
    let guid = |n: u32| format!("'{:0>22}'", at + n);
    let mut lines = vec![format!("{}=IFCPROJECT({},$,'{name}',$,$,$,$,({}),{});", id(1), guid(1), id(10), if unit == "none" { "$".into() } else { id(2) })];
    if unit != "none" {
        let (prefix, si) = (if unit == "mm" { ".MILLI." } else { "$" }, if unit == "unreadable" { ".CUBIT." } else { ".METRE." });
        lines.push(format!("{}=IFCUNITASSIGNMENT(({}));\n{}=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},{si});", id(2), id(3), id(3)));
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
    let text = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        projects.join("\n")
    );
    let log = MutationLog::from_json(&format!("{{\"mutations\":[{mutations}]}}")).expect("edits");
    let (_, stats) = export_step_with_log(text.as_bytes(), &StepOptions::default(), &log).expect("export");
    stats.warnings.into_iter().filter(|w| w.starts_with("IfcProject ")).collect()
}

fn remove(ids: &[u32]) -> String {
    ids.iter().map(|id| format!("{{\"type\":\"DELETE_ENTITY\",\"entityId\":{id}}}")).collect::<Vec<_>>().join(",")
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
    let line = |project: &str| format!("IfcProject {project} was deleted, but its contents stay in the file and are now read in the length unit of another project. One of the two units cannot be read, so sizes may be wrong (elements affected: 3).");
    let file = [project(0, "A", "m", ""), project(100, "B", "unreadable", "")];
    assert_eq!(save(&file, &remove(&[101])), [line("#101 \"B\"")]);
    assert_eq!(save(&file, &remove(&[1])), [line("#1 \"A\"")]);
}

#[test]
fn elements_given_to_another_project_are_followed_and_each_deleted_project_is_named_16082() {
    let three = [project(0, "A", "m", ""), project(100, "B", "mm", ""), project(200, "C", "m", "")];
    let moved = format!("{},{{\"type\":\"UPDATE_POSITIONAL_ATTRIBUTE\",\"entityId\":141,\"attributeName\":\"@4\",\"newValue\":\"#1\"}}", remove(&[101]));
    assert_eq!(save(&three, &moved), [elements("#101 \"B\"", "mm", "m", "1000", 3)]);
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
