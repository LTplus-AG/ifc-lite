// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use super::super::global_key_plan::build_key_plan;
use super::super::global_plan::GLOBAL_INSTANCE_GATE;

/// What one run emits: `P(keys, planned)`, `J(len)` per chunk with its plan
/// indices gathered, `C(keys, planned)`.
fn run(n: u32, first_wave: usize, chunk: usize) -> (Vec<String>, Vec<u32>) {
    let jobs: Vec<Job> = (1..=n).map(|id| (id, 0, 0, IfcType::IfcWall)).collect();
    // Eight repeated shapes (ids not divisible by 3, keyed by id % 12) and one-offs.
    let key_of = |&(id, ..): &Job| Some(if id % 3 == 0 { 1_000 + u128::from(id) } else { u128::from(id % 12) });
    let (mut log, mut plan) = (Vec::new(), Vec::new());
    plan_and_emit(&jobs, key_of, &FxHashSet::default(), chunk, first_wave, 0.0, || 0.0, |e| {
        match e {
            PlanEmit::Plan { keys, planned_jobs } => log.push(format!("P({keys},{planned_jobs})")),
            PlanEmit::Jobs { jobs, affinity, plan: Some(p) } => {
                assert_eq!((affinity.len(), p.len()), (jobs.len(), jobs.len()), "columns parallel to the chunk");
                log.push(format!("J({})", jobs.len()));
                plan.extend_from_slice(p);
            }
            PlanEmit::Complete { keys, planned_jobs, .. } => log.push(format!("C({keys},{planned_jobs})")),
            PlanEmit::Jobs { plan: None, .. } => panic!("a planned chunk carries its plan"),
        }
        Ok::<(), ()>(())
    })
    .unwrap();
    (log, plan)
}

/// The documented order (`docs/api/wasm.md`): `global-key-plan` precedes the
/// first `jobs` event, with the first wave's counts; the staged plan's
/// `jobs` follow (the first wave as one chunk, later stages in chunks); the
/// final counts close it. `planIndex` is the staged plan, job for job.
#[test]
fn plan_event_precedes_the_first_jobs_and_complete_closes_the_staged_plan() {
    let (log, plan) = run(5_000, 1024, 1500);
    let ids: Vec<u32> = (1..=5_000).collect();
    let keys: Vec<Option<u128>> = ids.iter().map(|&id| Some(if id % 3 == 0 { 1_000 + u128::from(id) } else { u128::from(id % 12) })).collect();
    let staged = build_key_plan(&ids, &keys, &FxHashSet::default(), GLOBAL_INSTANCE_GATE, 1024);
    let first = build_key_plan(&ids[..1024], &keys[..1024], &FxHashSet::default(), GLOBAL_INSTANCE_GATE, usize::MAX);
    let first_planned = first.job_plan.iter().filter(|&&p| p != KEY_PLAN_NONE).count();
    let total_planned = staged.job_plan.iter().filter(|&&p| p != KEY_PLAN_NONE).count();
    // Stages 0..1024 | 1024..2048 | 2048..4096 | 4096..5000, later ones in chunks of 1500.
    let expected = [
        format!("P({},{first_planned})", first.keys),
        "J(1024)".into(), "J(1024)".into(), "J(1500)".into(), "J(548)".into(), "J(904)".into(),
        format!("C({},{total_planned})", staged.keys),
    ];
    assert_eq!(log, expected);
    assert_eq!(plan, staged.job_plan);
}

/// No jobs: the plan event still precedes completion; no `jobs` event.
#[test]
fn no_jobs_emit_the_plan_then_complete() {
    assert_eq!(run(0, 1024, 1500).0, vec!["P(0,0)".to_string(), "C(0,0)".to_string()]);
}

/// Synthetic keys: eight repeated shapes and one-offs, routed by id % 97.
struct TestKeys;

impl JobKeys for TestKeys {
    fn item_key(&mut self, &(id, ..): &Job) -> Option<u128> {
        Some(if id % 3 == 0 { 1_000 + u128::from(id) } else { u128::from(id % 12) })
    }
    fn routing_key(&mut self, &(id, ..): &Job) -> u32 {
        id % 97
    }
}

/// One emission of [`emit_jobs`]: a plan event (`keys`, `planned`), or a
/// chunk's ids, affinity and plan column (None when it has none).
#[derive(Debug, PartialEq)]
enum Emitted {
    Plan(usize, usize),
    Jobs(Vec<u32>, Vec<u32>, Option<Vec<u32>>),
    Complete(usize, usize),
}

/// Every emission of [`emit_jobs`] over `n` jobs, in order.
fn emitted(planning: KeyPlanning, n: u32) -> Vec<Emitted> {
    let jobs: Vec<Job> = (1..=n).map(|id| (id, 0, 0, IfcType::IfcWall)).collect();
    let mut log = Vec::new();
    emit_jobs(planning, &jobs, &mut TestKeys, FxHashSet::default, 25_000, 1024, 0.0, || 0.0, |e| {
        log.push(match e {
            PlanEmit::Plan { keys, planned_jobs } => Emitted::Plan(keys, planned_jobs),
            PlanEmit::Jobs { jobs, affinity, plan } => {
                Emitted::Jobs(jobs.iter().map(|&(id, ..)| id).collect(), affinity.to_vec(), plan.map(<[u32]>::to_vec))
            }
            PlanEmit::Complete { keys, planned_jobs, .. } => Emitted::Complete(keys, planned_jobs),
        });
        Ok::<(), ()>(())
    })
    .unwrap();
    log
}

/// The cap boundary: up to [`GLOBAL_KEY_PLAN_MAX_JOBS`] a requested plan
/// plans; one job more and it is capped. Unrequested is off at any size.
#[test]
fn key_planning_is_capped_one_job_past_the_cap() {
    assert_eq!(KeyPlanning::decide(true, GLOBAL_KEY_PLAN_MAX_JOBS), KeyPlanning::Planned);
    assert_eq!(KeyPlanning::decide(true, GLOBAL_KEY_PLAN_MAX_JOBS + 1), KeyPlanning::Capped);
    assert_eq!(KeyPlanning::decide(false, GLOBAL_KEY_PLAN_MAX_JOBS), KeyPlanning::Off);
    assert_eq!(KeyPlanning::decide(false, GLOBAL_KEY_PLAN_MAX_JOBS + 1), KeyPlanning::Off);
    assert_eq!(KeyPlanning::decide(true, 0), KeyPlanning::Planned);
}

/// Past the cap the jobs go out exactly as with key planning off: the same
/// chunks in the same order with the same affinity, no plan column and no
/// plan events. At the cap the staged plan runs.
#[test]
fn past_the_cap_emits_the_jobs_exactly_as_off() {
    let n = GLOBAL_KEY_PLAN_MAX_JOBS as u32;
    let capped = emitted(KeyPlanning::decide(true, n as usize + 1), n + 1);
    assert!(capped == emitted(KeyPlanning::Off, n + 1), "capped emits exactly as off");
    assert!(capped.iter().all(|e| matches!(e, Emitted::Jobs(_, _, None))), "no plan event, no plan column");
    // Off: the first wave by id in one chunk, then routing-key chunks.
    assert_eq!(capped.len(), 1 + (n as usize + 1 - 1024).div_ceil(25_000));
    let Emitted::Jobs(ids, affinity, _) = &capped[0] else { unreachable!() };
    assert!(ids.len() == 1024 && ids == affinity, "the first wave spreads by id");
    let Emitted::Jobs(ids, affinity, _) = &capped[1] else { unreachable!() };
    assert_eq!((ids[0], affinity[0]), (1025, 1025 % 97), "later chunks route by key");

    let planned = emitted(KeyPlanning::decide(true, n as usize), n);
    assert!(matches!(planned.first(), Some(Emitted::Plan(..))) && matches!(planned.last(), Some(Emitted::Complete(..))));
    assert!(planned[1..planned.len() - 1].iter().all(|e| matches!(e, Emitted::Jobs(_, _, Some(_)))), "every planned chunk carries its plan");
}
