// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for #14763: pre-cut cleanup of void hosts must not leave
//! closed walls open when dropping sub-grid slivers on oblique extrusions,
//! touching multi-layer walls, flat-shaded `IfcPolygonalFaceSet` bodies, or
//! deep collinear boundary chains, without keeping degenerate slivers into the
//! boolean cut.

#[path = "corpus/rtc_frame.rs"]
mod census_rtc;

use census_rtc::ModelFrame;
use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{void_index_from_content, GeometryRouter, Mesh};
use ifc_lite_testkit::mesh::signed_volume;

const WALL_ID: u32 = 50;

fn ifc_header_and_opening(body_section: &str, open_x: f64, open_w: f64) -> String {
    format!(
        "ISO-10303-21;\n\
         HEADER;\n\
         FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
         FILE_NAME('issue-14763.ifc','2026-12-29T00:00:00',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\n\
         ENDSEC;\n\
         DATA;\n\
         #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #2=IFCDIRECTION((0.,0.,1.));\n\
         #3=IFCDIRECTION((1.,0.,0.));\n\
         #4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
         #5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);\n\
         #6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
         #7=IFCUNITASSIGNMENT((#6));\n\
         #8=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'Issue 14763',$,$,$,$,(#5),#7);\n\
         #9=IFCLOCALPLACEMENT($,#4);\n\
         #10=IFCSITE('2HuWnXnmD7ExF2vmEYS7ag',$,'Site',$,$,#9,$,$,.ELEMENT.,$,$,$,$,$);\n\
         #11=IFCRELAGGREGATES('1zr0I8kDH1Eu7tOy3a8eE_',$,$,$,#8,(#10));\n\
         #12=IFCLOCALPLACEMENT(#9,#4);\n\
         {body_section}\n\
         #14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n\
         #50=IFCWALL('3vB2YO$MX4xv5uCqZZG05x',$,'Wall',$,$,#12,#14,$,$);\n\
         #60=IFCLOCALPLACEMENT(#12,#61);\n\
         #61=IFCAXIS2PLACEMENT3D(#62,#2,#3);\n\
         #62=IFCCARTESIANPOINT(({open_x:.4},0.,0.));\n\
         #63=IFCCARTESIANPOINT((0.,0.));\n\
         #64=IFCAXIS2PLACEMENT2D(#63,$);\n\
         #65=IFCRECTANGLEPROFILEDEF(.AREA.,$,#64,{open_w:.4},600.);\n\
         #66=IFCEXTRUDEDAREASOLID(#65,#4,#2,2100.);\n\
         #67=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#66));\n\
         #68=IFCPRODUCTDEFINITIONSHAPE($,$,(#67));\n\
         #69=IFCOPENINGELEMENT('1vB2YO$MX4xv5uCqZZG05y',$,'Opening',$,$,#60,#68,$,.OPENING.);\n\
         #70=IFCRELVOIDSELEMENT('2vB2YO$MX4xv5uCqZZG05z',$,$,$,#50,#69);\n\
         #71=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Kx4pYK9H0ZeOpkMtWj8Hy',$,$,$,(#50),#10);\n\
         ENDSEC;\n\
         END-ISO-10303-21;\n"
    )
}

fn extruded_wall_ifc(pts_mm: &[(f64, f64)], height_mm: f64, open_x: f64, open_w: f64) -> String {
    let mut lines = Vec::new();
    let mut refs = Vec::with_capacity(pts_mm.len() + 1);
    for (idx, &(x, y)) in pts_mm.iter().enumerate() {
        let id = 100 + idx;
        lines.push(format!("#{id}=IFCCARTESIANPOINT(({x:.6},{y:.6}));"));
        refs.push(format!("#{id}"));
    }
    refs.push("#100".to_string());
    lines.push(format!("#20=IFCPOLYLINE(({}));", refs.join(",")));
    lines.push("#21=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#20);".to_string());
    lines.push(format!("#22=IFCEXTRUDEDAREASOLID(#21,#4,#2,{height_mm:.4});"));
    lines.push("#13=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#22));".to_string());
    ifc_header_and_opening(&lines.join("\n"), open_x, open_w)
}

fn polygonal_wall_ifc(open_x: f64, open_w: f64) -> String {
    // 5-vertex bottom/top footprint (mm) with a 10 um convex bow at (1500, -0.01)
    // and explicit triangular cap slivers: every face in IfcPolygonalFaceSet is
    // flat-shaded with unique vertex indices, so index-only repair cannot split
    // the adjacent cap face.
    let body = "\
#20=IFCCARTESIANPOINTLIST3D((\
(0.,0.,0.),(1500.,-0.01,0.),(3000.,0.,0.),(3000.,200.,0.),(0.,200.,0.),\
(0.,0.,3000.),(1500.,-0.01,3000.),(3000.,0.,3000.),(3000.,200.,3000.),(0.,200.,3000.)\
),$);
#21=IFCINDEXEDPOLYGONALFACE((1,3,2));
#22=IFCINDEXEDPOLYGONALFACE((1,5,3));
#23=IFCINDEXEDPOLYGONALFACE((3,5,4));
#24=IFCINDEXEDPOLYGONALFACE((6,7,8));
#25=IFCINDEXEDPOLYGONALFACE((6,8,10));
#26=IFCINDEXEDPOLYGONALFACE((8,9,10));
#27=IFCINDEXEDPOLYGONALFACE((1,2,7,6));
#28=IFCINDEXEDPOLYGONALFACE((2,3,8,7));
#29=IFCINDEXEDPOLYGONALFACE((3,4,9,8));
#30=IFCINDEXEDPOLYGONALFACE((4,5,10,9));
#31=IFCINDEXEDPOLYGONALFACE((5,1,6,10));
#32=IFCPOLYGONALFACESET(#20,.T.,(#21,#22,#23,#24,#25,#26,#27,#28,#29,#30,#31),$);
#13=IFCSHAPEREPRESENTATION(#5,'Body','Tessellation',(#32));";
    ifc_header_and_opening(body, open_x, open_w)
}

fn assert_strictly_closed(mesh: &Mesh, expected_vol: f64, label: &str) {
    assert!(!mesh.indices.is_empty(), "{label}: empty mesh");
    let ledger = EdgeLedger::build_raw(
        &mesh.positions,
        &mesh.indices,
        VertexKey::BitsZeroFolded,
        Degenerate::Reject,
    );
    assert!(
        !ledger.is_empty() && ledger.strictly_paired(),
        "{label}: expected strictly paired closed mesh, got rejected={} unbalanced={} defects={}",
        ledger.rejected(),
        ledger.unbalanced().count(),
        ledger.undirected_defects(),
    );
    let vol = signed_volume(&mesh.positions, &mesh.indices);
    assert!(
        (vol - expected_vol).abs() < 1.0e-3,
        "{label}: volume mismatch: got {vol:.6}, expected {expected_vol:.6}",
    );
}

fn assert_directed_closed(mesh: &Mesh, expected_vol: f64, label: &str) {
    assert!(!mesh.indices.is_empty(), "{label}: empty mesh");
    let ledger = EdgeLedger::build_raw(
        &mesh.positions,
        &mesh.indices,
        VertexKey::BitsZeroFolded,
        Degenerate::Reject,
    );
    assert!(
        !ledger.is_empty() && ledger.directed_closed(),
        "{label}: expected directed-closed mesh, got rejected={} unbalanced={}",
        ledger.rejected(),
        ledger.unbalanced().count(),
    );
    let vol = signed_volume(&mesh.positions, &mesh.indices);
    assert!(
        (vol - expected_vol).abs() < 1.0e-3,
        "{label}: volume mismatch: got {vol:.6}, expected {expected_vol:.6}",
    );
}

fn check_void_paths(ifc: &str, expected_vol: f64, strict: bool, name: &str) {
    for local_frame in [false, true] {
        let index = build_entity_index(ifc);
        let mut decoder = EntityDecoder::with_index(ifc, index);
        let scale = GeometryRouter::with_units(ifc, &mut decoder).unit_scale();
        let voids = void_index_from_content(ifc, &mut decoder);
        let wall = decoder.decode_by_id(WALL_ID).expect("decode wall");
        let router = GeometryRouter::with_scale_and_local_frame(scale, local_frame);

        let merged = router
            .process_element_with_voids(&wall, &mut decoder, &voids)
            .expect("process merged voided wall");
        let styled = router
            .process_element_with_submeshes_and_voids(&wall, &mut decoder, &voids)
            .expect("process styled voided wall")
            .into_combined_mesh();

        for (mode, mesh) in [("merged", merged), ("styled", styled)] {
            let label = format!("{name} ({mode}, local_frame={local_frame})");
            if strict {
                assert_strictly_closed(&mesh, expected_vol, &label);
            } else {
                assert_directed_closed(&mesh, expected_vol, &label);
            }
        }
    }
}

#[test]
fn oblique_extruded_wall_with_subgrid_stub_stays_closed_when_voided() {
    // Original 200 um end stub (below consolidation's 244 um needle/ring-weld
    // cap on a 3.0 m wall) with a 1 um non-exact-collinear sub-grid cap ear.
    // Verifies both pre-cut void-host repair and local_frame=true raw fallback
    // when prism consolidation drops the 200 um stub and seam repair fails.
    let pts = [
        (-0.001, -62.3),
        (0.0, -62.5),
        (3000.0, -62.5),
        (3000.0, 62.5),
        (0.0, 62.5),
    ];
    let ifc = extruded_wall_ifc(&pts, 3000.0, 1400.0, 800.0);
    // 3.0 * 0.125 * 3.0 - 0.8 * 0.125 * 2.1 = 0.915 m^3
    check_void_paths(&ifc, 0.915, true, "oblique_stub_200um");
}

#[test]
fn oblique_extruded_wall_with_same_1mm_cell_stub_stays_closed_when_voided() {
    // 180 um end stub matching ISSUE_098 #1017574: shifted inside one 1 mm cell
    // (y = -62.20 mm and -62.02 mm both round to -62 on GridMul(1e3), while
    // remaining distinct on the 0.1 mm ClosureVerdict grid -622 vs -620).
    // Consolidation drops the 180 um stub with open_edges==0 at 1 mm yet 5
    // exact/0.1 mm open edges; raw recovery must close both world and local modes.
    let pts = [
        (-0.001, -62.02),
        (0.0, -62.20),
        (3000.0, -62.20),
        (3000.0, 62.20),
        (0.0, 62.20),
    ];
    let ifc = extruded_wall_ifc(&pts, 3300.0, 1400.0, 800.0);
    // 3.0 * 0.1244 * 3.3 - 0.8 * 0.1244 * 2.1 = 1.022568 m^3
    check_void_paths(&ifc, 1.022568, true, "oblique_stub_180um_same_1mm_cell");
}

#[test]
fn oblique_extruded_wall_with_2mm_stub_stays_closed_when_voided() {
    // 2.0 mm end stub (above consolidation's 244 um needle/ring-weld cap on a
    // 3.0 m wall) with a 10 um non-exact-collinear sub-grid cap ear
    // (h = 1e-5 m < SNAP_GRID = 15.26 um) that BooleanOperand drops without
    // splitting.
    let pts = [
        (-0.01, -60.5),
        (0.0, -62.5),
        (3000.0, -62.5),
        (3000.0, 62.5),
        (0.0, 62.5),
    ];
    let ifc = extruded_wall_ifc(&pts, 3000.0, 1400.0, 800.0);
    // 3.0 * 0.125 * 3.0 - 0.8 * 0.125 * 2.1 = 0.915 m^3
    check_void_paths(&ifc, 0.915, true, "oblique_stub_2mm");
}

#[test]
fn multi_layer_touching_wall_with_subgrid_cap_sliver_stays_closed_when_voided() {
    // Two extruded solids sharing the y=0 interface (directed_closed, not
    // strictly_paired): layer 1 carries a 10 um bow on y=-125 producing a
    // non-exact-collinear sub-grid cap ear.
    let body = "\
#100=IFCCARTESIANPOINT((0.,0.));
#101=IFCCARTESIANPOINT((0.,-125.));
#102=IFCCARTESIANPOINT((1100.,-125.01));
#103=IFCCARTESIANPOINT((2200.,-125.));
#104=IFCCARTESIANPOINT((2200.,0.));
#20=IFCPOLYLINE((#100,#101,#102,#103,#104,#100));
#21=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#20);
#22=IFCEXTRUDEDAREASOLID(#21,#4,#2,3000.);
#110=IFCCARTESIANPOINT((0.,0.));
#111=IFCCARTESIANPOINT((2200.,0.));
#112=IFCCARTESIANPOINT((2200.,125.));
#113=IFCCARTESIANPOINT((0.,125.));
#23=IFCPOLYLINE((#110,#111,#112,#113,#110));
#24=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#23);
#25=IFCEXTRUDEDAREASOLID(#24,#4,#2,3000.);
#13=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#22,#25));";
    let ifc = ifc_header_and_opening(body, 1100.0, 800.0);
    // 2.2 * 0.25 * 3.0 - 0.8 * 0.25 * 2.1 = 1.230 m^3
    check_void_paths(&ifc, 1.230, false, "multi_layer_touching");
}

#[test]
fn polygonal_faceset_wall_with_subgrid_cap_sliver_stays_closed_when_voided() {
    let ifc = polygonal_wall_ifc(1400.0, 800.0);
    // 3.0 * 0.2 * 3.0 - 0.8 * 0.2 * 2.1 = 1.464 m^3
    check_void_paths(&ifc, 1.464, true, "polygonal_faceset");
}

#[test]
fn grazing_opening_on_polygonal_faceset_sliver_stays_closed() {
    // Opening cheek at x=1500 grazes the apex of the dropped 10 um sliver:
    // dropping and splitting keeps the cut closed, whereas keeping the thin
    // triangle poisons the grazing cut.
    let ifc = polygonal_wall_ifc(1100.0, 800.0);
    // 3.0 * 0.2 * 3.0 - 0.8 * 0.2 * 2.1 = 1.464 m^3
    check_void_paths(&ifc, 1.464, true, "polygonal_grazing");
}

#[test]
fn deep_collinear_arch_wall_stays_closed_when_voided() {
    let mut pts = vec![(0.0, -100.0), (3000.0, -100.0)];
    for k in 0..=24 {
        let t = 1.0 - (k as f64) / 24.0;
        let x = 3000.0 * t;
        let y = 100.0 + 0.005 * 4.0 * t * (1.0 - t);
        pts.push((x, y));
    }
    let ifc = extruded_wall_ifc(&pts, 3000.0, 1400.0, 800.0);

    // 25-vertex shallow arch nests binary earcut slivers past depth 4; voided
    // host cleanup uses deep T-junction repair while uncut Watertight keeps
    // legacy depth 4.
    // 3.0 * 0.2 * 3.0 - 0.8 * 0.2 * 2.1 = 1.464 m^3
    check_void_paths(&ifc, 1.464, true, "deep_collinear_arch");
}

fn small_tetrahedron_void_host_ifc(apex_z: f64) -> String {
    // 5-vertex closed tetrahedron + sub-grid sliver (metres, |V| = 1.667e-8 m^3):
    // A=(0,0,0), B=(0.01,0,0), C=(0,0.01,0), D=(0,0,0.001), M=(0.005,0,apex_z).
    // Sliver (A,B,M) has height = apex_z < SNAP_GRID and shifts signed volume by
    // (0.01 * 0.01 * apex_z) / 6 when dropped and split across (A,C,B), while
    // relative area drift stays below 1e-6. The empty opening selects VoidHost
    // hygiene and returns the cleaned host mesh untouched via is_noop().
    format!(
        "ISO-10303-21;\n\
         HEADER;\n\
         FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
         FILE_NAME('issue-14763-small-vol.ifc','2026-12-29T00:00:00',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\n\
         ENDSEC;\n\
         DATA;\n\
         #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #2=IFCDIRECTION((0.,0.,1.));\n\
         #3=IFCDIRECTION((1.,0.,0.));\n\
         #4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
         #5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);\n\
         #6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #7=IFCUNITASSIGNMENT((#6));\n\
         #8=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'Issue 14763',$,$,$,$,(#5),#7);\n\
         #9=IFCLOCALPLACEMENT($,#4);\n\
         #10=IFCSITE('2HuWnXnmD7ExF2vmEYS7ag',$,'Site',$,$,#9,$,$,.ELEMENT.,$,$,$,$,$);\n\
         #11=IFCRELAGGREGATES('1zr0I8kDH1Eu7tOy3a8eE_',$,$,$,#8,(#10));\n\
         #12=IFCLOCALPLACEMENT(#9,#4);\n\
         #20=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(0.01,0.,0.),(0.,0.01,0.),(0.,0.,0.001),(0.005,0.,{apex_z:.12})),$);\n\
         #21=IFCINDEXEDPOLYGONALFACE((1,3,2));\n\
         #22=IFCINDEXEDPOLYGONALFACE((1,2,5));\n\
         #23=IFCINDEXEDPOLYGONALFACE((1,5,4));\n\
         #24=IFCINDEXEDPOLYGONALFACE((5,2,4));\n\
         #25=IFCINDEXEDPOLYGONALFACE((1,4,3));\n\
         #26=IFCINDEXEDPOLYGONALFACE((2,3,4));\n\
         #27=IFCPOLYGONALFACESET(#20,.T.,(#21,#22,#23,#24,#25,#26),$);\n\
         #13=IFCSHAPEREPRESENTATION(#5,'Body','Tessellation',(#27));\n\
         #14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n\
         #50=IFCWALL('3vB2YO$MX4xv5uCqZZG05x',$,'Wall',$,$,#12,#14,$,$);\n\
         #69=IFCOPENINGELEMENT('1vB2YO$MX4xv5uCqZZG05y',$,'Opening',$,$,#12,$,$,.OPENING.);\n\
         #70=IFCRELVOIDSELEMENT('2vB2YO$MX4xv5uCqZZG05z',$,$,$,#50,#69);\n\
         #71=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Kx4pYK9H0ZeOpkMtWj8Hy',$,$,$,(#50),#10);\n\
         ENDSEC;\n\
         END-ISO-10303-21;\n"
    )
}

#[test]
fn small_volume_void_host_enforces_strict_relative_volume_limit() {
    let expected_vol: f64 = (0.01 * 0.01 * 0.001) / 6.0;

    // |V| = 1.667e-8 m^3; apex_z = 1e-8 m gives |dV| = 1.667e-13 m^3 < 1e-12
    // but 1e-5 relative drift (10x the 1e-6 limit), while area drift is
    // 4.52e-7 <= 1e-6. Escalation must reject it and keep the 5-triangle
    // index-only fallback rather than adopting a 1e-5 volume shift.
    let reject_ifc = small_tetrahedron_void_host_ifc(1.0e-8);
    // |V| = 1.667e-8 m^3; apex_z = 5e-10 m gives |dV| = 8.333e-15 m^3
    // (5e-7 relative drift, within 1e-6 * |V|). Escalation must adopt the
    // 6-triangle strictly paired repair.
    let adopt_ifc = small_tetrahedron_void_host_ifc(5.0e-10);

    for local_frame in [false, true] {
        for (expect_adopted, ifc, tag) in [
            (false, reject_ifc.as_str(), "small_volume_reject_1e-5"),
            (true, adopt_ifc.as_str(), "small_volume_adopt_5e-7"),
        ] {
            let index = build_entity_index(ifc);
            let mut decoder = EntityDecoder::with_index(ifc, index);
            let scale = GeometryRouter::with_units(ifc, &mut decoder).unit_scale();
            let voids = void_index_from_content(ifc, &mut decoder);
            let wall = decoder.decode_by_id(WALL_ID).expect("decode wall");
            let router = GeometryRouter::with_scale_and_local_frame(scale, local_frame);

            let merged = router
                .process_element_with_voids(&wall, &mut decoder, &voids)
                .expect("process merged small-volume void host");
            let styled = router
                .process_element_with_submeshes_and_voids(&wall, &mut decoder, &voids)
                .expect("process styled small-volume void host")
                .into_combined_mesh();

            for (mode, mesh) in [("merged", merged), ("styled", styled)] {
                let label = format!("{tag} ({mode}, local_frame={local_frame})");
                let ledger = EdgeLedger::build_raw(
                    &mesh.positions,
                    &mesh.indices,
                    VertexKey::BitsZeroFolded,
                    Degenerate::Reject,
                );
                if expect_adopted {
                    assert_eq!(
                        mesh.triangle_count(),
                        6,
                        "{label}: expected 6-triangle repaired mesh",
                    );
                    assert!(
                        !ledger.is_empty() && ledger.strictly_paired(),
                        "{label}: expected strictly paired repair, got rejected={} unbalanced={} defects={}",
                        ledger.rejected(),
                        ledger.unbalanced().count(),
                        ledger.undirected_defects(),
                    );
                    let vol = signed_volume(&mesh.positions, &mesh.indices);
                    assert!(
                        (vol - expected_vol).abs() <= 1.0e-6 * expected_vol,
                        "{label}: volume drift exceeded 1e-6: got {vol:.12e}, expected {expected_vol:.12e}",
                    );
                } else {
                    assert_eq!(
                        mesh.triangle_count(),
                        5,
                        "{label}: expected 5-triangle index-only fallback when relative volume drift exceeds 1e-6",
                    );
                    assert!(
                        !ledger.directed_closed(),
                        "{label}: escalation must not adopt a 1e-5 relative volume drift",
                    );
                }
            }
        }
    }
}

fn assert_corpus_host_closed(
    frame: &ModelFrame<'_>,
    voids: &rustc_hash::FxHashMap<u32, Vec<u32>>,
    host_id: u32,
    model: &str,
) -> Mesh {
    let mut decoder = frame.decoder();
    let entity = decoder.decode_by_id(host_id).expect("decode corpus host");
    let router = frame.router(&mut decoder);
    let mesh = router
        .process_element_with_voids(&entity, &mut decoder, voids)
        .expect("cut corpus host");
    assert!(!mesh.indices.is_empty(), "{model} #{host_id}: empty mesh");
    let exact = EdgeLedger::build_raw(
        &mesh.positions,
        &mesh.indices,
        VertexKey::BitsZeroFolded,
        Degenerate::SkipTriangle,
    );
    assert!(
        !exact.is_empty() && exact.directed_closed(),
        "{model} #{host_id}: exact open edges = {}",
        exact.unbalanced().count(),
    );
    let grid = EdgeLedger::build_raw(
        &mesh.positions,
        &mesh.indices,
        VertexKey::GridMul(1.0e3),
        Degenerate::SkipTriangle,
    );
    assert!(
        !grid.is_empty() && grid.directed_closed(),
        "{model} #{host_id}: 1mm-grid open edges = {}",
        grid.unbalanced().count(),
    );
    mesh
}

#[test]
fn issue_098_walls_with_openings_stay_closed() {
    let content = ifc_lite_testkit::fixture_text_or_skip!(
        "ara3d/ISSUE_098_R8_F1_MAB_AR_M3_XX_XXX_MO_7000.IFC"
    );
    let frame = ModelFrame::new(&content);
    let mut decoder = frame.decoder();
    let voids = void_index_from_content(content.as_str(), &mut decoder);
    for host_id in [1_016_983, 1_017_574, 1_711_803, 557_264] {
        assert_corpus_host_closed(&frame, &voids, host_id, "ISSUE_098");
    }
}

#[test]
fn rvt01_walls_with_openings_stay_closed() {
    let content = ifc_lite_testkit::fixture_text_or_skip!("various/rvt01.ifc");
    let frame = ModelFrame::new(&content);
    let mut decoder = frame.decoder();
    let voids = void_index_from_content(content.as_str(), &mut decoder);
    for host_id in [7_295, 11_627, 12_449, 37_455, 7_403] {
        let mesh = assert_corpus_host_closed(&frame, &voids, host_id, "rvt01");
        if host_id == 12_449 {
            // Regression guard (#14763 / b-2485): must not drop from 98 to 92
            // triangles or inflate strict 1 mm multiplicity from 2 to 12 via a
            // degraded no-cut re-tessellation.
            assert!(
                mesh.triangle_count() >= 98,
                "rvt01 #12449: expected >= 98 triangles, got {}",
                mesh.triangle_count(),
            );
            let exact = EdgeLedger::build_raw(
                &mesh.positions,
                &mesh.indices,
                VertexKey::BitsZeroFolded,
                Degenerate::Reject,
            );
            let exact_defects = exact.multiplicity_defects();
            assert!(
                !exact.rejected()
                    && exact.directed_closed()
                    && exact_defects.over_used <= 2
                    && exact_defects.same_direction == 0,
                "rvt01 #12449: exact multiplicity regressed: rejected={} defects={exact_defects:?}",
                exact.rejected(),
            );
            let grid = EdgeLedger::build_raw(
                &mesh.positions,
                &mesh.indices,
                VertexKey::GridMul(1.0e3),
                Degenerate::SkipTriangle,
            );
            let defects = grid.multiplicity_defects();
            assert!(
                defects.over_used <= 2 && defects.same_direction == 0,
                "rvt01 #12449: 1mm multiplicity defects regressed: {defects:?}",
            );
        }
    }
}
