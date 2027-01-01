// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! EDGE-WASM-18 (#8341): the grouping and template selection the native
//! finalize and the browser batch both call.

use super::*;
use ifc_lite_geometry::InstanceMeta;

fn occurrence(express_id: u32, rep_identity: u128) -> RawInstanceOccurrence {
    RawInstanceOccurrence {
        express_id,
        ifc_type: "IfcFlowFitting".to_string(),
        global_id: None,
        name: None,
        presentation_layer: None,
        color: [1.0; 4],
        rep_identity,
        world_transform: [0.0; 16],
        geometry_item_id: None,
    }
}

fn mesh(express_id: u32, positions: Vec<f32>, rep_identity: u128, instanceable: bool) -> MeshData {
    let indices = if positions.is_empty() { Vec::new() } else { vec![0, 0, 0] };
    MeshData::new(express_id, "IfcWall".to_string(), positions, Vec::new(), indices, [1.0; 4])
        .with_instance(Some(InstanceMeta {
            transform: [0.0; 16],
            local_transform: None,
            canonical_transform: None,
            rep_identity,
            instanceable,
        }))
}

/// Groups ascend by rep regardless of arrival order, and each group keeps
/// its occurrences in arrival order (not sorted by express id).
#[test]
fn groups_ascend_by_rep_and_keep_arrival_order_within() {
    const WIDE: u128 = 1 << 70;
    let raw = vec![
        occurrence(9, 30),
        occurrence(5, 10),
        occurrence(4, WIDE),
        occurrence(1, 30),
        occurrence(7, 10),
        occurrence(3, 2),
    ];
    let groups: Vec<(u128, Vec<u32>)> = group_occurrences_by_rep(raw)
        .into_iter()
        .map(|(rep, occs)| (rep, occs.iter().map(|o| o.express_id).collect()))
        .collect();
    assert_eq!(groups, vec![(2, vec![3]), (10, vec![5, 7]), (30, vec![9, 1]), (WIDE, vec![4])]);
}

/// The template is the FIRST non-empty, instanceable mesh per rep: an empty
/// mesh and an un-instanceable one ahead of it are skipped, and a later
/// candidate for the same rep never displaces it. `info` sees positions in
/// the iterated sequence.
#[test]
fn the_first_non_empty_instanceable_mesh_is_the_template() {
    let meshes = [
        mesh(1, Vec::new(), 10, true),
        mesh(2, vec![0.0; 3], 10, false),
        mesh(3, vec![0.0; 3], 10, true),
        mesh(4, vec![0.0; 3], 10, true),
        mesh(5, vec![0.0; 3], 20, true),
    ];
    let picked = index_templates_by_rep(meshes.iter(), |i, m| (i, m.express_id));
    assert_eq!(picked.len(), 2);
    assert_eq!(picked[&10], (2, 3));
    assert_eq!(picked[&20], (4, 5));
    assert!(index_templates_by_rep(&meshes[..2], |i, _| i).is_empty());
}

mod orphan_recovery_tests {
    //! #2985. The orphan branch is the ONE path here that emits no
    //! [`InstanceRecord`], so it is the one place the item id cannot ride the
    //! record and has to ride the recovered `MeshData` instead. Left unwired it
    //! would fail silently: a consumer cannot tell "this occurrence lost its id"
    //! from "this geometry has no item", which is exactly how the id was being
    //! dropped before.
    use super::*;
    use std::sync::{Arc, Mutex};

    const REP: u128 = 4242;
    const ITEM_ID: u32 = 4638;

    fn orphan_occurrence(express_id: u32, geometry_item_id: Option<u32>) -> RawInstanceOccurrence {
        RawInstanceOccurrence {
            express_id,
            ifc_type: "IfcFlowFitting".to_string(),
            global_id: None,
            name: None,
            presentation_layer: None,
            color: [1.0, 1.0, 1.0, 1.0],
            rep_identity: REP,
            world_transform: [
                1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
            ],
            geometry_item_id,
        }
    }

    fn cache_with_source() -> ifc_lite_geometry::SharedMappedItemCache {
        let mut source = ifc_lite_geometry::Mesh::new();
        source.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        source.normals = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
        source.indices = vec![0, 1, 2];
        let map: FxHashMap<u32, Arc<ifc_lite_geometry::Mesh>> =
            [(REP as u32, Arc::new(source))].into_iter().collect();
        Arc::new(Mutex::new(map))
    }

    /// `source` placed at each of `worlds` (copies #2, #3, ...) by [`finalize_instances`].
    /// Template #1 is singular, so a copy can only come from the cached source or
    /// from an earlier copy: the records, and every mesh but the template.
    fn copies_from_source(
        source: &ifc_lite_geometry::Mesh,
        worlds: &[[f64; 16]],
        rtc: [f64; 3],
    ) -> (Vec<InstanceRecord>, Vec<MeshData>) {
        let mut singular = orphan_occurrence(1, None).world_transform;
        singular[0] = 0.0;
        let template = MeshData::new(
            1,
            "IfcFlowFitting".to_string(),
            vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0].repeat(3),
            vec![0, 1, 2],
            [1.0; 4],
        )
        .with_instance(Some(InstanceMeta {
            transform: singular,
            local_transform: None,
            canonical_transform: None,
            rep_identity: REP,
            instanceable: true,
        }));
        let raw = (2..).zip(worlds).map(|(id, world)| {
            let mut occ = orphan_occurrence(id, None);
            occ.world_transform = *world;
            (occ, StyleSource::Unstyled)
        });
        let cache = Arc::new(Mutex::new(
            [(REP as u32, Arc::new(source.clone()))].into_iter().collect(),
        ));
        let mut meshes = vec![template];
        let (records, _, _) = finalize_instances(raw.collect(), &mut meshes, &cache, rtc);
        (records, meshes.split_off(1))
    }

    /// One copy from the cached source; `None` when it is refused.
    fn copy_from_source(
        source: &ifc_lite_geometry::Mesh,
        world: &[f64; 16],
        rtc: [f64; 3],
    ) -> Option<MeshData> {
        let (records, mut meshes) = copies_from_source(source, &[*world], rtc);
        assert!(records.is_empty(), "a singular template places no copy");
        meshes.pop()
    }

    #[test]
    fn an_orphan_recovered_flat_reports_its_item_id() {
        let mut meshes: Vec<MeshData> = Vec::new();
        let (records, _, recovered_styles) = finalize_instances(
            vec![(orphan_occurrence(7, Some(ITEM_ID)), StyleSource::Style(42))],
            &mut meshes,
            &cache_with_source(),
            [0.0, 0.0, 0.0],
        );

        assert_eq!(recovered_styles, [StyleSource::Style(42)]);
        assert!(records.is_empty(), "an orphan emits no InstanceRecord");
        assert_eq!(meshes.len(), 1, "the orphan must be recovered flat, not dropped");
        assert_eq!(
            meshes[0].geometry_item_id,
            Some(ITEM_ID),
            "the recovered orphan lost the item id the occurrence carried"
        );
        assert_eq!(meshes[0].material_id, None);
    }

    #[test]
    fn an_orphan_with_no_item_stays_absent_rather_than_reporting_zero() {
        let mut meshes: Vec<MeshData> = Vec::new();
        finalize_instances(
            vec![(orphan_occurrence(7, None), StyleSource::Unstyled)],
            &mut meshes,
            &cache_with_source(),
            [0.0, 0.0, 0.0],
        );
        assert_eq!(meshes.len(), 1);
        assert_eq!(meshes[0].geometry_item_id, None);
        assert_eq!(meshes[0].material_id, None);
    }

    #[test]
    fn overflowing_f32_bake_is_refused_in_origin_bake_and_group_fallback_14582() {
        let mut source = ifc_lite_geometry::Mesh::new();
        source.positions = vec![2.0, 0.0, 0.0, 2.0, 1.0, 0.0, 0.0, 1.0, 0.0];
        source.normals = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
        source.indices = vec![0, 1, 2];
        let world = [
            2e38, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
        ];
        assert!(
            copy_from_source(&source, &world, [0.0; 3]).is_none(),
            "f32 overflow (+Inf) must be refused even when transform and origin are finite"
        );

        let map: FxHashMap<u32, Arc<ifc_lite_geometry::Mesh>> =
            [(REP as u32, Arc::new(source))].into_iter().collect();
        let cache = Arc::new(Mutex::new(map));
        let mut occ = orphan_occurrence(9, Some(ITEM_ID));
        occ.world_transform = world;
        let mut meshes: Vec<MeshData> = Vec::new();
        let (records, _, recovered_styles) = finalize_instances(
            vec![(occ, StyleSource::Style(7))],
            &mut meshes,
            &cache,
            [0.0; 3],
        );
        assert!(records.is_empty());
        assert!(
            meshes.is_empty(),
            "orphan fallback must not publish meshes with non-finite f32 vertices"
        );
        assert!(recovered_styles.is_empty());

        // Group isolation: identity template X=±0.001, Y=±2.0, healthy far
        // siblings at X=100_000 m and X=100_000.002 m, plus one overflowing
        // sibling (sy=2e38). The bad sibling is isolated so healthy siblings
        // keep their records / origin-relative 2 mm geometry instead of being
        // collapsed to absolute f32 X=100_000.
        let mut thin = ifc_lite_geometry::Mesh::new();
        thin.positions = vec![
            -0.001, -2.0, 0.0, 0.001, -2.0, 0.0, 0.001, 2.0, 0.0, -0.001, 2.0, 0.0,
        ];
        thin.normals = [0.0, 0.0, 1.0].repeat(4);
        thin.indices = vec![0, 1, 2, 0, 2, 3];
        let thin_cache = Arc::new(Mutex::new(
            [(REP as u32, Arc::new(thin.clone()))].into_iter().collect(),
        ));
        let template = MeshData::new(
            1,
            "IfcFlowFitting".to_string(),
            thin.positions.clone(),
            thin.normals.clone(),
            thin.indices.clone(),
            [1.0; 4],
        )
        .with_instance(Some(InstanceMeta {
            transform: orphan_occurrence(1, None).world_transform,
            local_transform: None,
            canonical_transform: None,
            rep_identity: REP,
            instanceable: true,
        }));
        let mut group_meshes = vec![template];
        let mut far_exact = orphan_occurrence(8, Some(ITEM_ID));
        far_exact.world_transform[3] = 100_000.0;
        let mut far_submm = orphan_occurrence(10, Some(ITEM_ID));
        far_submm.world_transform[3] = 100_000.002;
        let mut bad_occ = orphan_occurrence(9, Some(ITEM_ID));
        bad_occ.world_transform[5] = 2e38;
        let (group_records, _, _) = finalize_instances(
            vec![
                (far_exact, StyleSource::Unstyled),
                (bad_occ, StyleSource::Unstyled),
                (far_submm, StyleSource::Unstyled),
            ],
            &mut group_meshes,
            &thin_cache,
            [0.0; 3],
        );
        // #8 stays instanced against #1 (exact f32 translation 100_000), keeping ±0.001 X.
        assert_eq!(
            group_records.iter().map(|r| r.express_id).collect::<Vec<_>>(),
            vec![8],
            "healthy sibling #8 must keep its InstanceRecord despite bad sibling #9"
        );
        assert_eq!(group_records[0].transform[3], 100_000.0);
        // #10 bakes with origin 100_000.002 so its 2 mm X span stays intact; #9 is refused.
        let ids: Vec<u32> = group_meshes.iter().map(|m| m.express_id).collect();
        assert_eq!(ids, vec![1, 10]);
        let m10 = group_meshes.iter().find(|m| m.express_id == 10).unwrap();
        assert_eq!(m10.origin, [100_000.002, 0.0, 0.0]);
        let (mut lo_x, mut hi_x) = (f64::INFINITY, f64::NEG_INFINITY);
        for p in m10.positions.chunks_exact(3) {
            lo_x = lo_x.min(f64::from(p[0]));
            hi_x = hi_x.max(f64::from(p[0]));
        }
        assert!(
            (hi_x - lo_x - 0.002).abs() < 1e-5,
            "2 mm part must not collapse at X=100_000 m (span={})",
            hi_x - lo_x
        );
    }

    #[test]
    fn huge_translation_anchor_keeps_local_offsets_uncollapsed_14582() {
        let mut source = ifc_lite_geometry::Mesh::new();
        source.positions = vec![-1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        source.normals = [0.0, 0.0, 1.0].repeat(3);
        source.indices = vec![0, 1, 2];
        let cache = Arc::new(Mutex::new(
            [(REP as u32, Arc::new(source.clone()))].into_iter().collect(),
        ));
        let template = MeshData::new(
            1,
            "IfcFlowFitting".to_string(),
            source.positions.clone(),
            source.normals.clone(),
            source.indices.clone(),
            [1.0; 4],
        )
        .with_instance(Some(InstanceMeta {
            transform: orphan_occurrence(1, None).world_transform,
            local_transform: None,
            canonical_transform: None,
            rep_identity: REP,
            instanceable: true,
        }));
        let big_t = (1u64 << 54) as f64;
        let mut far_mirror = orphan_occurrence(2, None);
        far_mirror.world_transform[0] = -1.0;
        far_mirror.world_transform[3] = big_t;
        let mut zero_mirror = orphan_occurrence(3, None);
        zero_mirror.world_transform[0] = -1.0;

        let mut meshes = vec![template];
        let (records, _, _) = finalize_instances(
            vec![
                (far_mirror, StyleSource::Unstyled),
                (zero_mirror, StyleSource::Unstyled),
            ],
            &mut meshes,
            &cache,
            [0.0; 3],
        );
        // Copy #2 at 2^54 must keep local X = ±1 (not collapsed to 0 by (2^54 ± 1) - 2^54).
        let m2 = meshes.iter().find(|m| m.express_id == 2).expect("mirrored anchor #2");
        assert_eq!(m2.origin, [big_t, 0.0, 0.0]);
        let m2_xs: Vec<f32> = m2.positions.chunks_exact(3).map(|p| p[0]).collect();
        assert_eq!(m2_xs, vec![1.0, -1.0, 0.0]);
        // Copy #3 at zero translation must not lose ±1 through #2's 2^54 origin either.
        assert!(records.is_empty(), "#3 at 0 must not expand through a 2^54 origin");
        let m3 = meshes.iter().find(|m| m.express_id == 3).expect("near mirror #3");
        assert_eq!(m3.origin, [0.0, 0.0, 0.0]);
        let m3_xs: Vec<f32> = m3.positions.chunks_exact(3).map(|p| p[0]).collect();
        assert_eq!(m3_xs, vec![1.0, -1.0, 0.0]);
    }

    /// Scaled origin-input rounding (`local X = ±2^-15`, mirror #2 at `Tx = 2^40`,
    /// mirror #3 at `sx = -1024, Tx = 0`): relative `sx = 1024, Tx = -2^50` is exact
    /// f32, so propagating `0.5*f64::EPSILON*world_reach` through `|L|` is required
    /// to reject instancing and keep the `62.5 mm` span at zero (#14582).
    #[test]
    fn scaled_far_origin_input_rounding_rejects_instancing_14582() {
        let half = 2.0_f32.powi(-15);
        let mut source = ifc_lite_geometry::Mesh::new();
        source.positions = vec![-half, 0.0, 0.0, half, 0.0, 0.0, 0.0, 1.0, 0.0];
        source.normals = [0.0, 0.0, 1.0].repeat(3);
        source.indices = vec![0, 1, 2];
        let cache = Arc::new(Mutex::new(
            [(REP as u32, Arc::new(source.clone()))].into_iter().collect(),
        ));
        let template = MeshData::new(
            1,
            "IfcFlowFitting".to_string(),
            source.positions.clone(),
            source.normals.clone(),
            source.indices.clone(),
            [1.0; 4],
        )
        .with_instance(Some(InstanceMeta {
            transform: orphan_occurrence(1, None).world_transform,
            local_transform: None,
            canonical_transform: None,
            rep_identity: REP,
            instanceable: true,
        }));
        let mut far_mirror = orphan_occurrence(2, None);
        far_mirror.world_transform[0] = -1.0;
        far_mirror.world_transform[3] = (1u64 << 40) as f64;
        let mut scaled_mirror = orphan_occurrence(3, None);
        scaled_mirror.world_transform[0] = -1024.0;

        let mut meshes = vec![template];
        let (records, _, _) = finalize_instances(
            vec![
                (far_mirror, StyleSource::Unstyled),
                (scaled_mirror, StyleSource::Unstyled),
            ],
            &mut meshes,
            &cache,
            [0.0; 3],
        );
        assert!(
            records.is_empty(),
            "#3 (sx=-1024 at 0) must not instance against #2 at 2^40 (125 mm input-rounding amplification)"
        );
        let m3 = meshes.iter().find(|m| m.express_id == 3).expect("baked #3");
        assert_eq!(m3.origin, [0.0, 0.0, 0.0]);
        let (mut lo_x, mut hi_x) = (f64::INFINITY, f64::NEG_INFINITY);
        for p in m3.positions.chunks_exact(3) {
            lo_x = lo_x.min(f64::from(p[0]));
            hi_x = hi_x.max(f64::from(p[0]));
        }
        assert!(
            ((hi_x - lo_x) - 0.0625).abs() < 1e-6,
            "62.5 mm span at zero must not collapse (got {})",
            hi_x - lo_x
        );
    }

    /// Original identity template with `Tx = origin = 2^54`, same-side target `Tx = 1`:
    /// rebasing `template.origin` against `t_ref` keeps `origin = [1, 0, 0]` instead of
    /// losing `1 m` to `(1 - 2^54) + 2^54 == 0` (#14582).
    #[test]
    fn far_original_template_fallback_keeps_target_translation_14582() {
        let mut source = ifc_lite_geometry::Mesh::new();
        source.positions = vec![-1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        source.normals = [0.0, 0.0, 1.0].repeat(3);
        source.indices = vec![0, 1, 2];
        let cache = Arc::new(Mutex::new(
            [(REP as u32, Arc::new(source.clone()))].into_iter().collect(),
        ));
        let big_t = (1u64 << 54) as f64;
        let mut orig_world = orphan_occurrence(1, None).world_transform;
        orig_world[3] = big_t;
        let template = MeshData::new(
            1,
            "IfcFlowFitting".to_string(),
            source.positions.clone(),
            source.normals.clone(),
            source.indices.clone(),
            [1.0; 4],
        )
        .with_origin([big_t, 0.0, 0.0])
        .with_instance(Some(InstanceMeta {
            transform: orig_world,
            local_transform: None,
            canonical_transform: None,
            rep_identity: REP,
            instanceable: true,
        }));
        let mut target = orphan_occurrence(2, None);
        target.world_transform[3] = 1.0;

        let mut meshes = vec![template];
        let (records, _, _) = finalize_instances(
            vec![(target, StyleSource::Unstyled)],
            &mut meshes,
            &cache,
            [0.0; 3],
        );
        assert!(records.is_empty(), "#2 at Tx=1 must not instance against Tx=2^54");
        let m2 = meshes.iter().find(|m| m.express_id == 2).expect("baked #2");
        assert_eq!(m2.origin, [1.0, 0.0, 0.0], "target Tx=1 must not cancel to 0");
        let xs: Vec<f32> = m2.positions.chunks_exact(3).map(|p| p[0]).collect();
        assert_eq!(xs, vec![-1.0, 1.0, 0.0]);
    }

    /// RTC subtraction residual must be preserved when rebasing `template.origin`
    /// (#14582): both `(Tx_ref=2^54, RTCx=1, Tx_k=0)` and `(Tx_ref=1, RTCx=Tx_k=2^54)`
    /// on a source triangle in the plane `X = 1` must land on exact target `X`
    /// (`0` and `1` respectively, and `-2` / `-1` under mirror).
    #[test]
    fn rtc_residual_preserved_when_rebasing_far_template_14582() {
        let empty_cache = Arc::new(Mutex::new(FxHashMap::default()));
        let big = (1u64 << 54) as f64;
        let tri_pos = vec![0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
        let tri_nrm = [1.0, 0.0, 0.0].repeat(3);
        let tri_idx = vec![0, 1, 2];

        // Case 1a: Tx_ref = 2^54, RTCx = 1, Tx_k = 0, source X = 1 -> origin_ref = 2^54,
        // desired target post-RTC X = (1 + 0) - 1 = 0 (mirror: (-1 + 0) - 1 = -2).
        let mut ref_w = orphan_occurrence(1, None).world_transform;
        ref_w[3] = big;
        let t1 = MeshData::new(1, "IfcFlowFitting".into(), tri_pos.clone(), tri_nrm.clone(), tri_idx.clone(), [1.0; 4])
            .with_origin([big, 0.0, 0.0])
            .with_instance(Some(InstanceMeta {
                transform: ref_w, local_transform: None, canonical_transform: None,
                rep_identity: REP, instanceable: true,
            }));
        let occ_same = orphan_occurrence(2, None); // Tx_k = 0
        let mut occ_mir = orphan_occurrence(3, None);
        occ_mir.world_transform[0] = -1.0;
        let mut meshes = vec![t1];
        let (_, _, _) = finalize_instances(
            vec![(occ_same, StyleSource::Unstyled), (occ_mir, StyleSource::Unstyled)],
            &mut meshes, &empty_cache, [1.0, 0.0, 0.0],
        );
        let m2 = meshes.iter().find(|m| m.express_id == 2).expect("baked #2");
        assert_eq!(m2.origin[0], 0.0, "Case 1a target X must be 0, not -1");
        let m3 = meshes.iter().find(|m| m.express_id == 3).expect("baked #3");
        assert_eq!(m3.origin[0], -2.0, "Case 1a mirrored target X must be -2");

        // Case 1b: Tx_ref = 1, RTCx = Tx_k = 2^54, source X = 1 -> origin_ref = -2^54 + 2,
        // desired target post-RTC X = (1 + 2^54) - 2^54 = 1 (mirror: -1).
        let mut ref_w2 = orphan_occurrence(1, None).world_transform;
        ref_w2[3] = 1.0;
        let t2 = MeshData::new(1, "IfcFlowFitting".into(), tri_pos, tri_nrm, tri_idx, [1.0; 4])
            .with_origin([-big + 2.0, 0.0, 0.0])
            .with_instance(Some(InstanceMeta {
                transform: ref_w2, local_transform: None, canonical_transform: None,
                rep_identity: REP, instanceable: true,
            }));
        let mut occ_same2 = orphan_occurrence(2, None);
        occ_same2.world_transform[3] = big;
        let mut occ_mir2 = orphan_occurrence(3, None);
        occ_mir2.world_transform[0] = -1.0;
        occ_mir2.world_transform[3] = big;
        let mut meshes2 = vec![t2];
        let (_, _, _) = finalize_instances(
            vec![(occ_same2, StyleSource::Unstyled), (occ_mir2, StyleSource::Unstyled)],
            &mut meshes2, &empty_cache, [big, 0.0, 0.0],
        );
        let m2b = meshes2.iter().find(|m| m.express_id == 2).expect("baked #2b");
        assert_eq!(m2b.origin[0], 1.0, "Case 1b target X must be 1, not 2");
        let m3b = meshes2.iter().find(|m| m.express_id == 3).expect("baked #3b");
        assert_eq!(m3b.origin[0], -1.0, "Case 1b mirrored target X must be -1");
    }

    /// Affine `M_ref = diag(1, 49, 1)` and `M_k = diag(-1, 49, 1)` at `Tx = 2^54`:
    /// 3×3 affine inversion keeps `rel[3,3] == 1.0` so `bake_relative` never falls
    /// into projective addition that collapses `local X = ±0.25` to zero (#14582).
    #[test]
    fn affine_non_unit_scale_mirror_at_huge_translation_keeps_local_offsets_14582() {
        let empty_cache = Arc::new(Mutex::new(FxHashMap::default()));
        let mut ref_w = orphan_occurrence(1, None).world_transform;
        ref_w[5] = 49.0;
        let template = MeshData::new(
            1, "IfcFlowFitting".into(),
            vec![-0.25, 0.0, 0.0, 0.25, 0.0, 0.0, 0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0].repeat(3),
            vec![0, 1, 2],
            [1.0; 4],
        )
        .with_instance(Some(InstanceMeta {
            transform: ref_w, local_transform: None, canonical_transform: None,
            rep_identity: REP, instanceable: true,
        }));
        let big = (1u64 << 54) as f64;
        let mut mir = orphan_occurrence(2, None);
        mir.world_transform[0] = -1.0;
        mir.world_transform[5] = 49.0;
        mir.world_transform[3] = big;

        let mut meshes = vec![template];
        let (records, _, _) = finalize_instances(
            vec![(mir, StyleSource::Unstyled)], &mut meshes, &empty_cache, [0.0; 3],
        );
        assert!(records.is_empty());
        let m2 = meshes.iter().find(|m| m.express_id == 2).expect("baked #2");
        assert_eq!(m2.origin, [big, 0.0, 0.0]);
        let xs: Vec<f32> = m2.positions.chunks_exact(3).map(|p| p[0]).collect();
        assert_eq!(xs, vec![0.25, -0.25, 0.0], "local X = ±0.25 must not collapse to 0");
    }

    /// Empty source cache must never silently drop finite occurrences, including
    /// exact large translations (`Tx = 2^43` with `origin X = 1`) and non-zero RTC (#14582).
    #[test]
    fn empty_cache_never_drops_exact_or_finite_occurrences_14582() {
        let empty_cache = Arc::new(Mutex::new(FxHashMap::default()));
        let big_exact = (1u64 << 43) as f64;
        let rtc = [100.0, 0.0, 0.0];
        let mut ref_w = orphan_occurrence(1, None).world_transform;
        ref_w[3] = 100.0;
        let template = MeshData::new(
            1, "IfcFlowFitting".into(),
            vec![-0.01, 0.0, 0.0, 0.01, 0.0, 0.0, 0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0].repeat(3),
            vec![0, 1, 2],
            [1.0; 4],
        )
        .with_origin([1.0, 0.0, 0.0])
        .with_instance(Some(InstanceMeta {
            transform: ref_w, local_transform: None, canonical_transform: None,
            rep_identity: REP, instanceable: true,
        }));
        let mut occ_exact = orphan_occurrence(2, None);
        occ_exact.world_transform[3] = big_exact + 100.0;
        let mut occ_lossy = orphan_occurrence(3, None);
        occ_lossy.world_transform[3] = (1u64 << 54) as f64 + 100.0;

        let mut meshes = vec![template];
        let (records, _, _) = finalize_instances(
            vec![
                (occ_exact, StyleSource::Unstyled),
                (occ_lossy, StyleSource::Unstyled),
            ],
            &mut meshes, &empty_cache, rtc,
        );
        let has_2 = records.iter().any(|r| r.express_id == 2)
            || meshes.iter().any(|m| m.express_id == 2);
        let has_3 = records.iter().any(|r| r.express_id == 3)
            || meshes.iter().any(|m| m.express_id == 3);
        assert!(has_2, "exact translation Tx=2^43 must never be dropped when cache is empty");
        assert!(has_3, "finite occurrence Tx=2^54 must never be dropped when cache is empty");
        let m2 = meshes.iter().find(|m| m.express_id == 2).expect("baked #2");
        assert_eq!(m2.origin[0], big_exact + 1.0);
        let xs: Vec<f32> = m2.positions.chunks_exact(3).map(|p| p[0]).collect();
        assert_eq!(xs, vec![-0.01, 0.01, 0.0]);
    }

    /// Reference `sx = 49, Tx = 49B` on source origin `(-B, 0, 0)` (unit YZ
    /// triangle, `B = 2^54`, `RTC = 0`) gives template origin `0`; targets
    /// `sx = +1, Tx = +B` (record) and `sx = -1, Tx = -B` (mirrored bake, both
    /// cached and empty-cache) must all reconstruct exact `X = 0`, not `±2 m` (#14582).
    #[test]
    fn scaled_far_cancellation_reconstructs_exact_x_both_signs_14582() {
        let big = (1u64 << 54) as f64;
        let tri_pos = vec![0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
        let tri_nrm = [1.0, 0.0, 0.0].repeat(3);
        let tri_idx = vec![0, 1, 2];
        let mut source = ifc_lite_geometry::Mesh::new();
        source.positions = tri_pos.clone();
        source.normals = tri_nrm.clone();
        source.indices = tri_idx.clone();
        source.origin = [-big, 0.0, 0.0];

        let mut ref_w = orphan_occurrence(1, None).world_transform;
        ref_w[0] = 49.0;
        ref_w[3] = 49.0 * big;
        let mk_template = || {
            MeshData::new(
                1, "IfcFlowFitting".into(), tri_pos.clone(), tri_nrm.clone(), tri_idx.clone(), [1.0; 4],
            )
            .with_instance(Some(InstanceMeta {
                transform: ref_w, local_transform: None, canonical_transform: None,
                rep_identity: REP, instanceable: true,
            }))
        };
        let mut pos_target = orphan_occurrence(2, None);
        pos_target.world_transform[3] = big;
        let mut neg_target = orphan_occurrence(3, None);
        neg_target.world_transform[0] = -1.0;
        neg_target.world_transform[3] = -big;

        let caches = [
            ("cached", Arc::new(Mutex::new([(REP as u32, Arc::new(source))].into_iter().collect()))),
            ("empty", Arc::new(Mutex::new(FxHashMap::default()))),
        ];
        for (label, cache) in caches {
            let mut meshes = vec![mk_template()];
            let (records, _, _) = finalize_instances(
                vec![
                    (pos_target.clone(), StyleSource::Unstyled),
                    (neg_target.clone(), StyleSource::Unstyled),
                ],
                &mut meshes, &cache, [0.0; 3],
            );
            // Check reconstructed world X for both sx=+1 (#2) and sx=-1 (#3).
            for (eid, tag) in [(2, "sx=+1"), (3, "sx=-1")] {
                let recon_xs: Vec<f64> = if let Some(rec) = records.iter().find(|r| r.express_id == eid) {
                    let tmpl = meshes.iter().find(|m| m.express_id == rec.template_express_id).unwrap();
                    let t = rec.transform;
                    tmpl.positions.chunks_exact(3).map(|p| {
                        let (x, y, z) = (
                            f64::from(p[0]) + tmpl.origin[0],
                            f64::from(p[1]) + tmpl.origin[1],
                            f64::from(p[2]) + tmpl.origin[2],
                        );
                        f64::from(t[0]) * x + f64::from(t[1]) * y + f64::from(t[2]) * z + f64::from(t[3])
                    }).collect()
                } else {
                    let m = meshes.iter().find(|m| m.express_id == eid).expect("baked mesh");
                    m.positions.chunks_exact(3).map(|p| f64::from(p[0]) + m.origin[0]).collect()
                };
                assert_eq!(recon_xs.len(), 3);
                for (vi, x) in recon_xs.iter().enumerate() {
                    assert!(
                        x.abs() < 1e-4,
                        "{label} {tag} vertex {vi} reconstructed X={x} (expected 0.0, not ±2 m)"
                    );
                }
            }
        }
    }

    /// Cached source fallback (`49 * 256 * 2^-24 = 0.748 mm > 0.5 mm`) must use
    /// FMA-compensated source products so `(-49) * (-(B+4)) - 49B = 196.0`, not
    /// `256.0` (#14582).
    #[test]
    fn cached_source_fallback_compensates_scaled_origin_product_14582() {
        let big = (1u64 << 54) as f64;
        let tri_pos = vec![0.0, 0.0, 0.0, 256.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        let tri_nrm = [0.0, 0.0, 1.0].repeat(3);
        let tri_idx = vec![0, 1, 2];
        let mut source = ifc_lite_geometry::Mesh::new();
        source.positions = tri_pos.clone();
        source.normals = tri_nrm.clone();
        source.indices = tri_idx.clone();
        source.origin = [-(big + 4.0), 0.0, 0.0];

        let mut ref_w = orphan_occurrence(1, None).world_transform;
        ref_w[3] = big + 4.0;
        let template = MeshData::new(
            1, "IfcFlowFitting".into(), tri_pos, tri_nrm, tri_idx, [1.0; 4],
        )
        .with_instance(Some(InstanceMeta {
            transform: ref_w, local_transform: None, canonical_transform: None,
            rep_identity: REP, instanceable: true,
        }));
        let mut target = orphan_occurrence(2, None);
        target.world_transform[0] = -49.0;
        target.world_transform[3] = -49.0 * big;

        let cache = Arc::new(Mutex::new([(REP as u32, Arc::new(source))].into_iter().collect()));
        let mut meshes = vec![template];
        let (records, _, _) = finalize_instances(
            vec![(target, StyleSource::Unstyled)],
            &mut meshes, &cache, [0.0; 3],
        );
        assert!(records.is_empty(), "mirrored copy must bake, not emit record");
        let baked = meshes.iter().find(|m| m.express_id == 2).expect("baked mesh");
        let x0 = f64::from(baked.positions[0]) + baked.origin[0];
        assert!(
            (x0 - 196.0).abs() < 1e-4,
            "cached source fallback vertex 0 X={x0} (expected 196.0, not 256.0)"
        );
    }

    /// Ill-conditioned linear block (`d = 2^-52`, `L_ref = [[1,1],[1,1+d]]`) must
    /// refine `L_k = [[1.5,1.5],[1,1+d]]` to exact `X = 1.5` (not `2.0`) and
    /// reject un-refinable `L_k = [[1.1,1.1],[1,1+d]]` to canonical source (`1.1`) (#14582).
    #[test]
    fn ill_conditioned_linear_block_refines_or_falls_back_to_source_14582() {
        let d = f64::EPSILON; // 2^-52
        // Source triangle with vertex (1, 0, 0) -> ref maps it to template (1, 1, 0).
        let src_pos = vec![1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
        let src_nrm = [0.0, 0.0, 1.0].repeat(3);
        // Two-sided, so closed: no corner can have been joined, and a larger copy may share it (#14824).
        let src_idx = vec![0, 1, 2, 0, 2, 1];
        let mut source = ifc_lite_geometry::Mesh::new();
        source.positions = src_pos;
        source.normals = src_nrm.clone();
        source.indices = src_idx.clone();

        let cache = Arc::new(Mutex::new([(REP as u32, Arc::new(source))].into_iter().collect()));

        for (a, step, scale_x, shear, expect_record, label) in [
            (1.0_f64, d, 1.5_f64, 0.0_f64, true, "exact_1.5"),
            (1.0_f64, d, 1.1_f64, 0.0_f64, true, "exact_rational_1.1"),
            (1.6_f64, 2.0 * d, 1.1_f64, 0.0_f64, true, "exact_rational_a_1.6"),
            (1.0_f64, d, 1.0_f64, 1e-4_f64, false, "huge_relative_shear_fallback"),
        ] {
            let mut ref_w = orphan_occurrence(1, None).world_transform;
            ref_w[0] = a; ref_w[1] = a;
            ref_w[4] = a; ref_w[5] = a + step;
            let tmpl_pos = vec![a as f32, a as f32, 0.0, a as f32, (a + step) as f32, 0.0, 0.0, 0.0, 1.0];
            let tmpl = MeshData::new(
                1, "IfcFlowFitting".into(), tmpl_pos, src_nrm.clone(), src_idx.clone(), [1.0; 4],
            )
            .with_instance(Some(InstanceMeta {
                transform: ref_w, local_transform: None, canonical_transform: None,
                rep_identity: REP, instanceable: true,
            }));
            let mut target = orphan_occurrence(2, None);
            target.world_transform[0] = a * scale_x; target.world_transform[1] = a * scale_x + shear;
            target.world_transform[4] = a; target.world_transform[5] = a + step;
            let mut meshes = vec![tmpl];
            let (records, _, _) = finalize_instances(
                vec![(target, StyleSource::Unstyled)],
                &mut meshes, &cache, [0.0; 3],
            );
            assert_eq!(
                !records.is_empty(),
                expect_record,
                "{label}: expected record={expect_record}, got {} records",
                records.len()
            );
            let x0 = if let Some(rec) = records.iter().find(|r| r.express_id == 2) {
                let tmpl = meshes.iter().find(|m| m.express_id == rec.template_express_id).unwrap();
                let t = rec.transform;
                let (x, y, z) = (
                    f64::from(tmpl.positions[0]) + tmpl.origin[0],
                    f64::from(tmpl.positions[1]) + tmpl.origin[1],
                    f64::from(tmpl.positions[2]) + tmpl.origin[2],
                );
                f64::from(t[0]) * x + f64::from(t[1]) * y + f64::from(t[2]) * z + f64::from(t[3])
            } else {
                let m = meshes.iter().find(|m| m.express_id == 2).expect("baked mesh");
                f64::from(m.positions[0]) + m.origin[0]
            };
            let expected_x = a * scale_x;
            assert!(
                (x0 - expected_x).abs() < 1e-4,
                "{label}: reconstructed X={x0} (expected {expected_x}, not 2.0)"
            );
        }
    }

    /// Exact mirror at `±1e308` (`RTC = 0`, source `X = -1e308`, ref `sx = 1,
    /// Tx = 1e308`, target `sx = -1, Tx = -1e308`) must not overflow `mag` or
    /// drop the copy with an empty cache (#14582).
    #[test]
    fn huge_exact_mirror_does_not_overflow_mag_or_drop_empty_cache_14582() {
        let huge = 1e308_f64;
        let tri_pos = vec![0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
        let tri_nrm = [1.0, 0.0, 0.0].repeat(3);
        let tri_idx = vec![0, 1, 2];
        let mut ref_w = orphan_occurrence(1, None).world_transform;
        ref_w[3] = huge;
        let template = MeshData::new(
            1, "IfcFlowFitting".into(), tri_pos, tri_nrm, tri_idx, [1.0; 4],
        )
        .with_instance(Some(InstanceMeta {
            transform: ref_w, local_transform: None, canonical_transform: None,
            rep_identity: REP, instanceable: true,
        }));
        let mut target = orphan_occurrence(2, None);
        target.world_transform[0] = -1.0;
        target.world_transform[3] = -huge;

        let empty_cache = Arc::new(Mutex::new(FxHashMap::default()));
        let mut meshes = vec![template];
        let (records, _, _) = finalize_instances(
            vec![(target, StyleSource::Unstyled)],
            &mut meshes, &empty_cache, [0.0; 3],
        );
        assert!(records.is_empty());
        let baked = meshes
            .iter()
            .find(|m| m.express_id == 2)
            .expect("finite exact mirror at ±1e308 must not be dropped");
        for p in baked.positions.chunks_exact(3) {
            let x = f64::from(p[0]) + baked.origin[0];
            assert!(x.abs() < 1e-4, "expected X=0.0, got {x}");
        }

        // With non-zero RTC.x = 1 and template.origin.x = -1, exact target X = -1
        // must also survive empty-cache fallback without norm() overflow (#14582 R9).
        let mut ref_w2 = orphan_occurrence(1, None).world_transform;
        ref_w2[3] = huge;
        let template2 = MeshData::new(
            1,
            "IfcFlowFitting".into(),
            vec![0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
            [1.0, 0.0, 0.0].repeat(3),
            vec![0, 1, 2],
            [1.0; 4],
        )
        .with_origin([-1.0, 0.0, 0.0])
        .with_instance(Some(InstanceMeta {
            transform: ref_w2, local_transform: None, canonical_transform: None,
            rep_identity: REP, instanceable: true,
        }));
        let mut target2 = orphan_occurrence(2, None);
        target2.world_transform[0] = -1.0;
        target2.world_transform[3] = -huge;
        let mut meshes2 = vec![template2];
        let (records2, _, _) = finalize_instances(
            vec![(target2, StyleSource::Unstyled)],
            &mut meshes2, &empty_cache, [1.0, 0.0, 0.0],
        );
        assert!(records2.is_empty());
        let baked2 = meshes2
            .iter()
            .find(|m| m.express_id == 2)
            .expect("±1e308 mirror with RTC=1 must not drop with empty cache");
        for p in baked2.positions.chunks_exact(3) {
            let x = f64::from(p[0]) + baked2.origin[0];
            assert!((x + 1.0).abs() < 1e-4, "expected X=-1.0, got {x}");
        }
    }

    /// Cached source fallback must preserve three-tier cancellation (`2^120`,
    /// `2^60`, `1`) and avoid intermediate `H + H` overflow on `±1e308` (#14582 R9).
    #[test]
    fn cached_source_exact_expansion_and_huge_cancellation_14582() {
        let tri_pos = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        let tri_nrm = [0.0, 0.0, 1.0].repeat(3);
        let tri_idx = vec![0, 1, 2];

        // 1. Three-tier cancellation: A=2^120, B=2^60, origin=(-A,-A,B),
        // rows (-1,1,-1),(0,1,0),(0,0,1), T=(B,A,-B), RTC=(-1,0,0) -> (1,0,0).
        let a = 2.0_f64.powi(120);
        let b = 2.0_f64.powi(60);
        let mut src1 = ifc_lite_geometry::Mesh::new();
        src1.positions = tri_pos.clone();
        src1.normals = tri_nrm.clone();
        src1.indices = tri_idx.clone();
        src1.origin = [-a, -a, b];
        let mut w1 = orphan_occurrence(2, None).world_transform;
        w1[0] = -1.0; w1[1] = 1.0; w1[2] = -1.0; w1[3] = b;
        w1[5] = 1.0; w1[7] = a;
        w1[10] = 1.0; w1[11] = -b;
        let origin1 = copy_from_source(&src1, &w1, [-1.0, 0.0, 0.0])
            .expect("three-tier cached source must succeed")
            .origin;
        assert!(
            (origin1[0] - 1.0).abs() < 1e-9 && origin1[1].abs() < 1e-9 && origin1[2].abs() < 1e-9,
            "expected origin (1, 0, 0), got {origin1:?}"
        );

        // 2. Huge cancelling products: H=1e308, origin=(-H,H,0),
        // rows (-1,-1,0),(0,1,0),(0,0,1), T=(H,-H,0), RTC=0 -> (H,0,0).
        let h = 1e308_f64;
        let mut src2 = ifc_lite_geometry::Mesh::new();
        src2.positions = tri_pos;
        src2.normals = tri_nrm;
        src2.indices = tri_idx;
        src2.origin = [-h, h, 0.0];
        let mut w2 = orphan_occurrence(3, None).world_transform;
        w2[0] = -1.0; w2[1] = -1.0; w2[3] = h;
        w2[5] = 1.0; w2[7] = -h;
        w2[10] = 1.0;
        let origin2 = copy_from_source(&src2, &w2, [0.0; 3])
            .expect("huge cancelling cached source must not overflow H+H")
            .origin;
        assert!(
            origin2[0] == h && origin2[1] == 0.0 && origin2[2] == 0.0,
            "expected origin ({h}, 0, 0), got {origin2:?}"
        );

        // 3. Three-tier template RHS (1 - A + B) must preserve all three signed
        // terms through refinement (both cached and empty cache -> exact X = 1) (#14582 R10).
        let mut ref_w3 = orphan_occurrence(1, None).world_transform;
        ref_w3[0] = 1.0; ref_w3[1] = 1.0; ref_w3[2] = 1.0; ref_w3[3] = a;
        ref_w3[5] = 1.0; ref_w3[7] = -b;
        ref_w3[10] = 1.0; ref_w3[11] = -1.0;
        let mut target_w3 = ref_w3;
        target_w3[10] = -1.0; target_w3[11] = 1.0;
        let mut src3 = ifc_lite_geometry::Mesh::new();
        src3.positions = src2.positions.clone();
        src3.normals = src2.normals.clone();
        src3.indices = src2.indices.clone();
        src3.origin = [-a, b, 1.0];
        let mk_tmpl3 = || {
            MeshData::new(
                1, "IfcFlowFitting".into(), src3.positions.clone(), src3.normals.clone(), src3.indices.clone(), [1.0; 4],
            )
            .with_origin([1.0, 0.0, 0.0])
            .with_instance(Some(InstanceMeta {
                transform: ref_w3, local_transform: None, canonical_transform: None,
                rep_identity: REP, instanceable: true,
            }))
        };
        let mut occ3 = orphan_occurrence(2, None);
        occ3.world_transform = target_w3;
        for (label, cache) in [
            ("cached", Arc::new(Mutex::new([(REP as u32, Arc::new(src3.clone()))].into_iter().collect()))),
            ("empty", Arc::new(Mutex::new(FxHashMap::default()))),
        ] {
            let mut meshes = vec![mk_tmpl3()];
            let (records, _, _) = finalize_instances(
                vec![(occ3.clone(), StyleSource::Unstyled)],
                &mut meshes, &cache, [b, 0.0, 0.0],
            );
            assert!(records.is_empty());
            let baked = meshes.iter().find(|m| m.express_id == 2).expect("baked mesh");
            assert!(
                (baked.origin[0] - 1.0).abs() < 1e-9 && baked.origin[1].abs() < 1e-9 && baked.origin[2].abs() < 1e-9,
                "{label} three-tier template RHS expected origin (1, 0, 0), got {:?}",
                baked.origin
            );
        }

        // 4. Uncombined T - RTC = 2H cancelling against -H - H, and 2*H cancelling
        // against -H - H, must survive both template and cached-source paths (#14582 R10).
        let mut ref_w4 = orphan_occurrence(1, None).world_transform;
        ref_w4[3] = -h; ref_w4[7] = -h;
        let mut target_w4 = orphan_occurrence(2, None).world_transform;
        target_w4[0] = -1.0; target_w4[1] = -1.0; target_w4[3] = h;
        target_w4[5] = 1.0; target_w4[7] = -h;
        let mut src4 = src3.clone();
        src4.origin = [h, h, 0.0];
        let origin4_src = copy_from_source(&src4, &target_w4, [-h, 0.0, 0.0])
            .expect("T-RTC=2H cancelling -H-H must succeed on source path")
            .origin;
        assert!(origin4_src == [0.0, 0.0, 0.0], "expected [0,0,0], got {origin4_src:?}");
        let tmpl4 = MeshData::new(
            1, "IfcFlowFitting".into(), src4.positions.clone(), src4.normals.clone(), src4.indices.clone(), [1.0; 4],
        )
        .with_origin([h, 0.0, 0.0])
        .with_instance(Some(InstanceMeta {
            transform: ref_w4, local_transform: None, canonical_transform: None,
            rep_identity: REP, instanceable: true,
        }));
        let mut occ4 = orphan_occurrence(2, None);
        occ4.world_transform = target_w4;
        let mut meshes4 = vec![tmpl4];
        let empty = Arc::new(Mutex::new(FxHashMap::default()));
        let _ = finalize_instances(vec![(occ4, StyleSource::Unstyled)], &mut meshes4, &empty, [-h, 0.0, 0.0]);
        let baked4 = meshes4.iter().find(|m| m.express_id == 2).expect("template T-RTC=2H must not drop");
        assert!(baked4.origin == [0.0, 0.0, 0.0], "expected [0,0,0], got {:?}", baked4.origin);

        // 5. Row [2, 1, 0, -H] on source (H, -H, 0) -> 2H - H - H = 0 without 2*H overflow.
        let mut src5 = src3;
        src5.origin = [h, -h, 0.0];
        let mut w5 = orphan_occurrence(3, None).world_transform;
        w5[0] = 2.0; w5[1] = 1.0; w5[3] = -h;
        w5[5] = 1.0; w5[7] = h;
        let origin5 = copy_from_source(&src5, &w5, [0.0; 3])
            .expect("2*H cancelling -H-H must not overflow product")
            .origin;
        assert!(origin5 == [0.0, 0.0, 0.0], "expected [0,0,0], got {origin5:?}");

        // 7. Three-tier residual in refinement
        // (f = 1+2^-52, A = f*2^224, d = f*2^-60, P = 2^164+2^113, Q = 2^60, dA = P+Q)
        // must reconstruct exact (1, 0, 0) on both cached and empty cache (#14582 R11).
        let f = 1.0 + f64::EPSILON;
        let a7 = f * 2.0_f64.powi(224);
        let d7 = f * 2.0_f64.powi(-60);
        let p7 = 2.0_f64.powi(164) + 2.0_f64.powi(113);
        let q7 = 2.0_f64.powi(60);
        let mut ref_w7 = orphan_occurrence(1, None).world_transform;
        ref_w7[0] = 1.0; ref_w7[1] = 1.0; ref_w7[2] = d7; ref_w7[3] = -p7;
        ref_w7[5] = 1.0; ref_w7[6] = 1.0; ref_w7[7] = -a7;
        ref_w7[10] = 1.0; ref_w7[11] = -a7;
        let mut target_w7 = orphan_occurrence(2, None).world_transform;
        target_w7[3] = q7;
        target_w7[10] = -1.0; target_w7[11] = a7;
        let mut src7 = src5.clone();
        src7.origin = [1.0, 0.0, a7];
        let mk_tmpl7 = || {
            MeshData::new(
                1, "IfcFlowFitting".into(), src7.positions.clone(), src7.normals.clone(), src7.indices.clone(), [1.0; 4],
            )
            .with_origin([1.0, 0.0, 0.0])
            .with_instance(Some(InstanceMeta {
                transform: ref_w7, local_transform: None, canonical_transform: None,
                rep_identity: REP, instanceable: true,
            }))
        };
        let mut occ7 = orphan_occurrence(2, None);
        occ7.world_transform = target_w7;
        for (label, cache) in [
            ("cached", Arc::new(Mutex::new([(REP as u32, Arc::new(src7.clone()))].into_iter().collect()))),
            ("empty", Arc::new(Mutex::new(FxHashMap::default()))),
        ] {
            let mut meshes = vec![mk_tmpl7()];
            let (records, _, _) = finalize_instances(
                vec![(occ7.clone(), StyleSource::Unstyled)],
                &mut meshes, &cache, [q7, 0.0, 0.0],
            );
            assert!(records.is_empty());
            let baked = meshes.iter().find(|m| m.express_id == 2).expect("baked mesh");
            assert!(
                baked.origin == [1.0, 0.0, 0.0],
                "{label} R10 case 1 expected exact [1,0,0], got {:?}",
                baked.origin
            );
        }

        // 8. u0.x = f64::MAX + 2^971 = 2^1024 overflows
        // intermediate f64 before correction; exact rational solves to [0,0,0] (#14582 R11).
        let a8 = 2.0_f64.powi(1023);
        let m8 = f64::MAX;
        let d8 = f64::EPSILON;
        let mut ref_w8 = orphan_occurrence(1, None).world_transform;
        ref_w8[0] = 1.0; ref_w8[1] = 8.0; ref_w8[2] = d8; ref_w8[3] = -m8;
        ref_w8[5] = 1.0; ref_w8[6] = 1.0; ref_w8[7] = -a8;
        ref_w8[10] = 1.0; ref_w8[11] = -a8;
        let mut target_w8 = orphan_occurrence(2, None).world_transform;
        target_w8[3] = -m8;
        target_w8[10] = -1.0; target_w8[11] = a8;
        let tmpl8 = MeshData::new(
            1, "IfcFlowFitting".into(), src7.positions.clone(), src7.normals.clone(), src7.indices.clone(), [1.0; 4],
        )
        .with_origin([2.0_f64.powi(971), 0.0, 0.0])
        .with_instance(Some(InstanceMeta {
            transform: ref_w8, local_transform: None, canonical_transform: None,
            rep_identity: REP, instanceable: true,
        }));
        let mut occ8 = orphan_occurrence(2, None);
        occ8.world_transform = target_w8;
        let mut meshes8 = vec![tmpl8];
        let _ = finalize_instances(vec![(occ8, StyleSource::Unstyled)], &mut meshes8, &empty, [0.0; 3]);
        let baked8 = meshes8.iter().find(|m| m.express_id == 2).expect("R10 case 2 empty-cache must not drop");
        assert!(baked8.origin == [0.0, 0.0, 0.0], "R10 case 2 expected [0,0,0], got {:?}", baked8.origin);

        // 9. H = 2^1023, source (H, H, 2^-20),
        // row [H, -H, 1, 0], RTC = 0 -> exact X = 2^-20 (not 0). An exact origin is a
        // certain anchor, so an identical second placement is a record on it (#14582 R11).
        let h9 = 2.0_f64.powi(1023);
        let mut src9 = src7;
        src9.positions = vec![0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 2.0];
        src9.origin = [h9, h9, 2.0_f64.powi(-20)];
        let mut w9 = orphan_occurrence(3, None).world_transform;
        w9[0] = h9; w9[1] = -h9; w9[2] = 1.0;
        let (records9, meshes9) = copies_from_source(&src9, &[w9; 2], [0.0; 3]);
        assert_eq!(meshes9.len(), 1, "the second placement needs no mesh");
        assert_eq!(meshes9[0].origin[0], 2.0_f64.powi(-20), "expected exact 2^-20");
        assert_eq!(
            records9.iter().map(|r| (r.express_id, r.template_express_id)).collect::<Vec<_>>(),
            [(3, 2)]
        );

        // 10. 2^60 + 1 does not fit f64, so its origin is uncertain by a metre: the
        // second placement must NOT receive an identity record from it (#14582 R12).
        let mut src9_round = src9;
        src9_round.origin = [2.0_f64.powi(60), 0.0, 1.0];
        let mut w9_round = orphan_occurrence(4, None).world_transform;
        w9_round[2] = 1.0;
        let (records10, meshes10) = copies_from_source(&src9_round, &[w9_round; 2], [0.0; 3]);
        assert!(
            records10.is_empty(),
            "second 2^60 + 1 placement must not reuse uncertain anchor, got {records10:?}"
        );
        assert_eq!(meshes10.iter().map(|m| m.express_id).collect::<Vec<_>>(), [2, 3]);
        assert!(meshes10.iter().all(|m| m.origin[0] == 2.0_f64.powi(60)));

        // 11. Non-affine (projective) transforms must never certify [0;3] error or promote (#14582 R12):
        // m[3] = 2^48, m[15] = 3 -> exact X = 2^48 / 3 (f64 off by 5.208 mm > 0.5 mm).
        let mut proj_src = src9_round.clone();
        proj_src.origin = [0.0; 3];
        let mut proj_w = orphan_occurrence(20, None).world_transform;
        proj_w[3] = 2.0_f64.powi(48);
        proj_w[15] = 3.0;
        let projected = copy_from_source(&proj_src, &proj_w, [0.0; 3])
            .expect("finite projective source bake must still succeed");
        assert!(projected.origin.iter().all(|v| v.is_finite()));
        assert!(projected.instance.is_none(), "a projective copy is never an anchor");
        let id_tmpl = MeshData::new(
            1, "IfcFlowFitting".into(), proj_src.positions.clone(), proj_src.normals.clone(), proj_src.indices.clone(), [1.0; 4],
        )
        .with_instance(Some(InstanceMeta {
            transform: orphan_occurrence(1, None).world_transform,
            local_transform: None, canonical_transform: None,
            rep_identity: REP, instanceable: true,
        }));
        let mut occ11a = orphan_occurrence(20, None);
        occ11a.world_transform = proj_w;
        let mut occ11b = orphan_occurrence(21, None);
        occ11b.world_transform = proj_w;
        let cache11 = Arc::new(Mutex::new([(REP as u32, Arc::new(proj_src.clone()))].into_iter().collect()));
        let mut meshes11 = vec![id_tmpl];
        let (records11, _, _) = finalize_instances(
            vec![(occ11a, StyleSource::Unstyled), (occ11b, StyleSource::Unstyled)],
            &mut meshes11, &cache11, [0.0; 3],
        );
        assert!(records11.is_empty(), "projective copies must not be instanced or promoted, got {records11:?}");
        assert!(meshes11.iter().find(|m| m.express_id == 20).is_some_and(|m| m.instance.is_none()));
        assert!(meshes11.iter().find(|m| m.express_id == 21).is_some_and(|m| m.instance.is_none()));

        // 12. Negative subnormal underflow (-2^-1075 and -2^-1077) preserves -0.0 sign bit (#14582 R12).
        for scale in [-0.5_f64, -0.125_f64] {
            let mut sub_src = proj_src.clone();
            sub_src.origin = [f64::from_bits(1), 0.0, 0.0];
            let mut sub_w = orphan_occurrence(30, None).world_transform;
            sub_w[0] = scale;
            let sub_origin = copy_from_source(&sub_src, &sub_w, [0.0; 3])
                .expect("negative subnormal underflow must succeed")
                .origin;
            assert!(
                sub_origin[0] == 0.0 && sub_origin[0].is_sign_negative(),
                "scale={scale}: expected -0.0, got {:?} (bits={:#x})",
                sub_origin[0], sub_origin[0].to_bits()
            );
        }
    }

    #[test]
    fn empty_indices_nonfinite_normals_and_inf_relative_transform_are_rejected_14582() {
        let bad_empty_idx = MeshData::new(
            1,
            "IfcWall".to_string(),
            vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0].repeat(3),
            Vec::new(),
            [1.0; 4],
        )
        .with_instance(Some(InstanceMeta {
            transform: orphan_occurrence(1, None).world_transform,
            local_transform: None,
            canonical_transform: None,
            rep_identity: REP,
            instanceable: true,
        }));
        let bad_normal = MeshData::new(
            2,
            "IfcWall".to_string(),
            vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
            vec![f32::NAN, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0],
            vec![0, 1, 2],
            [1.0; 4],
        )
        .with_instance(Some(InstanceMeta {
            transform: orphan_occurrence(2, None).world_transform,
            local_transform: None,
            canonical_transform: None,
            rep_identity: REP,
            instanceable: true,
        }));
        assert!(index_templates_by_rep([&bad_empty_idx, &bad_normal], |i, _| i).is_empty());
        let mut meshes = vec![bad_empty_idx, bad_normal];
        let (records, _, _) = finalize_instances(
            vec![(orphan_occurrence(3, None), StyleSource::Unstyled)],
            &mut meshes, &cache_with_source(), [0.0; 3],
        );
        assert!(records.is_empty(), "no copy is placed against a broken template");
        assert_eq!(meshes.iter().map(|m| m.express_id).collect::<Vec<_>>(), [1, 2, 3]);

        let id = orphan_occurrence(1, None).world_transform;
        let mut inf_tx = id;
        inf_tx[3] = 1e39;
        assert!(
            ifc_lite_geometry::instance_rel_row_major_f32(&inf_tx, &id, [0.0; 3]).is_none(),
            "Tx=1e39 narrows to +Inf in f32 and must return None"
        );
    }
}
