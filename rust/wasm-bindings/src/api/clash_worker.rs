// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! WASM bindings for the multi-worker 1 GB+ clash pipeline:
//! - [`ClashBroadCursor`]: resumable paged broad-phase candidate generator
//! - [`ClashChunkWorker`]: bounded chunk narrow-phase runner with prototype sharing
//! - [`find_duplicates_sweep`]: off-thread exact sort-and-sweep duplicate finder

use ifc_lite_clash::{
    find_duplicates_sweep as core_find_duplicates_sweep, BroadPage, BroadPhaseCursor, ChunkResult,
    ChunkWorker,
};
use wasm_bindgen::prelude::*;

/// One bounded page of broad-phase candidate pairs.
#[wasm_bindgen]
pub struct ClashBroadPage {
    inner: BroadPage,
}

#[wasm_bindgen]
impl ClashBroadPage {
    #[wasm_bindgen(js_name = takePairs)]
    pub fn take_pairs(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.inner.pairs)
    }

    #[wasm_bindgen(getter, js_name = startOrdinal)]
    pub fn start_ordinal(&self) -> u32 { self.inner.start_ordinal }

    #[wasm_bindgen(getter)]
    pub fn accepted(&self) -> u32 { self.inner.accepted }

    #[wasm_bindgen(getter)]
    pub fn dropped(&self) -> u32 { self.inner.dropped }

    #[wasm_bindgen(getter)]
    pub fn done(&self) -> bool { self.inner.done }
}

/// Resumable paged broad-phase candidate cursor.
#[wasm_bindgen]
pub struct ClashBroadCursor {
    inner: BroadPhaseCursor,
}

#[wasm_bindgen]
impl ClashBroadCursor {
    #[wasm_bindgen(constructor)]
    pub fn new(
        aabbs_f64: &[f64],
        object_ids: Option<Box<[u32]>>,
        group_a: &[u32],
        group_b: Option<Box<[u32]>>,
        margin: f64,
        max_pairs: u32,
    ) -> Self {
        let limit = if max_pairs == u32::MAX { usize::MAX } else { max_pairs as usize };
        Self {
            inner: BroadPhaseCursor::new(
                aabbs_f64,
                object_ids.as_deref(),
                group_a,
                group_b.as_deref(),
                margin,
                limit,
                false,
            ),
        }
    }

    #[wasm_bindgen(js_name = isDone)]
    pub fn is_done(&self) -> bool {
        self.inner.is_done()
    }

    #[wasm_bindgen(js_name = nextPage)]
    pub fn next_page(&mut self, page_limit: u32) -> ClashBroadPage {
        ClashBroadPage {
            inner: self.inner.next_page(page_limit as usize),
        }
    }
}

/// Packed chunk narrow-phase result using move (`take*`) accessors to avoid
/// doubling output buffers across the FFI boundary.
#[wasm_bindgen]
pub struct ClashChunkResult {
    inner: ChunkResult,
}

#[wasm_bindgen]
impl ClashChunkResult {
    #[wasm_bindgen(js_name = takeOrigPairIdx)]
    pub fn take_orig_pair_idx(&mut self) -> Vec<u32> { std::mem::take(&mut self.inner.orig_pair_idx) }

    #[wasm_bindgen(js_name = takeStatus)]
    pub fn take_status(&mut self) -> Vec<u8> { std::mem::take(&mut self.inner.status) }

    #[wasm_bindgen(js_name = takeDistance)]
    pub fn take_distance(&mut self) -> Vec<f64> { std::mem::take(&mut self.inner.distance) }

    #[wasm_bindgen(js_name = takeDistanceKind)]
    pub fn take_distance_kind(&mut self) -> Vec<u8> { std::mem::take(&mut self.inner.distance_kind) }

    #[wasm_bindgen(js_name = takeDepthFloor)]
    pub fn take_depth_floor(&mut self) -> Vec<f64> { std::mem::take(&mut self.inner.depth_floor) }

    #[wasm_bindgen(js_name = takePoints)]
    pub fn take_points(&mut self) -> Vec<f64> { std::mem::take(&mut self.inner.points) }

    #[wasm_bindgen(js_name = takeBounds)]
    pub fn take_bounds(&mut self) -> Vec<f64> { std::mem::take(&mut self.inner.bounds) }

    #[wasm_bindgen(getter, js_name = candidatesExamined)]
    pub fn candidates_examined(&self) -> u32 { self.inner.candidates_examined }

    #[wasm_bindgen(getter, js_name = invalidElements)]
    pub fn invalid_elements(&self) -> u32 { self.inner.invalid_elements }
}

/// Worker-side chunk narrow-phase executor with shared instanced prototypes
/// and bounded Belady + LRU BVH caching.
#[wasm_bindgen]
pub struct ClashChunkWorker {
    inner: ChunkWorker,
}

#[wasm_bindgen]
impl ClashChunkWorker {
    #[wasm_bindgen(constructor)]
    pub fn new(max_bvh_bytes: u32) -> Self {
        Self {
            inner: ChunkWorker::new(max_bvh_bytes as usize),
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
    ) -> ClashChunkResult {
        ClashChunkResult {
            inner: self.inner.run_chunk(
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
            ),
        }
    }
}

/// Off-thread exact one-axis sort-and-sweep duplicate finder.
/// Returns packed triples `[a, b, box_exact_u32, ...]` in exact sweep order.
#[wasm_bindgen(js_name = findDuplicatesSweep)]
#[allow(clippy::too_many_arguments)]
pub fn find_duplicates_sweep(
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
