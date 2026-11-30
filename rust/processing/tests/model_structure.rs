// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `Features::model_structure`: one pass reports the building storeys and
//! the material associations, the material rows are the data model's, and
//! turning it on changes nothing else about the pass.

mod common;

use common::entry_trace::result_digest;
use ifc_lite_processing::data_model::extract_data_model;
use ifc_lite_processing::{
    process, BuildingStorey, Features, FrameEvent, MeshData, ModelStructure, ProcessingRequest,
    ProcessingSink,
};

/// Millimetre units; site at +1000, building +500 on it, storeys on the
/// building at +0 and +3000; a third storey with nothing authored. One wall
/// carries a two-layer set through a usage. Also the input of the crate-level
/// worked example (`src/worked_example.md`).
const MM_MODEL: &str = include_str!("fixtures/model_structure_mm.ifc");

/// Committed fixtures with storeys and material layer sets.
const FIXTURES: &[&str] = &[
    "../export/tests/fixtures/c6_data_model_synthetic.ifc",
    "../geometry/tests/fixtures/issue_4560_wall_roof_polygonal_cutters.ifc",
];

#[derive(Debug, PartialEq)]
enum Seen {
    Frame,
    Structure,
    Batch,
}

#[derive(Default)]
struct Collect {
    seen: Vec<Seen>,
    structure: Option<ModelStructure>,
}

impl ProcessingSink for Collect {
    fn on_frame(&mut self, _frame: &FrameEvent) {
        self.seen.push(Seen::Frame);
    }
    fn on_model_structure(&mut self, structure: ModelStructure) {
        self.seen.push(Seen::Structure);
        self.structure = Some(structure);
    }
    fn on_batch(&mut self, _meshes: &[MeshData], _processed: usize, _total: usize) {
        self.seen.push(Seen::Batch);
    }
}

fn request(on: bool) -> ProcessingRequest {
    ProcessingRequest::full_pass().features(Features::default().model_structure(on))
}

fn structure_of(content: &[u8]) -> ModelStructure {
    let mut sink = Collect::default();
    process(content, &request(true), &mut sink);
    sink.structure.expect("on_model_structure fired")
}

fn load(rel: &str) -> Vec<u8> {
    let path = format!("{}/{rel}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read(&path).unwrap_or_else(|e| panic!("read {path}: {e}"))
}

fn approx(actual: Option<f64>, expected: f64) -> bool {
    actual.is_some_and(|v| (v - expected).abs() < 1e-9)
}

#[test]
fn storeys_carry_name_elevation_and_placement_in_metres() {
    let storeys = structure_of(MM_MODEL.as_bytes()).storeys;
    let ids: Vec<u32> = storeys.iter().map(|s| s.express_id).collect();
    assert_eq!(ids, [50, 60, 70], "every storey, in file order");

    let ground = &storeys[0];
    assert_eq!(ground.global_id.as_deref(), Some("0StOrEy00000000000050"));
    assert_eq!(ground.name.as_deref(), Some("Ground"));
    assert!(approx(ground.elevation, 0.0), "{ground:?}");
    assert!(approx(ground.placement_z, 1.5), "site 1000 + building 500 mm: {ground:?}");

    let first = &storeys[1];
    assert_eq!(first.name.as_deref(), Some("First"), "name is trimmed");
    assert!(approx(first.elevation, 3.0), "{first:?}");
    assert!(approx(first.placement_z, 4.5), "{first:?}");

    let bare = &storeys[2];
    assert_eq!(
        (bare.name.as_deref(), bare.elevation, bare.placement_z),
        (None, None, None),
        "nothing authored is nothing reported, not a storey at Z = 0"
    );
}

#[test]
fn material_layers_come_out_in_metres() {
    let structure = structure_of(MM_MODEL.as_bytes());
    assert_eq!(structure.materials_refused, None);
    let layers: Vec<_> = structure
        .materials
        .iter()
        .map(|row| {
            (row.element_id, row.kind.as_str(), row.set_name.as_deref(), row.material_name.as_str(), row.thickness)
        })
        .collect();
    assert_eq!(
        layers,
        [
            (80, "IfcMaterialLayerSet", Some("Wall 340"), "Brick", Some(0.24)),
            (80, "IfcMaterialLayerSet", Some("Wall 340"), "Insulation", Some(0.1)),
        ]
    );
    assert_eq!(structure.materials[1].is_ventilated, Some(true));
}

/// The pass reads the material rows off its own scan; the data model reads
/// them off its own. On every committed fixture the two must agree, and the
/// storeys must be the data model's storeys with the authored elevation.
#[test]
fn rows_match_the_data_model() {
    let mut inputs: Vec<(String, Vec<u8>)> = FIXTURES.iter().map(|f| (f.to_string(), load(f))).collect();
    inputs.push(("mm model".into(), MM_MODEL.as_bytes().to_vec()));
    for (name, content) in inputs {
        let structure = structure_of(&content);
        let model = extract_data_model(&content);
        let json = |rows: &[ifc_lite_processing::data_model::MaterialAssociation]| {
            let mut rows: Vec<String> = rows.iter().map(|r| serde_json::to_string(r).unwrap()).collect();
            rows.sort();
            rows
        };
        assert!(!structure.materials.is_empty(), "{name}: the fixture has material associations");
        assert_eq!(json(&structure.materials), json(&model.materials), "{name}: material rows");

        let mut storeys: Vec<u32> = model
            .spatial_hierarchy
            .nodes
            .iter()
            .filter(|n| n.type_name.eq_ignore_ascii_case("IFCBUILDINGSTOREY"))
            .map(|n| n.entity_id)
            .collect();
        storeys.sort_unstable();
        let mut ours: Vec<u32> = structure.storeys.iter().map(|s| s.express_id).collect();
        ours.sort_unstable();
        assert_eq!(ours, storeys, "{name}: storeys");
        for storey in &structure.storeys {
            let node = model.spatial_hierarchy.nodes.iter().find(|n| n.entity_id == storey.express_id).unwrap();
            // `optional_text` is the house "no value" rule; the data model keeps names raw.
            let raw = ifc_lite_core::optional_text(node.name.as_deref()).map(str::to_owned);
            assert_eq!(storey.name, raw, "{name}: storey #{} name", storey.express_id);
            if storey.elevation.is_some() {
                assert_eq!(storey.elevation, node.elevation, "{name}: storey #{} elevation", storey.express_id);
            }
        }
    }
}

#[test]
fn fires_once_between_the_frame_and_the_first_batch_and_only_when_asked() {
    let content = load(FIXTURES[1]);
    let mut on = Collect::default();
    let with = process(&content, &request(true), &mut on);
    assert_eq!(on.seen.iter().filter(|s| **s == Seen::Structure).count(), 1);
    let at = |what: Seen| on.seen.iter().position(|s| *s == what).unwrap();
    assert!(at(Seen::Frame) < at(Seen::Structure), "{:?}", on.seen);
    assert!(at(Seen::Structure) < at(Seen::Batch), "{:?}", on.seen);

    let mut off = Collect::default();
    let without = process(&content, &request(false), &mut off);
    assert!(!off.seen.contains(&Seen::Structure), "off by default");
    assert_eq!(result_digest(&with), result_digest(&without), "the result does not depend on the flag");
}

#[test]
fn a_model_without_storeys_or_materials_reports_empty_tables() {
    let content = "ISO-10303-21;\nHEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');\
FILE_SCHEMA(('IFC4'));ENDSEC;\nDATA;\n#1=IFCPROJECT('0PrOjEcTpRoJeCtPrOjEc',$,'P',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n";
    let structure = structure_of(content.as_bytes());
    assert_eq!(structure.storeys, Vec::<BuildingStorey>::new());
    assert!(structure.materials.is_empty() && structure.materials_refused.is_none());
}

/// STEP keywords are case-insensitive: a storey spelled in mixed case is
/// still a storey.
#[test]
fn a_storey_keyword_in_any_case_is_found() {
    let mixed = MM_MODEL.replacen("IFCBUILDINGSTOREY(", "IfcBuildingStorey(", 1).replacen("IFCBUILDINGSTOREY(", "ifcbuildingstorey(", 1);
    assert!(
        mixed.contains("IfcBuildingStorey(") && mixed.contains("ifcbuildingstorey("),
        "two of the fixture's uppercase storeys were respelled"
    );
    let ids: Vec<u32> = structure_of(mixed.as_bytes()).storeys.iter().map(|s| s.express_id).collect();
    assert_eq!(ids, [50, 60, 70]);
}

/// A file that declares an id twice (#7682): the index keeps the last record,
/// so `#300` names the `IfcMaterial`, and the earlier relationship spelled
/// `#300` is still a relationship read at its own bytes. Reading the first
/// span through the id cache used to file the relationship under `#300`, and
/// the second association then found a relationship where its material was.
#[test]
fn a_duplicated_id_resolves_as_the_data_model_resolves_it() {
    let duplicated = MM_MODEL.replacen(
        "ENDSEC;\nEND-ISO-10303-21;",
        "#81=IFCWALL('0WaLl000000000000000081',$,'W2',$,$,$,$,$,$);\n\
#300=IFCRELASSOCIATESMATERIAL('0ReLaSsOcIaTeS000000300',$,$,$,(#80),#301);\n\
#301=IFCMATERIAL('Concrete',$,$);\n\
#300=IFCMATERIAL('Steel',$,$);\n\
#302=IFCRELASSOCIATESMATERIAL('0ReLaSsOcIaTeS000000302',$,$,$,(#81),#300);\n\
ENDSEC;\nEND-ISO-10303-21;",
        1,
    );
    assert_ne!(duplicated, MM_MODEL, "the fixture ends its DATA section as expected");
    let structure = structure_of(duplicated.as_bytes());
    let steel: Vec<u32> =
        structure.materials.iter().filter(|row| row.material_name == "Steel").map(|row| row.element_id).collect();
    assert_eq!(steel, [81], "#302 names #300, which the index resolves to the IfcMaterial");
    let json = |rows: &[ifc_lite_processing::data_model::MaterialAssociation]| {
        let mut rows: Vec<String> = rows.iter().map(|r| serde_json::to_string(r).unwrap()).collect();
        rows.sort();
        rows
    };
    assert_eq!(json(&structure.materials), json(&extract_data_model(duplicated.as_bytes()).materials));
}

/// The same rule for a storey: storey `#70` read through the id cache would
/// hide the `IfcMaterial` a later `#70` declares, which the index resolves
/// `#70` to and which `#303` associates.
#[test]
fn a_duplicated_storey_id_does_not_hide_the_record_the_index_names() {
    let duplicated = MM_MODEL.replacen(
        "ENDSEC;\nEND-ISO-10303-21;",
        "#81=IFCWALL('0WaLl000000000000000081',$,'W2',$,$,$,$,$,$);\n\
#70=IFCMATERIAL('Glass',$,$);\n\
#303=IFCRELASSOCIATESMATERIAL('0ReLaSsOcIaTeS000000303',$,$,$,(#81),#70);\n\
ENDSEC;\nEND-ISO-10303-21;",
        1,
    );
    assert_ne!(duplicated, MM_MODEL, "the fixture ends its DATA section as expected");
    let structure = structure_of(duplicated.as_bytes());
    let glass: Vec<u32> =
        structure.materials.iter().filter(|row| row.material_name == "Glass").map(|row| row.element_id).collect();
    assert_eq!(glass, [81]);
}
