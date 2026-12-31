// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for #14833: coplanar face consolidation must not leave
//! closed millimetre boolean items open when sub-millimetre features or
//! multi-metre `f32` rounding defeat the ordinary conform pass.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use ifc_lite_testkit::mesh::signed_volume;

const SOCKETED_BEAM_IFC: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('socketed-beam.ifc','2026-12-22T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#7=IFCUNITASSIGNMENT((#6));
#8=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'Socketed beam',$,$,$,$,(#5),#7);
#9=IFCLOCALPLACEMENT($,#4);
#10=IFCSITE('2HuWnXnmD7ExF2vmEYS7ag',$,'Site',$,$,#9,$,$,.ELEMENT.,$,$,$,$,$);
#11=IFCRELAGGREGATES('1zr0I8kDH1Eu7tOy3a8eE_',$,$,$,#8,(#10));
#12=IFCLOCALPLACEMENT(#9,#91);
#13=IFCSHAPEREPRESENTATION(#5,'Body','CSG',(#38));
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
#15=IFCBEAM('3vB2YO$MX4xv5uCqZZG05x',$,'Beam',$,$,#12,#14,$,$);
#16=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Kx4pYK9H0ZeOpkMtWj8Hy',$,$,$,(#15),#10);
#20=IFCDIRECTION((-1.,0.,0.));
#21=IFCDIRECTION((0.,-1.,0.));
#22=IFCDIRECTION((0.,0.,-1.));
#23=IFCCARTESIANPOINT((0.,0.));
#24=IFCAXIS2PLACEMENT2D(#23,$);
#25=IFCRECTANGLEPROFILEDEF(.AREA.,$,#24,300.,450.);
#26=IFCCARTESIANPOINT((5585.,0.,0.));
#27=IFCAXIS2PLACEMENT3D(#26,#20,#21);
#28=IFCEXTRUDEDAREASOLID(#25,#27,#2,5395.);
#29=IFCROUNDEDRECTANGLEPROFILEDEF(.AREA.,$,#24,60.,60.,2.);
#30=IFCCARTESIANPOINT((300.,0.,275.));
#31=IFCAXIS2PLACEMENT3D(#30,#22,#3);
#32=IFCEXTRUDEDAREASOLID(#29,#31,#2,650.5);
#33=IFCBOOLEANRESULT(.DIFFERENCE.,#28,#32);
#34=IFCCARTESIANPOINT((5500.,0.,275.));
#35=IFCAXIS2PLACEMENT3D(#34,#22,#20);
#36=IFCEXTRUDEDAREASOLID(#29,#35,#2,508.);
#38=IFCBOOLEANRESULT(.DIFFERENCE.,#33,#36);
#90=IFCCARTESIANPOINT((17810.,23860.,4275.));
#91=IFCAXIS2PLACEMENT3D(#90,#2,#92);
#92=IFCDIRECTION((0.,1.,0.));
ENDSEC;
END-ISO-10303-21;"#;

fn shifted_beam_x(dx: f64) -> String {
    SOCKETED_BEAM_IFC
        .replace(
            "#26=IFCCARTESIANPOINT((5585.,0.,0.));",
            &format!("#26=IFCCARTESIANPOINT(({:.1},0.,0.));", 5585.0 + dx),
        )
        .replace(
            "#30=IFCCARTESIANPOINT((300.,0.,275.));",
            &format!("#30=IFCCARTESIANPOINT(({:.1},0.,275.));", 300.0 + dx),
        )
        .replace(
            "#34=IFCCARTESIANPOINT((5500.,0.,275.));",
            &format!("#34=IFCCARTESIANPOINT(({:.1},0.,275.));", 5500.0 + dx),
        )
}

fn authored_beam_volume() -> f64 {
    let socket = 0.06 * 0.06 - (4.0 - std::f64::consts::PI) * 0.002 * 0.002;
    0.3 * 0.45 * 5.395 - 2.0 * socket * 0.45
}

fn assert_strictly_closed(mesh: &Mesh, label: &str) {
    assert!(!mesh.indices.is_empty(), "{label}: empty mesh");
    let exact = EdgeLedger::build_raw(
        &mesh.positions,
        &mesh.indices,
        VertexKey::BitsZeroFolded,
        Degenerate::Reject,
    );
    assert!(
        exact.strictly_paired(),
        "{label}: expected strictly closed mesh, got {} exact undirected defects ({} tris)",
        EdgeLedger::build_raw(
            &mesh.positions,
            &mesh.indices,
            VertexKey::BitsZeroFolded,
            Degenerate::SkipEdge,
        )
        .undirected_defects(),
        mesh.triangle_count()
    );
}

#[test]
fn issue_14833_socketed_beam_item_closes_at_all_nine_positions_deterministically() {
    let expected = authored_beam_volume();
    for dx in [
        -10_000.0, -5_000.0, -2_500.0, -1_000.0, 0.0, 1_000.0, 5_000.0, 10_000.0, 50_000.0,
    ] {
        let content = shifted_beam_x(dx);
        let run = || {
            let mut dec = EntityDecoder::new(&content);
            let router = GeometryRouter::with_units(&content, &mut dec);
            let item = dec.decode_by_id(38).expect("boolean item #38");
            router
                .process_representation_item(&item, &mut dec)
                .expect("boolean item meshes")
        };
        let first = run();
        assert_strictly_closed(&first, &format!("socketed beam dx={dx:.0} mm"));
        let vol = signed_volume(&first.positions, &first.indices);
        assert!(
            (vol - expected).abs() / expected < 5.0e-5,
            "dx={dx:.0} mm: expected {expected:.6} m3, got {vol:.6} m3"
        );
        if dx == -5_000.0 {
            let second = run();
            assert_eq!(first.positions, second.positions, "deterministic positions");
            assert_eq!(first.indices, second.indices, "deterministic indices");
        }
    }
}

#[test]
fn issue_14833_five_corpus_beams_close_at_boolean_item() {
    if let Some(content) = ifc_lite_testkit::fixture_text("ara3d/ISSUE_021_Mini Project.ifc") {
        for (prod_id, item_id, product_also_closed) in [
            (10392u32, 10388u32, true),
            (10513, 10509, true),
            (20558, 20554, false),
            (26352, 26349, false),
        ] {
            let mut dec = EntityDecoder::new(&content);
            let router = GeometryRouter::with_units(&content, &mut dec);
            let item = dec.decode_by_id(item_id).expect("beam boolean item");
            let item_mesh = router
                .process_representation_item(&item, &mut dec)
                .expect("beam item meshes");
            assert_strictly_closed(&item_mesh, &format!("ISSUE_021 #{prod_id} item #{item_id}"));
            if product_also_closed {
                let prod = dec.decode_by_id(prod_id).expect("beam product");
                for local_frame in [false, true] {
                    let r = GeometryRouter::with_scale_and_local_frame(1.0e-3, local_frame);
                    let m = r.process_element(&prod, &mut dec).expect("beam product meshes");
                    assert_strictly_closed(
                        &m,
                        &format!("ISSUE_021 #{prod_id} local_frame={local_frame}"),
                    );
                }
            }
        }
    }
    if let Some(content) =
        ifc_lite_testkit::fixture_text("ara3d/S_Office_Integrated Design Archi.ifc")
    {
        let mut dec = EntityDecoder::new(&content);
        let router = GeometryRouter::with_units(&content, &mut dec);
        let item = dec.decode_by_id(801987).expect("S_Office #801994 item");
        let item_mesh = router
            .process_representation_item(&item, &mut dec)
            .expect("S_Office #801994 item meshes");
        assert_strictly_closed(&item_mesh, "S_Office #801994 item #801987");
    }
}

#[test]
fn issue_14833_mitred_wall_and_s_office_columns_do_not_regress() {
    if let Some(content) = ifc_lite_testkit::fixture_text(
        "ara3d/ISSUE_129_N1540_17_EXE_MOD_448200_02_09_11SMC_IGC_V17.ifc",
    ) {
        let mut dec = EntityDecoder::new(&content);
        let router = GeometryRouter::with_units(&content, &mut dec);
        let wall = dec.decode_by_id(8756).expect("wall #8756");
        let mut voids = rustc_hash::FxHashMap::default();
        voids.insert(8756u32, vec![8779u32]);
        let mesh = router
            .process_element_with_voids(&wall, &mut dec, &voids)
            .expect("wall #8756 with void");
        assert_strictly_closed(&mesh, "ISSUE_129 #8756 + void #8779");
        assert_eq!(mesh.triangle_count(), 12, "ISSUE_129 #8756 keeps 12 consolidated tris");
    }
    if let Some(content) =
        ifc_lite_testkit::fixture_text("ara3d/S_Office_Integrated Design Archi.ifc")
    {
        let mut dec = EntityDecoder::new(&content);
        let router = GeometryRouter::with_units(&content, &mut dec);
        for col_id in [483899u32, 484570, 485462, 493835, 494281, 494727, 495835] {
            let ent = dec.decode_by_id(col_id).expect("S_Office column");
            let mesh = router.process_element(&ent, &mut dec).expect("column meshes");
            let exact = EdgeLedger::build_raw(
                &mesh.positions,
                &mesh.indices,
                VertexKey::BitsZeroFolded,
                Degenerate::SkipEdge,
            )
            .undirected_defects();
            assert!(
                exact <= 44,
                "S_Office column #{col_id} regressed past baseline 44 exact defects: got {exact}"
            );
        }
        // SB-174 beam (#794361) whose step-1 operand #794353 is already closed
        // via raw-if-cleaner must not be re-tessellated into a step-2 regression.
        let sb174 = dec.decode_by_id(794361).expect("S_Office SB-174 #794361");
        let sb174_mesh = router.process_element(&sb174, &mut dec).expect("SB-174 meshes");
        assert!(!sb174_mesh.indices.is_empty(), "S_Office SB-174 #794361 mesh must be non-empty");
        let sb174_exact = EdgeLedger::build_raw(
            &sb174_mesh.positions,
            &sb174_mesh.indices,
            VertexKey::BitsZeroFolded,
            Degenerate::SkipEdge,
        )
        .undirected_defects();
        let sb174_welded = sb174_mesh.welded_by_position(1e-5);
        assert!(
            !sb174_welded.indices.is_empty(),
            "S_Office SB-174 #794361 welded mesh must be non-empty"
        );
        let sb174_w10 = EdgeLedger::build_raw(
            &sb174_welded.positions,
            &sb174_welded.indices,
            VertexKey::BitsZeroFolded,
            Degenerate::SkipEdge,
        )
        .undirected_defects();
        assert!(
            sb174_exact <= 57 && sb174_w10 <= 53,
            "S_Office SB-174 #794361 regressed: exact={sb174_exact} (base 57), welded10um={sb174_w10} (base 53)"
        );
    }
    if let Some(content) = ifc_lite_testkit::fixture_text("ara3d/ISSUE_021_Mini Project.ifc") {
        let mut dec = EntityDecoder::new(&content);
        let router = GeometryRouter::with_units(&content, &mut dec);
        // Beams #20653 and #26256 have raw-closed intermediate steps that tear
        // severely under physical cleanup while retry stays nearly closed (w10=3
        // vs base 16/17). Guard against rejecting that cleaner retry.
        for (beam_id, base_w10) in [(20653_u32, 16_usize), (26256_u32, 17_usize)] {
            let beam = dec.decode_by_id(beam_id).expect("ISSUE_021 beam");
            let mesh = router.process_element(&beam, &mut dec).expect("ISSUE_021 beam meshes");
            assert!(!mesh.indices.is_empty(), "ISSUE_021 beam #{beam_id} mesh must be non-empty");
            let welded = mesh.welded_by_position(1e-5);
            assert!(
                !welded.indices.is_empty(),
                "ISSUE_021 beam #{beam_id} welded mesh must be non-empty"
            );
            let w10 = EdgeLedger::build_raw(
                &welded.positions,
                &welded.indices,
                VertexKey::BitsZeroFolded,
                Degenerate::SkipEdge,
            )
            .undirected_defects();
            assert!(
                w10 <= 3 && w10 < base_w10,
                "ISSUE_021 beam #{beam_id} regressed: welded10um={w10} (expected <= 3, base {base_w10})"
            );
        }
    }
}

/// A thin triangle of the sloped cut covered itself once each way, so three edges had
/// four faces (#14824).
#[test]
fn issue_14824_sloped_wall_cut_has_no_doubled_face() {
    let Some(content) = ifc_lite_testkit::fixture_text(
        "ara3d/ISSUE_129_N1540_17_EXE_MOD_448200_02_09_11SMC_IGC_V17.ifc",
    ) else {
        return;
    };
    let mut dec = EntityDecoder::new(&content);
    let router = GeometryRouter::with_units(&content, &mut dec);
    let item = dec.decode_by_id(272172).expect("clipping item #272172");
    let mesh = router.process_representation_item(&item, &mut dec).expect("clipping item meshes");
    assert_strictly_closed(&mesh, "ISSUE_129 #272180 item #272172");
    let wall = dec.decode_by_id(272180).expect("wall #272180");
    let mesh = router.process_element(&wall, &mut dec).expect("wall #272180 meshes");
    assert_strictly_closed(&mesh, "ISSUE_129 #272180");
}
