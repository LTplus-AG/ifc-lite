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
    ProcessingSink, QuickMetadataBootstrap,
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
    Bootstrap,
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
    fn on_bootstrap(&mut self, _bootstrap: &QuickMetadataBootstrap) {
        self.seen.push(Seen::Bootstrap);
    }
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
    inputs.push(("duplicated relationship id".into(), with_records(DUPLICATED_RELATIONSHIP_ID).into_bytes()));
    inputs.push(("duplicated storey id".into(), with_records(DUPLICATED_STOREY_ID).into_bytes()));
    for (name, content) in inputs {
        let structure = structure_of(&content);
        let model = extract_data_model(&content);
        assert!(!structure.materials.is_empty(), "{name}: the fixture has material associations");
        assert_eq!(sorted_json(&structure.materials), sorted_json(&model.materials), "{name}: material rows");

        let mut storeys: Vec<u32> = model
            .spatial_hierarchy
            .nodes
            .iter()
            .filter(|n| n.type_name.eq_ignore_ascii_case("IFCBUILDINGSTOREY"))
            .map(|n| n.entity_id)
            .collect();
        storeys.sort_unstable();
        let mut ours = storey_ids(&structure);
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
    assert_eq!(storey_ids(&structure_of(mixed.as_bytes())), [50, 60, 70]);
}

fn sorted_json(rows: &[ifc_lite_processing::data_model::MaterialAssociation]) -> Vec<String> {
    let mut rows: Vec<String> = rows.iter().map(|r| serde_json::to_string(r).unwrap()).collect();
    rows.sort();
    rows
}

/// `MM_MODEL` with a second wall, `#81`, and `records` appended to its DATA section.
fn with_records(records: &str) -> String {
    let extended = MM_MODEL.replacen(
        "ENDSEC;\nEND-ISO-10303-21;",
        &format!("#81=IFCWALL('0WaLl000000000000000081',$,'W2',$,$,$,$,$,$);\n{records}ENDSEC;\nEND-ISO-10303-21;"),
        1,
    );
    assert_ne!(extended, MM_MODEL, "the fixture ends its DATA section as expected");
    extended
}

fn storey_ids(structure: &ModelStructure) -> Vec<u32> {
    structure.storeys.iter().map(|s| s.express_id).collect()
}

/// The elements a material named `material` is associated with.
fn elements_with(structure: &ModelStructure, material: &str) -> Vec<u32> {
    structure.materials.iter().filter(|row| row.material_name == material).map(|row| row.element_id).collect()
}

/// A file that declares `#300` twice (#7682): a relationship, then an
/// `IfcMaterial`. The index keeps the last, so `#302` names the material;
/// the first `#300` is still a relationship, read at its own bytes. Reading
/// that span through the id cache filed the relationship under `#300`, and
/// `#302` then lost its rows. `rows_match_the_data_model` also runs it.
const DUPLICATED_RELATIONSHIP_ID: &str = "\
#300=IFCRELASSOCIATESMATERIAL('0ReLaSsOcIaTeS000000300',$,$,$,(#80),#301);
#301=IFCMATERIAL('Concrete',$,$);
#300=IFCMATERIAL('Steel',$,$);
#302=IFCRELASSOCIATESMATERIAL('0ReLaSsOcIaTeS000000302',$,$,$,(#81),#300);
";

#[test]
fn a_duplicated_relationship_id_resolves_as_the_index_does() {
    let structure = structure_of(with_records(DUPLICATED_RELATIONSHIP_ID).as_bytes());
    assert_eq!(elements_with(&structure, "Steel"), [81], "#302 names #300, the IfcMaterial");
    assert_eq!(elements_with(&structure, "Concrete"), [80], "the shadowed #300 relationship still counts");
}

/// The same rule for a storey (#7682): a later `#70` (an `IfcMaterial`, which `#303`
/// associates) is the record the id names. The shadowed storey neither hides
/// it through the id cache nor is reported, as the data model does not report
/// it. `rows_match_the_data_model` also runs it.
const DUPLICATED_STOREY_ID: &str = "\
#70=IFCMATERIAL('Glass',$,$);
#303=IFCRELASSOCIATESMATERIAL('0ReLaSsOcIaTeS000000303',$,$,$,(#81),#70);
";

#[test]
fn a_duplicated_storey_id_does_not_hide_the_record_the_index_names() {
    let structure = structure_of(with_records(DUPLICATED_STOREY_ID).as_bytes());
    assert_eq!(elements_with(&structure, "Glass"), [81]);
    assert_eq!(storey_ids(&structure), [50, 60], "the shadowed #70 is not a storey");
}

/// The model structure and the quick bootstrap are independent outputs
/// (#12097): each event fires only when its own flag asks for it.
#[test]
fn the_structure_and_the_bootstrap_each_fire_only_when_asked() {
    for (bootstrap, structure) in [(false, true), (true, false), (true, true)] {
        let mut sink = Collect::default();
        let features = Features::default().quick_metadata_bootstrap(bootstrap).model_structure(structure);
        process(MM_MODEL.as_bytes(), &ProcessingRequest::full_pass().features(features), &mut sink);
        let count = |what: Seen| sink.seen.iter().filter(|s| **s == what).count();
        assert_eq!(count(Seen::Bootstrap), usize::from(bootstrap), "bootstrap {bootstrap}, structure {structure}");
        assert_eq!(count(Seen::Structure), usize::from(structure), "bootstrap {bootstrap}, structure {structure}");
        if structure {
            assert_eq!(storey_ids(sink.structure.as_ref().unwrap()), [50, 60, 70], "bootstrap {bootstrap}");
        }
    }
}

/// A caller may inject an index of the same bytes (`ProcessingRequest::index`);
/// the canonical-storey filter must read it as it reads the inline one.
#[test]
fn an_injected_index_reports_the_storeys_the_inline_one_does() {
    for content in [MM_MODEL.to_string(), with_records(DUPLICATED_STOREY_ID)] {
        let ids = |request: ProcessingRequest| {
            let mut sink = Collect::default();
            process(content.as_bytes(), &request, &mut sink);
            storey_ids(&sink.structure.unwrap())
        };
        let index = std::sync::Arc::new(ifc_lite_core::build_entity_index(content.as_bytes()));
        assert_eq!(ids(request(true).index(index)), ids(request(true)));
    }
}

/// The storey sweep (#12097) reads every span an injected index holds; one
/// that runs past the content is skipped, never sliced (a panic aborts a
/// release build).
#[test]
fn an_injected_span_past_the_content_is_skipped() {
    let mut index = ifc_lite_core::build_entity_index(MM_MODEL.as_bytes());
    index.insert(999_999, (MM_MODEL.len() - 4, MM_MODEL.len() + 100));
    let mut sink = Collect::default();
    process(MM_MODEL.as_bytes(), &request(true).index(std::sync::Arc::new(index)), &mut sink);
    assert_eq!(storey_ids(&sink.structure.unwrap()), [50, 60, 70]);
}
