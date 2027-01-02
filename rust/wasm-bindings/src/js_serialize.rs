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

#[inline(never)]
fn set(obj: &js_sys::Object, key: &str, value: JsValue) {
    let _ = js_sys::Reflect::set(obj, &JsValue::from_str(key), &value);
}

#[inline(never)]
fn set_u64(obj: &js_sys::Object, key: &str, v: u64) {
    set(obj, key, js_u64(v));
}

#[inline(never)]
fn set_f64(obj: &js_sys::Object, key: &str, v: f64) {
    set(obj, key, JsValue::from_f64(v));
}

#[inline(never)]
fn set_str(obj: &js_sys::Object, key: &str, v: &str) {
    set(obj, key, JsValue::from_str(v));
}

#[inline(never)]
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
    set_u64(&obj, "fired", fired);
    set_u64(&obj, "openingsCut", openings_cut);
    set_u64(&obj, "deferHostNotBox", defer_host_not_box);
    set_u64(&obj, "deferNotThrough", defer_not_through);
    set_u64(&obj, "deferOffFace", defer_off_face);
    set_u64(&obj, "deferNearEdge", defer_near_edge);
    set_u64(&obj, "deferNoOpenings", defer_no_openings);
    set_u64(&obj, "deferTooManyOpenings", defer_too_many_openings);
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
    set_u64(&obj, "rectangular", rectangular);
    set_u64(&obj, "diagonal", diagonal);
    set_u64(&obj, "nonRectangular", non_rectangular);
    set_u64(&obj, "total", total);
    obj.into()
}

fn reason_counts_to_js(items: &[ReasonCount]) -> JsValue {
    let arr = js_sys::Array::new_with_length(items.len() as u32);
    for (i, rc) in items.iter().enumerate() {
        let ReasonCount { reason, count } = rc;
        let obj = js_sys::Object::new();
        set_str(&obj, "reason", reason);
        set_u64(&obj, "count", *count);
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
        set_f64(&obj, "productId", *product_id as f64);
        set_str(&obj, "ifcType", ifc_type);
        set_u64(&obj, "openings", *openings);
        set_u64(&obj, "csgFailures", *csg_failures);
        if let Some(label) = first_failure_label {
            set_str(&obj, "firstFailureLabel", label);
        }
        if let Some(bbox) = bbox {
            set(&obj, "bbox", bbox_to_js(bbox));
        }
        if let Some(tris) = *triangle_count {
            set_u64(&obj, "triangleCount", tris);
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
        set_str(&obj, "budget", budget);
        set_f64(&obj, "limit", *limit as f64);
        set_u64(&obj, "reached", *reached);
        set_f64(&obj, "sourceId", *source_id as f64);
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
    set_f64(&obj, "schemaVersion", *schema_version as f64);
    set_u64(&obj, "totalCsgFailures", *total_csg_failures);
    set_u64(&obj, "productsWithFailures", *products_with_failures);
    set_u64(&obj, "hostsWithOpenings", *hosts_with_openings);
    set(&obj, "classification", classification_to_js(classification));
    set(&obj, "failuresByReason", reason_counts_to_js(failures_by_reason));
    set_u64(&obj, "silentNoOps", *silent_no_ops);
    set(&obj, "rectFast", rect_fast_to_js(rect_fast));
    set(&obj, "worstHosts", worst_hosts_to_js(worst_hosts));
    set_u64(&obj, "oversizedRefDrops", *oversized_ref_drops);
    set_u64(&obj, "totalUnsupportedItems", *total_unsupported_items);
    set(&obj, "unsupportedItemsByType", reason_counts_to_js(unsupported_items_by_type));
    if !budget_refusals.is_empty() {
        set(&obj, "budgetRefusals", budget_refusals_to_js(budget_refusals));
    }
    set_u64(&obj, "totalBudgetRefusals", *total_budget_refusals);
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
    set_f64(&obj, "schemaVersion", *schema_version as f64);
    set_u64(&obj, "batches", *batches);
    set_u64(&obj, "elementCount", *element_count);
    set_u64(&obj, "meshCount", *mesh_count);
    set_u64(&obj, "triangleCount", *triangle_count);
    set_u64(&obj, "backstopCount", *backstop_count);
    set_u64(&obj, "totalCsgFailures", *total_csg_failures);
    set_u64(&obj, "productsWithFailures", *products_with_failures);
    set_u64(&obj, "hostsWithOpenings", *hosts_with_openings);
    set_u64(&obj, "silentNoOps", *silent_no_ops);
    set(&obj, "rectFast", rect_fast_to_js(rect_fast));
    set_u64(&obj, "pointCacheHits", *point_cache_hits);
    set_u64(&obj, "pointCacheMisses", *point_cache_misses);
    set_u64(&obj, "facetedBrepMs", *faceted_brep_ms);
    let phase = js_sys::Object::new();
    set_u64(&phase, "entityScanMs", entity_scan_ms);
    set_u64(&phase, "lookupMs", lookup_ms);
    set_u64(&phase, "preprocessMs", preprocess_ms);
    set_u64(&phase, "parseMs", parse_ms);
    set_u64(&phase, "geometryMs", geometry_ms);
    set_u64(&phase, "totalMs", total_ms);
    set(&obj, "phaseMs", phase.into());
    set_u64(&obj, "refusedInputElements", *refused_input_elements);
    set_u64(&obj, "refusedPrepassRecords", *refused_prepass_records);
    set_u64(&obj, "omittedTypeRecords", *omitted_type_records);
    obj.into()
}

#[cfg(test)]
#[path = "js_serialize_tests.rs"]
mod tests;
