// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_core::{build_entity_index, EntityDecoder, IfcSchema};
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{BooleanClippingProcessor, GeometryProcessor, GeometryRouter, TessellationQuality};
use ifc_lite_processing::element::{
    produce_element_meshes, ElementJobKind, ElementMeshJob, MeshProductionContext, MeshProductionOptions,
};
use ifc_lite_processing::MeshData;
use ifc_lite_testkit::mesh::signed_volume;
use rustc_hash::FxHashMap;

// Geometry-only reduction of ISSUE_021_Mini Project. Keep the authored
// profile offsets, arc trims, placements and the order of all nine cuts.
const FIXTURE: &str = include_str!("fixtures/issue_14762_beam.ifc");
const BEAM: u32 = 23211;
const MM_PER_M: f64 = 1000.0;
// NetVolume #23217 in the original export, in cubic metres.
const NET: f64 = 2.351_764_518_172_72;

fn volume(positions: &[f32], indices: &[u32], id: u32) -> f64 {
    let edges = EdgeLedger::build_raw(positions, indices, VertexKey::BitsZeroFolded, Degenerate::Reject);
    assert!(
        !indices.is_empty() && edges.strictly_paired(),
        "#{id} has unpaired or repeated edges"
    );
    signed_volume(positions, indices)
}

#[test]
fn issue_14762_last_cut_preserves_closed_edges_and_removes_the_channel() {
    let mut decoder = EntityDecoder::with_index(FIXTURE, build_entity_index(FIXTURE));
    decoder.seed_unit_scales(MM_PER_M.recip(), 1.0);
    let mut body = |id| {
        let item = decoder.decode_by_id(id).expect("boolean result");
        let mesh = BooleanClippingProcessor::new()
            .process(
                &item,
                &mut decoder,
                &IfcSchema::new(),
                TessellationQuality::default(),
            )
            .expect("cut beam");
        volume(&mesh.positions, &mesh.indices, id) / MM_PER_M.powi(3)
    };
    let before = body(23203);
    let after = body(23207);
    // #23206 crosses the rounded 30 mm square socket #22762. Its four
    // 10 mm corners together replace a 20 mm square with a disk. Only
    // the part of the 12 mm deep channel outside this socket is new.
    let socket = 30.0 * 30.0 - (4.0 - std::f64::consts::PI) * 10.0 * 10.0;
    let removed = (1250.0 * 80.0 - socket) * 12.0 / MM_PER_M.powi(3);
    // Allow two millilitres for arc chords and stored vertex rounding.
    assert!(
        (before - after - removed).abs() < 2.0 / 1_000_000.0,
        "{before} -> {after}"
    );
    assert!((after - NET).abs() < 50.0 / 1_000_000.0, "body volume {after}");
}

fn in_frame(content: &str, local_frame: bool, rtc: (f64, f64, f64)) -> Vec<MeshData> {
    let index = std::sync::Arc::new(build_entity_index(content));
    let mut decoder = EntityDecoder::with_arc_index(content.as_bytes(), index);
    let mut router = GeometryRouter::with_scale_and_local_frame(MM_PER_M.recip(), local_frame);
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
    produce_element_meshes(
        &job,
        &context,
        &MeshProductionOptions::default(),
        &mut decoder,
        &router,
    )
    .meshes
}

#[test]
fn issue_14762_beam_is_closed_in_world_and_own_origin_storage() {
    for local in [false, true] {
        let meshes = in_frame(FIXTURE, local, (0.0, 0.0, 0.0));
        let [mesh] = meshes.as_slice() else {
            panic!("expected one beam in local frame {local}")
        };
        assert_eq!(mesh.express_id, BEAM);
        let actual = volume(&mesh.positions, &mesh.indices, BEAM);
        // The placed beam also has to accommodate world-space f32 rounding.
        assert!(
            (actual - NET).abs() < 100.0 / 1_000_000.0,
            "local={local}, volume={actual}"
        );
    }
}
