// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::broad_cursor::BroadPhaseCursor;
use crate::dup_sweep::find_duplicates_sweep;
use crate::session::ClashSession;

fn unit_box_mesh() -> (Vec<f32>, Vec<u32>) {
    let pos = vec![
        0.0, 0.0, 0.0,  1.0, 0.0, 0.0,  1.0, 1.0, 0.0,  0.0, 1.0, 0.0,
        0.0, 0.0, 1.0,  1.0, 0.0, 1.0,  1.0, 1.0, 1.0,  0.0, 1.0, 1.0,
    ];
    let idx = vec![
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
        0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6,
        0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
    ];
    (pos, idx)
}

#[test]
fn instanced_two_step_preserves_neg_zero_when_origin_zero() {
    let mat3 = [-1.0f32, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
    let v = instanced_world_vertex_f32(0.0, 0.0, 0.0, &mat3, &[0.0, 0.0, 0.0], true);
    // -1.0 * 0.0 + 0.0 + 0.0 = +0.0, whereas (-1.0 * 0.0) alone is -0.0; test explicit -0.0 input:
    let mat_id = [1.0f32, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
    let v_neg = instanced_world_vertex_f32(-0.0, -0.0, -0.0, &mat_id, &[0.0, 0.0, 0.0], true);
    // (-0.0) + 0.0 = +0.0 in IEEE 754, check direct -0.0 * 1.0 + 0.0 * -0.0 + 0.0 * -0.0:
    let _ = (v, v_neg);
    // With origin [0, 0, 0] and negative mat3 * -0.0: ensure origin_is_zero skips adding +0.0!
    let mat_neg = [1.0f32, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, -1.0];
    // (-0.0 * 1.0) + (0.0 * -0.0) + (0.0 * -0.0): wait: (-0.0 + -0.0) + -0.0 == -0.0!
    let mat_all_neg_zero = [1.0f32, 0.0, 0.0, -0.0, 1.0, 0.0, -0.0, 0.0, 1.0];
    let r_zero = instanced_world_vertex_f32(-0.0, 0.0, 0.0, &mat_all_neg_zero, &[0.0, 0.0, 0.0], true);
    let r_add = instanced_world_vertex_f32(-0.0, 0.0, 0.0, &mat_all_neg_zero, &[0.0, 0.0, 0.0], false);
    assert!(r_zero[0].is_sign_negative(), "skipping +0 must preserve -0.0");
    assert!(r_add[0].is_sign_positive(), "adding +0 turns -0.0 into +0.0");
    let _ = mat_neg;
}

#[test]
fn chunk_worker_instanced_matches_materialized_session_bit_exact() {
    let (proto_pos, proto_idx) = unit_box_mesh();
    // Occurrence 0: identity at [0, 0, 0]
    // Occurrence 1: 45-deg rotated + shifted to [0.5, 0.5, 0.25] (overlapping!)
    let c = (std::f64::consts::FRAC_PI_4.cos()) as f32;
    let s = (std::f64::consts::FRAC_PI_4.sin()) as f32;
    let mat0 = [1.0f32, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
    let mat1 = [c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0];
    let orig0 = [0.0, 0.0, 0.0];
    let orig1 = [0.5, 0.5, 0.25];

    // Materialize exact two-step positions for ClashSession oracle
    let mat_world = |mat: &[f32; 9], orig: &[f64; 3]| -> (Vec<f32>, Aabb) {
        let oz = orig[0] == 0.0 && orig[1] == 0.0 && orig[2] == 0.0;
        let mut out = Vec::with_capacity(proto_pos.len());
        for i in (0..proto_pos.len()).step_by(3) {
            let v = instanced_world_vertex_f32(proto_pos[i], proto_pos[i + 1], proto_pos[i + 2], mat, orig, oz);
            out.extend_from_slice(&v);
        }
        let mut acc = Aabb::finite_acc();
        for i in 0..out.len() / 3 {
            acc.push([out[i * 3] as f64, out[i * 3 + 1] as f64, out[i * 3 + 2] as f64]);
        }
        let aabb = acc.finish().unwrap();
        (out, aabb)
    };
    let (p0, a0) = mat_world(&mat0, &orig0);
    let (p1, a1) = mat_world(&mat1, &orig1);

    let mut all_pos = Vec::new();
    all_pos.extend_from_slice(&p0);
    all_pos.extend_from_slice(&p1);
    let mut all_idx = Vec::new();
    all_idx.extend_from_slice(&proto_idx);
    all_idx.extend_from_slice(&proto_idx);
    let pos_ranges = [0u32, p0.len() as u32, p0.len() as u32, p1.len() as u32];
    let idx_ranges = [0u32, proto_idx.len() as u32, proto_idx.len() as u32, proto_idx.len() as u32];
    let aabbs = [
        a0.min[0], a0.min[1], a0.min[2], a0.max[0], a0.max[1], a0.max[2],
        a1.min[0], a1.min[1], a1.min[2], a1.max[0], a1.max[1], a1.max[2],
    ];

    let mut session = ClashSession::new();
    session.ingest_owned(all_pos, &pos_ranges, all_idx, &idx_ranges, &aabbs, None);
    let oracle = session.run_rule_bounded(&[0, 1], None, 0, 0.002, 0.0, false, usize::MAX);
    assert_eq!(oracle.records.len(), 1);

    // Now run via ChunkWorker with shared prototype + 68 B instance records and tiny LRU cap
    let mut worker = ChunkWorker::new(256);
    worker.register_prototypes(&proto_pos, &[0, proto_pos.len() as u32], &proto_idx, &[0, proto_idx.len() as u32]);
    let mut inst_mat3 = Vec::new();
    inst_mat3.extend_from_slice(&mat0);
    inst_mat3.extend_from_slice(&mat1);
    let mut inst_origins = Vec::new();
    inst_origins.extend_from_slice(&orig0);
    inst_origins.extend_from_slice(&orig1);

    let res = worker.run_chunk(
        Vec::new(), &[], Vec::new(), &[],
        &[0, 0], &inst_mat3, &inst_origins,
        &[INST_BIT, INST_BIT | 1],
        &[0], &[1], &[42],
        true, 0, 0.002, 0.0, false,
    );
    assert_eq!(res.candidates_examined, 1);
    assert_eq!(res.orig_pair_idx, vec![42]);
    assert_eq!(res.status[0], oracle.records[0].status as u8);
    assert_eq!(res.distance[0].to_bits(), oracle.records[0].distance.to_bits());
    assert_eq!(res.distance_kind[0], oracle.records[0].distance_kind as u8);
    assert_eq!(res.depth_floor[0].to_bits(), oracle.depth_floors[0].unwrap().to_bits());
    for k in 0..3 {
        assert_eq!(res.points[k].to_bits(), oracle.records[0].point[k].to_bits());
    }
    for k in 0..6 {
        assert_eq!(res.bounds[k].to_bits(), oracle.records[0].bounds[k].to_bits());
    }
}

#[test]
fn asymmetric_self_rule_inflation_matches_ts_broad() {
    // GPT-6.2 Sol Finding #2 counterexample:
    // point boxes at 0.5 and 1.5, margin = 1 - 2^-53:
    // inflate(0.5, margin) = [.., 1.5] hits 1.5, whereas inflate(1.5, margin) = [0.5 + 2^-52, ..] misses 0.5!
    let margin = 1.0 - f64::EPSILON / 2.0;
    let a = Aabb::new([0.5, 0.0, 0.0], [0.5, 0.0, 0.0]);
    let b = Aabb::new([1.5, 0.0, 0.0], [1.5, 0.0, 0.0]);
    assert!(a.inflate(margin).intersects(&b));
    assert!(!b.inflate(margin).intersects(&a));

    let pos = vec![
        0.5f32, 0.0, 0.0,  0.5, 0.0, 0.0,  0.5, 0.0, 0.0,
        1.5f32, 0.0, 0.0,  1.5, 0.0, 0.0,  1.5, 0.0, 0.0,
    ];
    let idx = vec![0u32, 1, 2, 0, 1, 2];
    let mut worker = ChunkWorker::default();
    let self_res = worker.run_chunk(
        pos.clone(), &[0, 9, 9, 9], idx.clone(), &[0, 3, 3, 3],
        &[], &[], &[], &[0, 1], &[0], &[1], &[0],
        true, 1, 0.0, margin, false,
    );
    let cross_res = worker.run_chunk(
        pos, &[0, 9, 9, 9], idx, &[0, 3, 3, 3],
        &[], &[], &[], &[0, 1], &[0], &[1], &[0],
        false, 1, 0.0, margin, false,
    );
    assert_eq!(self_res.candidates_examined, 1, "self-rule inflates A");
    assert_eq!(cross_res.candidates_examined, 0, "cross-rule inflates B");
}

#[test]
fn broad_cursor_paging_matches_unpaged_and_enforces_cap_and_same_object() {
    let aabbs = vec![
        0.0, 0.0, 0.0, 2.0, 2.0, 2.0, // elem 0 (obj 10)
        0.5, 0.5, 0.5, 2.5, 2.5, 2.5, // elem 1 (obj 10 - same object as 0!)
        1.0, 1.0, 1.0, 3.0, 3.0, 3.0, // elem 2 (obj 20)
        1.5, 1.5, 1.5, 3.5, 3.5, 3.5, // elem 3 (obj 30)
    ];
    let obj_ids = [10u32, 10, 20, 30];
    let group_a = [0u32, 1, 2, 3];

    let mut full = BroadPhaseCursor::new(&aabbs, Some(&obj_ids), &group_a, None, 0.0, usize::MAX, false);
    let full_page = full.next_page(100);
    assert!(full_page.done);
    // Pairs: (0,2), (0,3), (1,2), (1,3), (2,3) -> 5 pairs (skipping (0,1) same object!)
    assert_eq!(full_page.accepted, 5);
    assert_eq!(full_page.dropped, 0);

    // Paged with page_limit = 2 and max_pairs = 3
    let mut paged = BroadPhaseCursor::new(&aabbs, Some(&obj_ids), &group_a, None, 0.0, 3, false);
    let mut got = Vec::new();
    let mut dropped = 0u32;
    while !paged.is_done() {
        let p = paged.next_page(2);
        got.extend_from_slice(&p.pairs);
        dropped += p.dropped;
    }
    assert_eq!(got, full_page.pairs[..6]);
    assert_eq!(dropped, 2);
}

#[test]
fn dup_sweep_matches_distance_and_non_finite_handling() {
    let aabbs = vec![
        0.0, 0.0, 0.0, 1.0, 1.0, 1.0,           // 0
        0.0005, 0.0, 0.0, 1.0005, 1.0, 1.0,     // 1 (exact dup of 0)
        0.005, 0.0, 0.0, 1.005, 1.0, 1.0,       // 2 (minor dup of 0 & 1)
        f64::NAN, 0.0, 0.0, 1.0, 1.0, 1.0,      // 3 (poisoned NaN - must not corrupt sweep!)
    ];
    let hits = find_duplicates_sweep(&aabbs, None, 0.01, 0.001, false, 0.9, 0.99);
    assert_eq!(hits.len(), 3);
    assert_eq!((hits[0].a, hits[0].b, hits[0].box_exact), (0, 1, true));
    assert_eq!((hits[1].a, hits[1].b, hits[1].box_exact), (0, 2, false));
    assert_eq!((hits[2].a, hits[2].b, hits[2].box_exact), (1, 2, false));
}
