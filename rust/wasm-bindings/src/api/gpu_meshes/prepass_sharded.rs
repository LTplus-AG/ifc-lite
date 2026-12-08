// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Sharded pre-pass wasm APIs (split from `prepass.rs`): the per-worker
//! entity-index shard scan, the per-worker styled-item slice resolver, and
//! the canonical styles finalize that merges the shard results. The main
//! sharded pre-pass entry (`buildPrePassStreamingSharded`) lives in
//! `prepass_owned_columns.rs`; its serial twin lives in `prepass.rs`.

use crate::api::IfcAPI;
use wasm_bindgen::prelude::*;

/// One `[r, g, b, a]` per id. `finalizePrepassStyles` reads four floats per id
/// from both style column pairs, and under wasm `panic=abort` a read past the
/// end traps the instance, so any other length is refused before either pair
/// is read (#4614).
pub(super) fn check_rgba_columns(what: &str, ids: &[u32], colors: &[f32]) -> Result<(), String> {
    if colors.len().is_multiple_of(4) && colors.len() / 4 == ids.len() {
        return Ok(());
    }
    Err(format!(
        "{what} style columns disagree: {} ids need {} colour floats, got {}",
        ids.len(),
        ids.len() as u64 * 4,
        colors.len()
    ))
}

/// The `unitScale` wire value: NaN when the length unit is refused (#7678),
/// which every batch router the host builds from it refuses, so the browser
/// meshes nothing rather than the model at a metre scale. One encoder for the
/// JS object below and the native C4-0 parity gate.
pub(super) fn stream_meta_unit_scale(meta: &ifc_lite_processing::stream_meta::StreamMeta) -> f64 {
    if meta.length_unit_refused.is_some() {
        f64::NAN
    } else {
        meta.length_unit_scale
    }
}

/// Serialize the shared [`StreamMeta`] onto a JS object as the wire fields the
/// host reads: `unitScale`, `planeAngleToRadians`, `rtcOffset` (`[x,y,z]`),
/// `needsShift`, `buildingRotation` and `siteOrigin` (`[x,y,z]` metres; both
/// `null` when absent). Used by both the
/// `buildPrePassOnce` result object and the streaming `meta` events so all
/// three emission points serialize identically.
#[inline(never)]
pub(super) fn set_stream_meta_props(
    obj: &js_sys::Object,
    meta: &ifc_lite_processing::stream_meta::StreamMeta,
    site_origin: Option<[f64; 3]>,
) {
    // `unitRefused` says why a NaN `unitScale` was sent.
    crate::api::set_js_prop(obj, "unitScale", &stream_meta_unit_scale(meta).into());
    crate::api::set_js_prop(obj, "unitRefused", &meta.length_unit_refused.is_some().into());
    crate::api::set_js_prop(obj, "planeAngleToRadians", &meta.plane_angle_to_radians.into());
    let (rtc_x, rtc_y, rtc_z) = meta.frame.rtc_offset();
    let rtc_arr = js_sys::Float64Array::from([rtc_x, rtc_y, rtc_z].as_slice());
    crate::api::set_js_prop(obj, "rtcOffset", &rtc_arr);
    crate::api::set_js_prop(obj, "needsShift", &meta.frame.needs_shift().into());
    match meta.building_rotation {
        Some(rot) => crate::api::set_js_prop(obj, "buildingRotation", &rot.into()),
        None => crate::api::set_js_prop(obj, "buildingRotation", &JsValue::NULL),
    };
    match site_origin {
        Some(origin) => {
            let arr = js_sys::Float64Array::new_with_length(3);
            arr.copy_from(&origin);
            crate::api::set_js_prop(obj, "siteOrigin", &arr)
        }
        None => crate::api::set_js_prop(obj, "siteOrigin", &JsValue::NULL),
    };
}

/// Byte offsets as a `Uint32Array` (shard offsets fit the u32 column ceiling).
fn offsets_u32(offsets: &[usize]) -> js_sys::Uint32Array {
    let offsets: Vec<u32> = offsets
        .iter()
        .map(|&offset| {
            debug_assert!(offset <= u32::MAX as usize, "shard offset exceeds the u32 column ceiling");
            offset as u32
        })
        .collect();
    js_sys::Uint32Array::from(offsets.as_slice())
}

#[wasm_bindgen]
impl IfcAPI {
    /// SPIKE (sharded pre-pass): scan the entity index over a single byte range.
    ///
    /// Each idle browser geometry worker calls this on its `[range_start,
    /// range_end)` shard; the main thread stitches the returned columns into the
    /// full entity index (byte-identical to the single-threaded
    /// `build_entity_index`) by binary-searching each shard for the previous
    /// shard's `handoff`. Delegates to
    /// `ifc_lite_processing::scan_shard_classified_with_refusals` — a
    /// separately-maintained loop over the same `EntityScanner` primitive as
    /// `scan_shard` (the one the native `build_entity_index_parallel` fans across
    /// cores), plus a per-record class column this sharded path also needs. The
    /// two loops' records/handoff are kept in parity by a dedicated test
    /// (`rust/processing/tests/issue_2053_shard_scan_parity.rs`), not by
    /// delegation — edit one without the other and that test catches the drift.
    ///
    /// Byte offsets returned are GLOBAL (relative to file start), so the
    /// `ids`/`starts`/`lengths`/`classes` columns concatenate without
    /// rewriting; `typeIndices` index a per-shard `typeStrings` table, so a
    /// stitch remaps them. Returns a plain object:
    ///   `{ ids: Uint32Array, starts: Uint32Array, lengths: Uint32Array,
    ///      classes: Uint8Array, handoff: number,
    ///      oversizedIdStarts: Uint32Array, malformedStarts: Uint32Array,
    ///      typeIndices?: Uint16Array, typeStrings?: string[] }`
    /// where `typeIndices` / `typeStrings` carry scan-time interned STEP type
    /// names, present only when `with_types` is `true` (the out-of-core sparse
    /// pre-pass needs them; the whole-file sharded load does not pay for them)
    /// and omitted if a shard exceeds 65,536 distinct keywords, `classes`
    /// is the parallel per-record prepass class byte
    /// (`PREPASS_CLASS_*`: named code in the low bits plus the geometry-job /
    /// type-candidate flags) the host filters on to rebuild pre-pass span
    /// lists, and `handoff` is the global start of the first entity at/after
    /// `range_end` (the next shard's first real entity), or `-1` at EOF.
    ///
    /// `oversizedIdStarts` carries the global start byte of every record this
    /// shard refused for an express id above `u32::MAX` (#3395). Offsets, not
    /// a count, and deliberately NOT reported from here: a shard begins at an
    /// arbitrary byte, so it can start inside a quoted value and refuse a
    /// string literal shaped like `#4294967297=IFCWALL(` — text no file
    /// declared. Reporting per shard would warn "skipped N records" on a file
    /// that is fine. The host's stitch keeps only the offsets at/after the
    /// retained boundary it computed for this shard and reports once, which is
    /// what makes the number attributable to a record the stitch retained
    /// (#3430).
    #[wasm_bindgen(js_name = scanEntityIndexShard)]
    pub fn scan_entity_index_shard(
        &self,
        data: &[u8],
        range_start: u32,
        range_end: u32,
        with_types: Option<bool>,
    ) -> JsValue {
        let total = data.len();
        let start = (range_start as usize).min(total);
        let end = (range_end as usize).min(total);
        let scan = if with_types == Some(true) {
            ifc_lite_processing::scan_shard_with_types(data, start, end)
        } else {
            // Shared named-result scanner; preserve the established JS wire.
            ifc_lite_processing::scan_shard_result(data, start, end, true)
        };
        let records = scan.records;
        let classes = scan.classes.expect("classified scan");
        let handoff = scan.handoff;
        let oversized_id_starts = scan.refusals;

        let n = records.len();
        let mut ids_buf = Vec::with_capacity(n);
        let mut starts_buf = Vec::with_capacity(n);
        let mut lengths_buf = Vec::with_capacity(n);
        for &(id, s, e) in &records {
            ids_buf.push(id);
            starts_buf.push(s as u32);
            lengths_buf.push((e - s) as u32);
        }
        let ids = js_sys::Uint32Array::from(ids_buf.as_slice());
        let starts = js_sys::Uint32Array::from(starts_buf.as_slice());
        let lengths = js_sys::Uint32Array::from(lengths_buf.as_slice());

        let result = js_sys::Object::new();
        crate::api::set_js_prop(&result, "ids", &ids);
        crate::api::set_js_prop(&result, "starts", &starts);
        crate::api::set_js_prop(&result, "lengths", &lengths);
        // Per-record prepass class (PREPASS_CLASS_*): styled items plus the
        // colour-map/material/void/fills/aggregate support classes are tagged,
        // letting the host extract every span list resolveStyledItemsShard +
        // finalizePrepassStyles need from the stitched columns without waiting
        // for the serial pre-pass scan.
        crate::api::set_js_prop(&result, "classes", &js_sys::Uint8Array::from(classes.as_slice()));
        let handoff_val: f64 = match handoff {
            Some(h) => h as f64,
            None => -1.0,
        };
        crate::api::set_js_prop(&result, "handoff", &handoff_val.into());
        // #3395: the stitched columns are the ONLY thing the parser worker sees
        // on the SAB-backed pre-scanned load, and a refused record is absent
        // from them by construction — the host cannot recount it. Carry the
        // offsets so the stitch can attribute them and `scanIfcEntities` can
        // report ONCE on the canonical viewer path, instead of returning an
        // apparently clean, incomplete model. No console line from here: a
        // per-shard report is exactly the false alarm #3430 retracted.
        crate::api::set_js_prop(&result, "oversizedIdStarts", &offsets_u32(&oversized_id_starts));
        // Start bytes of records the scanner dropped as malformed. A window
        // scan (out of core) that cuts a record re-hunts from inside it and
        // can mint records from string text, so the host refuses a non-EOF
        // window holding one. The whole-file path never reads this column.
        crate::api::set_js_prop(&result, "malformedStarts", &offsets_u32(&scan.malformed_starts));
        super::prepass_sparse::attach_shard_type_columns(&result, scan.type_indices, scan.type_strings);
        result.into()
    }

    /// Sharded pre-pass: resolve ONE contiguous (file-ordered) slice of the
    /// styled-item span list on this worker, against the entity index installed
    /// by `setEntityIndex`. Returns raw resolved maps as flat columns:
    /// `{ orphanIds, orphanColors (f32 rgba per id), geomIds, geomColors,
    /// geomFinishes }`, where `geomFinishes` is the #5582 `[metallic,
    /// roughness]` pair per `geomIds` entry (NaN when unauthored), from
    /// `resolve_geometry_finishes` over this slice.
    /// The host merges shard results IN SHARD ORDER with first-wins per
    /// geometry id, reproducing the serial resolver's file-order precedence,
    /// then hands the merged columns to `finalizePrepassStyles`.
    /// `spans` is `[id, start, len]` triples.
    #[wasm_bindgen(js_name = resolveStyledItemsShard)]
    pub fn resolve_styled_items_shard(&self, data: &[u8], spans: &[u32]) -> Result<JsValue, JsValue> {
        use ifc_lite_core::EntityDecoder;
        let index = {
            let slot = self.content.cached_entity_index
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            slot.clone()
        };
        let Some(index) = index else {
            return Err(JsValue::from_str(
                "resolveStyledItemsShard: no entity index installed (setEntityIndex must run first)",
            ));
        };
        let mut decoder = EntityDecoder::with_arc_columnar_index(data, index).with_strict_reals(); // native parity (#7678)
        let styled: Vec<(u32, usize, usize)> = spans
            .chunks_exact(3)
            .map(|c| (c[0], c[1] as usize, c[1] as usize + c[2] as usize))
            .collect();
        let mut orphan = rustc_hash::FxHashMap::default();
        let mut geom = rustc_hash::FxHashMap::default();
        let mut deferred = Vec::new();
        ifc_lite_processing::prepass::resolve_styled_items_into(
            &styled,
            &mut decoder,
            false,
            &mut orphan,
            &mut geom,
            &mut deferred,
        );
        // #5582: this slice's finishes, first-wins in the slice's file order
        // exactly like `geom`. Emitted aligned to `geomIds` below, so the host's
        // first-wins colour merge picks each id's finish from the same slice.
        let finishes = ifc_lite_processing::prepass::resolve_geometry_finishes(&styled, &mut decoder);

        self.collect_pipeline_refusals(&decoder);
        let mut orphan_ids_buf = Vec::with_capacity(orphan.len());
        let mut orphan_colors_buf = Vec::with_capacity(orphan.len() * 4);
        for (&id, color) in &orphan {
            orphan_ids_buf.push(id);
            orphan_colors_buf.extend_from_slice(color);
        }
        let orphan_ids = js_sys::Uint32Array::from(orphan_ids_buf.as_slice());
        let orphan_colors = js_sys::Float32Array::from(orphan_colors_buf.as_slice());
        let mut geom_ids_buf = Vec::with_capacity(geom.len());
        let mut geom_colors_buf = Vec::with_capacity(geom.len() * 4);
        let mut geom_finishes_buf = Vec::with_capacity(geom.len() * 2);
        for (&id, info) in &geom {
            geom_ids_buf.push(id);
            geom_colors_buf.extend_from_slice(&info.color);
            let finish = ifc_lite_processing::prepass::finish_to_wire(finishes.get(&id).copied());
            geom_finishes_buf.extend_from_slice(&finish);
        }
        let geom_ids = js_sys::Uint32Array::from(geom_ids_buf.as_slice());
        let geom_colors = js_sys::Float32Array::from(geom_colors_buf.as_slice());
        let geom_finishes = js_sys::Float32Array::from(geom_finishes_buf.as_slice());
        let result = js_sys::Object::new();
        crate::api::set_js_prop(&result, "orphanIds", &orphan_ids);
        crate::api::set_js_prop(&result, "orphanColors", &orphan_colors);
        crate::api::set_js_prop(&result, "geomIds", &geom_ids);
        crate::api::set_js_prop(&result, "geomColors", &geom_colors);
        crate::api::set_js_prop(&result, "geomFinishes", &geom_finishes);
        Ok(result.into())
    }

    /// Sharded pre-pass: merge the shard-resolved styled-item columns with the
    /// SUPPORT spans (extracted host-side from the shard classes) and run the
    /// CANONICAL styles flatten. Returns the exact `styles` event payload the
    /// serial path emits. Runs on any worker with `setEntityIndex` installed.
    /// Span arguments are `[id, start, len]` triples; `plane_angle_to_radians`
    /// comes from the meta event. `orphanColors` / `geomColors` carry exactly
    /// four floats per id in `orphanIds` / `geomIds`; any other length throws
    /// before either column is read. The payload's `styleFinishes` come from
    /// the geometry finishes a preceding `setPrepassGeometryFinishes` stashed
    /// (consumed here); without that call they are all NaN.
    #[wasm_bindgen(js_name = finalizePrepassStyles)]
    #[allow(clippy::too_many_arguments)]
    pub fn finalize_prepass_styles(
        &self,
        data: &[u8],
        orphan_ids: &[u32],
        orphan_colors: &[f32],
        geom_ids: &[u32],
        geom_colors: &[f32],
        colour_map_spans: &[u32],
        material_def_spans: &[u32],
        rel_material_spans: &[u32],
        void_spans: &[u32],
        fills_spans: &[u32],
        aggregate_spans: &[u32],
        plane_angle_to_radians: f64,
    ) -> Result<JsValue, JsValue> {
        use ifc_lite_core::EntityDecoder;
        check_rgba_columns("orphan", orphan_ids, orphan_colors)
            .and_then(|()| check_rgba_columns("geometry", geom_ids, geom_colors))
            .map_err(|message| JsValue::from_str(&format!("finalizePrepassStyles: {message}")))?;
        fn triples(v: &[u32]) -> Vec<(u32, usize, usize)> {
            v.chunks_exact(3)
                .map(|c| (c[0], c[1] as usize, c[1] as usize + c[2] as usize))
                .collect()
        }
        let stashed_support = ifc_lite_processing::prepass::PrepassSpans {
            styled_items: Vec::new(),
            indexed_colour_maps: triples(colour_map_spans),
            material_def_reprs: triples(material_def_spans),
            rel_associates_material: triples(rel_material_spans),
            void_rels: triples(void_spans),
            fills_rels: triples(fills_spans),
            aggregate_rels: triples(aggregate_spans),
            // Not plumbed across this wasm_bindgen boundary (no
            // rel-defines-by-type span param here yet): occurrences merged
            // via this sharded-finalize path get no type-material fallback.
            // The serial and columns-discovery paths (the common case) do.
            defines_by_type: Vec::new(),
        };
        let index = {
            let slot = self.content.cached_entity_index
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            slot.clone()
        };
        let Some(index) = index else {
            return Err(JsValue::from_str("finalizePrepassStyles: no entity index"));
        };
        let mut decoder = EntityDecoder::with_arc_columnar_index(data, index).with_strict_reals(); // native parity (#7678)
        decoder.seed_unit_scales(1.0, plane_angle_to_radians);

        // Rebuild the shard-merged styled maps and SEED them into the resolver
        // BEFORE the support-span loops: the material chain consults
        // orphan_styled_items, so injecting after resolve_prepass loses
        // material-dependent styles.
        let mut orphan_seed = rustc_hash::FxHashMap::default();
        for (&id, rgba) in orphan_ids.iter().zip(orphan_colors.chunks_exact(4)) {
            orphan_seed.insert(id, [rgba[0], rgba[1], rgba[2], rgba[3]]);
        }
        // Geometry styles stay as COLUMNS (stage 2): the support resolution
        // only consults the ORPHAN map (material chain), and the column-based
        // flatten below never builds the 4M-entry geometry hashmap.
        let resolved = ifc_lite_processing::prepass::resolve_prepass_with_style_seeds(
            &stashed_support,
            &mut decoder,
            ifc_lite_processing::prepass::ResolveOptions {
                collect_indexed_colour_full: false,
                defer_attached_styles: false,
            },
            Some((orphan_seed, rustc_hash::FxHashMap::default())),
        );
        let (style_ids, style_colors) = ifc_lite_processing::flat_styles_rgba8_from_geometry_columns(
            geom_ids,
            geom_colors,
            &resolved,
            &mut decoder,
        );
        // Geometry wins every id it shares with a fallback in that flatten, so
        // a per-id lookup into the geometry finishes is aligned by construction.
        let geom_finishes = self.take_pending_geometry_finishes();
        let style_finishes = ifc_lite_processing::prepass::style_finishes_for_ids(&style_ids, |id| {
            geom_finishes.get(&id).copied()
        });

        self.collect_pipeline_refusals(&decoder);
        Ok(styles_payload_with_flat((style_ids, style_colors, style_finishes), &resolved).into())
    }
}

/// Serialize a [`ResolvedPrepass`] into the flat `styles` wire payload
/// (styleIds/styleColors/styleFinishes/voidKeys/voidCounts/voidValues/materialElementIds/
/// materialColorCounts/materialColors). Shared by the serial pre-pass's
/// styles event and the sharded finalize so the two cannot drift.
#[inline(never)]
pub(super) fn styles_payload(
    resolved: &ifc_lite_processing::prepass::ResolvedPrepass,
    geometry_finishes: &rustc_hash::FxHashMap<u32, ifc_lite_processing::style::SpecularMaterial>,
    decoder: &mut ifc_lite_core::EntityDecoder,
) -> js_sys::Object {
    let flat =
        ifc_lite_processing::prepass::flat_styles_with_finishes(resolved, geometry_finishes, decoder);
    styles_payload_with_flat(flat, resolved)
}

/// [`styles_payload`] with the style columns precomputed (the sharded
/// finalize computes them via the column-based flatten).
#[inline(never)]
pub(super) fn styles_payload_with_flat(
    (style_ids_vec, style_colors_vec, style_finishes_vec): (Vec<u32>, Vec<u8>, Vec<f32>),
    resolved: &ifc_lite_processing::prepass::ResolvedPrepass,
) -> js_sys::Object {
    let (void_keys_vec, void_counts_vec, void_values_vec) =
        ifc_lite_processing::prepass::flat_voids(&resolved.void_index);
    let (mat_ids_vec, mat_counts_vec, mat_colors_vec) =
        ifc_lite_processing::prepass::flat_material_colors(&resolved.element_material_colors);
    let result = js_sys::Object::new();
    crate::api::set_js_prop(&result, "styleIds", &js_sys::Uint32Array::from(style_ids_vec.as_slice()));
    crate::api::set_js_prop(&result, "styleColors", &js_sys::Uint8Array::from(style_colors_vec.as_slice()));
    crate::api::set_js_prop(&result, "styleFinishes", &js_sys::Float32Array::from(style_finishes_vec.as_slice()));
    crate::api::set_js_prop(&result, "voidKeys", &js_sys::Uint32Array::from(void_keys_vec.as_slice()));
    crate::api::set_js_prop(&result, "voidCounts", &js_sys::Uint32Array::from(void_counts_vec.as_slice()));
    crate::api::set_js_prop(&result, "voidValues", &js_sys::Uint32Array::from(void_values_vec.as_slice()));
    crate::api::set_js_prop(&result, "materialElementIds", &js_sys::Uint32Array::from(mat_ids_vec.as_slice()));
    crate::api::set_js_prop(&result, "materialColorCounts", &js_sys::Uint32Array::from(mat_counts_vec.as_slice()));
    crate::api::set_js_prop(&result, "materialColors", &js_sys::Uint8Array::from(mat_colors_vec.as_slice()));
    result
}

#[cfg(test)]
#[path = "prepass_sharded_tests.rs"]
mod tests;
