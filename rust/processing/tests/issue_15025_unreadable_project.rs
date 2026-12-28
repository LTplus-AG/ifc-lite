// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A failed project read must not turn millimetres into metres (#15025).
use ifc_lite_core::{EntityDecoder, EntityIndex, UnitScales};
use ifc_lite_geometry::GeometryRouter;
use ifc_lite_processing::data_model::rows::{build_export_model_with_options, ModelOptions};
use ifc_lite_processing::data_model::{
    extract_data_model_with, DataModelEntities, DataModelOptions,
};
use ifc_lite_processing::stream_meta::{resolve_stream_meta, resolve_stream_meta_sparse, MetaMode};
use ifc_lite_processing::{
    process, process_geometry, Features, ModelStructure, ProcessingRequest, ProcessingSink,
    QuickMetadataBootstrap,
};

const MM: &str = include_str!("fixtures/model_structure_mm.ifc");

fn wide(model: &str, end: &str) -> String {
    model.replace(
        end,
        &format!("{}{});", end.trim_end_matches(");"), ",$".repeat(260)),
    )
}

#[test]
fn elevations_and_layers_require_readable_units_15025() {
    let project = wide(MM, "(#20),#2);");
    let assignment = wide(MM, "IFCUNITASSIGNMENT((#3));");
    let broken = MM.replace("IFCUNITASSIGNMENT((#3))", "IFCUNITASSIGNMENT((1.52.3))");
    let absent = MM.replace("(#20),#2);", "(#20),$);");
    let no_project = MM.replace("=IFCPROJECT(", "=IFCPROJECTLIBRARY(");
    let fallback = MM.replace(".ELEMENT.,3000.", ".ELEMENT.,$");
    let connected = fallback.replace("#80=", "#201=IFCRELAGGREGATES('a',$,$,$,#1,(#60));\n#80=");
    let refused_fallback = wide(&connected, "(#20),#2);");
    let angles = MM.replace(
        ".LENGTHUNIT.,.MILLI.,.METRE.",
        ".PLANEANGLEUNIT.,$,.RADIAN.",
    );
    for entities in [DataModelEntities::All, DataModelEntities::Rooted] {
        for (source, elevation, layer) in [
            (MM, Some(3.0), Some(0.24)),
            (absent.as_str(), Some(3000.0), Some(240.0)),
            (no_project.as_str(), Some(3000.0), Some(240.0)),
            (connected.as_str(), Some(3.0), Some(0.24)),
            (refused_fallback.as_str(), None, None),
            (angles.as_str(), Some(3000.0), Some(240.0)),
            (project.as_str(), None, None),
            (assignment.as_str(), None, None),
            (broken.as_str(), None, None),
        ] {
            let model =
                extract_data_model_with(source, DataModelOptions::for_entities(entities)).model;
            let first = model
                .spatial_hierarchy
                .nodes
                .iter()
                .find(|n| n.entity_id == 60)
                .unwrap();
            assert_eq!(first.elevation, elevation);
            let brick = model
                .materials
                .iter()
                .find(|m| m.material_name == "Brick")
                .unwrap();
            assert_eq!(brick.thickness, layer);
            assert_eq!(model.refused, None);
        }
    }
}

#[test]
fn only_refuse_after_retrying_an_incomplete_index_15025() {
    let project = wide(MM, "(#20),#2);");
    let broken = MM.replace("IFCPROJECT('0PrOjEcTpRoJeCtPrOjEc'", "IFCPROJECT(1.52.3");
    let unit = wide(MM, ".MILLI.,.METRE.);");
    let derived = MM.replace("(#20),#2);", "(#20),*);");
    let wrong = MM.replace("(#20),#2);", "(#20),#3);");
    let null_list = MM.replace("IFCUNITASSIGNMENT((#3))", "IFCUNITASSIGNMENT($)");
    let missing = MM.replace("(#20),#2);", "(#20),#999);");
    let unreadable = MM.replace("IFCUNITASSIGNMENT((#3))", "IFCUNITASSIGNMENT((#999))");
    let recovered = MM.replace("IFCUNITASSIGNMENT((#3))", "IFCUNITASSIGNMENT((#999,#3))");
    for (file, refused) in [
        (MM, None),
        (recovered.as_str(), None),
        (project.as_str(), Some(1)),
        (broken.as_str(), Some(1)),
        (unit.as_str(), Some(1)),
        (derived.as_str(), Some(1)),
        (wrong.as_str(), Some(1)),
        (null_list.as_str(), Some(1)),
        (missing.as_str(), Some(1)),
        (unreadable.as_str(), Some(1)),
    ] {
        let mut decoder = EntityDecoder::new(file);
        let complete = UnitScales::resolve_complete(&mut decoder, 1);
        assert_eq!(complete.length_unit_refused, refused);
        assert_eq!(
            complete.length_unit().for_geometry().is_err(),
            refused.is_some()
        );
        assert_eq!(
            GeometryRouter::with_units(file, &mut decoder).length_unit_refused(),
            refused.is_some()
        );
        let (sparse, _) = resolve_stream_meta_sparse(1, None, &[], &mut decoder);
        assert_eq!(sparse.length_unit_refused, refused);
        let mut partial = EntityDecoder::with_index(file.as_bytes(), EntityIndex::default());
        let unhinted = UnitScales::resolve(file.as_bytes(), None, &mut partial);
        assert_eq!(unhinted.length_unit_refused, refused);
        let meta = resolve_stream_meta(
            MetaMode::SmallFileSingle,
            file.as_bytes(),
            Some(1),
            None,
            &mut partial,
        );
        assert_eq!(meta.length_unit_refused, refused);
        if refused.is_none() {
            assert_eq!(meta.length_unit_scale, 0.001);
            assert_eq!(sparse.length_unit_scale, meta.length_unit_scale);
        }
    }
}

#[test]
fn no_mesh_from_a_refused_project_15025() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../core/tests/fixtures/offset_length_15457.json"
    ))
    .unwrap();
    let cube = fixture["cube"]
        .as_array()
        .unwrap()
        .iter()
        .map(|line| line.as_str().unwrap())
        .collect::<Vec<_>>()
        .join("\n")
        .replace("{unit}", "IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)");
    let cube = cube
        .replace("#47,1.);", "#47,1000.);")
        .replace("#45,1.,1.);", "#45,1000.,1000.);");
    let normal = process_geometry(&cube);
    assert_eq!(normal.metadata.length_unit_scale, Some(0.001));
    assert_eq!(normal.meshes.len(), 1);
    let refused = process_geometry(&wide(&cube, "(#20),#2);"));
    assert_eq!(refused.metadata.length_unit_refused, Some(1));
    assert_eq!(refused.metadata.length_unit_scale, None);
    assert!(refused.meshes.is_empty());
    assert_eq!(refused.stats.refused_input_elements, 1);
}

#[derive(Default)]
struct Capture {
    bootstrap: Option<QuickMetadataBootstrap>,
    structure: Option<ModelStructure>,
}

impl ProcessingSink for Capture {
    fn on_bootstrap(&mut self, value: &QuickMetadataBootstrap) {
        self.bootstrap = Some(value.clone());
    }

    fn on_model_structure(&mut self, value: ModelStructure) {
        self.structure = Some(value);
    }
}

#[test]
fn neither_early_nor_final_structure_reports_raw_millimetres_15025() {
    let connected = MM.replace(
        "ENDSEC;\nEND-",
        "#120=IFCRELAGGREGATES('r',$,$,$,#1,(#60));\nENDSEC;\nEND-",
    );
    let broken = wide(&connected, "IFCUNITASSIGNMENT((#3));");
    for (source, expected) in [(connected.as_str(), Some(3.0)), (broken.as_str(), None)] {
        let request = ProcessingRequest::full_pass().features(
            Features::default()
                .quick_metadata_bootstrap(true)
                .model_structure(true),
        );
        let mut sink = Capture::default();
        process(source.as_bytes(), &request, &mut sink);
        let tree = sink.bootstrap.unwrap().spatial_tree.unwrap();
        let node = tree
            .children
            .iter()
            .find(|child| child.summary.express_id == 60)
            .unwrap();
        assert_eq!(node.summary.elevation, expected);
        let structure = sink.structure.unwrap();
        let first = structure
            .storeys
            .iter()
            .find(|s| s.express_id == 60)
            .unwrap();
        assert_eq!(first.elevation, expected);
        assert_eq!(first.placement_z, expected.map(|_| 4.5));
        assert_eq!(structure.materials_refused.is_some(), expected.is_none());

        let opts = ModelOptions::default().with_placements(true);
        let export = build_export_model_with_options(source.as_bytes(), &opts);
        let row = export.entities.iter().find(|e| e.express_id == 60).unwrap();
        assert_eq!(
            row.placement.as_ref().map(|p| p.matrix[14]),
            expected.map(|_| 4.5)
        );
    }
}

#[test]
fn another_unreadable_project_cannot_borrow_the_first_scale_15025() {
    let second = MM
        .replace(
            "#80=",
            concat!(
                "#202=IFCPROJECT('p2',$,$,$,$,$,$,$,#999);\n",
                "#203=IFCWALL('w2',$,$,$,$,$,$,$,$);\n",
                "#204=IFCRELAGGREGATES('r',$,$,$,#202,(#203));\n",
                "#80="
            ),
        )
        .replace("(#80),#95", "(#80,#203),#95");
    let mixed = extract_data_model_with(
        &second,
        DataModelOptions::for_entities(DataModelEntities::All),
    )
    .model;
    assert_eq!(mixed.refused, None);
    let brick = |id| {
        mixed
            .materials
            .iter()
            .find(|m| m.element_id == id && m.material_name == "Brick")
            .unwrap()
            .thickness
    };
    assert_eq!(brick(80), Some(0.24));
    assert_eq!(brick(203), None);
    assert_eq!(
        mixed
            .spatial_hierarchy
            .nodes
            .iter()
            .find(|n| n.entity_id == 60)
            .unwrap()
            .elevation,
        Some(3.0)
    );
}
