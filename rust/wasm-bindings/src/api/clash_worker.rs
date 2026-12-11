// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Compact WASM bindings for the multi-worker 1 GB+ clash pipeline.

use ifc_lite_clash::{BroadPhaseCursor, ChunkWorker};
use wasm_bindgen::prelude::*;

#[inline(never)]
fn js_err(msg: &str) -> JsValue { JsValue::from_str(msg) }

/// Unified worker-side clash executor: paged broad phase and bounded chunk
/// narrow phase with prototype sharing.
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
        Self { inner: ChunkWorker::new(max_bvh_bytes as usize), cursor: None, last_floats: Vec::new() }
    }

    /// Register shared instanced prototypes (`ranges = [count, ...posR, ...idxR]`).
    #[wasm_bindgen(js_name = registerPrototypes)]
    pub fn register_prototypes(&mut self, positions: &[f32], indices: &[u32], ranges: &[u32]) -> Result<(), JsValue> {
        self.inner
            .register_prototypes_packed(positions.to_vec(), indices.to_vec(), ranges)
            .map_err(js_err)?;
        self.last_floats = Vec::new();
        Ok(())
    }

    /// Initialize (or clear when `a_len == 0`) the paged broad-phase cursor.
    #[wasm_bindgen(js_name = broadInit)]
    pub fn broad_init(&mut self, aabbs_f64: &[f64], packed: &[u32], margin: f64) -> Result<(), JsValue> {
        self.cursor = BroadPhaseCursor::from_packed(aabbs_f64, packed, margin).map_err(js_err)?;
        Ok(())
    }

    /// Fetch the next broad-phase page: `[startOrdinal, accepted, dropped, doneU32, a0, b0, ...]`.
    #[wasm_bindgen(js_name = broadNextPage)]
    pub fn broad_next_page(&mut self, page_limit: u32) -> Vec<u32> {
        let Some(cursor) = self.cursor.as_mut() else { return vec![0, 0, 0, 1]; };
        let out = cursor.next_page_packed(page_limit as usize);
        if cursor.is_done() { self.cursor = None; }
        out
    }

    /// Execute one narrow-phase chunk.
    #[wasm_bindgen(js_name = runChunk)]
    #[allow(clippy::too_many_arguments)]
    pub fn run_chunk(
        &mut self,
        flat_positions: &[f32],
        flat_indices: &[u32],
        packed: &[u32],
        inst_mat3: &[f32],
        inst_origins: &[f64],
        tolerance: f64,
        clearance: f64,
    ) -> Result<Vec<u32>, JsValue> {
        self.last_floats = Vec::new();
        let res = self.inner
            .run_chunk_packed(
                flat_positions.to_vec(), flat_indices.to_vec(), packed,
                inst_mat3, inst_origins, tolerance, clearance,
            )
            .map_err(js_err)?;
        self.last_floats = res.floats;
        Ok(res.meta)
    }

    #[wasm_bindgen(js_name = takeChunkFloats)]
    pub fn take_chunk_floats(&mut self) -> Vec<f64> {
        std::mem::take(&mut self.last_floats)
    }
}
