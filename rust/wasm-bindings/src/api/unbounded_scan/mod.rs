// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Streaming 64-bit STEP lexer and index extractor for multi-100 GiB IFC files.

#![cfg(any(feature = "core", not(feature = "extras")))]

mod after_quote;
mod core;
mod eviction;
mod header;
mod parse;
mod placement;
mod point_list_fast;
mod point_lists;
mod promotion;
mod records;
mod representation;
mod section;
pub(crate) mod wire;

use self::core::UnboundedStreamScannerCore;
use self::wire::{ChunkOutput, U32_KEYS_PIPE};
use wasm_bindgen::prelude::*;

#[cfg(test)]
pub(super) use self::parse::{SPATIAL_BUILDING, SPATIAL_PROJECT, SPATIAL_SITE, SPATIAL_STOREY};

#[wasm_bindgen(typescript_custom_section)]
const SCAN_CHUNK_TYPES: &str = r#"
/** Owned columns returned by UnboundedStreamScanner.pushChunk and finish. */
export interface UnboundedScanChunk {
    entityCount: number;
    oversizedIdCount: number;
    truncatedRecordCount: number;
    truncatedEof: boolean;
    blockMinIds: Uint32Array;
    blockMaxIds: Uint32Array;
    blockStartLo: Uint32Array;
    blockStartHi: Uint32Array;
    blockLens: Uint32Array;
    guidHashLo: Uint32Array;
    guidHashHi: Uint32Array;
    guidIds: Uint32Array;
    propKeys: Uint32Array;
    propVals: Uint32Array;
    typeKeys: Uint32Array;
    typeVals: Uint32Array;
    voidKeys: Uint32Array;
    voidVals: Uint32Array;
    styleKeys: Uint32Array;
    styleVals: Uint32Array;
    matKeys: Uint32Array;
    matVals: Uint32Array;
    repMapIds: Uint32Array;
    projectIds: Uint32Array;
    unitAssignIds: Uint32Array;
    prodIds: Uint32Array;
    prodRgba8: Uint32Array;
    prodUnresolvedParent: Uint32Array;
    prodRepMapIds: Uint32Array;
    prodStartLo: Uint32Array;
    prodStartHi: Uint32Array;
    prodLens: Uint32Array;
    sharedPlaceIds: Uint32Array;
    sharedPlaceParents: Uint32Array;
    spatialNodeIds: Uint32Array;
    aggParents: Uint32Array;
    aggChildren: Uint32Array;
    spatialContainIds: Uint32Array;
    spatialContainCounts: Uint32Array;
    prodWorldXyz: Float32Array;
    /** Nine per product: the first point of its point list, then the box of the list. NaN when it draws none or none is known. */
    prodPoints: Float32Array;
    /** Sparse unresolved rows: product row, partial 3x4 affine, local first point, min and max. */
    pendingPoints: Float64Array;
    sharedPlaceMats: Float64Array;
    spatialNodeKinds: Uint8Array;
    spatialNodeElevations: Float64Array;
    spatialNodeNames: string[];
}
"#;

/// Stateful streaming STEP lexer & index extractor for unbounded IFC files.
#[wasm_bindgen]
pub struct UnboundedStreamScanner {
    inner: Box<UnboundedStreamScannerCore>,
}

#[wasm_bindgen]
impl UnboundedStreamScanner {
    #[wasm_bindgen(constructor)]
    pub fn new(start_in_data: bool) -> Self {
        Self { inner: UnboundedStreamScannerCore::new(start_in_data) }
    }

    /// A successful seed overrides any previously scanned placement with the
    /// same ID until a later STEP definition or successful seed replaces it.
    #[wasm_bindgen(js_name = seedSharedPlacements)]
    pub fn seed_shared_placements(&mut self, ids: &[u32], parents: &[u32], mats: &[f64]) {
        self.inner.seed_shared_placements(ids, parents, mats);
    }

    #[wasm_bindgen(js_name = pushChunk, unchecked_return_type = "UnboundedScanChunk")]
    pub fn push_chunk(&mut self, chunk: &[u8], offset_lo: u32, offset_hi: u32) -> Result<JsValue, JsError> {
        let base_off = u64::from(offset_lo) | (u64::from(offset_hi) << 32);
        let output = self.inner.process_chunk(chunk, base_off, false).map_err(JsError::new)?;
        Ok(chunk_output_to_js(&output))
    }

    /// Resume up to 16,384 placements using records in the most recent push.
    /// A request is [parent id, 12 affine entries, 9 local point entries].
    /// Returns [origin, first point, min, max] per request, NaN when unknown.
    #[wasm_bindgen(js_name = resolveLateProducts)]
    pub fn resolve_late_products(&self, requests: &[f64]) -> Vec<f32> {
        self.inner.resolve_late_products(requests)
    }

    #[wasm_bindgen(js_name = finish, unchecked_return_type = "UnboundedScanChunk")]
    pub fn finish(&mut self) -> JsValue {
        chunk_output_to_js(&self.inner.process_chunk(&[], 0, true).expect("empty span fits u64"))
    }
}

impl UnboundedStreamScanner {
    #[cfg(test)]
    pub(super) fn process_chunk_internal(
        &mut self,
        chunk: &[u8],
        base_off: u64,
        flush_eof: bool,
    ) -> ChunkOutput {
        self.inner.process_chunk(chunk, base_off, flush_eof).expect("valid test span")
    }

    #[cfg(test)]
    pub(super) fn scratch_slot_counts(&self) -> (usize, usize) {
        self.inner.scratch_slot_counts()
    }
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
fn set_prop(obj: &js_sys::Object, k: &str, v: &JsValue) {
    crate::api::set_js_prop(obj, k, v);
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
fn set_f64(obj: &js_sys::Object, k: &str, v: &[f64]) {
    set_prop(obj, k, &JsValue::from(js_sys::Float64Array::from(v)));
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
fn chunk_output_to_js(out: &ChunkOutput) -> JsValue {
    let obj = js_sys::Object::new();
    for (k, v) in [
        ("entityCount", out.entity_count),
        ("oversizedIdCount", out.oversized_id_count),
        ("truncatedRecordCount", out.truncated_record_count),
    ] {
        set_prop(&obj, k, &JsValue::from(v));
    }
    set_prop(&obj, "truncatedEof", &JsValue::from(out.truncated_eof));
    let bytes = U32_KEYS_PIPE.as_bytes();
    let (mut ks, mut col_idx) = (0usize, 0usize);
    while let Some(col) = out.u32s.get(col_idx) {
        let mut ke = ks;
        while bytes.get(ke).is_some_and(|&b| b != b'|') { ke += 1; }
        if let Some(key) = U32_KEYS_PIPE.get(ks..ke) {
            set_prop(&obj, key, &JsValue::from(js_sys::Uint32Array::from(col.as_slice())));
        }
        ks = ke + 1;
        col_idx += 1;
    }
    set_prop(&obj, "prodWorldXyz", &JsValue::from(js_sys::Float32Array::from(out.prod_world_xyz.as_slice())));
    set_prop(&obj, "prodPoints", &JsValue::from(js_sys::Float32Array::from(out.prod_points.as_slice())));
    set_f64(&obj, "pendingPoints", &out.pending_points);
    set_f64(&obj, "sharedPlaceMats", &out.shared_place_mats);
    set_prop(&obj, "spatialNodeKinds", &JsValue::from(js_sys::Uint8Array::from(out.spatial_node_kinds.as_slice())));
    set_f64(&obj, "spatialNodeElevations", &out.spatial_node_elevations);
    let names = js_sys::Array::new_with_length(out.spatial_node_names.len() as u32);
    for (idx, name) in out.spatial_node_names.iter().enumerate() {
        names.set(idx as u32, JsValue::from_str(name));
    }
    set_prop(&obj, "spatialNodeNames", &names.into());
    obj.into()
}

#[cfg(test)]
#[path = "../unbounded_scan_tests.rs"]
mod tests;

#[cfg(test)]
mod after_quote_tests;
