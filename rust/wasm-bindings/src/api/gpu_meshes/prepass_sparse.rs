// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Sparse-arena pre-pass APIs (out-of-core ingest).
//!
//! Runs `resolve_stream_meta_sparse`, `build_sparse_preamble`, `resolve_prepass`,
//! `resolve_geometry_finishes`, `PrepassColumns::build`, and
//! `TypeGeometryPlan::decode_products_reporting` over the worker's bounded
//! `SparseSource` arena. Every stage reports `misses` via `SparseIndex::take_misses`
//! so the host installs indirect refs and retries before accepting the result.

use crate::api::IfcAPI;
use ifc_lite_core::{
    parser::{parse_ref, StepListItems, StepRecord},
    EntityDecoder, SparseIndex,
};
use ifc_lite_processing::{
    project_units::ProjectUnitPlan,
    stream_meta::{resolve_site_origin, resolve_stream_meta_sparse, StreamMeta},
    MeshFrame,
};
use rustc_hash::FxHashSet;
use std::sync::Arc;
use wasm_bindgen::prelude::*;

/// Attach scan-time interned type columns to a `scanEntityIndexShard` JS object.
#[inline(never)]
pub(super) fn attach_shard_type_columns(
    result: &js_sys::Object,
    type_indices: Option<Vec<u16>>,
    type_strings: Option<Vec<String>>,
) {
    if let (Some(indices), Some(strings)) = (type_indices, type_strings) {
        set_u16_prop(result, "typeIndices", &indices);
        let arr = js_sys::Array::new_with_length(strings.len() as u32);
        for (i, name) in strings.iter().enumerate() {
            arr.set(i as u32, JsValue::from_str(name));
        }
        crate::api::set_js_prop(result, "typeStrings", &arr);
    }
}

#[inline(never)]
fn sparse_err(msg: &str) -> JsValue {
    JsValue::from_str(msg)
}

#[inline(never)]
fn set_u32_prop(obj: &js_sys::Object, key: &str, data: &[u32]) {
    crate::api::set_js_prop(obj, key, &js_sys::Uint32Array::from(data));
}

#[inline(never)]
fn set_u16_prop(obj: &js_sys::Object, key: &str, data: &[u16]) {
    crate::api::set_js_prop(obj, key, &js_sys::Uint16Array::from(data));
}

#[inline(never)]
fn next_slice<'a>(cursor: &mut &'a [u32]) -> Result<&'a [u32], JsValue> {
    let (&len_u32, rest) = cursor
        .split_first()
        .ok_or_else(|| sparse_err("sparsePrepass: truncated slice header"))?;
    let (head, tail) = rest
        .split_at_checked(len_u32 as usize)
        .ok_or_else(|| sparse_err("sparsePrepass: slice length out of bounds"))?;
    *cursor = tail;
    Ok(head)
}

#[inline(never)]
fn finish_slices(cursor: &[u32]) -> Result<(), JsValue> {
    if cursor.is_empty() {
        Ok(())
    } else {
        Err(sparse_err("sparsePrepass: trailing packed u32 elements"))
    }
}

/// Resolve each id via `SparseIndex::lookup` (which records absent ids as sparse
/// misses, unlike `peek`), so uninstalled inputs are always surfaced in `misses`.
#[inline(never)]
fn spans_from_ids(index: &SparseIndex, ids: &[u32]) -> Vec<(u32, usize, usize)> {
    ids.iter()
        .filter_map(|&id| index.lookup(id).map(|(s, e)| (id, s, e)))
        .collect()
}

#[inline(never)]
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
            let Some((start, end)) = index.lookup(id) else { continue };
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
        .ok_or_else(|| sparse_err("no sparse session: call sparseBegin before sparse pre-pass"))
    }

    fn take_sparse_misses(&self) -> Vec<u32> {
        self.with_sparse(|session| session.source.take_misses())
            .unwrap_or_default()
    }

    /// Stage 0: extract `#id` references from ONLY the given 0-based STEP
    /// attribute indices of already-installed `ids` in the sparse arena.
    #[inline(never)]
    fn sparse_stage_expand_attrs(&self, mut packed: &[u32]) -> Result<JsValue, JsValue> {
        let ids = next_slice(&mut packed)?;
        let attr_indices = next_slice(&mut packed)?;
        finish_slices(packed)?;
        let out = self
            .with_sparse(|session| {
                let bytes = session.source.bytes();
                let index = session.source.index();
                let mut missing: FxHashSet<u32> = FxHashSet::default();
                let mut note = |target: u32| {
                    if !session.source.contains(target) && !session.source.is_absent(target) {
                        missing.insert(target);
                    }
                };
                for &id in ids {
                    if session.source.is_absent(id) {
                        continue;
                    }
                    let Some((start, end)) = index.peek(id) else {
                        note(id);
                        continue;
                    };
                    let Some(record) = bytes.get(start..end).and_then(StepRecord::parse) else {
                        continue;
                    };
                    for &slot in attr_indices {
                        let Some(token) = record.attr(slot as usize) else { continue };
                        if let Some(items) = StepListItems::of_list(token) {
                            for item in items {
                                if let Some(target) = parse_ref(item) {
                                    note(target);
                                }
                            }
                        } else if let Some(target) = parse_ref(token) {
                            note(target);
                        }
                    }
                }
                let mut out: Vec<u32> = missing.into_iter().collect();
                out.sort_unstable();
                out
            })
            .ok_or_else(|| sparse_err("no sparse session: call sparseBegin before sparse pre-pass"))?;
        Ok(js_sys::Uint32Array::from(out.as_slice()).into())
    }

    /// Stage 1: unit scales, RTC frame, site rotation/origin, sparse preamble,
    /// and inverse colour/texture edges. `header[7..]` are the later projects' ids.
    #[inline(never)]
    fn sparse_stage_meta_and_facts(&self, mut packed: &[u32]) -> Result<JsValue, JsValue> {
        let header = next_slice(&mut packed)?;
        let rtc_candidate_ids = next_slice(&mut packed)?;
        let closure_roots = next_slice(&mut packed)?;
        let record_roots = next_slice(&mut packed)?;
        let colour_map_ids = next_slice(&mut packed)?;
        let texture_map_ids = next_slice(&mut packed)?;
        finish_slices(packed)?;
        if header.len() < 7 {
            return Err(sparse_err("sparsePrepass(1): header requires at least 7 u32s"));
        }
        let project_id = (header[0] != 0).then_some(header[1]);
        let site_id = (header[2] != 0).then_some(header[3]);
        let (total_records, unique_records) = (header[4], header[5]);
        let allow_placement_fallback = header[6] != 0;

        let (bytes, index) = self.sparse_snapshot()?;
        let (meta_res, rtc_sample_count, site_origin, preamble, inv_targets, inv_referrers, misses, mixed) =
            if let Some(pid) = project_id {
                // `SparseIndex::lookup` records a miss when `site_id` is not installed.
                let site_pos = site_id.and_then(|id| index.lookup(id).map(|(s, e)| (id, s, e)));
                let mut decoder = EntityDecoder::with_sparse_index(bytes.as_slice(), Arc::clone(&index)).with_strict_reals();
                let (m, n, mixed) = self.hold_unit_reports(|| {
                    let (m, n) = resolve_stream_meta_sparse(pid, site_pos, rtc_candidate_ids, &mut decoder);
                    (m, n, ProjectUnitPlan::units_differ(&m.unit_scales(project_id), &header[7..], &mut decoder))
                });
                let origin = resolve_site_origin(&m, site_pos, &mut decoder);
                let pre = ifc_lite_core::build_sparse_preamble(&bytes, |id| index.lookup(id), closure_roots, record_roots);
                let (t, r) = inverse_edges_from_ids(&bytes, &index, colour_map_ids, texture_map_ids);
                let miss = self.take_sparse_misses();
                if miss.is_empty() { self.collect_pipeline_refusals(&decoder); }
                (m, n, origin, pre, t, r, miss, mixed)
            } else {
                let m = StreamMeta {
                    length_unit_scale: 1.0, plane_angle_to_radians: 1.0,
                    frame: MeshFrame::select(None, None), building_rotation: None, length_unit_refused: None,
                };
                (m, 0, None, Vec::new(), Vec::new(), Vec::new(), Vec::new(), false)
            };

        let meta_obj = js_sys::Object::new();
        crate::api::set_js_prop(&meta_obj, "type", &"meta".into());
        super::prepass_sharded::set_stream_meta_props(&meta_obj, &meta_res, site_origin);
        let facts_obj = js_sys::Object::new();
        crate::api::set_js_prop(&facts_obj, "type", &"sparse-facts".into());
        crate::api::set_js_prop(&facts_obj, "preamble", &js_sys::Uint8Array::from(preamble.as_slice()));
        set_u32_prop(&facts_obj, "inverseTargets", &inv_targets);
        set_u32_prop(&facts_obj, "inverseReferrers", &inv_referrers);
        let refusal = if project_id.is_none() {
            Some("missing IfcProject id requires whole-file unit resolution")
        } else if total_records != unique_records {
            Some("entity ids that are reused or not indexed")
        } else if misses.is_empty() && mixed {
            Some("projects in different units")
        } else if misses.is_empty() && allow_placement_fallback && rtc_sample_count == 0 {
            Some("placement-bounds RTC fallback requires whole-file scan")
        } else { None };
        if let Some(reason) = refusal {
            crate::api::set_js_prop(&facts_obj, "unsupported", &reason.into());
        }

        let out = js_sys::Object::new();
        crate::api::set_js_prop(&out, "meta", &meta_obj);
        crate::api::set_js_prop(&out, "sparseFacts", &facts_obj);
        crate::api::set_js_prop(&out, "rtcSampleCount", &(rtc_sample_count as u32).into());
        crate::api::set_js_prop(&out, "rtcResolved", &(misses.is_empty() && rtc_sample_count >= 50).into());
        set_u32_prop(&out, "misses", &misses);
        Ok(out.into())
    }

    /// Stage 2: styles, voids, material colours, type-geometry sets, and
    /// material-layer index from the sparse arena.
    #[inline(never)]
    fn sparse_stage_styles_and_columns(
        &self,
        mut packed: &[u32],
        scalars_f64: &[f64],
    ) -> Result<JsValue, JsValue> {
        let flags = next_slice(&mut packed)?;
        let styled_ids = next_slice(&mut packed)?;
        let colour_map_ids = next_slice(&mut packed)?;
        let material_def_ids = next_slice(&mut packed)?;
        let rel_material_ids = next_slice(&mut packed)?;
        let void_ids = next_slice(&mut packed)?;
        let fills_ids = next_slice(&mut packed)?;
        let aggregate_ids = next_slice(&mut packed)?;
        let defines_by_type_ids = next_slice(&mut packed)?;
        let mapped_item_ids = next_slice(&mut packed)?;
        finish_slices(packed)?;
        if flags.len() != 1 || scalars_f64.len() != 1 {
            return Err(sparse_err("sparsePrepass(2): requires 1 flag u32 and 1 f64 scalar"));
        }
        let has_layer_set = flags[0] != 0;
        let plane_angle_to_radians = scalars_f64[0];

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

        let mut decoder = EntityDecoder::with_sparse_index(bytes.as_slice(), Arc::clone(&index)).with_strict_reals();
        decoder.seed_unit_scales(1.0, plane_angle_to_radians); // stage 2 reads no lengths: layer thickness stays raw (caller scales)

        let resolved = ifc_lite_processing::prepass::resolve_prepass(
            &spans,
            &mut decoder,
            ifc_lite_processing::prepass::ResolveOptions {
                collect_indexed_colour_full: false,
                defer_attached_styles: false,
            },
        );
        let finishes =
            ifc_lite_processing::prepass::resolve_geometry_finishes(&spans.styled_items, &mut decoder);
        let styles_obj = super::prepass_styles::styles_payload(&resolved, &finishes, &mut decoder);
        crate::api::set_js_prop(&styles_obj, "type", &"styles".into());

        let cols = super::prepass_columns::PrepassColumns::build(
            &bytes, &spans, &mapped_spans, has_layer_set, &mut decoder,
        );
        // The sparse pre-pass does not request model-wide keys.
        let cols_obj = super::prepass_columns::columns_to_js_object(&cols.type_plan, &cols.material_layers, false);
        crate::api::set_js_prop(&cols_obj, "type", &"prepass-columns".into());

        let misses = self.take_sparse_misses();
        if misses.is_empty() {
            self.collect_pipeline_refusals(&decoder);
        }

        let out = js_sys::Object::new();
        crate::api::set_js_prop(&out, "styles", &styles_obj);
        crate::api::set_js_prop(&out, "columns", &cols_obj);
        set_u32_prop(&out, "misses", &misses);
        Ok(out.into())
    }

    /// Stage 3: decode orphan `IfcTypeProduct` candidates into type-library
    /// geometry job ids.
    #[inline(never)]
    fn sparse_stage_type_jobs(
        &self,
        mut packed: &[u32],
        scalars_f64: &[f64],
    ) -> Result<JsValue, JsValue> {
        let type_candidate_ids = next_slice(&mut packed)?;
        let referenced_repmaps = next_slice(&mut packed)?;
        let instantiated_type_ids = next_slice(&mut packed)?;
        finish_slices(packed)?;
        if scalars_f64.len() != 2 {
            return Err(sparse_err("sparsePrepass(3): requires 2 f64 scalars"));
        }

        let (bytes, index) = self.sparse_snapshot()?;
        let mut candidates = Vec::new();
        for &id in type_candidate_ids {
            let Some((start, end)) = index.lookup(id) else { continue };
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
        let mut decoder = EntityDecoder::with_sparse_index(bytes.as_slice(), Arc::clone(&index)).with_strict_reals();
        decoder.seed_unit_scales(scalars_f64[0], scalars_f64[1]);
        let omitted = plan.decode_products_reporting(&bytes, &candidates, &mut decoder);
        let misses = self.take_sparse_misses();
        if misses.is_empty() {
            self.note_omitted_type_records(&omitted);
            self.collect_pipeline_refusals(&decoder);
        }
        let job_ids: Vec<u32> = plan.jobs().into_iter().map(|(id, ..)| id).collect();
        let out = js_sys::Object::new();
        set_u32_prop(&out, "typeJobIds", &job_ids);
        crate::api::set_js_prop(&out, "omittedTypeRecords", &(omitted.len() as u32).into());
        set_u32_prop(&out, "misses", &misses);
        Ok(out.into())
    }
}

#[wasm_bindgen]
impl IfcAPI {
    /// Unified sparse-arena pre-pass dispatcher (packed length-prefixed `u32`
    /// slices + `f64` scalars) to keep JS/WASM FFI glue minimal:
    /// - `stage = 0`: expand STEP attribute refs (`[ids, attrIndices]`) -> `Uint32Array`
    /// - `stage = 1`: meta & sparse facts (`[header(7), rtcCandidates, closureRoots, recordRoots, colourMaps, textureMaps]`)
    /// - `stage = 2`: styles & columns (`[flags(1), styled, colourMaps, matDefs, relMats, voids, fills, aggs, defByType, mappedItems]`, `[planeAngle]`)
    /// - `stage = 3`: orphan type jobs (`[typeCandidates, refRepmaps, instantiatedTypes]`, `[unitScale, planeAngle]`)
    #[wasm_bindgen(js_name = sparsePrepass)]
    pub fn sparse_prepass(
        &self,
        stage: u32,
        packed_u32: &[u32],
        scalars_f64: &[f64],
    ) -> Result<JsValue, JsValue> {
        match stage {
            0 => self.sparse_stage_expand_attrs(packed_u32),
            1 => self.sparse_stage_meta_and_facts(packed_u32),
            2 => self.sparse_stage_styles_and_columns(packed_u32, scalars_f64),
            3 => self.sparse_stage_type_jobs(packed_u32, scalars_f64),
            4 => { self.sparse_snapshot()?; self.emit_unit_reports(); Ok(JsValue::UNDEFINED) }
            _ => Err(sparse_err("sparsePrepass: unknown stage")),
        }
    }
}
