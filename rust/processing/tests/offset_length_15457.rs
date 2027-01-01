// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15457. Compare actual geometry with the yard definition, independently
//! of the parser's verdict on the same inputs.

use ifc_lite_core::{try_extract_length_unit_scale, EntityDecoder};
use ifc_lite_processing::process_geometry;
use ifc_lite_processing::stream_meta::{resolve_stream_meta, MetaMode};
use std::collections::BTreeMap;

#[derive(serde::Deserialize)]
struct Cases {
    cube: Vec<String>,
    yards: BTreeMap<String, String>,
    refused: BTreeMap<String, String>,
}

fn cases() -> Cases {
    serde_json::from_str(include_str!(
        "../../core/tests/fixtures/offset_length_15457.json"
    ))
    .unwrap()
}

#[test]
fn yard_cube_measures_09144_metres_on_all_axes() {
    let cases = cases();
    assert!(!cases.yards.is_empty());
    for (name, unit) in cases.yards {
        let step = cases.cube.join("\n").replace("{unit}", &unit);
        let result = process_geometry(&step);
        assert_eq!(result.metadata.length_unit_refused, None, "{name}");
        assert_cube_edges(&result.meshes, 0.9144, &name);
        let mut decoder = EntityDecoder::new(&step);
        assert_eq!(
            try_extract_length_unit_scale(&mut decoder, 1),
            None,
            "{name}"
        );
        let meta = resolve_stream_meta(
            MetaMode::SmallFileSingle,
            step.as_bytes(),
            Some(1),
            None,
            &mut decoder,
        );
        assert_eq!(meta.length_unit_refused, None, "{name}");
        assert!((meta.length_unit_scale - 0.9144).abs() < 1e-12, "{name}");
    }
}

#[test]
fn unknown_length_stops_the_cube_and_reports_the_refusal() {
    let cases = cases();
    assert!(!cases.refused.is_empty());
    for (name, unit) in cases.refused {
        let step = cases.cube.join("\n").replace("{unit}", &unit);
        let result = process_geometry(&step);
        assert!(result.meshes.is_empty(), "{name}: invented geometry");
        assert_eq!(result.stats.refused_input_elements, 1, "{name}");
        assert_eq!(result.metadata.length_unit_scale, None, "{name}");
        assert!(result.metadata.length_unit_refused.is_some(), "{name}");
        let mut decoder = EntityDecoder::new(&step);
        assert_eq!(
            try_extract_length_unit_scale(&mut decoder, 1),
            None,
            "{name}"
        );
        let meta = resolve_stream_meta(
            MetaMode::SmallFileSingle,
            step.as_bytes(),
            Some(1),
            None,
            &mut decoder,
        );
        assert_eq!(
            meta.length_unit_refused, result.metadata.length_unit_refused,
            "{name}"
        );
    }
}

// #14634: keep the #15457 cube, but make its project the second in file order.
// Only the containment and aggregation records connect the cube to that project.
fn second_project_cube(cases: &Cases, first_prefix: &str, unit: &str) -> String {
    let projects = format!(
        "#1=IFCPROJECT('0000000000000000000101',$,'First',$,$,$,$,(#20),#3);
#3=IFCUNITASSIGNMENT((#4));
#4=IFCSIUNIT(*,.LENGTHUNIT.,{first_prefix},.METRE.);
#106=IFCPROJECT("
    );
    let mut step = cases
        .cube
        .join("\n")
        .replace("#1=IFCPROJECT(", &projects)
        .replace("{unit}", unit);
    let end = step.rfind("ENDSEC;").unwrap();
    step.insert_str(
        end,
        "#107=IFCBUILDINGSTOREY('0000000000000000000107',$,'Storey',$,$,#31,$,$,.ELEMENT.,0.);
#109=IFCRELAGGREGATES('0000000000000000000109',$,$,$,#106,(#107));
#117=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000117',$,$,$,(#50),#107);
",
    );
    step
}

fn assert_cube_edges(meshes: &[ifc_lite_processing::MeshData], metres: f32, name: &str) {
    assert_eq!(meshes.len(), 1, "{name}");
    let mesh = &meshes[0];
    assert_eq!(mesh.express_id, 50);
    assert!(!mesh.indices.is_empty());
    for axis in 0..3 {
        let values = mesh.positions.iter().skip(axis).step_by(3).copied();
        let span =
            values.clone().fold(f32::NEG_INFINITY, f32::max) - values.fold(f32::INFINITY, f32::min);
        assert!((span - metres).abs() < 1e-6, "{name} axis {axis}: {span}");
    }
}

#[test]
fn later_project_draws_zero_offset_yard_without_a_display_symbol() {
    let cases = cases();
    let step = second_project_cube(&cases, "$", &cases.yards["zero offset YARD"]);
    let mut decoder = EntityDecoder::new(&step);
    let units = ifc_lite_core::ProjectUnits::resolve(&mut decoder, 106);
    assert!(units.unit_for_measure("IfcLengthMeasure").is_none());
    let result = process_geometry(&step);
    assert_eq!(result.stats.refused_input_elements, 0);
    assert_cube_edges(&result.meshes, 0.9144, "zero offset YARD");
}

#[test]
fn later_project_refuses_invalid_offset_and_unreadable_length_chain() {
    let cases = cases();
    let chains: serde_json::Value = serde_json::from_str(include_str!(
        "../../core/tests/fixtures/length_chain_15458.json"
    ))
    .unwrap();
    for unit in [
        "IFCCONVERSIONBASEDUNIT(#11,.LENGTHUNIT.,'CUSTOM',$)",
        cases.refused["nonzero offset before name lookup"].as_str(),
        chains["refused"]["unit that is not in the file"]
            .as_str()
            .unwrap(),
    ] {
        let step = second_project_cube(&cases, "$", unit);
        let result = process_geometry(&step);
        assert!(result.meshes.is_empty(), "invented geometry for {unit}");
        assert_eq!(result.stats.refused_input_elements, 1, "{unit}");
    }
}

#[test]
fn later_project_omitting_length_inherits_millimetres() {
    let step = second_project_cube(
        &cases(),
        ".MILLI.",
        "IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)",
    );
    let result = process_geometry(&step);
    assert_eq!(result.stats.refused_input_elements, 0);
    assert_cube_edges(&result.meshes, 0.001, "inherited millimetres");
}
