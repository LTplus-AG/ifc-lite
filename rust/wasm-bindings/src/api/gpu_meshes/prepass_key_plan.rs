// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Job emission when the pre-pass plans content keys (`setGlobalKeyPlanning`).
//!
//! Jobs are hashed and planned in doubling stages (`global_key_plan.rs`,
//! [`key_plan_stages`], [`StagedKeyPlanner`]): the first wave is hashed,
//! planned from its own keys and dispatched at once, so first paint waits on
//! hashing 1024 jobs, not the model; each later stage is hashed while the
//! workers mesh the one before. The documented order holds: a
//! `global-key-plan` event precedes the first `jobs` event (the first wave's
//! counts, provisional), every `jobs` chunk carries its jobs' `planIndex`
//! beside the affinity, and a `global-key-plan-complete` event closes the
//! staged plan with its final counts. The same keys route equal geometry to
//! the same worker (the first wave spreads by id for first paint). Without key
//! planning, or past [`GLOBAL_KEY_PLAN_MAX_JOBS`], [`emit_jobs`] emits exactly
//! as the pre-pass always has: the first wave by id, then routing-key chunks.

use super::global_key_plan::{key_plan_stages, voided_hosts, StagedKeyPlanner, KEY_PLAN_NONE};
use super::prepass_affinity::fold_u128_to_u32;
use super::prepass_events::emit_jobs_chunk;
use ifc_lite_core::{ColumnarEntityIndex, EntityDecoder, IfcType};
use ifc_lite_geometry::GeometryRouter;
use js_sys::Function;
use rustc_hash::FxHashSet;
use std::sync::Arc;
use wasm_bindgen::prelude::*;

type Job = (u32, usize, usize, IfcType);

/// Only plan content keys for this many occurrence jobs. Type geometry is
/// counted separately. Each stage waits for serial hashing before dispatch,
/// so larger loads keep per-batch instancing until measured end to end.
pub(super) const GLOBAL_KEY_PLAN_MAX_JOBS: usize = 200_000;

/// Whether the pre-pass plans content keys for this load.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum KeyPlanning {
    /// Not requested (`setGlobalKeyPlanning(false)`).
    Off,
    /// Requested, and the model has at most [`GLOBAL_KEY_PLAN_MAX_JOBS`] jobs.
    Planned,
    /// Requested past the cap: emitted as [`KeyPlanning::Off`], and the
    /// `prepass-columns` event names why (`globalPlanSkipped: "job-cap"`).
    Capped,
    /// Requested for a file whose projects differ in their units (#14634):
    /// equal records are not equal shapes there. Emitted as `Off`, with
    /// `globalPlanSkipped: "mixed-units"`.
    MixedUnits,
}

impl KeyPlanning {
    pub(super) fn decide(requested: bool, jobs: usize, mixed_units: bool) -> Self {
        match (requested, mixed_units, jobs <= GLOBAL_KEY_PLAN_MAX_JOBS) {
            (false, ..) => Self::Off,
            (true, true, _) => Self::MixedUnits,
            (true, false, true) => Self::Planned,
            (true, false, false) => Self::Capped,
        }
    }

    /// `globalPlanSkipped` of the `prepass-columns` event.
    pub(super) fn skipped(self) -> Option<&'static str> {
        match self {
            Self::Off | Self::Planned => None,
            Self::Capped => Some("job-cap"),
            Self::MixedUnits => Some("mixed-units"),
        }
    }
}

/// The keys jobs are planned and routed by.
pub(super) trait JobKeys {
    /// The content key of a job's geometry items, or None when it never instances.
    fn item_key(&mut self, job: &Job) -> Option<u128>;
    /// An unplanned job's worker affinity.
    fn routing_key(&mut self, job: &Job) -> u32;
}

/// One emission of the staged plan, in emission order.
#[derive(Debug, PartialEq)]
pub(super) enum PlanEmit<'a> {
    /// Before the first `jobs`: the first wave's plan. Later stages plan more keys.
    Plan { keys: usize, planned_jobs: usize },
    /// One `jobs` chunk with its affinity and, when planned, its plan indices.
    Jobs { jobs: &'a [Job], affinity: &'a [u32], plan: Option<&'a [u32]> },
    /// After the last `jobs`: the final plan, with this worker's wall clock for
    /// the first wave and for every stage since `started`.
    Complete { keys: usize, planned_jobs: usize, first_wave_ms: f64, plan_ms: f64 },
}

/// Plan and emit `jobs` stage by stage: [`PlanEmit::Plan`], then the first
/// wave (`first_wave` jobs) as one chunk, every later stage in chunks of
/// `chunk_size` (restarting at each stage), then [`PlanEmit::Complete`].
#[allow(clippy::too_many_arguments)]
pub(super) fn plan_and_emit<E>(
    jobs: &[Job],
    mut key_of: impl FnMut(&Job) -> Option<u128>,
    voided: &FxHashSet<u32>,
    chunk_size: usize,
    first_wave: usize,
    started: f64,
    now: impl Fn() -> f64,
    mut emit: impl FnMut(PlanEmit<'_>) -> Result<(), E>,
) -> Result<(), E> {
    let ids: Vec<u32> = jobs.iter().map(|&(id, ..)| id).collect();
    let mut planner = StagedKeyPlanner::new(super::global_plan::GLOBAL_INSTANCE_GATE);
    let (mut planned, mut first_wave_ms) = (0usize, 0.0);
    let stages = key_plan_stages(jobs.len(), first_wave);
    if stages.is_empty() {
        emit(PlanEmit::Plan { keys: 0, planned_jobs: 0 })?;
    }
    for r in stages {
        let (first, stage_ids) = (r.start == 0, &ids[r.clone()]);
        let keys: Vec<Option<u128>> = jobs[r.clone()].iter().map(&mut key_of).collect();
        let job_plan = planner.stage(stage_ids, &keys, voided);
        planned += job_plan.iter().filter(|&&p| p != KEY_PLAN_NONE).count();
        if first {
            emit(PlanEmit::Plan { keys: planner.keys(), planned_jobs: planned })?;
        }
        let (affinity, step): (Vec<u32>, usize) = if first {
            (stage_ids.to_vec(), stage_ids.len()) // the first wave spreads by id for first paint, in one chunk
        } else {
            (keys.iter().zip(stage_ids).map(|(k, &id)| k.map(fold_u128_to_u32).unwrap_or(id)).collect(), chunk_size.max(1))
        };
        for ((chunk, a), p) in jobs[r].chunks(step).zip(affinity.chunks(step)).zip(job_plan.chunks(step)) {
            emit(PlanEmit::Jobs { jobs: chunk, affinity: a, plan: Some(p) })?;
        }
        if first {
            first_wave_ms = now() - started;
        }
    }
    emit(PlanEmit::Complete { keys: planner.keys(), planned_jobs: planned, first_wave_ms, plan_ms: now() - started })
}

/// Emit the pre-pass jobs: [`plan_and_emit`] when `planning` is
/// [`KeyPlanning::Planned`]; otherwise the first wave by id in one chunk, then
/// `chunk_size` chunks by routing key, with no plan column and no plan events.
#[allow(clippy::too_many_arguments)]
pub(super) fn emit_jobs<E>(
    planning: KeyPlanning,
    jobs: &[Job],
    keys: &mut impl JobKeys,
    voided: impl FnOnce() -> FxHashSet<u32>,
    chunk_size: usize,
    first_wave: usize,
    started: f64,
    now: impl Fn() -> f64,
    mut emit: impl FnMut(PlanEmit<'_>) -> Result<(), E>,
) -> Result<(), E> {
    if planning == KeyPlanning::Planned {
        return plan_and_emit(jobs, |j| keys.item_key(j), &voided(), chunk_size, first_wave, started, now, emit);
    }
    let first_n = jobs.len().min(first_wave);
    if first_n > 0 {
        let affinity: Vec<u32> = jobs[..first_n].iter().map(|&(id, ..)| id).collect();
        emit(PlanEmit::Jobs { jobs: &jobs[..first_n], affinity: &affinity, plan: None })?;
    }
    super::affinity_chunks::emit_affinity_chunks(&jobs[first_n..], chunk_size, |j| keys.routing_key(j), |jobs, affinity| {
        emit(PlanEmit::Jobs { jobs, affinity, plan: None })
    })
}

/// The pre-pass's keys: one decoder and one auxiliary router for the load.
struct PrepassKeys<'a> {
    content: &'a [u8],
    decoder: EntityDecoder<'a>,
    router: GeometryRouter, // not drained: meshes nothing (issue_3821_auxiliary_routers_mesh_nothing.rs)
}

impl JobKeys for PrepassKeys<'_> {
    fn item_key(&mut self, &(id, _, _, ref ifc_type): &Job) -> Option<u128> {
        // A class the viewer toggles as a class never instances, so it neither
        // counts toward a key's gate nor gets planned (`CLASS_TOGGLED_TYPES`).
        if super::batch_partition::is_class_toggled(ifc_type.name()) {
            return None;
        }
        // Only planned keys count toward the instance gate. Match batch
        // decoding on fallback without changing off/capped affinity (#13295).
        if !self.decoder.strict_reals() {
            self.decoder.enable_strict_reals();
        }
        self.router.geometry_item_key_from_bytes(id, &mut self.decoder)
    }

    fn routing_key(&mut self, &(id, start, end, _): &Job) -> u32 {
        self.content
            .get(start..end)
            .and_then(|raw| self.router.geometry_routing_key_from_bytes(raw, &mut self.decoder))
            .map(fold_u128_to_u32)
            .unwrap_or(id)
    }
}

/// [`emit_jobs`] over the pre-pass's jobs, as `on_event` events.
#[allow(clippy::too_many_arguments)]
pub(super) fn emit_prepass_jobs(
    on_event: &Function,
    content: &[u8],
    index: &Arc<ColumnarEntityIndex>,
    jobs: &[Job],
    void_rels: &[(u32, usize, usize)],
    chunk_size: usize,
    first_wave: usize,
    planning: KeyPlanning,
) -> Result<(), JsValue> {
    let started = js_sys::Date::now();
    let mut keys = PrepassKeys {
        content,
        decoder: EntityDecoder::with_arc_columnar_index(content, index.clone()),
        router: GeometryRouter::new(),
    };
    let plan_event = |kind: &str, keys: usize, planned: usize| {
        let event = js_sys::Object::new();
        crate::api::set_js_prop(&event, "type", &kind.into());
        crate::api::set_js_prop(&event, "keys", &(keys as f64).into());
        crate::api::set_js_prop(&event, "plannedJobs", &(planned as f64).into());
        event
    };
    let voided = || voided_hosts(content, void_rels);
    emit_jobs(planning, jobs, &mut keys, voided, chunk_size, first_wave, started, js_sys::Date::now, |e| match e {
        PlanEmit::Plan { keys, planned_jobs } => {
            crate::js_catch::call1(on_event, &JsValue::NULL, &plan_event("global-key-plan", keys, planned_jobs).into())
                .map(|_| ())
        }
        PlanEmit::Jobs { jobs, affinity, plan } => emit_jobs_chunk(on_event, jobs, affinity, plan),
        PlanEmit::Complete { keys, planned_jobs, first_wave_ms, plan_ms } => {
            let event = plan_event("global-key-plan-complete", keys, planned_jobs);
            crate::api::set_js_prop(&event, "firstWaveMs", &first_wave_ms.into());
            crate::api::set_js_prop(&event, "planMs", &plan_ms.into());
            crate::js_catch::call1(on_event, &JsValue::NULL, &event.into()).map(|_| ())
        }
    })
}

#[cfg(test)]
#[path = "prepass_key_plan_tests.rs"]
mod tests;
