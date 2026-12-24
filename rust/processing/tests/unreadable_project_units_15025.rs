// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15025: when `IfcProject`, `IfcUnitAssignment`, or the assigned length unit
//! record cannot be read (too wide or syntax error), the length unit must count
//! as unknown across data model elevations/thicknesses, geometry, stream meta,
//! model structure, quick bootstrap, and export rows — and warn the user.
//! A file declaring no length unit at all must still read in metres.

use ifc_lite_core::EntityDecoder;
use ifc_lite_processing::data_model::extract_data_model;
use ifc_lite_processing::data_model::rows::{build_export_model_with_options, ModelOptions};
use ifc_lite_processing::stream_meta::{resolve_stream_meta, resolve_stream_meta_sparse, MetaMode};
use ifc_lite_processing::{
    process, Features, ModelStructure, ProcessingRequest, ProcessingSink, QuickMetadataBootstrap,
};
use std::sync::{Arc, Mutex};
use tracing_subscriber::layer::{Context, Layer, SubscriberExt};

struct CaptureWarnings(Arc<Mutex<Vec<String>>>);

impl<S: tracing::Subscriber> Layer<S> for CaptureWarnings {
    fn on_event(&self, event: &tracing::Event<'_>, _: Context<'_, S>) {
        struct Message(String);
        impl tracing::field::Visit for Message {
            fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn std::fmt::Debug) {
                if field.name() == "message" {
                    self.0 = format!("{value:?}");
                }
            }
        }
        if *event.metadata().level() == tracing::Level::WARN {
            let mut msg = Message(String::new());
            event.record(&mut msg);
            self.0.lock().unwrap().push(msg.0);
        }
    }
}

fn with_warnings<R>(run: impl FnOnce() -> R) -> (R, Vec<String>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let subscriber = tracing_subscriber::registry().with(CaptureWarnings(seen.clone()));
    let result = tracing::subscriber::with_default(subscriber, run);
    let warnings = std::mem::take(&mut *seen.lock().unwrap());
    (result, warnings)
}

#[derive(Default)]
struct FullSink {
    bootstrap: Option<QuickMetadataBootstrap>,
    structure: Option<ModelStructure>,
}

impl ProcessingSink for FullSink {
    fn on_bootstrap(&mut self, bootstrap: &QuickMetadataBootstrap) {
        self.bootstrap = Some(bootstrap.clone());
    }
    fn on_model_structure(&mut self, structure: ModelStructure) {
        self.structure = Some(structure);
    }
}

fn model_with(project: &str, assignment: &str, unit: &str, storey_elev: &str, layer_thick: &str, wall_dim: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
         FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         {project}\n{assignment}\n{unit}\n\
         #10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);\n\
         #11=IFCAXIS2PLACEMENT3D(#12,$,$);\n\
         #12=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #20=IFCBUILDING('0BuIlDiNg000000000020',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);\n\
         #30=IFCBUILDINGSTOREY('0StOrEy00000000000030',$,'Level 1',$,$,#31,$,$,.ELEMENT.,{storey_elev});\n\
         #31=IFCLOCALPLACEMENT($,#32);\n\
         #32=IFCAXIS2PLACEMENT3D(#33,$,$);\n\
         #33=IFCCARTESIANPOINT((0.,0.,{storey_elev}));\n\
         #35=IFCBUILDINGSTOREY('0StOrEy00000000000035',$,'Level 2',$,$,#36,$,$,.ELEMENT.,$);\n\
         #36=IFCLOCALPLACEMENT($,#37);\n\
         #37=IFCAXIS2PLACEMENT3D(#38,$,$);\n\
         #38=IFCCARTESIANPOINT((0.,0.,{storey_elev}));\n\
         #39=IFCBUILDINGSTOREY('0StOrEy00000000000039',$,'Orphan',$,$,$,$,$,.ELEMENT.,{storey_elev});\n\
         #40=IFCRELAGGREGATES('0Agg00000000000000040',$,$,$,#1,(#20));\n\
         #41=IFCRELAGGREGATES('0Agg00000000000000041',$,$,$,#20,(#30,#35));\n\
         #50=IFCWALL('0WaLl00000000000000050',$,'W',$,$,#51,#54,$,$);\n\
         #51=IFCLOCALPLACEMENT($,#52);\n\
         #52=IFCAXIS2PLACEMENT3D(#53,$,$);\n\
         #53=IFCCARTESIANPOINT(({wall_dim},0.,0.));\n\
         #54=IFCPRODUCTDEFINITIONSHAPE($,$,(#55));\n\
         #55=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#56));\n\
         #56=IFCEXTRUDEDAREASOLID(#57,#11,#59,{wall_dim});\n\
         #57=IFCRECTANGLEPROFILEDEF(.AREA.,$,#58,{wall_dim},{wall_dim});\n\
         #58=IFCAXIS2PLACEMENT2D(#60,$);\n\
         #59=IFCDIRECTION((0.,0.,1.));\n\
         #60=IFCCARTESIANPOINT((0.,0.));\n\
         #70=IFCMATERIAL('Brick',$,$);\n\
         #71=IFCMATERIALLAYER(#70,{layer_thick},$,'Core',$,$,$);\n\
         #72=IFCMATERIALLAYERSET((#71),'Wall',$);\n\
         #73=IFCRELASSOCIATESMATERIAL('0Mat00000000000000073',$,$,$,(#50),#72);\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn x_extent(positions: &[f32]) -> f32 {
    let xs = positions.iter().step_by(3).copied();
    xs.clone().fold(f32::MIN, f32::max) - xs.fold(f32::MAX, f32::min)
}

fn find_quick_elevations(node: &ifc_lite_processing::QuickMetadataSpatialNode, out: &mut Vec<(u32, Option<f64>)>) {
    if node.summary.type_name.eq_ignore_ascii_case("IFCBUILDINGSTOREY") {
        out.push((node.summary.express_id, node.summary.elevation));
    }
    for child in &node.children {
        find_quick_elevations(child, out);
    }
}

#[test]
fn unreadable_project_unit_chain_omits_lengths_refuses_geometry_and_warns_15025() {
    let pad = ",$".repeat(260);
    let ok_project = "#1=IFCPROJECT('0PrOjEcT0000000000001',$,'P',$,$,$,$,(#10),#2);";
    let ok_assignment = "#2=IFCUNITASSIGNMENT((#3));";
    let ok_unit = "#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);";

    // Baseline: normal millimetre file reads 3000 mm -> 3 m, 240 mm -> 0.24 m, 1000 mm wall -> 1 m.
    let normal = model_with(ok_project, ok_assignment, ok_unit, "3000.", "240.", "1000.");
    let (dm, dm_warnings) = with_warnings(|| extract_data_model(&normal));
    assert!(
        dm_warnings.iter().all(|w| !w.to_lowercase().contains("length unit")),
        "normal mm file must not warn about length unit: {dm_warnings:?}"
    );
    for id in [30, 35, 39] {
        let node = dm.spatial_hierarchy.nodes.iter().find(|n| n.entity_id == id).expect("storey");
        assert_eq!(node.elevation, Some(3.0), "baseline storey #{id}");
    }
    let layer = dm.materials.iter().find(|m| m.element_id == 50).expect("wall material");
    assert_eq!(layer.thickness, Some(0.24), "baseline layer thickness");

    let req = ProcessingRequest::full_pass().features(
        Features::default().quick_metadata_bootstrap(true).model_structure(true),
    );
    let mut normal_sink = FullSink::default();
    let normal_res = process(normal.as_bytes(), &req, &mut normal_sink);
    assert_eq!(normal_res.metadata.length_unit_scale, Some(0.001));
    assert_eq!(normal_res.metadata.length_unit_refused, None);
    assert_eq!(normal_res.meshes.len(), 1);
    assert!((x_extent(&normal_res.meshes[0].positions) - 1.0).abs() < 1e-4);
    let normal_struct = normal_sink.structure.expect("model_structure");
    assert_eq!(normal_struct.storeys[0].elevation, Some(3.0));
    assert_eq!(normal_struct.materials[0].thickness, Some(0.24));
    let normal_tree = normal_sink
        .bootstrap
        .and_then(|b| b.spatial_tree)
        .expect("baseline quick bootstrap tree");
    let mut normal_quick_elevs = Vec::new();
    find_quick_elevations(&normal_tree, &mut normal_quick_elevs);
    assert!(
        normal_quick_elevs.iter().any(|&(id, elev)| id == 30 && elev == Some(3.0)),
        "anti-vacuity: baseline quick bootstrap must report storey #30 at 3.0 m, got {normal_quick_elevs:?}"
    );
    let normal_router = ifc_lite_geometry::GeometryRouter::with_units(normal.as_bytes(), &mut EntityDecoder::new(&normal));
    assert!(!normal_router.length_unit_refused());
    assert!((normal_router.unit_scale() - 0.001).abs() < 1e-12);
    let normal_rows = build_export_model_with_options(normal.as_bytes(), &ModelOptions::default().with_placements(true));
    assert_eq!(normal_rows.units.length_unit_refused, None);
    let wall_row = normal_rows.entities.iter().find(|r| r.express_id == 50).expect("wall row");
    assert!((wall_row.placement.as_ref().expect("placement").matrix[12] - 1.0).abs() < 1e-9);

    let broken_cases: [(&str, String, u32); 6] = [
        (
            "IfcProject too wide",
            model_with(
                &format!("#1=IFCPROJECT('0PrOjEcT0000000000001',$,'P',$,$,$,$,(#10),#2{pad});"),
                ok_assignment,
                ok_unit,
                "3000.",
                "240.",
                "1000.",
            ),
            1,
        ),
        (
            "IfcProject syntax error",
            model_with(
                "#1=IFCPROJECT('0PrOjEcT0000000000001',!,'P',$,$,$,$,(#10),#2);",
                ok_assignment,
                ok_unit,
                "3000.",
                "240.",
                "1000.",
            ),
            1,
        ),
        (
            "IfcUnitAssignment too wide",
            model_with(
                ok_project,
                &format!("#2=IFCUNITASSIGNMENT((#3){pad});"),
                ok_unit,
                "3000.",
                "240.",
                "1000.",
            ),
            2,
        ),
        (
            "IfcUnitAssignment syntax error",
            model_with(ok_project, "#2=IFCUNITASSIGNMENT(!);", ok_unit, "3000.", "240.", "1000."),
            2,
        ),
        (
            "IfcSIUnit too wide",
            model_with(
                ok_project,
                ok_assignment,
                &format!("#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.{pad});"),
                "3000.",
                "240.",
                "1000.",
            ),
            3,
        ),
        (
            "IfcSIUnit syntax error",
            model_with(
                ok_project,
                ok_assignment,
                "#3=IFCSIUNIT(*,.LENGTHUNIT.,!,.METRE.);",
                "3000.",
                "240.",
                "1000.",
            ),
            3,
        ),
    ];

    for (label, ifc, expected_id) in broken_cases {
        // 1. Data model (server & cache): elevations and layer thicknesses must be None, and a warning emitted.
        let (dm, dm_warnings) = with_warnings(|| extract_data_model(&ifc));
        let storeys: Vec<_> = dm
            .spatial_hierarchy
            .nodes
            .iter()
            .filter(|n| n.type_name.eq_ignore_ascii_case("IFCBUILDINGSTOREY"))
            .collect();
        assert!(!storeys.is_empty(), "{label}: orphan storey #39 stays in hierarchy");
        for storey in &storeys {
            assert_eq!(
                storey.elevation, None,
                "{label}: storey #{} must not report a metre elevation when length unit cannot be read",
                storey.entity_id
            );
        }
        let wall_mat = dm.materials.iter().find(|m| m.element_id == 50).expect("wall material kept");
        assert_eq!(wall_mat.material_name, "Brick");
        assert_eq!(
            wall_mat.thickness, None,
            "{label}: layer thickness must be None when length unit cannot be read"
        );
        assert!(
            dm_warnings.iter().any(|w| w.to_lowercase().contains("length unit") && w.contains(&format!("#{expected_id}"))),
            "{label}: expected length-unit warning naming #{expected_id}, got {dm_warnings:?}"
        );

        // 2. Geometry pipeline + ModelStructure + QuickMetadataBootstrap.
        let mut sink = FullSink::default();
        let (res, proc_warnings) = with_warnings(|| process(ifc.as_bytes(), &req, &mut sink));
        assert!(res.meshes.is_empty(), "{label}: geometry must be refused, not drawn 1000x too large");
        assert_eq!(res.metadata.length_unit_refused, Some(expected_id), "{label}");
        assert_eq!(res.metadata.length_unit_scale, None, "{label}");
        assert_eq!(
            res.stats.refused_input_elements,
            normal_res.metadata.geometry_entity_count as u64,
            "{label}: every geometry job (#20 building, #50 wall) is refused"
        );
        assert!(res.stats.refused_prepass_records >= 1, "{label}");
        assert!(
            proc_warnings.iter().any(|w| w.to_lowercase().contains("length unit") && w.contains(&format!("#{expected_id}"))),
            "{label}: processor must warn naming #{expected_id}, got {proc_warnings:?}"
        );

        let structure = sink.structure.expect("model_structure fired");
        assert!(!structure.storeys.is_empty(), "{label}: storeys still listed");
        for storey in &structure.storeys {
            assert_eq!(storey.elevation, None, "{label}: model_structure storey #{} elevation", storey.express_id);
            assert_eq!(storey.placement_z, None, "{label}: model_structure storey #{} placement_z", storey.express_id);
        }
        assert_eq!(structure.materials[0].thickness, None, "{label}: model_structure thickness");

        let tree = sink
            .bootstrap
            .and_then(|b| b.spatial_tree)
            .unwrap_or_else(|| panic!("{label}: quick bootstrap spatial tree missing"));
        let mut elevs = Vec::new();
        find_quick_elevations(&tree, &mut elevs);
        assert!(!elevs.is_empty(), "{label}: quick bootstrap must contain storey nodes");
        for (id, elev) in elevs {
            assert_eq!(elev, None, "{label}: quick bootstrap storey #{id} elevation");
        }

        // GeometryRouter::with_units (symbolic, grids, alignments, profiles) must refuse too.
        let router = ifc_lite_geometry::GeometryRouter::with_units(ifc.as_bytes(), &mut EntityDecoder::new(&ifc));
        assert!(router.length_unit_refused(), "{label}: GeometryRouter::with_units must refuse");

        // 3. Shared stream meta (browser/WASM pre-pass & sparse pre-pass).
        let bytes = ifc.as_bytes();
        let full_idx = ifc_lite_core::build_entity_index(bytes);
        let meta_single = resolve_stream_meta(
            MetaMode::SmallFileSingle,
            bytes,
            None,
            None,
            &mut EntityDecoder::with_index(bytes, full_idx.clone()),
        );
        assert_eq!(meta_single.length_unit_refused, Some(expected_id), "{label}: SmallFileSingle");

        let meta_partial = resolve_stream_meta(
            MetaMode::StreamingPartial { scanned_through: bytes.len() / 2 },
            bytes,
            None,
            None,
            &mut EntityDecoder::with_index(bytes, ifc_lite_core::EntityIndex::default()),
        );
        assert_eq!(meta_partial.length_unit_refused, Some(expected_id), "{label}: StreamingPartial");

        let (meta_sparse, _) = resolve_stream_meta_sparse(
            1,
            None,
            &[],
            &mut EntityDecoder::with_index(bytes, full_idx),
        );
        assert_eq!(meta_sparse.length_unit_refused, Some(expected_id), "{label}: sparse");

        // 4. Export row stream: placements refused, units refused.
        let (rows, row_warnings) = with_warnings(|| {
            build_export_model_with_options(bytes, &ModelOptions::default().with_placements(true))
        });
        assert_eq!(rows.units.length_unit_refused, Some(expected_id), "{label}: export rows units");
        let wall_row = rows.entities.iter().find(|r| r.express_id == 50).expect("wall row");
        assert!(wall_row.placement.is_none(), "{label}: export row placement must be refused");
        assert!(
            row_warnings.iter().any(|w| w.to_lowercase().contains("length unit") && w.contains(&format!("#{expected_id}"))),
            "{label}: row stream must warn naming #{expected_id}, got {row_warnings:?}"
        );
    }
}

#[test]
fn file_with_no_declared_length_unit_still_reads_in_metres_15025() {
    let cases = [
        (
            "null UnitsInContext",
            model_with(
                "#1=IFCPROJECT('0PrOjEcT0000000000001',$,'P',$,$,$,$,(#10),$);",
                "",
                "",
                "3.",
                "0.24",
                "1.",
            ),
        ),
        (
            "empty IfcUnitAssignment",
            model_with(
                "#1=IFCPROJECT('0PrOjEcT0000000000001',$,'P',$,$,$,$,(#10),#2);",
                "#2=IFCUNITASSIGNMENT(());",
                "",
                "3.",
                "0.24",
                "1.",
            ),
        ),
        (
            "no IfcProject at all",
            model_with("", "", "", "3.", "0.24", "1."),
        ),
    ];

    let req = ProcessingRequest::full_pass().features(
        Features::default().quick_metadata_bootstrap(true).model_structure(true),
    );
    for (label, ifc) in cases {
        let (dm, dm_warnings) = with_warnings(|| extract_data_model(&ifc));
        assert!(
            dm_warnings.iter().all(|w| !w.to_lowercase().contains("length unit")),
            "{label}: unexpected length-unit warning: {dm_warnings:?}"
        );
        let orphan = dm.spatial_hierarchy.nodes.iter().find(|n| n.entity_id == 39).expect("storey #39");
        assert_eq!(orphan.elevation, Some(3.0), "{label}: storey elevation in metres");
        let mat = dm.materials.iter().find(|m| m.element_id == 50).expect("material");
        assert_eq!(mat.thickness, Some(0.24), "{label}: layer thickness in metres");

        let mut sink = FullSink::default();
        let res = process(ifc.as_bytes(), &req, &mut sink);
        assert_eq!(res.metadata.length_unit_scale, Some(1.0), "{label}");
        assert_eq!(res.metadata.length_unit_refused, None, "{label}");
        assert_eq!(res.meshes.len(), 1, "{label}: geometry meshes in metres");
        assert!((x_extent(&res.meshes[0].positions) - 1.0).abs() < 1e-4, "{label}");
    }
}

#[test]
fn multi_project_second_project_with_unreadable_assignment_omits_its_layer_thickness_15025() {
    let ifc = "\
ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('Proj0000000000000000001',$,'Metres',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#101=IFCPROJECT('Proj0000000000000000002',$,'Broken',$,$,$,$,$,#102);
#102=IFCUNITASSIGNMENT(!);
#10=IFCBUILDINGSTOREY('Stor0000000000000000001',$,'A',$,$,$,$,$,$);
#110=IFCBUILDINGSTOREY('Stor0000000000000000002',$,'B',$,$,$,$,$,$);
#11=IFCWALL('Wall0000000000000000001',$,'MetreWall',$,$,$,$,$,$);
#111=IFCWALL('Wall0000000000000000002',$,'BrokenUnitWall',$,$,$,$,$,$);
#20=IFCRELAGGREGATES('Agg00000000000000000001',$,$,$,#1,(#10));
#120=IFCRELAGGREGATES('Agg00000000000000000002',$,$,$,#101,(#110));
#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('Con00000000000000000001',$,$,$,(#11),#10);
#121=IFCRELCONTAINEDINSPATIALSTRUCTURE('Con00000000000000000002',$,$,$,(#111),#110);
#30=IFCMATERIAL('Core',$,$);
#31=IFCMATERIALLAYER(#30,0.2,.F.,$,$,$,$);
#32=IFCMATERIALLAYERSET((#31),'First',$);
#33=IFCRELASSOCIATESMATERIAL('Mat0000000000000000001',$,$,$,(#11),#32);
#130=IFCMATERIAL('Core',$,$);
#131=IFCMATERIALLAYER(#130,300.,.F.,$,$,$,$);
#132=IFCMATERIALLAYERSET((#131),'Second',$);
#133=IFCRELASSOCIATESMATERIAL('Mat0000000000000000002',$,$,$,(#111),#132);
ENDSEC;
END-ISO-10303-21;
";
    let (dm, warnings) = with_warnings(|| extract_data_model(ifc));
    let first = dm.materials.iter().find(|m| m.element_id == 11).expect("first wall");
    let second = dm.materials.iter().find(|m| m.element_id == 111).expect("second wall");
    assert_eq!(first.thickness, Some(0.2), "project 1 stays in metres");
    assert_eq!(second.thickness, None, "project 2 with unreadable unit assignment must omit thickness");
    assert!(
        warnings.iter().any(|w| w.to_lowercase().contains("length unit") && w.contains("#102")),
        "expected warning naming #102, got {warnings:?}"
    );
}

#[test]
fn string_decoy_does_not_trigger_false_unit_refusal_and_refused_project1_does_not_poison_project2_15025() {
    // 1. Single-project mm file with a string decoy shaped like a second IFCPROJECT.
    let decoy_ifc = "\
ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('Proj0000000000000000001',$,'note; #999=IFCPROJECT( decoy',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#11=IFCWALL('Wall0000000000000000001',$,'W',$,$,$,$,$,$);
#30=IFCMATERIAL('Core',$,$);
#31=IFCMATERIALLAYER(#30,240.,.F.,$,$,$,$);
#32=IFCMATERIALLAYERSET((#31),'Wall',$);
#33=IFCRELASSOCIATESMATERIAL('Mat0000000000000000001',$,$,$,(#11),#32);
ENDSEC;
END-ISO-10303-21;
";
    let (dm, warnings) = with_warnings(|| extract_data_model(decoy_ifc));
    assert!(
        warnings.iter().all(|w| !w.to_lowercase().contains("length unit")),
        "string decoy must not trigger length-unit warning: {warnings:?}"
    );
    let wall = dm.materials.iter().find(|m| m.element_id == 11).expect("wall material");
    assert_eq!(wall.thickness, Some(0.24));

    // 2. Multi-project file where project 1 has an unreadable unit assignment, and
    // project 2 validly declares no length unit (must still read project 2 in metres).
    let two_projects = "\
ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('Proj0000000000000000001',$,'Broken',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT(!);
#101=IFCPROJECT('Proj0000000000000000002',$,'DefaultMetres',$,$,$,$,$,$);
#10=IFCBUILDINGSTOREY('Stor0000000000000000001',$,'A',$,$,$,$,$,$);
#110=IFCBUILDINGSTOREY('Stor0000000000000000002',$,'B',$,$,$,$,$,$);
#11=IFCWALL('Wall0000000000000000001',$,'BrokenWall',$,$,$,$,$,$);
#111=IFCWALL('Wall0000000000000000002',$,'MetreWall',$,$,$,$,$,$);
#20=IFCRELAGGREGATES('Agg00000000000000000001',$,$,$,#1,(#10));
#120=IFCRELAGGREGATES('Agg00000000000000000002',$,$,$,#101,(#110));
#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('Con00000000000000000001',$,$,$,(#11),#10);
#121=IFCRELCONTAINEDINSPATIALSTRUCTURE('Con00000000000000000002',$,$,$,(#111),#110);
#30=IFCMATERIAL('Core',$,$);
#31=IFCMATERIALLAYER(#30,240.,.F.,$,$,$,$);
#32=IFCMATERIALLAYERSET((#31),'First',$);
#33=IFCRELASSOCIATESMATERIAL('Mat0000000000000000001',$,$,$,(#11),#32);
#130=IFCMATERIAL('Core',$,$);
#131=IFCMATERIALLAYER(#130,0.3,.F.,$,$,$,$);
#132=IFCMATERIALLAYERSET((#131),'Second',$);
#133=IFCRELASSOCIATESMATERIAL('Mat0000000000000000002',$,$,$,(#111),#132);
ENDSEC;
END-ISO-10303-21;
";
    let (dm2, warnings2) = with_warnings(|| extract_data_model(two_projects));
    let w1 = dm2.materials.iter().find(|m| m.element_id == 11).expect("project 1 wall");
    let w2 = dm2.materials.iter().find(|m| m.element_id == 111).expect("project 2 wall");
    assert_eq!(w1.thickness, None, "project 1 wall omits thickness");
    assert_eq!(w2.thickness, Some(0.3), "project 2 declaring no length unit stays in metres");
    assert!(
        warnings2.iter().any(|w| w.to_lowercase().contains("length unit") && w.contains("#2")),
        "expected warning naming #2, got {warnings2:?}"
    );
}
