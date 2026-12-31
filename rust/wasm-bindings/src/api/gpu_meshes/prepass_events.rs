// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_core::IfcType;
use js_sys::Function;
use wasm_bindgen::prelude::*;

pub(super) fn emit_meta(
    on_event: &Function,
    meta_res: &ifc_lite_processing::stream_meta::StreamMeta,
    site_origin: Option<[f64; 3]>,
) -> Result<(), JsValue> {
    let meta = js_sys::Object::new();
    crate::api::set_js_prop(&meta, "type", &"meta".into());
    super::prepass_sharded::set_stream_meta_props(&meta, meta_res, site_origin);
    crate::js_catch::call1(on_event, &JsValue::NULL, &meta.into())?;
    Ok(())
}

/// One `jobs` event: the `[id, start, end]` triples, their affinity and, when
/// the pre-pass plans content keys, each job's plan index (`planIndex`,
/// parallel to the jobs; see `prepass_key_plan.rs`).
pub(super) fn emit_jobs_chunk(
    on_event: &Function,
    jobs: &[(u32, usize, usize, IfcType)],
    affinity: &[u32],
    plan: Option<&[u32]>,
) -> Result<(), JsValue> {
    if jobs.is_empty() {
        return Ok(());
    }
    let mut jobs_buf = Vec::with_capacity(jobs.len() * 3);
    let mut aff_buf = Vec::with_capacity(jobs.len());
    for (j, &(id, start, end, _)) in jobs.iter().enumerate() {
        jobs_buf.push(id);
        jobs_buf.push(start as u32);
        jobs_buf.push(end as u32);
        aff_buf.push(affinity.get(j).copied().unwrap_or(id));
    }
    let arr = js_sys::Uint32Array::from(jobs_buf.as_slice());
    let aff = js_sys::Uint32Array::from(aff_buf.as_slice());
    let event = js_sys::Object::new();
    crate::api::set_js_prop(&event, "type", &"jobs".into());
    crate::api::set_js_prop(&event, "jobs", &arr);
    crate::api::set_js_prop(&event, "affinity", &aff);
    if let Some(plan) = plan {
        crate::api::set_js_prop(&event, "planIndex", &js_sys::Uint32Array::from(plan));
    }
    crate::js_catch::call1(on_event, &JsValue::NULL, &event.into())?;
    Ok(())
}

/// Serialize `ProjectUnitWire` into the JS wire object shared by streaming
/// (`project-units` event) and one-shot (`projectUnits` property) pre-passes.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn project_units_to_js(
    units: &ifc_lite_processing::project_units::ProjectUnitWire,
    event_type: Option<&str>,
) -> js_sys::Object {
    let obj = js_sys::Object::new();
    if let Some(ty) = event_type {
        crate::api::set_js_prop(&obj, "type", &JsValue::from_str(ty));
    }
    crate::api::set_js_prop(&obj, "jobIds", &js_sys::Uint32Array::from(units.job_ids.as_slice()));
    crate::api::set_js_prop(&obj, "jobClasses", &js_sys::Uint32Array::from(units.job_classes.as_slice()));
    crate::api::set_js_prop(&obj, "lengthScales", &js_sys::Float64Array::from(units.length_scales.as_slice()));
    crate::api::set_js_prop(&obj, "planeAngles", &js_sys::Float64Array::from(units.plane_angles.as_slice()));
    obj
}
