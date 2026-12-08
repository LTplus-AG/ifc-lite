// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Job emission when the pre-pass plans content keys (`setGlobalKeyPlanning`).
//!
//! Jobs are hashed and planned in doubling stages (`global_key_plan.rs`,
//! [`key_plan_stages`], [`StagedKeyPlanner`]): the first wave is hashed,
//! planned from its own keys and dispatched at once, so first paint waits on
//! hashing 1024 jobs, not the model; each later stage is hashed while the
//! workers mesh the one before. Every `jobs` chunk carries its jobs'
//! `planIndex` beside the affinity, and a closing `global-key-plan` event
//! reports the plan. The same keys route equal geometry to the same worker
//! (the first wave spreads by id for first paint). Without key planning the
//! pre-pass emits exactly as before (`prepass_emit.rs`).

use super::global_key_plan::{key_plan_stages, voided_hosts, StagedKeyPlanner, KEY_PLAN_NONE};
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
    let mut planner = StagedKeyPlanner::new(super::global_plan::GLOBAL_INSTANCE_GATE);
    let (mut planned, mut first_wave_ms, mut start) = (0usize, 0.0, 0usize);
    for end in key_plan_stages(jobs.len(), first_wave) {
        if end == start {
            continue; // no jobs
        }
        let keys: Vec<Option<u128>> = jobs[start..end].iter().map(&mut key_of).collect();
        let job_plan = planner.stage(&ids[start..end], &keys, &voided);
        planned += job_plan.iter().filter(|&&p| p != KEY_PLAN_NONE).count();
        let affinity: Vec<u32> = if start == 0 {
            ids[..end].to_vec()
        } else {
            keys.iter().zip(&ids[start..end]).map(|(k, &id)| k.map(fold_u128_to_u32).unwrap_or(id)).collect()
        };
        let step = if start == 0 { end } else { chunk_size.max(1) };
        for at in (0..end - start).step_by(step) {
            let to = (at + step).min(end - start);
            emit_planned_jobs_chunk(on_event, &jobs[start + at..start + to], &affinity[at..to], Some(&job_plan[at..to]))?;
        }
        if start == 0 {
            first_wave_ms = js_sys::Date::now() - started;
        }
        start = end;
    }
    let event = js_sys::Object::new();
    crate::api::set_js_prop(&event, "type", &"global-key-plan".into());
    crate::api::set_js_prop(&event, "keys", &(planner.keys() as f64).into());
    crate::api::set_js_prop(&event, "plannedJobs", &(planned as f64).into());
    // Profile (this pre-pass worker's wall clock): hash + plan + emit of the first wave, and of every stage.
    crate::api::set_js_prop(&event, "firstWaveMs", &first_wave_ms.into());
    crate::api::set_js_prop(&event, "planMs", &(js_sys::Date::now() - started).into());
    crate::js_catch::call1(on_event, &JsValue::NULL, &event.into())?;
    Ok(())
}
