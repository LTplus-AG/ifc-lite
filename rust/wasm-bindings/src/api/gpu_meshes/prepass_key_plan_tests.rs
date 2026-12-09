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
            PlanEmit::Jobs { jobs, affinity, plan: p } => {
                assert_eq!((affinity.len(), p.len()), (jobs.len(), jobs.len()), "columns parallel to the chunk");
                log.push(format!("J({})", jobs.len()));
                plan.extend_from_slice(p);
            }
            PlanEmit::Complete { keys, planned_jobs, .. } => log.push(format!("C({keys},{planned_jobs})")),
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
