// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Direct `js_sys::Object` serializers for the core load path's diagnostics
//! contracts so the core wasm bundle does not link `serde` / `serde_core` /
//! `serde-wasm-bindgen` (~200 KB) solely for three small structs.
//!
//! Field names, omission rules (`skip_serializing_if`), and `u64` number
//! conversion mirror the existing `serde_wasm_bindgen` plain-object output
//! identically.

use ifc_lite_geometry::{
    BudgetRefusal, ClassificationSummary, GeometryDiagnostics, HostBbox, ReasonCount,
    RectFastSummary, WorstHost,
};
use ifc_lite_processing::PipelineDiagnosticsReport;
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
    let obj = js_sys::Object::new();
    set(&obj, "fired", js_u64(rf.fired));
    set(&obj, "openingsCut", js_u64(rf.openings_cut));
    set(&obj, "deferHostNotBox", js_u64(rf.defer_host_not_box));
    set(&obj, "deferNotThrough", js_u64(rf.defer_not_through));
    set(&obj, "deferOffFace", js_u64(rf.defer_off_face));
    set(&obj, "deferNearEdge", js_u64(rf.defer_near_edge));
    set(&obj, "deferNoOpenings", js_u64(rf.defer_no_openings));
    set(&obj, "deferTooManyOpenings", js_u64(rf.defer_too_many_openings));
    obj.into()
}

fn classification_to_js(c: &ClassificationSummary) -> JsValue {
    let obj = js_sys::Object::new();
    set(&obj, "rectangular", js_u64(c.rectangular));
    set(&obj, "diagonal", js_u64(c.diagonal));
    set(&obj, "nonRectangular", js_u64(c.non_rectangular));
    set(&obj, "total", js_u64(c.total));
    obj.into()
}

fn reason_counts_to_js(items: &[ReasonCount]) -> JsValue {
    let arr = js_sys::Array::new_with_length(items.len() as u32);
    for (i, rc) in items.iter().enumerate() {
        let obj = js_sys::Object::new();
        set(&obj, "reason", JsValue::from_str(&rc.reason));
        set(&obj, "count", js_u64(rc.count));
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
    let obj = js_sys::Object::new();
    set(&obj, "min", vec3_f32_to_js(b.min));
    set(&obj, "max", vec3_f32_to_js(b.max));
    obj.into()
}

fn worst_hosts_to_js(hosts: &[WorstHost]) -> JsValue {
    let arr = js_sys::Array::new_with_length(hosts.len() as u32);
    for (i, h) in hosts.iter().enumerate() {
        let obj = js_sys::Object::new();
        set(&obj, "productId", JsValue::from_f64(h.product_id as f64));
        set(&obj, "ifcType", JsValue::from_str(&h.ifc_type));
        set(&obj, "openings", js_u64(h.openings));
        set(&obj, "csgFailures", js_u64(h.csg_failures));
        if let Some(label) = &h.first_failure_label {
            set(&obj, "firstFailureLabel", JsValue::from_str(label));
        }
        if let Some(bbox) = &h.bbox {
            set(&obj, "bbox", bbox_to_js(bbox));
        }
        if let Some(tris) = h.triangle_count {
            set(&obj, "triangleCount", js_u64(tris));
        }
        arr.set(i as u32, obj.into());
    }
    arr.into()
}

fn budget_refusals_to_js(refusals: &[BudgetRefusal]) -> JsValue {
    let arr = js_sys::Array::new_with_length(refusals.len() as u32);
    for (i, r) in refusals.iter().enumerate() {
        let obj = js_sys::Object::new();
        set(&obj, "budget", JsValue::from_str(&r.budget));
        set(&obj, "limit", JsValue::from_f64(r.limit as f64));
        set(&obj, "reached", js_u64(r.reached));
        set(&obj, "sourceId", JsValue::from_f64(r.source_id as f64));
        set(
            &obj,
            "productId",
            r.product_id.map_or(JsValue::UNDEFINED, |id| JsValue::from_f64(id as f64)),
        );
        set(
            &obj,
            "productType",
            r.product_type.as_deref().map_or(JsValue::UNDEFINED, JsValue::from_str),
        );
        set(
            &obj,
            "GlobalId",
            r.global_id.as_deref().map_or(JsValue::UNDEFINED, JsValue::from_str),
        );
        arr.set(i as u32, obj.into());
    }
    arr.into()
}

pub(crate) fn geometry_diagnostics_to_js(d: &GeometryDiagnostics) -> JsValue {
    let obj = js_sys::Object::new();
    set(&obj, "schemaVersion", JsValue::from_f64(d.schema_version as f64));
    set(&obj, "totalCsgFailures", js_u64(d.total_csg_failures));
    set(&obj, "productsWithFailures", js_u64(d.products_with_failures));
    set(&obj, "hostsWithOpenings", js_u64(d.hosts_with_openings));
    set(&obj, "classification", classification_to_js(&d.classification));
    set(&obj, "failuresByReason", reason_counts_to_js(&d.failures_by_reason));
    set(&obj, "silentNoOps", js_u64(d.silent_no_ops));
    set(&obj, "rectFast", rect_fast_to_js(&d.rect_fast));
    set(&obj, "worstHosts", worst_hosts_to_js(&d.worst_hosts));
    set(&obj, "oversizedRefDrops", js_u64(d.oversized_ref_drops));
    set(&obj, "totalUnsupportedItems", js_u64(d.total_unsupported_items));
    set(&obj, "unsupportedItemsByType", reason_counts_to_js(&d.unsupported_items_by_type));
    if !d.budget_refusals.is_empty() {
        set(&obj, "budgetRefusals", budget_refusals_to_js(&d.budget_refusals));
    }
    set(&obj, "totalBudgetRefusals", js_u64(d.total_budget_refusals));
    obj.into()
}

pub(crate) fn pipeline_diagnostics_to_js(report: &PipelineDiagnosticsReport) -> JsValue {
    let p = &report.pipeline;
    let obj = js_sys::Object::new();
    set(&obj, "schemaVersion", JsValue::from_f64(p.schema_version as f64));
    set(&obj, "batches", js_u64(p.batches));
    set(&obj, "elementCount", js_u64(p.element_count));
    set(&obj, "meshCount", js_u64(p.mesh_count));
    set(&obj, "triangleCount", js_u64(p.triangle_count));
    set(&obj, "backstopCount", js_u64(p.backstop_count));
    set(&obj, "totalCsgFailures", js_u64(p.total_csg_failures));
    set(&obj, "productsWithFailures", js_u64(p.products_with_failures));
    set(&obj, "hostsWithOpenings", js_u64(p.hosts_with_openings));
    set(&obj, "silentNoOps", js_u64(p.silent_no_ops));
    set(&obj, "rectFast", rect_fast_to_js(&p.rect_fast));
    set(&obj, "pointCacheHits", js_u64(p.point_cache_hits));
    set(&obj, "pointCacheMisses", js_u64(p.point_cache_misses));
    set(&obj, "facetedBrepMs", js_u64(p.faceted_brep_ms));
    let phase = js_sys::Object::new();
    set(&phase, "entityScanMs", js_u64(p.phase_ms.entity_scan_ms));
    set(&phase, "lookupMs", js_u64(p.phase_ms.lookup_ms));
    set(&phase, "preprocessMs", js_u64(p.phase_ms.preprocess_ms));
    set(&phase, "parseMs", js_u64(p.phase_ms.parse_ms));
    set(&phase, "geometryMs", js_u64(p.phase_ms.geometry_ms));
    set(&phase, "totalMs", js_u64(p.phase_ms.total_ms));
    set(&obj, "phaseMs", phase.into());
    set(&obj, "refusedInputElements", js_u64(report.refused_input_elements));
    set(&obj, "refusedPrepassRecords", js_u64(report.refused_prepass_records));
    set(&obj, "omittedTypeRecords", js_u64(report.omitted_type_records));
    obj.into()
}
