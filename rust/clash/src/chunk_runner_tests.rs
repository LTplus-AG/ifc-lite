// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::broad_cursor::BroadPhaseCursor;
use crate::session::ClashSession;

mod scratch_allocations {
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::cell::Cell;

    use super::*;
    use crate::ClashStatus;

    struct CountingAllocator;

    #[global_allocator]
    static ALLOCATOR: CountingAllocator = CountingAllocator;

    thread_local! {
        static CALLS: Cell<Option<usize>> = const { Cell::new(None) };
    }

    fn count_call() {
        // Count only on the thread running the measured closure.
        let _ = CALLS.try_with(|calls| {
            if let Some(n) = calls.get() {
                calls.set(Some(n + 1));
            }
        });
    }

    // SAFETY: All allocation and deallocation requests are forwarded unchanged to System.
    unsafe impl GlobalAlloc for CountingAllocator {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            count_call();
            unsafe { System.alloc(layout) }
        }

        unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
            count_call();
            unsafe { System.alloc_zeroed(layout) }
        }

        unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
            count_call();
            unsafe { System.realloc(ptr, layout, new_size) }
        }

        unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
            unsafe { System.dealloc(ptr, layout) }
        }
    }

    fn measure<T>(f: impl FnOnce() -> T) -> (T, usize) {
        CALLS.set(Some(0));
        let output = f();
        (output, CALLS.replace(None).unwrap())
    }

    #[test]
    fn warm_session_reuses_scan_buffers_across_pairs_15259() {
        const PAIRS: usize = 128;
        let mut positions = Vec::new();
        let mut indices = Vec::new();
        let mut pos_ranges = Vec::new();
        let mut idx_ranges = Vec::new();
        let mut aabbs = Vec::new();
        for i in 0..PAIRS {
            let x = (3 * i) as f32;
            for z in [0.0, 0.03125] {
                pos_ranges.extend_from_slice(&[positions.len() as u32, 9]);
                idx_ranges.extend_from_slice(&[indices.len() as u32, 3]);
                positions.extend_from_slice(&[x, 0.0, z, x + 1.0, 0.0, z, x, 1.0, z]);
                indices.extend_from_slice(&[0, 1, 2]);
                aabbs.extend_from_slice(&[x, 0.0, z, x + 1.0, 1.0, z]);
            }
        }
        let mut session = ClashSession::new();
        session.ingest(&positions, &pos_ranges, &indices, &idx_ranges, &aabbs);
        let group: Vec<_> = (0..(2 * PAIRS) as u32).collect();
        let run = || session.run_rule(&group, None, 1, 0.0, 0.0625, false);
        run(); // Populate the BVH cache before counting allocations.

        let (output, calls) = measure(run);
        assert_eq!(output.records.len(), PAIRS);
        for (i, hit) in output.records.iter().enumerate() {
            assert_eq!((hit.a, hit.b), ((2 * i) as u32, (2 * i + 1) as u32));
            assert_eq!(hit.status, ClashStatus::Clearance);
            assert_eq!(hit.distance.to_bits(), 0.03125f64.to_bits());
        }
        // The budget allows cursor and result growth, but less than one call per pair.
        assert!(calls < PAIRS, "{calls} allocator calls across {PAIRS} warm pairs");
    }

    #[test]
    fn chunk_worker_reuses_scan_buffers_after_an_aliased_pair_15259() {
        const PAIRS: usize = 128;
        let mut worker = ChunkWorker::default();
        let positions = vec![
            0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0,
            0.0, 0.0, 0.03125, 1.0, 0.0, 0.03125, 0.0, 1.0, 0.03125,
        ];
        let indices = vec![0, 1, 2, 0, 1, 2];
        let mut right = [1; PAIRS];
        right[0] = 0;
        let ordinals: Vec<_> = (0..PAIRS as u32).rev().collect();
        let (output, calls) = measure(|| worker.run_chunk(
            positions, &[0, 9, 9, 9], indices, &[0, 3, 3, 3], &[], &[], &[],
            &[0, 1], &[0; PAIRS], &right, &ordinals, true, 1, 0.0, 0.0625, true,
        ));
        assert_eq!(&output.meta[..3], &[PAIRS as u32, 0, PAIRS as u32]);
        assert_eq!(output.floats.len(), 11 * PAIRS);
        let records = output.meta[3..].chunks_exact(2).zip(output.floats.chunks_exact(11));
        for (((record, fields), ordinal), right_slot) in records.zip(ordinals).zip(right) {
            assert_eq!(record, &[ordinal, ClashStatus::Clearance as u32]);
            assert_eq!(fields[0].to_bits(), (f64::from(right_slot) * 0.03125).to_bits());
            assert!(fields[1].is_nan());
        }
        // Include worker setup and packed results in the budget.
        assert!(calls < PAIRS, "{calls} allocator calls across {PAIRS} chunk pairs");
    }
}

fn unit_box_mesh() -> (Vec<f32>, Vec<u32>) {
    let pos = vec![
        0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0,
        0.0, 0.0, 1.0, 1.0, 0.0, 1.0, 1.0, 1.0, 1.0, 0.0, 1.0, 1.0,
    ];
    let idx = vec![
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
        2, 3, 7, 2, 7, 6, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
    ];
    (pos, idx)
}

#[test]
fn instanced_two_step_preserves_neg_zero_when_origin_zero() {
    let mat = [1.0f32, 0.0, 0.0, -0.0, 1.0, 0.0, -0.0, 0.0, 1.0];
    let r_zero = instanced_world_vertex_f32(-0.0, 0.0, 0.0, &mat, &[0.0, 0.0, 0.0], true);
    let r_add = instanced_world_vertex_f32(-0.0, 0.0, 0.0, &mat, &[0.0, 0.0, 0.0], false);
    assert!(r_zero[0].is_sign_negative(), "skipping +0 must preserve -0.0");
    assert!(r_add[0].is_sign_positive(), "adding +0 turns -0.0 into +0.0");
}

#[test]
fn chunk_worker_instanced_matches_materialized_session_bit_exact() {
    let (proto_pos, proto_idx) = unit_box_mesh();
    let (c, s) = (std::f64::consts::FRAC_PI_4.cos() as f32, std::f64::consts::FRAC_PI_4.sin() as f32);
    let mat0 = [1.0f32, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
    let mat1 = [c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0];
    let (orig0, orig1) = ([0.0, 0.0, 0.0], [0.5, 0.5, 0.25]);

    let mat_world = |mat: &[f32; 9], orig: &[f64; 3]| -> (Vec<f32>, Aabb) {
        let oz = orig[0] == 0.0 && orig[1] == 0.0 && orig[2] == 0.0;
        let mut out = Vec::with_capacity(proto_pos.len());
        let mut acc = Aabb::finite_acc();
        for p in proto_pos.chunks_exact(3) {
            // Independent two-step f32 materialization reference (do not share the worker helper).
            let (xd, yd, zd) = (p[0] as f64, p[1] as f64, p[2] as f64);
            let s1 = [
                (mat[0] as f64 * xd + mat[3] as f64 * yd + mat[6] as f64 * zd) as f32,
                (mat[1] as f64 * xd + mat[4] as f64 * yd + mat[7] as f64 * zd) as f32,
                (mat[2] as f64 * xd + mat[5] as f64 * yd + mat[8] as f64 * zd) as f32,
            ];
            let v = if oz {
                s1
            } else {
                [
                    ((s1[0] as f64) + orig[0]) as f32,
                    ((s1[1] as f64) + orig[1]) as f32,
                    ((s1[2] as f64) + orig[2]) as f32,
                ]
            };
            out.extend_from_slice(&v);
            acc.push([v[0] as f64, v[1] as f64, v[2] as f64]);
        }
        (out, acc.finish().unwrap())
    };
    let ((p0, a0), (p1, a1)) = (mat_world(&mat0, &orig0), mat_world(&mat1, &orig1));

    let all_pos: Vec<f32> = [p0.as_slice(), p1.as_slice()].concat();
    let all_idx: Vec<u32> = [proto_idx.as_slice(), proto_idx.as_slice()].concat();
    let pos_ranges = [0u32, p0.len() as u32, p0.len() as u32, p1.len() as u32];
    let idx_ranges = [0u32, proto_idx.len() as u32, proto_idx.len() as u32, proto_idx.len() as u32];
    let aabbs = [
        a0.min[0] as f32, a0.min[1] as f32, a0.min[2] as f32, a0.max[0] as f32, a0.max[1] as f32, a0.max[2] as f32,
        a1.min[0] as f32, a1.min[1] as f32, a1.min[2] as f32, a1.max[0] as f32, a1.max[1] as f32, a1.max[2] as f32,
    ];

    let mut session = ClashSession::new();
    session.ingest(&all_pos, &pos_ranges, &all_idx, &idx_ranges, &aabbs);
    let (oracle_res, oracle_floors) = session.run_rule_with_depth_floors(&[0, 1], None, 0, 0.002, 0.0, false);
    assert_eq!(oracle_res.records.len(), 1);
    let oracle_rec = &oracle_res.records[0];

    let mut worker = ChunkWorker::new(256);
    worker.register_prototypes(proto_pos.clone(), &[0, proto_pos.len() as u32], proto_idx.clone(), &[0, proto_idx.len() as u32]);
    let inst_mat3 = [mat0.as_slice(), mat1.as_slice()].concat();
    let inst_origins = [orig0.as_slice(), orig1.as_slice()].concat();

    let res = worker.run_chunk(
        Vec::new(), &[], Vec::new(), &[],
        &[0, 0], &inst_mat3, &inst_origins, &[INST_BIT, INST_BIT | 1],
        &[0], &[1], &[42], true, 0, 0.002, 0.0, false,
    );
    assert_eq!((res.meta[0], res.meta[2], res.meta[3]), (1, 1, 42));
    assert_eq!((res.meta[4] & 0xff) as u8, oracle_rec.status as u8);
    assert_eq!(((res.meta[4] >> 8) & 0xff) as u8, oracle_rec.distance_kind as u8);
    assert_eq!(res.floats[0].to_bits(), oracle_rec.distance.to_bits());
    assert_eq!(res.floats[1].to_bits(), oracle_floors[0].unwrap().to_bits());
    for k in 0..3 { assert_eq!(res.floats[2 + k].to_bits(), oracle_rec.point[k].to_bits()); }
    for k in 0..6 { assert_eq!(res.floats[5 + k].to_bits(), oracle_rec.bounds[k].to_bits()); }
}

#[test]
fn asymmetric_self_rule_inflation_matches_ts_broad() {
    // Asymmetric floating-point inflation counterexample: point boxes at 0.5 and 1.5 with
    // margin = 1 - 2^-53 pass inflate(a).intersects(b) but fail inflate(b).intersects(a).
    let margin = 1.0 - f64::EPSILON / 2.0;
    let a = Aabb::new([0.5, 0.0, 0.0], [0.5, 0.0, 0.0]);
    let b = Aabb::new([1.5, 0.0, 0.0], [1.5, 0.0, 0.0]);
    assert!(a.inflate(margin).intersects(&b) && !b.inflate(margin).intersects(&a));

    let pos = vec![0.5f32, 0.0, 0.0, 0.5, 0.0, 0.0, 0.5, 0.0, 0.0, 1.5, 0.0, 0.0, 1.5, 0.0, 0.0, 1.5, 0.0, 0.0];
    let idx = vec![0u32, 1, 2, 0, 1, 2];
    let mut worker = ChunkWorker::default();
    let self_res = worker.run_chunk(pos.clone(), &[0, 9, 9, 9], idx.clone(), &[0, 3, 3, 3], &[], &[], &[], &[0, 1], &[0], &[1], &[0], true, 1, 0.0, margin, false);
    let cross_res = worker.run_chunk(pos, &[0, 9, 9, 9], idx, &[0, 3, 3, 3], &[], &[], &[], &[0, 1], &[0], &[1], &[0], false, 1, 0.0, margin, false);
    assert_eq!((self_res.meta[0], cross_res.meta[0]), (1, 0));
}

#[test]
fn broad_cursor_paging_matches_unpaged_and_enforces_cap_and_same_object() {
    let aabbs = vec![
        0.0, 0.0, 0.0, 2.0, 2.0, 2.0,
        0.5, 0.5, 0.5, 2.5, 2.5, 2.5,
        1.0, 1.0, 1.0, 3.0, 3.0, 3.0,
        1.5, 1.5, 1.5, 3.5, 3.5, 3.5,
    ];
    let obj_ids = [10u32, 10, 20, 30];
    let group_a = [0u32, 1, 2, 3];

    let mut full = BroadPhaseCursor::new(&aabbs, Some(&obj_ids), &group_a, None, 0.0, usize::MAX);
    let full_page = full.next_page_packed(100);
    assert_eq!((full_page[1], full_page[2], full_page[3]), (5, 0, 1));

    let mut paged = BroadPhaseCursor::new(&aabbs, Some(&obj_ids), &group_a, None, 0.0, 3);
    let (mut got, mut dropped) = (Vec::new(), 0u32);
    while !paged.is_done() {
        let p = paged.next_page_packed(2);
        got.extend_from_slice(&p[4..]);
        dropped += p[2];
    }
    assert_eq!(got, full_page[4..10]);
    assert_eq!(dropped, 2);
}

/// #14309: cancellation is checked between pages, including after truncation.
#[test]
fn broad_cursor_pages_dropped_candidates_without_changing_the_accepted_prefix() {
    let boxes = [0., 0., 0., 1., 1., 1.].repeat(4);
    let group = [0, 1, 2, 3];
    let cursor = |cap| BroadPhaseCursor::new(&boxes, None, &group, None, 0., cap);
    let all = cursor(usize::MAX).next_page_packed(7);
    assert_eq!(&all[..4], &[0, 6, 0, 1]);

    for cap in 0..=6 {
        for limit in 1..=7 {
            let mut paged = cursor(cap);
            let mut pairs = Vec::new();
            let mut dropped = 0;
            // Six candidates allow at most six nonempty pages and one final probe.
            for _ in 0..=6 {
                let start = (pairs.len() / 2) as u32;
                assert_eq!(paged.next_page_packed(0), [start, 0, 0, 0]);
                let page = paged.next_page_packed(limit);
                assert_eq!(page[0], start);
                assert_eq!(page.len(), 4 + 2 * page[1] as usize);
                assert!((page[1] + page[2]) as usize <= limit, "cap={cap}, page={page:?}");
                pairs.extend_from_slice(&page[4..]);
                dropped += page[2] as usize;
                assert_eq!(page[3], u32::from(paged.is_done()));
                if paged.is_done() { break; }
                assert!(page[1] + page[2] > 0);
            }
            assert!(paged.is_done());
            assert_eq!(pairs, all[4..4 + 2 * cap]);
            assert_eq!(dropped, 6 - cap);
            assert_eq!(paged.next_page_packed(limit), [cap as u32, 0, 0, 1]);
        }
    }
}

#[test]
fn broad_cursor_from_packed_dedups_overlapping_cross_groups_13222() {
    let aabbs = vec![0.0, 0.0, 0.0, 2.0, 2.0, 2.0, 0.5, 0.5, 0.5, 2.5, 2.5, 2.5];
    let packed = [2u32, 2, 2, 1, 2, 0, 1, 0, 1, 1, 0];
    let mut cursor = BroadPhaseCursor::from_packed(&aabbs, &packed, 0.0).unwrap().unwrap();
    let page = cursor.next_page_packed(10);
    assert_eq!((page[1], page[2], page[3]), (1, 0, 1));
    assert_eq!(&page[4..], &[0, 1]);

    // 200 overlapping elements in both groups under max_pairs=1: O(N) dedup with exact dropped count.
    let n = 200usize;
    let mut big_aabbs = Vec::with_capacity(n * 6);
    for _ in 0..n { big_aabbs.extend_from_slice(&[0.0, 0.0, 0.0, 1.0, 1.0, 1.0]); }
    let ga: Vec<u32> = (0..n as u32).collect();
    let gb: Vec<u32> = (0..n as u32).rev().collect();
    let mut c2 = BroadPhaseCursor::new(&big_aabbs, None, &ga, Some(&gb), 0.0, 1);
    let mut accepted = 0u32;
    let mut dropped = 0u32;
    while !c2.is_done() {
        let p = c2.next_page_packed(64);
        assert!(p[1] + p[2] <= 64);
        accepted += p[1];
        dropped += p[2];
    }
    assert_eq!(accepted, 1);
    assert_eq!(dropped, ((n * (n - 1)) / 2 - 1) as u32);
}

#[test]
fn packed_entry_points_reject_truncated_headers_and_bodies_13222() {
    let mut worker = ChunkWorker::default();
    assert!(worker.run_chunk_packed(Vec::new(), Vec::new(), &[], &[], &[], 0.0, 0.0).is_err());
    assert!(worker.run_chunk_packed(Vec::new(), Vec::new(), &[2, 0, 0, 0, 0, 0], &[], &[], 0.0, 0.0).is_err());
    assert!(worker.register_prototypes_packed(vec![0.0; 3], vec![0, 0, 0], &[]).is_err());
    assert!(worker.register_prototypes_packed(vec![0.0; 3], vec![0, 0, 0], &[1, 0, 3]).is_err());
    assert!(worker.register_prototypes_packed(vec![0.0; 3], vec![0, 0, 0], &[1, 0, 9, 0, 3]).is_err());
    assert!(BroadPhaseCursor::from_packed(&[], &[], 0.0).is_err());
    assert!(BroadPhaseCursor::from_packed(&[], &[0, 2, 0, 0, 1], 0.0).is_err());
    assert!(BroadPhaseCursor::from_packed(&[], &[0, 0, 0, 0, 0], 0.0).unwrap().is_none());
}

#[test]
fn missing_or_oob_flat_and_instanced_slots_mark_invalid_13222() {
    let mut worker = ChunkWorker::default();
    // Empty flat range buffers with two flat elem_slots referring to missing slots:
    // neither element may be treated as a valid box at the origin.
    let res = worker.run_chunk(
        Vec::new(), &[], Vec::new(), &[],
        &[], &[], &[], &[0, 1], &[0], &[1], &[0],
        true, 0, 0.002, 0.0, false,
    );
    assert_eq!((res.meta[0], res.meta[1], res.meta[2]), (0, 2, 0));

    // Out-of-bounds flat position or index range marks the element invalid.
    let res_oob = worker.run_chunk(
        vec![0.0; 9], &[0, 12, 0, 9], vec![0, 1, 2], &[0, 3, 0, 9],
        &[], &[], &[], &[0, 1], &[0], &[1], &[0],
        true, 0, 0.002, 0.0, false,
    );
    assert_eq!((res_oob.meta[0], res_oob.meta[1], res_oob.meta[2]), (0, 2, 0));

    // Missing prototype index range marks the instanced element invalid.
    worker.register_prototypes(vec![0.0; 9], &[0, 9], Vec::new(), &[]);
    let mat = [1.0f32, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
    let res_inst = worker.run_chunk(
        Vec::new(), &[], Vec::new(), &[],
        &[0], &mat, &[0.0, 0.0, 0.0], &[INST_BIT], &[], &[], &[],
        true, 0, 0.002, 0.0, false,
    );
    assert_eq!((res_inst.meta[0], res_inst.meta[1]), (0, 1));
}

#[test]
fn broad_cursor_disjoint_groups_allocate_no_dedup_tables_13222() {
    let aabbs = vec![
        0.0, 0.0, 0.0, 2.0, 2.0, 2.0,
        0.5, 0.5, 0.5, 2.5, 2.5, 2.5,
        0.2, 0.2, 0.2, 2.2, 2.2, 2.2,
        0.7, 0.7, 0.7, 2.7, 2.7, 2.7,
    ];
    let mut sorted = BroadPhaseCursor::new(&aabbs, None, &[0, 1], Some(&[2, 3]), 0.0, usize::MAX);
    assert_eq!(sorted.dedup_table_capacities(), (0, 0));
    let p_sorted = sorted.next_page_packed(16);
    assert_eq!((p_sorted[1], p_sorted[2], p_sorted[3]), (4, 0, 1));

    let mut unsorted = BroadPhaseCursor::new(&aabbs, None, &[3, 1, 3, 99], Some(&[2, 0, 2]), 0.0, usize::MAX);
    assert_eq!(unsorted.dedup_table_capacities(), (0, 0));
    let p_unsorted = unsorted.next_page_packed(16);
    assert_eq!((p_unsorted[1], p_unsorted[2], p_unsorted[3]), (4, 0, 1));
}

#[test]
fn bvh_cache_evicts_non_active_under_zero_budget_while_pinning_active_pair_13222() {
    let (pos, idx) = unit_box_mesh();
    let (p_rc, i_rc) = (Rc::new(pos.clone()), Rc::new(idx.clone()));
    let mut scratch = TriMeshScratch::default();
    let mut cache = BvhLruCache::new(0);
    for id in 0..3u32 {
        let pin = id.saturating_sub(1);
        let mesh = TriMesh::from_flat_f32(Rc::clone(&p_rc), 0, pos.len(), Rc::clone(&i_rc), 0, idx.len(), &mut scratch);
        cache.insert(id, mesh, pin);
    }
    assert_eq!(cache.len(), 2);
    let (m1, m2) = cache.get_pair(1, 2);
    assert_eq!((m1.count, m2.count), (12, 12));
    assert!(!cache.touch(0));
    let mut worker = ChunkWorker::new(0);
    let res = worker.run_chunk(
        [pos.as_slice(), pos.as_slice()].concat(), &[0, pos.len() as u32, pos.len() as u32, pos.len() as u32],
        [idx.as_slice(), idx.as_slice()].concat(), &[0, idx.len() as u32, idx.len() as u32, idx.len() as u32],
        &[], &[], &[], &[0, 1], &[0], &[1], &[7], true, 0, 0.002, 0.0, false,
    );
    assert_eq!((res.meta[0], res.meta[2], res.meta[3]), (1, 1, 7));
}

#[test]
fn reingest_and_reregister_release_scratch_and_arena_capacities_13222() {
    let (pos, idx) = unit_box_mesh();
    let mut session = crate::session::ClashSession::new();
    session.ingest(
        &[pos.as_slice(), pos.as_slice()].concat(),
        &[0, pos.len() as u32, pos.len() as u32, pos.len() as u32],
        &[idx.as_slice(), idx.as_slice()].concat(),
        &[0, idx.len() as u32, idx.len() as u32, idx.len() as u32],
        &[0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0],
    );
    let r = session.run_rule(&[0, 1], None, 0, 0.002, 0.0, false);
    assert_eq!(r.records.len(), 1);
    let before = session.retained_capacities();
    assert!(before.3 > 0 && before.4 > 0, "expected populated scratch: {before:?}");
    session.ingest(&[], &[], &[], &[], &[]);
    assert_eq!(session.retained_capacities(), (0, 0, 0, 0, 0));

    let mut worker = ChunkWorker::new(4 * 1024 * 1024);
    let _ = worker.run_chunk(
        [pos.as_slice(), pos.as_slice()].concat(), &[0, pos.len() as u32, pos.len() as u32, pos.len() as u32],
        [idx.as_slice(), idx.as_slice()].concat(), &[0, idx.len() as u32, idx.len() as u32, idx.len() as u32],
        &[], &[], &[], &[0, 1], &[0], &[1], &[0], true, 0, 0.002, 0.0, false,
    );
    let w_before = worker.scratch_capacities();
    assert!(w_before.0 > 0 && w_before.1 > 0, "expected worker scratch: {w_before:?}");
    worker.register_prototypes(Vec::new(), &[], Vec::new(), &[]);
    assert_eq!(worker.scratch_capacities(), (0, 0));
}

#[test]
fn short_object_ids_still_filter_supplied_elements_and_packed_rejects_short_buffers_13222() {
    let aabbs = vec![
        0.0, 0.0, 0.0, 1.0, 1.0, 1.0,
        0.0, 0.0, 0.0, 1.0, 1.0, 1.0,
        0.0, 0.0, 0.0, 1.0, 1.0, 1.0,
        0.0, 0.0, 0.0, 1.0, 1.0, 1.0,
    ];
    // Exact review repro: 3 AABBs, short object_ids [7, 7], group A [0], group B [1] -> must filter (0, 1).
    let mut c1 = BroadPhaseCursor::new(&aabbs[..18], Some(&[7, 7]), &[0], Some(&[1]), 0.0, usize::MAX);
    let p1 = c1.next_page_packed(16);
    assert_eq!((p1[1], p1[2], p1[3]), (0, 0, 1));

    // Distinct elements without supplied IDs (2 and 3) must NOT be treated as None == None same-object.
    let mut c2 = BroadPhaseCursor::new(&aabbs, Some(&[7, 7]), &[2], Some(&[3]), 0.0, usize::MAX);
    let p2 = c2.next_page_packed(16);
    assert_eq!((p2[1], p2[4], p2[5]), (1, 2, 3));

    // Packed entry points reject short object_ids, truncated aabbs, and short instance buffers loudly.
    assert!(BroadPhaseCursor::from_packed(&aabbs[..18], &[2, 1, 1, 1, u32::MAX, 7, 7, 0, 1], 0.0).is_err());
    assert!(BroadPhaseCursor::from_packed(&aabbs[..17], &[0, 1, 1, 1, u32::MAX, 0, 1], 0.0).is_err());
    let mut worker = ChunkWorker::new(4 * 1024 * 1024);
    assert!(worker.run_chunk_packed(Vec::new(), Vec::new(), &[0, 0, 1, 0, 0, 0, 0], &[0.0; 8], &[0.0; 3], 0.002, 0.0).is_err());
    assert!(worker.run_chunk_packed(Vec::new(), Vec::new(), &[0, 0, 1, 0, 0, 0, 0], &[0.0; 9], &[0.0; 2], 0.002, 0.0).is_err());
}

#[test]
fn overflow_slot_indices_and_self_pair_belady_counts_13222() {
    // Overflowing slot indices (such as 0x8000_0000 on wasm32) must never wrap to slot 0.
    assert_eq!(read_range(&[0, 3], usize::MAX / 2 + 1, 3), None);
    let (pos, idx) = unit_box_mesh();
    let mut worker = ChunkWorker::new(4 * 1024 * 1024);
    worker
        .register_prototypes_packed(pos.clone(), idx.clone(), &[1, 0, pos.len() as u32, 0, idx.len() as u32])
        .unwrap();
    let ident = [1.0f32, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
    let bad_pid = 0x8000_0000u32;
    let res = worker
        .run_chunk_packed(
            Vec::new(), Vec::new(),
            &[0, 0, 1, 1, 0, 0, bad_pid, INST_BIT],
            &ident, &[0.0, 0.0, 0.0], 0.002, 0.0,
        )
        .unwrap();
    assert_eq!((res.meta[0], res.meta[1], res.meta[2]), (0, 1, 0));

    // Self-pair (a == b) must count 1 remaining use (not 2) so Belady evicts cleanly.
    let unit = Aabb::new([0.0; 3], [1.0; 3]);
    let (active, rem) = filter_active_pairs(&[unit], &[1], &[0], &[0], &[9], true, 0.002);
    assert_eq!(active, vec![0, 0, 9]);
    assert_eq!(rem, vec![1]);
    let self_res = worker.run_chunk(
        pos.clone(), &[0, pos.len() as u32], idx.clone(), &[0, idx.len() as u32],
        &[], &[], &[], &[0], &[0], &[0], &[9], true, 0, 0.002, 0.0, false,
    );
    assert_eq!((self_res.meta[0], self_res.meta[1]), (1, 0));
}

#[test]
fn instanced_two_step_rounding_differs_from_single_step_f64_sum_13222() {
    // Half-ULP at 1.0 is 2^-24: two-step round-to-nearest-even keeps 1.0f32,
    // whereas rounding only after adding the origin yields 1.0 + 2^-23.
    let half_ulp_f32 = 2.0f32.powi(-24);
    let half_ulp_f64 = 2.0f64.powi(-24);
    let mat = [1.0f32, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0]; // x' = x + y
    let orig = [half_ulp_f64, 0.0, 0.0];
    let v = instanced_world_vertex_f32(1.0, half_ulp_f32, 0.0, &mat, &orig, false);
    let single_step_x = (1.0f64 + half_ulp_f64 + half_ulp_f64) as f32;
    assert_eq!(v[0].to_bits(), 1.0f32.to_bits());
    assert_ne!(v[0].to_bits(), single_step_x.to_bits());

    // End-to-end through ChunkWorker: instanced triangle at x = 1.0 (two-step) stays separated
    // from a flat triangle at x = 1.0 + 2^-23 (where single-step rounding would falsely touch).
    let proto_pos = vec![
        1.0f32, half_ulp_f32, 0.0,
        1.0, half_ulp_f32, 1.0,
        0.5, half_ulp_f32, 0.5,
    ];
    let proto_idx = vec![0u32, 1, 2];
    let flat_pos = vec![
        single_step_x, 0.0, 0.0,
        single_step_x, 0.0, 1.0,
        single_step_x, 1.0, 0.5,
    ];
    let mut worker = ChunkWorker::new(4 * 1024 * 1024);
    worker.register_prototypes(proto_pos, &[0, 9], proto_idx.clone(), &[0, 3]);
    let res = worker.run_chunk(
        flat_pos, &[0, 9], proto_idx, &[0, 3],
        &[0], &mat, &orig, &[INST_BIT, 0],
        &[0], &[1], &[0], true, 0, 0.0, 0.0, true,
    );
    assert_eq!((res.meta[0], res.meta[2]), (0, 0));
}
