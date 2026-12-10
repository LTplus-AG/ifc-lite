// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Chunk output buffer and JS marshalling for [`super::unbounded_scan`].

use wasm_bindgen::prelude::*;

#[derive(Default)]
pub(super) struct ChunkOutput {
    pub entity_count: u32,
    pub oversized_id_count: u32,
    pub block_min_ids: Vec<u32>,
    pub block_max_ids: Vec<u32>,
    pub block_start_lo: Vec<u32>,
    pub block_start_hi: Vec<u32>,
    pub block_lens: Vec<u32>,
    pub guid_hash_lo: Vec<u32>,
    pub guid_hash_hi: Vec<u32>,
    pub guid_ids: Vec<u32>,
    pub prop_keys: Vec<u32>,
    pub prop_vals: Vec<u32>,
    pub type_keys: Vec<u32>,
    pub type_vals: Vec<u32>,
    pub void_keys: Vec<u32>,
    pub void_vals: Vec<u32>,
    pub style_keys: Vec<u32>,
    pub style_vals: Vec<u32>,
    pub mat_keys: Vec<u32>,
    pub mat_vals: Vec<u32>,
    pub rep_map_ids: Vec<u32>,
    pub project_ids: Vec<u32>,
    pub unit_assign_ids: Vec<u32>,
    pub prod_ids: Vec<u32>,
    pub prod_rgba8: Vec<u32>,
    pub prod_world_xyz: Vec<f32>,
    pub prod_unresolved_parent: Vec<u32>,
    pub prod_rep_map_ids: Vec<u32>,
    pub prod_start_lo: Vec<u32>,
    pub prod_start_hi: Vec<u32>,
    pub prod_lens: Vec<u32>,
    pub shared_place_ids: Vec<u32>,
    pub shared_place_parents: Vec<u32>,
    pub shared_place_mats: Vec<f64>,
}

pub(super) fn chunk_output_to_js(out: &ChunkOutput) -> JsValue {
    let obj = js_sys::Object::new();
    let set = |k: &str, v: &JsValue| crate::api::set_js_prop(&obj, k, v);
    let u32a = |v: &[u32]| JsValue::from(js_sys::Uint32Array::from(v));
    set("entityCount", &JsValue::from(out.entity_count));
    set("oversizedIdCount", &JsValue::from(out.oversized_id_count));
    set("blockMinIds", &u32a(&out.block_min_ids));
    set("blockMaxIds", &u32a(&out.block_max_ids));
    set("blockStartLo", &u32a(&out.block_start_lo));
    set("blockStartHi", &u32a(&out.block_start_hi));
    set("blockLens", &u32a(&out.block_lens));
    set("guidHashLo", &u32a(&out.guid_hash_lo));
    set("guidHashHi", &u32a(&out.guid_hash_hi));
    set("guidIds", &u32a(&out.guid_ids));
    set("propKeys", &u32a(&out.prop_keys));
    set("propVals", &u32a(&out.prop_vals));
    set("typeKeys", &u32a(&out.type_keys));
    set("typeVals", &u32a(&out.type_vals));
    set("voidKeys", &u32a(&out.void_keys));
    set("voidVals", &u32a(&out.void_vals));
    set("styleKeys", &u32a(&out.style_keys));
    set("styleVals", &u32a(&out.style_vals));
    set("matKeys", &u32a(&out.mat_keys));
    set("matVals", &u32a(&out.mat_vals));
    set("repMapIds", &u32a(&out.rep_map_ids));
    set("projectIds", &u32a(&out.project_ids));
    set("unitAssignIds", &u32a(&out.unit_assign_ids));
    set("prodIds", &u32a(&out.prod_ids));
    set("prodRgba8", &u32a(&out.prod_rgba8));
    set("prodWorldXyz", &JsValue::from(js_sys::Float32Array::from(out.prod_world_xyz.as_slice())));
    set("prodUnresolvedParent", &u32a(&out.prod_unresolved_parent));
    set("prodRepMapIds", &u32a(&out.prod_rep_map_ids));
    set("prodStartLo", &u32a(&out.prod_start_lo));
    set("prodStartHi", &u32a(&out.prod_start_hi));
    set("prodLens", &u32a(&out.prod_lens));
    set("sharedPlaceIds", &u32a(&out.shared_place_ids));
    set("sharedPlaceParents", &u32a(&out.shared_place_parents));
    set("sharedPlaceMats", &JsValue::from(js_sys::Float64Array::from(out.shared_place_mats.as_slice())));
    obj.into()
}
