// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Job emission when the pre-pass plans content keys (`setGlobalKeyPlanning`).
//!
//! The first wave is hashed and planned from its own keys and dispatched at
//! once, so first paint never waits on hashing the whole model. Then every
//! other job's geometry-item key is computed, the repeated keys are planned
//! for the model (`global_key_plan.rs`, [`build_staged_key_plan`]), a
//! `global-key-plan` event reports the plan, and each later `jobs` chunk
//! carries its jobs' `planIndex` beside the affinity. The same keys route
//! equal geometry to the same worker. Without key planning the pre-pass emits
//! exactly as before (`prepass_emit.rs`).

use super::global_key_plan::{build_staged_key_plan, voided_hosts, KEY_PLAN_NONE};
use super::prepass_affinity::fold_u128_to_u32;
use super::prepass_events::emit_planned_jobs_chunk;
use ifc_lite_core::{ColumnarEntityIndex, EntityDecoder, IfcType};
use ifc_lite_geometry::GeometryRouter;
use js_sys::Function;
use std::sync::Arc;
use wasm_bindgen::prelude::*;

type Job = (u32, usize, usize, IfcType);

/// Plan, then emit `jobs` as a first wave of `first_wave` jobs followed by
/// chunks of `chunk_size`, each with its affinity and plan indices.
pub(super) fn emit_planned_jobs(
    on_event: &Function,
    content: &[u8],
    index: &Arc<ColumnarEntityIndex>,
    jobs: &[Job],
    void_rels: &[(u32, usize, usize)],
    chunk_size: usize,
    first_wave: usize,
) -> Result<(), JsValue> {
    let started = js_sys::Date::now();
    let mut decoder = EntityDecoder::with_arc_columnar_index(content, index.clone());
    let router = GeometryRouter::new(); // not drained: meshes nothing (issue_3821_auxiliary_routers_mesh_nothing.rs)
    // A class the viewer toggles as a class never instances, so it neither
    // counts toward a key's gate nor gets planned (`CLASS_TOGGLED_TYPES`).
    let mut key_of = |(id, _, _, ifc_type): &Job| -> Option<u128> {
        if super::batch_partition::is_class_toggled(ifc_type.name()) {
            return None;
        }
        decoder.decode_by_id(*id).ok().and_then(|e| router.geometry_item_key(&e, &mut decoder))
    };
    let ids: Vec<u32> = jobs.iter().map(|&(id, ..)| id).collect();
    let voided = voided_hosts(content, void_rels);
    let gate = super::global_plan::GLOBAL_INSTANCE_GATE;
    let first = jobs.len().min(first_wave);

    // First wave: its own keys plan it (stage one), spread by job id as without planning.
    let mut keys: Vec<Option<u128>> = Vec::with_capacity(jobs.len());
    keys.extend(jobs[..first].iter().map(&mut key_of));
    let (early, _) = build_staged_key_plan(&ids[..first], &keys, &voided, gate, first);
    emit_planned_jobs_chunk(on_event, &jobs[..first], &ids[..first], Some(&early.job_plan))?;
    let first_wave_ms = js_sys::Date::now() - started;

    // The rest: every key counts (stage two); content keys route it.
    keys.extend(jobs[first..].iter().map(&mut key_of));
    let keyed = js_sys::Date::now();
    let (_, plan) = build_staged_key_plan(&ids, &keys, &voided, gate, first);
    let event = js_sys::Object::new();
    crate::api::set_js_prop(&event, "type", &"global-key-plan".into());
    crate::api::set_js_prop(&event, "keys", &(plan.keys as f64).into());
    let planned = plan.job_plan.iter().filter(|&&p| p != KEY_PLAN_NONE).count();
    crate::api::set_js_prop(&event, "plannedJobs", &(planned as f64).into());
    // Profile: the first wave's hash + plan + emit, the rest's hashing and the plan, in ms (this pre-pass worker's wall clock).
    crate::api::set_js_prop(&event, "firstWaveMs", &first_wave_ms.into());
    crate::api::set_js_prop(&event, "keyMs", &(keyed - started - first_wave_ms).into());
    crate::api::set_js_prop(&event, "planMs", &(js_sys::Date::now() - keyed).into());
    crate::js_catch::call1(on_event, &JsValue::NULL, &event.into())?;

    let affinity: Vec<u32> = keys.iter().zip(&ids).map(|(k, &id)| k.map(fold_u128_to_u32).unwrap_or(id)).collect();
    for start in (first..jobs.len()).step_by(chunk_size.max(1)) {
        let end = (start + chunk_size.max(1)).min(jobs.len());
        emit_planned_jobs_chunk(on_event, &jobs[start..end], &affinity[start..end], Some(&plan.job_plan[start..end]))?;
    }
    Ok(())
}
