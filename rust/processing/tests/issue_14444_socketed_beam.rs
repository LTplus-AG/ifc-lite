// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #14444: a 300 x 450 x 5395 mm beam minus two 60 x 60 mm sockets with
//! 2 mm corner radius. The boolean is closed, but its faces meet along rows of
//! points a few micrometres apart; the source cleanup dropped the triangles
//! between them and the final mesh had 153 unmatched edges (156 with the local
//! vertex frame). Keeping those triangles instead closed the exact mesh and
//! repeated edges at the winding pass's 10 µm merge, so both are checked here.
//!
//! The wasm leg is `packages/wasm/test/socketed-beam.test.mjs`.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::GeometryRouter;
use ifc_lite_processing::element::{
    produce_element_meshes, ElementJobKind, ElementMeshJob, MeshProductionContext,
    MeshProductionOptions,
};
use ifc_lite_processing::{process, process_geometry, Batching, MeshData, ProcessingRequest, ProcessingSink};
use ifc_lite_testkit::mesh::signed_volume;
use rustc_hash::FxHashMap;

const BEAM: u32 = 15;
const FIXTURE: &str = include_str!("fixtures/issue_14444_socketed_beam.ifc");
const LOCATION: &str = "#90=IFCCARTESIANPOINT((17810.,23860.,4275.));";

/// The beam as authored, below the 1 km rebase threshold, and at national grid
/// coordinates.
fn placements() -> [(&'static str, String); 3] {
    assert!(FIXTURE.contains(LOCATION), "the fixture's beam placement line");
    let at = |p: &str| FIXTURE.replace(LOCATION, &format!("#90=IFCCARTESIANPOINT(({p}));"));
    [
        ("as authored", FIXTURE.to_owned()),
        ("600 m out", at("417810.,623860.,404275.")),
        ("national grid", at("2600017810.,1200023860.,404275.")),
    ]
}

/// Box minus the two sockets, in m3: each socket is a 60 mm square without its
/// four rounded corners. The arcs are meshed as chords, which cut less, so the
/// authored volume is a lower bound within the chord error.
fn authored_volume() -> f64 {
    let socket = 0.06 * 0.06 - (4.0 - std::f64::consts::PI) * 0.002 * 0.002;
    0.3 * 0.45 * 5.395 - 2.0 * socket * 0.45
}

fn assert_closed(meshes: &[MeshData], what: &str) {
    let beam: Vec<&MeshData> = meshes.iter().filter(|m| m.express_id == BEAM).collect();
    assert_eq!(beam.len(), 1, "{what}: one beam mesh");
    let (positions, indices) = (&beam[0].positions, &beam[0].indices);
    let paired = |key| EdgeLedger::build_raw(positions, indices, key, Degenerate::Reject).strictly_paired();
    assert!(!indices.is_empty(), "{what}: the beam has triangles");
    assert!(
        paired(VertexKey::BitsZeroFolded),
        "{what}: {} of the edges are unmatched or repeated",
        EdgeLedger::build_raw(positions, indices, VertexKey::BitsZeroFolded, Degenerate::SkipEdge)
            .undirected_defects()
    );
    // The winding pass's merge, on stored positions as that pass reads them.
    let merged = EdgeLedger::build_raw(positions, indices, VertexKey::GridMul(1.0e5), Degenerate::SkipEdge);
    assert!(merged.strictly_paired(), "{what}: edges repeat at the 10 µm merge");
    let (volume, expected) = (signed_volume(positions, indices), authored_volume());
    assert!(
        (volume - expected).abs() / expected < 5.0e-5,
        "{what}: expected {expected:.6} m3, got {volume:.6} m3"
    );
}

/// The beam through the element producer every path shares, with an explicit
/// vertex frame: `false` is the native default, `true` the wasm default.
fn in_frame(content: &str, local_frame: bool, rtc: (f64, f64, f64)) -> Vec<MeshData> {
    let index = std::sync::Arc::new(build_entity_index(content));
    let mut decoder = EntityDecoder::with_arc_index(content.as_bytes(), index);
    let mut router = GeometryRouter::with_scale_and_local_frame(1.0e-3, local_frame);
    router.set_rtc_offset(rtc);
    decoder.seed_unit_scales(router.unit_scale(), 1.0);
    let (voids, styles, colours, materials, textures) = (
        FxHashMap::default(),
        FxHashMap::default(),
        FxHashMap::default(),
        FxHashMap::default(),
        FxHashMap::default(),
    );
    let context = MeshProductionContext {
        void_index: &voids,
        geometry_style_index: &styles,
        indexed_colour_full: &colours,
        element_material_colors: &materials,
        texture_index: &textures,
        site_local_rotation: None,
    };
    let entity = decoder.decode_by_id(BEAM).expect("the beam decodes");
    let job = ElementMeshJob {
        id: BEAM,
        ifc_type: entity.ifc_type.clone(),
        entity: &entity,
        kind: ElementJobKind::Product,
        element_color: None,
        metadata: None,
    };
    produce_element_meshes(&job, &context, &MeshProductionOptions::default(), &mut decoder, &router).meshes
}

#[test]
fn issue_14444_socketed_beam_ends_closed_in_both_vertex_frames() {
    for (place, content) in placements() {
        let rtc = match place {
            "national grid" => (2_600_000.0, 1_200_000.0, 400.0),
            _ => (0.0, 0.0, 0.0),
        };
        for local_frame in [false, true] {
            assert_closed(&in_frame(&content, local_frame, rtc), &format!("{place}, local frame {local_frame}"));
        }
    }
}

#[test]
fn issue_14444_socketed_beam_ends_closed_in_the_native_pass_and_its_stream() {
    #[derive(Default)]
    struct Batches(Vec<MeshData>);
    impl ProcessingSink for Batches {
        fn on_batch(&mut self, meshes: &[MeshData], _processed: usize, _total: usize) {
            self.0.extend_from_slice(meshes);
        }
    }
    for (place, content) in placements() {
        assert_closed(&process_geometry(&content).meshes, &format!("{place}, full pass"));
        let mut batches = Batches::default();
        let request = ProcessingRequest::default().batching(Batching::new(1, 1)).retain_meshes(false);
        process(content.as_bytes(), &request, &mut batches);
        assert_closed(&batches.0, &format!("{place}, streamed"));
    }
}
