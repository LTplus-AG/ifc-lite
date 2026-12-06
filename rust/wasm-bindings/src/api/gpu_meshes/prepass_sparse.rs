// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Sparse-arena pre-pass APIs (out-of-core ingest).
//!
//! Runs the exact canonical `resolve_stream_meta`, `build_sparse_preamble`,
//! `resolve_prepass`, `resolve_geometry_finishes`, `PrepassColumns::build`, and
//! `TypeGeometryPlan::decode_products_reporting` over the worker's bounded
//! `SparseSource` arena instead of copying a 1+ GB source file into the
//! pre-pass worker's WASM linear memory. Every stage reports `misses` via
//! `SparseIndex::take_misses` so the host installs any indirect reference and
//! retries before accepting the result, preserving byte-identity with the
//! whole-file pre-pass.

use crate::api::IfcAPI;
use ifc_lite_core::{
    parser::{parse_ref, StepListItems, StepRecord},
    EntityDecoder, SparseIndex,
};
use rustc_hash::FxHashSet;
use std::sync::Arc;
use wasm_bindgen::prelude::*;

/// Attach scan-time interned type columns to a `scanEntityIndexShard` JS object.
pub(super) fn attach_shard_type_columns(
    result: &js_sys::Object,
    type_indices: Option<Vec<u16>>,
    type_strings: Option<Vec<String>>,
) {
    if let (Some(indices), Some(strings)) = (type_indices, type_strings) {
        crate::api::set_js_prop(
            result,
            "typeIndices",
            &js_sys::Uint16Array::from(indices.as_slice()),
        );
        let arr = js_sys::Array::new_with_length(strings.len() as u32);
        for (i, name) in strings.iter().enumerate() {
            arr.set(i as u32, JsValue::from_str(name));
        }
        crate::api::set_js_prop(result, "typeStrings", &arr);
    }
}

fn no_sparse_session() -> JsValue {
    JsValue::from_str("no sparse session: call sparseBegin before sparse pre-pass")
}

fn spans_from_ids(index: &SparseIndex, ids: &[u32]) -> Vec<(u32, usize, usize)> {
    ids.iter()
        .filter_map(|&id| index.lookup(id).map(|(s, e)| (id, s, e)))
        .collect()
}

fn inverse_edges_from_ids(
    bytes: &[u8],
    index: &SparseIndex,
    colour_map_ids: &[u32],
    texture_map_ids: &[u32],
) -> (Vec<u32>, Vec<u32>) {
    let mut targets = Vec::new();
    let mut referrers = Vec::new();
    for &(ids, slot) in &[(colour_map_ids, 0usize), (texture_map_ids, 1usize)] {
        for &id in ids {
            let Some((start, end)) = index.lookup(id) else {
                continue;
            };
            let target = bytes
                .get(start..end)
                .and_then(StepRecord::parse)
                .and_then(|record| record.ref_at(slot));
            if let Some(target) = target {
                targets.push(target);
                referrers.push(id);
            }
        }
    }
    (targets, referrers)
}

impl IfcAPI {
    fn sparse_snapshot(&self) -> Result<(Arc<Vec<u8>>, Arc<SparseIndex>), JsValue> {
        self.with_sparse(|session| {
            let _ = session.source.take_misses();
            (session.source.bytes(), session.source.index())
        })
        .ok_or_else(no_sparse_session)
    }

    fn take_sparse_misses(&self) -> Vec<u32> {
        self.with_sparse(|session| session.source.take_misses())
            .unwrap_or_default()
    }
}

#[wasm_bindgen]
impl IfcAPI {
    /// Extract `#id` references from ONLY the given 0-based STEP attribute
    /// indices of already-installed `ids` in the sparse arena, returning every
    /// referenced id not yet present in the arena (sorted, deduplicated).
    ///
    /// Extracts single `#id` attributes and flat `(#id, ...)` lists (not nested
    /// lists or typed wrappers), matching the documented IFC slots such as
    /// `ObjectPlacement` (attr 5), `IfcStyledItem.Styles` (attr 1), and
    /// `IfcRelAssociatesMaterial.RelatingMaterial` (attr 5).
    #[wasm_bindgen(js_name = sparseExpandRecordAttrs)]
    pub fn sparse_expand_record_attrs(&self, ids: &[u32], attr_indices: &[u32]) -> Vec<u32> {
        self.with_sparse(|session| {
            let bytes = session.source.bytes();
            let index = session.source.index();
            let mut missing: FxHashSet<u32> = FxHashSet::default();
            for &id in ids {
                if session.source.is_absent(id) {
                    continue;
                }
                let Some((start, end)) = index.peek(id) else {
                    missing.insert(id);
                    continue;
                };
                let Some(record) = bytes.get(start..end).and_then(StepRecord::parse) else {
                    continue;
                };
                for &slot in attr_indices {
                    let Some(token) = record.attr(slot as usize) else {
                        continue;
                    };
                    if let Some(items) = StepListItems::of_list(token) {
                        for item in items {
                            if let Some(target) = parse_ref(item) {
                                if !session.source.contains(target) && !session.source.is_absent(target) {
                                    missing.insert(target);
                                }
                            }
                        }
                    } else if let Some(target) = parse_ref(token) {
                        if !session.source.contains(target) && !session.source.is_absent(target) {
                            missing.insert(target);
                        }
                    }
                }
            }
            let mut out: Vec<u32> = missing.into_iter().collect();
            out.sort_unstable();
            out
        })
        .unwrap_or_default()
    }

    /// Sparse pre-pass Stage 1: resolve unit scales, RTC frame (sampled in exact
    /// file order from `rtc_candidate_ids`), site rotation/origin, sparse preamble
    /// (install preamble roots in file order when multiple exist), and inverse
    /// colour/texture edges from the sparse arena.
    /// Returns `{ meta, sparseFacts, rtcSampleCount, rtcResolved, misses }`.
    #[wasm_bindgen(js_name = sparsePrepassMetaAndFacts)]
    #[allow(clippy::too_many_arguments)]
    pub fn sparse_prepass_meta_and_facts(
        &self,
        project_id: Option<u32>,
        site_id: Option<u32>,
        rtc_candidate_ids: &[u32],
        closure_roots: &[u32],
        record_roots: &[u32],
        colour_map_ids: &[u32],
        texture_map_ids: &[u32],
        total_records: u32,
        unique_records: u32,
        unsupported_reason: Option<String>,
        allow_placement_fallback: bool,
    ) -> Result<JsValue, JsValue> {
        let (bytes, index) = self.sparse_snapshot()?;
        let site_pos = site_id.and_then(|id| index.lookup(id).map(|(s, e)| (id, s, e)));

        let mut decoder = EntityDecoder::with_sparse_index(&*bytes, Arc::clone(&index)).with_strict_reals();
        let (meta_res, rtc_sample_count) = ifc_lite_processing::stream_meta::resolve_stream_meta_sparse(
            &bytes,
            project_id,
            site_pos,
            rtc_candidate_ids,
            &mut decoder,
            allow_placement_fallback,
        );
        let site_origin = ifc_lite_processing::stream_meta::resolve_site_origin(
            &meta_res,
            site_pos,
            &mut decoder,
        );

        let preamble = ifc_lite_core::build_sparse_preamble(
            &bytes,
            |id| index.lookup(id),
            closure_roots,
            record_roots,
        );
        let (inv_targets, inv_referrers) =
            inverse_edges_from_ids(&bytes, &index, colour_map_ids, texture_map_ids);
        let misses = self.take_sparse_misses();
        if misses.is_empty() {
            self.collect_pipeline_refusals(&decoder);
        }

        let meta_obj = js_sys::Object::new();
        crate::api::set_js_prop(&meta_obj, "type", &"meta".into());
        super::prepass_sharded::set_stream_meta_props(&meta_obj, &meta_res, site_origin);

        let facts_obj = js_sys::Object::new();
        crate::api::set_js_prop(&facts_obj, "type", &"sparse-facts".into());
        crate::api::set_js_prop(&facts_obj, "preamble", &js_sys::Uint8Array::from(preamble.as_slice()));
        crate::api::set_js_prop(&facts_obj, "inverseTargets", &js_sys::Uint32Array::from(inv_targets.as_slice()));
        crate::api::set_js_prop(&facts_obj, "inverseReferrers", &js_sys::Uint32Array::from(inv_referrers.as_slice()));
        let refusal = unsupported_reason.or_else(|| {
            (total_records != unique_records)
                .then(|| "entity ids that are reused or not indexed".to_string())
        });
        if let Some(reason) = refusal {
            crate::api::set_js_prop(&facts_obj, "unsupported", &reason.into());
        }

        let out = js_sys::Object::new();
        crate::api::set_js_prop(&out, "meta", &meta_obj);
        crate::api::set_js_prop(&out, "sparseFacts", &facts_obj);
        crate::api::set_js_prop(&out, "rtcSampleCount", &(rtc_sample_count as u32).into());
        crate::api::set_js_prop(&out, "rtcResolved", &(rtc_sample_count >= 50).into());
        crate::api::set_js_prop(&out, "misses", &js_sys::Uint32Array::from(misses.as_slice()));
        Ok(out.into())
    }

    /// Sparse pre-pass Stage 2: resolve canonical styles, voids, material colours,
    /// type-geometry sets, and material-layer index from the sparse arena.
    /// Returns `{ styles, columns, misses }`.
    #[wasm_bindgen(js_name = sparsePrepassStylesAndColumns)]
    #[allow(clippy::too_many_arguments)]
    pub fn sparse_prepass_styles_and_columns(
        &self,
        styled_ids: &[u32],
        colour_map_ids: &[u32],
        material_def_ids: &[u32],
        rel_material_ids: &[u32],
        void_ids: &[u32],
        fills_ids: &[u32],
        aggregate_ids: &[u32],
        defines_by_type_ids: &[u32],
        mapped_item_ids: &[u32],
        has_layer_set: bool,
        plane_angle_to_radians: f64,
    ) -> Result<JsValue, JsValue> {
        let (bytes, index) = self.sparse_snapshot()?;
        let spans = ifc_lite_processing::prepass::PrepassSpans {
            styled_items: spans_from_ids(&index, styled_ids),
            indexed_colour_maps: spans_from_ids(&index, colour_map_ids),
            material_def_reprs: spans_from_ids(&index, material_def_ids),
            rel_associates_material: spans_from_ids(&index, rel_material_ids),
            void_rels: spans_from_ids(&index, void_ids),
            fills_rels: spans_from_ids(&index, fills_ids),
            aggregate_rels: spans_from_ids(&index, aggregate_ids),
            defines_by_type: spans_from_ids(&index, defines_by_type_ids),
        };
        let mapped_spans = spans_from_ids(&index, mapped_item_ids);

        let mut decoder = EntityDecoder::with_sparse_index(&*bytes, Arc::clone(&index)).with_strict_reals();
        decoder.seed_unit_scales(1.0, plane_angle_to_radians);

        let resolved = ifc_lite_processing::prepass::resolve_prepass(
            &spans,
            &mut decoder,
            ifc_lite_processing::prepass::ResolveOptions {
                collect_indexed_colour_full: false,
                defer_attached_styles: false,
            },
        );
        let finishes = ifc_lite_processing::prepass::resolve_geometry_finishes(
            &spans.styled_items,
            &mut decoder,
        );
        let styles_obj = super::prepass_sharded::styles_payload(&resolved, &finishes, &mut decoder);
        crate::api::set_js_prop(&styles_obj, "type", &"styles".into());

        let cols = super::prepass_columns::PrepassColumns::build(
            &bytes,
            &spans,
            &mapped_spans,
            has_layer_set,
            &mut decoder,
        );
        let cols_obj = super::prepass_columns::columns_to_js_object(&cols.type_plan, &cols.material_layers);
        crate::api::set_js_prop(&cols_obj, "type", &"prepass-columns".into());

        let misses = self.take_sparse_misses();
        if misses.is_empty() {
            self.collect_pipeline_refusals(&decoder);
        }

        let out = js_sys::Object::new();
        crate::api::set_js_prop(&out, "styles", &styles_obj);
        crate::api::set_js_prop(&out, "columns", &cols_obj);
        crate::api::set_js_prop(&out, "misses", &js_sys::Uint32Array::from(misses.as_slice()));
        Ok(out.into())
    }

    /// Sparse pre-pass Stage 3: decode orphan `IfcTypeProduct` candidates into
    /// type-library geometry job ids. Returns `{ typeJobIds, omittedTypeRecords, misses }`.
    #[wasm_bindgen(js_name = sparsePrepassTypeJobs)]
    pub fn sparse_prepass_type_jobs(
        &self,
        type_candidate_ids: &[u32],
        referenced_repmaps: &[u32],
        instantiated_type_ids: &[u32],
        length_unit_scale: f64,
        plane_angle_to_radians: f64,
    ) -> Result<JsValue, JsValue> {
        let (bytes, index) = self.sparse_snapshot()?;
        let mut candidates = Vec::new();
        for &id in type_candidate_ids {
            let Some((start, end)) = index.lookup(id) else {
                continue;
            };
            let kw = bytes
                .get(start..end)
                .and_then(StepRecord::parse)
                .and_then(|r| r.keyword())
                .unwrap_or("");
            if let Some(ty) = ifc_lite_core::type_product_ifc_type(kw) {
                candidates.push((id, start, end, ty));
            }
        }
        let mut plan = ifc_lite_processing::discovery::TypeGeometryPlan::from_sets(
            referenced_repmaps.iter().copied().collect(),
            instantiated_type_ids.iter().copied().collect(),
            ifc_lite_processing::element::TypeGeometryMode::EmitTagged,
        );
        let mut decoder = EntityDecoder::with_sparse_index(&*bytes, Arc::clone(&index)).with_strict_reals();
        decoder.seed_unit_scales(length_unit_scale, plane_angle_to_radians);
        let omitted = plan.decode_products_reporting(&bytes, &candidates, &mut decoder);
        let misses = self.take_sparse_misses();
        if misses.is_empty() {
            self.note_omitted_type_records(&omitted);
            self.collect_pipeline_refusals(&decoder);
        }
        let job_ids: Vec<u32> = plan.jobs().into_iter().map(|(id, ..)| id).collect();
        let out = js_sys::Object::new();
        crate::api::set_js_prop(&out, "typeJobIds", &js_sys::Uint32Array::from(job_ids.as_slice()));
        crate::api::set_js_prop(&out, "omittedTypeRecords", &(omitted.len() as u32).into());
        crate::api::set_js_prop(&out, "misses", &js_sys::Uint32Array::from(misses.as_slice()));
        Ok(out.into())
    }
}
