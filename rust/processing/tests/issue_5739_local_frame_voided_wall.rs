// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #5739: with per-element local frames on (the wasm and viewer
//! default), a plan-rotated voided wall came back open while the world frame
//! cut it closed. Two wall-frame decisions read vertex precision in the frame
//! the vertices are stored in: the closure test that gates the #5635 snap
//! retry ran before rotate-back and degenerate cleanup, and the snap
//! tolerance came from local-frame bounds. Both are now frame-invariant.
//!
//! The analytic prism cut's weld was also sized by the stored magnitude: in the
//! local frame the 61° wall kept 64 hairline seams (vertices a few world f32
//! ulps apart, plus T-junctions) that its emit gate tolerates, where the world
//! frame declined the cut and closed the wall another way. A local-frame cut
//! that is accepted still open is now re-welded at the world quantum and its
//! T-junctions split, kept only if that closes it strictly.
//!
//! The wall is #5635's (`common::wall_frame_seams`). Both vertex frames are
//! chosen by an explicit router policy rather than the process-global
//! env/override.

mod common;

use common::wall_frame_seams::{
    authored_volume, signed_volume, unpaired_directed_edges, wall_ifc, HEIGHT, RUN, WINDOWS,
};
use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::GeometryRouter;
use ifc_lite_processing::element::{
    produce_element_meshes, ElementJobKind, ElementMeshJob, MeshProductionContext,
    MeshProductionOptions,
};
use ifc_lite_processing::MeshData;
use rustc_hash::FxHashMap;

/// The leaf through the single production path (`produce_element_meshes`)
/// with an explicit vertex-frame policy: `false` is the native default (world
/// coordinates; only the plan-rotated wall-frame cut still hands its leaf back
/// about the leaf centre), `true` stores every leaf relative to a per-element
/// origin (the wasm default).
fn leaf_in_frame(plan_deg: f64, local_frame: bool) -> MeshData {
    let content = wall_ifc(plan_deg);
    let index = std::sync::Arc::new(build_entity_index(&content));
    let mut decoder = EntityDecoder::with_arc_index(content.as_bytes(), index);
    let router = GeometryRouter::with_scale_and_local_frame(1e-3, local_frame);
    decoder.seed_unit_scales(router.unit_scale(), 1.0);
    let openings: Vec<u32> = (0..WINDOWS as u32).map(|i| 1012 + 20 * i).collect();
    let void_index: FxHashMap<u32, Vec<u32>> = [(100, openings)].into_iter().collect();
    let (styles, colours, materials, textures) =
        (FxHashMap::default(), FxHashMap::default(), FxHashMap::default(), FxHashMap::default());
    let ctx = MeshProductionContext {
        void_index: &void_index,
        geometry_style_index: &styles,
        indexed_colour_full: &colours,
        element_material_colors: &materials,
        texture_index: &textures,
        site_local_rotation: None,
    };
    let entity = decoder.decode_by_id(100).expect("wall entity decodes");
    let job = ElementMeshJob {
        id: 100,
        ifc_type: entity.ifc_type.clone(),
        entity: &entity,
        kind: ElementJobKind::Product,
        element_color: None,
        metadata: None,
    };
    let opts = MeshProductionOptions::default();
    let mut meshes = produce_element_meshes(&job, &ctx, &opts, &mut decoder, &router).meshes;
    assert_eq!(meshes.len(), 1, "{plan_deg}°: one leaf mesh");
    meshes.pop().expect("wall mesh")
}

fn assert_leaf_closed(leaf: &MeshData, what: &str) {
    let open = unpaired_directed_edges(&leaf.positions, &leaf.indices);
    let volume = signed_volume(&leaf.positions, &leaf.indices);
    let expected = authored_volume();
    assert_eq!(
        open,
        0,
        "{what}: redundant openings must leave the rotated leaf closed ({} tris, {volume:.6} m^3)",
        leaf.indices.len() / 3
    );
    assert!(
        (volume - expected).abs() / expected < 5e-4,
        "{what}: the openings only re-cut the voids; expected {expected:.6} m^3, got {volume:.6} m^3"
    );
}

/// The wall placement's location (`#42`), in file millimetres.
const WALL_ORIGIN: [f64; 3] = [44_700.0, 73_115.0, 13_340.0];

/// The leaf's centre in world metres: the placement origin plus half the run
/// along the plan-rotated wall axis and half the height (the leaf is centred
/// on the wall's y = 0).
fn leaf_centre(plan_deg: f64) -> [f64; 3] {
    let (s, c) = plan_deg.to_radians().sin_cos();
    let half = RUN / 2.0;
    [
        WALL_ORIGIN[0] + half * c,
        WALL_ORIGIN[1] + half * s,
        WALL_ORIGIN[2] + HEIGHT / 2.0,
    ]
    .map(|mm| mm * 1e-3)
}

/// The origin contract (`MeshData::origin`: world = `origin + position`) in
/// both frames: the leaf's world bounds, rebuilt from its origin, centre on
/// the authored leaf. Under the per-element local frame the origin IS that
/// centre and the stored positions are element-small. A frame that dropped or
/// double-applied the origin moves the rebuilt centre by tens of metres, and
/// the closure/volume checks below cannot see that: both are translation
/// invariant.
fn assert_leaf_origin(leaf: &MeshData, plan_deg: f64, local_frame: bool, what: &str) {
    let want = leaf_centre(plan_deg);
    let (lo, hi) = ifc_lite_testkit::mesh::bbox(&leaf.positions);
    let world_centre: [f64; 3] =
        std::array::from_fn(|k| leaf.origin[k] + (lo[k] as f64 + hi[k] as f64) / 2.0);
    assert!(
        (0..3).all(|k| (world_centre[k] - want[k]).abs() < 1e-3),
        "{what}: origin {:?} + stored bounds centre on {world_centre:?}, want the leaf centre {want:?}",
        leaf.origin
    );
    if local_frame {
        assert!(
            (0..3).all(|k| (leaf.origin[k] - want[k]).abs() < 1e-3),
            "{what}: the local frame stores the leaf about its centre {want:?}, origin {:?}",
            leaf.origin
        );
    }
}

const PLAN_ANGLES: [f64; 8] = [-34.3, -12.0, 17.0, 29.0, 41.0, 61.0, 73.3, 133.0];

/// The full plan-angle sweep, in both vertex frames. `issue_5635` runs only
/// its two end-to-end angles through `process_geometry`; this is the one
/// place each 13-opening cut runs per frame.
#[test]
fn leaf_stays_closed_in_world_and_local_vertex_frames_5739() {
    for local_frame in [false, true] {
        for deg in std::iter::once(0.0).chain(PLAN_ANGLES) {
            let what = format!("{deg}°, local_frame={local_frame} (#5739)");
            let leaf = leaf_in_frame(deg, local_frame);
            assert_leaf_origin(&leaf, deg, local_frame, &what);
            assert_leaf_closed(&leaf, &what);
        }
    }
}
