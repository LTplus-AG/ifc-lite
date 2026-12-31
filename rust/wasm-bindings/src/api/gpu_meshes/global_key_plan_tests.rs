// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

fn tri(indices: Vec<u32>) -> ifc_lite_processing::MeshData {
    ifc_lite_processing::MeshData::new(1, "IfcWall".into(), vec![11.0, 2.0, 3.0, 12.0, 2.0, 3.0, 11.0, 3.0, 3.0], vec![1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0], indices, [1.0; 4])
}

/// Voided hosts never count; a key needs `gate` members; plan indices follow
/// each key's smallest member id, so job order cannot change them.
#[test]
fn plan_counts_unvoided_members_and_orders_by_first_member() {
    let ids = [5, 3, 9, 4, 7, 8];
    let k = |v: u128| Some(v);
    let keys = [k(1), k(1), k(2), k(1), None, k(2)];
    let voided: FxHashSet<u32> = [4].into_iter().collect();
    let plan = build_key_plan(&ids, &keys, &voided, 2, usize::MAX);
    assert_eq!(plan.keys, 2);
    assert_eq!(plan.job_plan, vec![0, 0, 1, KEY_PLAN_NONE, KEY_PLAN_NONE, 1]);

    let reversed: Vec<u32> = ids.iter().rev().copied().collect();
    let rkeys: Vec<Option<u128>> = keys.iter().rev().copied().collect();
    let rplan = build_key_plan(&reversed, &rkeys, &voided, 2, usize::MAX);
    assert_eq!(rplan.job_plan, plan.job_plan.iter().rev().copied().collect::<Vec<_>>());
    assert_eq!(build_key_plan(&ids, &keys, &voided, 3, usize::MAX).keys, 0, "two unvoided members miss a gate of three");
}

/// Stages double the planned prefix after the first wave and end at the job count.
#[test]
fn plan_stages_double_after_the_first_wave() {
    assert_eq!(key_plan_stages(10_000, 1024), vec![0..1024, 1024..2048, 2048..4096, 4096..8192, 8192..10_000]);
    assert_eq!(key_plan_stages(500, 1024), vec![0..500]);
    assert!(key_plan_stages(0, 1024).is_empty());
}

/// A key is planned from the stage at which its count so far reaches the
/// gate and keeps its index; earlier members stay flat. New keys of a stage
/// follow the earlier ones by smallest member id.
#[test]
fn staged_plan_keeps_indices_and_plans_from_the_crossing_stage() {
    let none = FxHashSet::default();
    let k = |v: u128| Some(v);
    let mut planner = StagedKeyPlanner::new(2);
    // Stage one: key 7 twice (planned), key 8 once (not yet).
    assert_eq!(planner.stage(&[10, 11, 12, 13], &[k(8), k(7), k(7), None], &none), vec![KEY_PLAN_NONE, 0, 0, KEY_PLAN_NONE]);
    // Stage two: key 9 (first member 14) and key 8 (first member 10) cross; key 8 sorts first.
    assert_eq!(planner.stage(&[14, 15, 16, 17, 18], &[k(9), k(9), k(7), k(8), k(9)], &none), vec![2, 2, 0, 1, 2]);
    assert_eq!(planner.keys(), 3);
    // One stage over the same jobs: every member of a planned key, indexed by smallest member id over the model.
    let ids = [10, 11, 12, 13, 14, 15, 16, 17, 18];
    let keys = [k(8), k(7), k(7), None, k(9), k(9), k(7), k(8), k(9)];
    assert_eq!(build_key_plan(&ids, &keys, &none, 2, usize::MAX).job_plan, vec![0, 1, 1, KEY_PLAN_NONE, 2, 2, 1, 0, 2]);
}

/// Two meshes of one plan entry with different topology (a winding flipped
/// by orientation) never share a template key; equal topology always does.
#[test]
fn template_keys_separate_topology_variants_of_one_plan_entry() {
    let a = tri(vec![0, 1, 2]);
    let flipped = tri(vec![0, 2, 1]);
    assert_eq!(template_key(42, 42, 0, &a), template_key(42, 42, 0, &tri(vec![0, 1, 2])));
    assert_ne!(template_key(42, 42, 0, &a), template_key(42, 42, 0, &flipped));
    assert_ne!(template_key(42, 42, 0, &a), template_key(42, 42, 1, &a), "sub-mesh index");
    assert_eq!(template_key(42, 42, 0, &a) >> 32, 42);
    assert_eq!(template_key(content_key_hi(3), 9, 0, &a) >> 32, (KEY_PLAN_TAG | 3) as u64);
    assert!(is_mapped_key_id(1) && !is_mapped_key_id(0) && !is_mapped_key_id(KEY_PLAN_TAG));
}

/// `to_local` inverts the placement: the local template placed by the same
/// matrix lands back on the input positions.
#[test]
fn to_local_inverts_the_placement() {
    let mut m = tri(vec![0, 1, 2]);
    m.origin = [100.0, 0.0, 0.0];
    // W: rotate 90° about z, translate (10, 0, 0).
    let w = [0.0, -1.0, 0.0, 10.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    let l = to_local(&m, &w, [0.0; 3]).expect("invertible");
    for (v, p) in l.positions.chunks_exact(3).zip(m.positions.chunks_exact(3)) {
        let q: [f64; 3] = std::array::from_fn(|k| l.origin[k] + v[k] as f64);
        let placed = [w[0] * q[0] + w[1] * q[1] + w[2] * q[2] + w[3], w[4] * q[0] + w[5] * q[1] + w[6] * q[2] + w[7], q[2]];
        for k in 0..3 {
            assert!((placed[k] - (m.origin[k] + p[k] as f64)).abs() < 1e-5, "{placed:?} vs {p:?}");
        }
    }
    assert!((l.normals[1] + 1.0).abs() < 1e-6, "normals follow Wᵀ: {:?}", l.normals);
    let singular = [0.0; 16];
    assert!(to_local(&m, &singular, [0.0; 3]).is_none());
}

/// A copy finished under a mirroring placement comes back in the order of the
/// shape itself, whatever its normals say, and shares the key of a plain copy of
/// that shape, but not of one whose finished triangles are listed alike.
#[test]
fn to_local_gives_a_mirrored_copy_the_order_of_the_shape() {
    // W: diag(-3, 0.2, 1), over the triangle (0,0,0) (1,0,0) (0,1,0) facing +z.
    let w = [-3.0, 0.0, 0.0, 0.0, 0.0, 0.2, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    let finished = |z: f32| {
        let mut m = ifc_lite_processing::MeshData::new(1, "IfcWall".into(), vec![0.0, 0.0, 0.0, -3.0, 0.0, 0.0, 0.0, 0.2, 0.0], [0.0, 0.0, z].repeat(3), vec![0, 2, 1], [1.0; 4]);
        m.instance = Some(ifc_lite_geometry::InstanceMeta { transform: w, local_transform: None, canonical_transform: None, rep_identity: 7, instanceable: true });
        m
    };
    for z in [1.0, 0.0, -1.0] {
        let l = to_local(&finished(z), &w, [0.0; 3]).expect("invertible");
        assert_eq!(l.indices, vec![0, 1, 2], "normals of {z}");
        assert!((l.positions[3] - l.positions[0] - 1.0).abs() < 1e-6, "{:?}", l.positions);
        assert_eq!(l.normals, [0.0, 0.0, z].repeat(3));
    }
    let mirrored = finished(1.0);
    let mut plain = mirrored.clone();
    plain.instance.as_mut().unwrap().transform[0] = 3.0;
    assert_ne!(template_key(1, 7, 0, &mirrored), template_key(1, 7, 0, &plain));
    plain.indices = vec![0, 1, 2];
    assert_eq!(template_key(1, 7, 0, &mirrored), template_key(1, 7, 0, &plain));
    assert!(same_triangles(&[0, 1, 2], &mirrored.indices, true) && same_triangles(&[0, 1, 2], &plain.indices, false));
    assert!(!same_triangles(&[0, 1, 2], &mirrored.indices, false) && !same_triangles(&[0, 1, 2], &plain.indices, true));
    assert!(!same_triangles(&[0, 1, 2, 0, 2, 3], &plain.indices, false));
}

// #13918. Equal minimum ids must use the entire 128-bit content key as the tie
// breaker across single-stage and multi-stage planning.
#[test]
fn build_key_plan_breaks_min_id_ties_by_full_key() {
    let items = [Some(u128::MAX), Some(1), Some(1u128 << 64)];
    let plan = build_key_plan(&[7, 7, 7], &items, &FxHashSet::default(), 1, usize::MAX);
    assert_eq!(plan.keys, 3);
    assert_eq!(plan.job_plan, vec![2, 0, 1]);

    // Multi-stage: first wave plans the two keys that reach gate; later wave adds the third.
    let staged = build_key_plan(&[7, 7, 7], &items, &FxHashSet::default(), 1, 2);
    assert_eq!(staged.keys, 3);
    assert_eq!(staged.job_plan, vec![1, 0, 2]);
}
