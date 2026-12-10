// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Compact WASM bindings for the multi-worker 1 GB+ clash pipeline.
//!
//! All worker operations live on a single `#[wasm_bindgen]` struct
//! [`ClashChunkWorker`] with packed `Vec<u32>` / `Vec<f64>` transfer buffers
//! to minimize wasm-bindgen shim size and FFI crossings.

use ifc_lite_clash::{
    find_duplicates_sweep as core_find_duplicates_sweep, BroadPhaseCursor, ChunkWorker,
};
use wasm_bindgen::prelude::*;

/// Unified worker-side clash executor: paged broad phase, bounded chunk
/// narrow phase with prototype sharing, and exact sort-and-sweep duplicates.
#[wasm_bindgen]
pub struct ClashChunkWorker {
    inner: ChunkWorker,
    cursor: Option<BroadPhaseCursor>,
    last_floats: Vec<f64>,
}

#[wasm_bindgen]
impl ClashChunkWorker {
    #[wasm_bindgen(constructor)]
    pub fn new(max_bvh_bytes: u32) -> Self {
        Self {
            inner: ChunkWorker::new(max_bvh_bytes as usize),
            cursor: None,
            last_floats: Vec::new(),
        }
    }

    #[wasm_bindgen(js_name = setMaxBvhBytes)]
    pub fn set_max_bvh_bytes(&mut self, max_bvh_bytes: u32) {
        self.inner.set_max_bvh_bytes(max_bvh_bytes as usize);
    }

    #[wasm_bindgen(js_name = registerPrototypes)]
    pub fn register_prototypes(
        &mut self,
        positions: &[f32],
        pos_ranges: &[u32],
        indices: &[u32],
        idx_ranges: &[u32],
    ) {
        self.inner
            .register_prototypes(positions, pos_ranges, indices, idx_ranges);
    }

    #[wasm_bindgen(js_name = broadInit)]
    pub fn broad_init(
        &mut self,
        aabbs_f64: &[f64],
        object_ids: Option<Box<[u32]>>,
        group_a: &[u32],
        group_b: Option<Box<[u32]>>,
        margin: f64,
        max_pairs: u32,
    ) {
        let limit = if max_pairs == u32::MAX { usize::MAX } else { max_pairs as usize };
        self.cursor = Some(BroadPhaseCursor::new(
            aabbs_f64,
            object_ids.as_deref(),
            group_a,
            group_b.as_deref(),
            margin,
            limit,
            false,
        ));
    }

    /// Fetch the next broad-phase page packed as:
    /// `[startOrdinal, accepted, dropped, doneU32, a0, b0, a1, b1, ...]`.
    #[wasm_bindgen(js_name = broadNextPage)]
    pub fn broad_next_page(&mut self, page_limit: u32) -> Vec<u32> {
        let Some(cursor) = self.cursor.as_mut() else {
            return vec![0, 0, 0, 1];
        };
        let page = cursor.next_page(page_limit as usize);
        let done = page.done;
        let mut out = Vec::with_capacity(4 + page.pairs.len());
        out.push(page.start_ordinal);
        out.push(page.accepted);
        out.push(page.dropped);
        out.push(u32::from(done));
        out.extend_from_slice(&page.pairs);
        if done {
            self.cursor = None;
        }
        out
    }

    #[wasm_bindgen(js_name = broadDispose)]
    pub fn broad_dispose(&mut self) {
        self.cursor = None;
    }

    /// Execute one narrow-phase chunk.
    ///
    /// Returns packed `u32` metadata:
    /// `[candidatesExamined, invalidElements, count, origIdx0, (status0 | (distKind0 << 8)), ...]`.
    /// Call [`Self::take_chunk_floats`] immediately after to take the matching
    /// `count * 11` `f64` payload:
    /// `[distance, depthFloor, px, py, pz, minx, miny, minz, maxx, maxy, maxz]` per hit.
    #[wasm_bindgen(js_name = runChunk)]
    #[allow(clippy::too_many_arguments)]
    pub fn run_chunk(
        &mut self,
        flat_positions: Vec<f32>,
        flat_pos_ranges: &[u32],
        flat_indices: Vec<u32>,
        flat_idx_ranges: &[u32],
        inst_proto_ids: &[u32],
        inst_mat3: &[f32],
        inst_origins: &[f64],
        elem_slots: &[u32],
        pair_a: &[u32],
        pair_b: &[u32],
        orig_pair_idx: &[u32],
        is_self_rule: bool,
        mode: u8,
        tolerance: f64,
        clearance: f64,
        report_touch: bool,
    ) -> Vec<u32> {
        let res = self.inner.run_chunk(
            flat_positions,
            flat_pos_ranges,
            flat_indices,
            flat_idx_ranges,
            inst_proto_ids,
            inst_mat3,
            inst_origins,
            elem_slots,
            pair_a,
            pair_b,
            orig_pair_idx,
            is_self_rule,
            mode,
            tolerance,
            clearance,
            report_touch,
        );
        let n = res.orig_pair_idx.len();
        let mut meta = Vec::with_capacity(3 + n * 2);
        meta.push(res.candidates_examined);
        meta.push(res.invalid_elements);
        meta.push(n as u32);
        self.last_floats.clear();
        self.last_floats.reserve(n * 11);
        for i in 0..n {
            meta.push(res.orig_pair_idx[i]);
            meta.push((res.status[i] as u32) | ((res.distance_kind[i] as u32) << 8));
            self.last_floats.push(res.distance[i]);
            self.last_floats.push(res.depth_floor[i]);
            let p = i * 3;
            self.last_floats.extend_from_slice(&res.points[p..p + 3]);
            let b = i * 6;
            self.last_floats.extend_from_slice(&res.bounds[b..b + 6]);
        }
        meta
    }

    #[wasm_bindgen(js_name = takeChunkFloats)]
    pub fn take_chunk_floats(&mut self) -> Vec<f64> {
        std::mem::take(&mut self.last_floats)
    }

    /// Off-thread exact one-axis sort-and-sweep duplicate finder.
    /// Returns packed triples `[a, b, box_exact_u32, ...]` in exact sweep order.
    #[wasm_bindgen(js_name = dupSweep)]
    #[allow(clippy::too_many_arguments)]
    pub fn dup_sweep(
        &self,
        aabbs_f64: &[f64],
        object_ids: Option<Box<[u32]>>,
        position_tolerance: f64,
        exact_tolerance: f64,
        legacy_iou: bool,
        iou_threshold: f64,
        exact_threshold: f64,
    ) -> Vec<u32> {
        let hits = core_find_duplicates_sweep(
            aabbs_f64,
            object_ids.as_deref(),
            position_tolerance,
            exact_tolerance,
            legacy_iou,
            iou_threshold,
            exact_threshold,
        );
        let mut out = Vec::with_capacity(hits.len() * 3);
        for h in hits {
            out.push(h.a);
            out.push(h.b);
            out.push(u32::from(h.box_exact));
        }
        out
    }
}
