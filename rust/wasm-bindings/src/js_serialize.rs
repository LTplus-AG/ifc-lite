// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Direct `js_sys::Object` serializers for the core load path's diagnostics
//! contracts so the core wasm bundle does not link `serde` / `serde_core` /
//! `serde-wasm-bindgen` (~200 KB) solely for three small structs.
//!
//! Every non-`#[non_exhaustive]` struct is destructured exhaustively so
//! adding a field fails compilation here instead of silently dropping it from
//! the JS wire payload. `BudgetRefusal` and `PipelineDiagnosticsReport` are
//! `#[non_exhaustive]` in their defining crates, so their field completeness
//! is pinned against `serde_json` in `js_serialize_tests.rs`. Field names,
//! omission rules (`skip_serializing_if`), and `u64` number conversion mirror
//! the existing `serde_wasm_bindgen` plain-object output identically.

use ifc_lite_geometry::{
    BudgetRefusal, ClassificationSummary, GeometryDiagnostics, HostBbox, ReasonCount,
    RectFastSummary, WorstHost,
};
use ifc_lite_processing::{
    PipelineDiagnostics, PipelineDiagnosticsReport, PipelinePhaseTimings,
};
use wasm_bindgen::JsValue;

#[inline]
fn set(obj: &js_sys::Object, key: &str, value: JsValue) {
    let _ = js_sys::Reflect::set(obj, &JsValue::from_str(key), &value);
}

#[inline]
fn js_u64(v: u64) -> JsValue {
    const MAX_SAFE_INT: u64 = (1u64 << 53) - 1;
    if v <= MAX_SAFE_INT {
        JsValue::from_f64(v as f64)
    } else {
        JsValue::from(v)
    }
}

fn rect_fast_to_js(rf: &RectFastSummary) -> JsValue {
    let RectFastSummary {
        fired,
        openings_cut,
        defer_host_not_box,
        defer_not_through,
        defer_off_face,
        defer_near_edge,
        defer_no_openings,
        defer_too_many_openings,
    } = *rf;
    let obj = js_sys::Object::new();
    set(&obj, "fired", js_u64(fired));
    set(&obj, "openingsCut", js_u64(openings_cut));
    set(&obj, "deferHostNotBox", js_u64(defer_host_not_box));
    set(&obj, "deferNotThrough", js_u64(defer_not_through));
    set(&obj, "deferOffFace", js_u64(defer_off_face));
    set(&obj, "deferNearEdge", js_u64(defer_near_edge));
    set(&obj, "deferNoOpenings", js_u64(defer_no_openings));
    set(&obj, "deferTooManyOpenings", js_u64(defer_too_many_openings));
    obj.into()
}

fn classification_to_js(c: &ClassificationSummary) -> JsValue {
    let ClassificationSummary {
        rectangular,
        diagonal,
        non_rectangular,
        total,
    } = *c;
    let obj = js_sys::Object::new();
    set(&obj, "rectangular", js_u64(rectangular));
    set(&obj, "diagonal", js_u64(diagonal));
    set(&obj, "nonRectangular", js_u64(non_rectangular));
    set(&obj, "total", js_u64(total));
    obj.into()
}

fn reason_counts_to_js(items: &[ReasonCount]) -> JsValue {
    let arr = js_sys::Array::new_with_length(items.len() as u32);
    for (i, rc) in items.iter().enumerate() {
        let ReasonCount { reason, count } = rc;
        let obj = js_sys::Object::new();
        set(&obj, "reason", JsValue::from_str(reason));
        set(&obj, "count", js_u64(*count));
        arr.set(i as u32, obj.into());
    }
    arr.into()
}

fn vec3_f32_to_js(v: [f32; 3]) -> JsValue {
    let arr = js_sys::Array::new_with_length(3);
    arr.set(0, JsValue::from_f64(v[0] as f64));
    arr.set(1, JsValue::from_f64(v[1] as f64));
    arr.set(2, JsValue::from_f64(v[2] as f64));
    arr.into()
}

fn bbox_to_js(b: &HostBbox) -> JsValue {
    let HostBbox { min, max } = *b;
    let obj = js_sys::Object::new();
    set(&obj, "min", vec3_f32_to_js(min));
    set(&obj, "max", vec3_f32_to_js(max));
    obj.into()
}

fn worst_hosts_to_js(hosts: &[WorstHost]) -> JsValue {
    let arr = js_sys::Array::new_with_length(hosts.len() as u32);
    for (i, h) in hosts.iter().enumerate() {
        let WorstHost {
            product_id,
            ifc_type,
            openings,
            csg_failures,
            first_failure_label,
            bbox,
            triangle_count,
        } = h;
        let obj = js_sys::Object::new();
        set(&obj, "productId", JsValue::from_f64(*product_id as f64));
        set(&obj, "ifcType", JsValue::from_str(ifc_type));
        set(&obj, "openings", js_u64(*openings));
        set(&obj, "csgFailures", js_u64(*csg_failures));
        if let Some(label) = first_failure_label {
            set(&obj, "firstFailureLabel", JsValue::from_str(label));
        }
        if let Some(bbox) = bbox {
            set(&obj, "bbox", bbox_to_js(bbox));
        }
        if let Some(tris) = *triangle_count {
            set(&obj, "triangleCount", js_u64(tris));
        }
        arr.set(i as u32, obj.into());
    }
    arr.into()
}

fn budget_refusals_to_js(refusals: &[BudgetRefusal]) -> JsValue {
    let arr = js_sys::Array::new_with_length(refusals.len() as u32);
    for (i, r) in refusals.iter().enumerate() {
        let BudgetRefusal {
            budget,
            limit,
            reached,
            source_id,
            product_id,
            product_type,
            global_id,
            ..
        } = r;
        let obj = js_sys::Object::new();
        set(&obj, "budget", JsValue::from_str(budget));
        set(&obj, "limit", JsValue::from_f64(*limit as f64));
        set(&obj, "reached", js_u64(*reached));
        set(&obj, "sourceId", JsValue::from_f64(*source_id as f64));
        set(
            &obj,
            "productId",
            product_id.map_or(JsValue::UNDEFINED, |id| JsValue::from_f64(id as f64)),
        );
        set(
            &obj,
            "productType",
            product_type.as_deref().map_or(JsValue::UNDEFINED, JsValue::from_str),
        );
        set(
            &obj,
            "GlobalId",
            global_id.as_deref().map_or(JsValue::UNDEFINED, JsValue::from_str),
        );
        arr.set(i as u32, obj.into());
    }
    arr.into()
}

pub(crate) fn geometry_diagnostics_to_js(d: &GeometryDiagnostics) -> JsValue {
    let GeometryDiagnostics {
        schema_version,
        total_csg_failures,
        products_with_failures,
        hosts_with_openings,
        classification,
        failures_by_reason,
        silent_no_ops,
        rect_fast,
        worst_hosts,
        oversized_ref_drops,
        total_unsupported_items,
        unsupported_items_by_type,
        budget_refusals,
        total_budget_refusals,
    } = d;
    let obj = js_sys::Object::new();
    set(&obj, "schemaVersion", JsValue::from_f64(*schema_version as f64));
    set(&obj, "totalCsgFailures", js_u64(*total_csg_failures));
    set(&obj, "productsWithFailures", js_u64(*products_with_failures));
    set(&obj, "hostsWithOpenings", js_u64(*hosts_with_openings));
    set(&obj, "classification", classification_to_js(classification));
    set(&obj, "failuresByReason", reason_counts_to_js(failures_by_reason));
    set(&obj, "silentNoOps", js_u64(*silent_no_ops));
    set(&obj, "rectFast", rect_fast_to_js(rect_fast));
    set(&obj, "worstHosts", worst_hosts_to_js(worst_hosts));
    set(&obj, "oversizedRefDrops", js_u64(*oversized_ref_drops));
    set(&obj, "totalUnsupportedItems", js_u64(*total_unsupported_items));
    set(&obj, "unsupportedItemsByType", reason_counts_to_js(unsupported_items_by_type));
    if !budget_refusals.is_empty() {
        set(&obj, "budgetRefusals", budget_refusals_to_js(budget_refusals));
    }
    set(&obj, "totalBudgetRefusals", js_u64(*total_budget_refusals));
    obj.into()
}

pub(crate) fn pipeline_diagnostics_to_js(report: &PipelineDiagnosticsReport) -> JsValue {
    let PipelineDiagnosticsReport {
        pipeline,
        refused_input_elements,
        refused_prepass_records,
        omitted_type_records,
        ..
    } = report;
    let PipelineDiagnostics {
        schema_version,
        batches,
        element_count,
        mesh_count,
        triangle_count,
        backstop_count,
        total_csg_failures,
        products_with_failures,
        hosts_with_openings,
        silent_no_ops,
        rect_fast,
        point_cache_hits,
        point_cache_misses,
        faceted_brep_ms,
        phase_ms,
    } = pipeline;
    let PipelinePhaseTimings {
        entity_scan_ms,
        lookup_ms,
        preprocess_ms,
        parse_ms,
        geometry_ms,
        total_ms,
    } = *phase_ms;
    let obj = js_sys::Object::new();
    set(&obj, "schemaVersion", JsValue::from_f64(*schema_version as f64));
    set(&obj, "batches", js_u64(*batches));
    set(&obj, "elementCount", js_u64(*element_count));
    set(&obj, "meshCount", js_u64(*mesh_count));
    set(&obj, "triangleCount", js_u64(*triangle_count));
    set(&obj, "backstopCount", js_u64(*backstop_count));
    set(&obj, "totalCsgFailures", js_u64(*total_csg_failures));
    set(&obj, "productsWithFailures", js_u64(*products_with_failures));
    set(&obj, "hostsWithOpenings", js_u64(*hosts_with_openings));
    set(&obj, "silentNoOps", js_u64(*silent_no_ops));
    set(&obj, "rectFast", rect_fast_to_js(rect_fast));
    set(&obj, "pointCacheHits", js_u64(*point_cache_hits));
    set(&obj, "pointCacheMisses", js_u64(*point_cache_misses));
    set(&obj, "facetedBrepMs", js_u64(*faceted_brep_ms));
    let phase = js_sys::Object::new();
    set(&phase, "entityScanMs", js_u64(entity_scan_ms));
    set(&phase, "lookupMs", js_u64(lookup_ms));
    set(&phase, "preprocessMs", js_u64(preprocess_ms));
    set(&phase, "parseMs", js_u64(parse_ms));
    set(&phase, "geometryMs", js_u64(geometry_ms));
    set(&phase, "totalMs", js_u64(total_ms));
    set(&obj, "phaseMs", phase.into());
    set(&obj, "refusedInputElements", js_u64(*refused_input_elements));
    set(&obj, "refusedPrepassRecords", js_u64(*refused_prepass_records));
    set(&obj, "omittedTypeRecords", js_u64(*omitted_type_records));
    obj.into()
}

#[cfg(test)]
#[path = "js_serialize_tests.rs"]
mod tests;
