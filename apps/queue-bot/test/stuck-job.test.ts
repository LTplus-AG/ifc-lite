/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Live sandbox incident (PR #13, batch b-0014, run 46712379857): GitHub's
 * jobs API reported the exit-137 job as `status: in_progress` with
 * `conclusion: failure` (and `completed_at` set) for 75+ minutes while the
 * run was `completed`/`failure`. The planner waited on the job forever (no
 * action per tick), and a rerun of the failed jobs was refused with 403
 * "already running". A job is finished once it has a conclusion or its run
 * completed; "already running" for a completed run counts as a refusal, so
 * the failure falls back per policy (infra rebuilds, flake suspect is `pr`).
 */

import { describe, expect, it } from 'vitest';

import { recordRerunRefused } from '../src/core/memory.js';
import { evaluateRuns, settledJob } from '../src/core/plan-batches.js';
import { MAX_RERUN_REFUSALS, rerunBackoffMs } from '../src/core/plan-failure.js';
import { step } from '../src/core/plan.js';
import type { Action, DoMemory, JobState, RunState } from '../src/core/world.js';
import { POLICY, REQUIRED, T0, admitted, batch, job, memory, pr, run, world } from './helpers.js';

const p1 = pr(13);
const b1 = batch('b-0014', p1);
const TIP = b1.refSha ?? '';
const RUN = 46712379857;
const ALREADY = 'rerun of run 46712379857 refused as "already running" although the run read completed: 403 This workflow is already running';

/** The job as GitHub served it: still `in_progress`, yet with a conclusion. */
const stuckInfra: JobState = { ...job(REQUIRED[2], 'failure', { failedStep: 'Run build', logExcerpt: '##[error]Process completed with exit code 137.' }), status: 'in_progress' };
const stuckFlaky: JobState = { ...job(REQUIRED[2], 'failure', { failedStep: 'Run tests', logExcerpt: 'Error: Test timed out in 5000ms.' }), status: 'in_progress' };

function red(failing: JobState, runStatus: RunState['status'] = 'completed'): RunState {
  const rest = REQUIRED.filter((x) => x !== failing.name).map((x) => job(x, 'success'));
  return run(TIP, [failing, ...rest], { runId: RUN, status: runStatus });
}

const testing = (): DoMemory =>
  memory((m) => {
    admitted(m, p1);
    m.batches = [structuredClone(b1)];
    m.counters.batchSeq = 14;
  });

const kinds = (actions: Action[]) => actions.map((a) => a.kind);
const tick = (runs: RunState[], m: DoMemory, now = T0) => step(world({ prs: [p1], runs, memory: m, now }));

describe('a job is finished once it has a conclusion or its run completed', () => {
  it('settledJob: conclusion set while in_progress is final', () => {
    expect(settledJob(stuckInfra, red(stuckInfra))).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(settledJob(stuckInfra, red(stuckInfra, 'in_progress'))).toMatchObject({ status: 'completed', conclusion: 'failure' });
  });

  it('settledJob: no conclusion in a completed run counts as cancelled; in a running run it is still going', () => {
    const open = job(REQUIRED[2], null);
    expect(settledJob(open, red(open))).toMatchObject({ status: 'completed', conclusion: 'cancelled' });
    expect(settledJob(open, red(open, 'in_progress'))).toBeNull();
  });

  it('evaluateRuns fails the batch on the inconsistent job instead of waiting', () => {
    const r = evaluateRuns(TIP, [red(stuckInfra)], REQUIRED);
    expect(r).toMatchObject({ state: 'failed', runs: [{ runId: RUN, attempt: 1 }] });
    if (r.state === 'failed') expect(r.failed[0]).toMatchObject({ name: REQUIRED[2], status: 'completed', conclusion: 'failure' });
  });

  it('the incident tick plans an action now: the exit-137 job is infra and its rerun is asked', () => {
    const r = tick([red(stuckInfra)], testing());
    expect(r.actions).toContainEqual({ kind: 'rerunFailed', runId: RUN });
    expect(r.memory.counters.consecutiveInfra).toBe(1);
    expect(kinds(r.actions)).not.toContain('eject');
  });

  it('a job without a conclusion in a completed run is infra (cancelled before any step failed)', () => {
    const r = tick([red(job(REQUIRED[2], null))], testing());
    expect(r.actions).toContainEqual({ kind: 'rerunFailed', runId: RUN });
    expect(kinds(r.actions)).not.toContain('eject');
  });

  it('while the run itself is still going the rerun waits (GitHub would refuse it), and nothing is recorded', () => {
    const r = tick([red(stuckInfra, 'in_progress')], testing());
    expect(kinds(r.actions)).not.toContain('rerunFailed');
    expect(kinds(r.actions)).not.toContain('eject');
    expect(r.memory.batches[0].failures ?? {}).toEqual({});
  });
});

describe('"already running" for a completed run falls back per policy', () => {
  /** Asks, is refused with "already running", waits out the backoff, until refused MAX times. */
  function refusedOut(failing: JobState): { m: DoMemory; now: number } {
    let m = tick([red(failing)], testing()).memory;
    let now = T0;
    for (let i = 0; i < MAX_RERUN_REFUSALS; i++) {
      m = recordRerunRefused(m, RUN, false, ALREADY, now);
      now += rerunBackoffMs(i + 1);
      if (i < MAX_RERUN_REFUSALS - 1) {
        const r = tick([red(failing)], m, now);
        expect(r.actions).toContainEqual({ kind: 'rerunFailed', runId: RUN });
        m = r.memory;
      }
    }
    return { m, now };
  }

  it('infra: rebuilds the batch (PRs keep their place), never ejects, with a clear decision row', () => {
    const { m, now } = refusedOut(stuckInfra);
    const r = tick([red(stuckInfra)], m, now);
    expect(kinds(r.actions)).not.toContain('rerunFailed');
    expect(kinds(r.actions)).not.toContain('eject');
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'deleteRef', name: b1.ref }));
    expect(r.actions).toContainEqual(
      expect.objectContaining({ kind: 'alert', text: expect.stringMatching(/refused the rerun of run 46712379857 3 times while the run reads completed.*rebuilding, PRs keep their place/) }),
    );
    expect(r.memory.entries[String(p1.number)]).toBeDefined();
    // The breaker counted the failure once, not once per refused request.
    expect(r.memory.counters.consecutiveInfra).toBe(1);
  });

  it('flake suspect: treated as pr and ejected with the reason', () => {
    const { m, now } = refusedOut(stuckFlaky);
    const r = tick([red(stuckFlaky)], m, now);
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'eject', pr: p1.number, reason: 'ci-failure' }));
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'alert', text: expect.stringContaining('treating the flake suspect as pr') }));
  });
});

describe('batch_timeout_min still bounds everything', () => {
  it('a job stuck without a conclusion in a run that never completes times out and rebuilds', () => {
    const stuck = red(job(REQUIRED[2], null), 'in_progress');
    const timeoutMs = POLICY.queueRef.batchTimeoutMin * 60_000;
    const before = tick([stuck], testing(), (b1.testingSince ?? T0) + timeoutMs - 1);
    expect(kinds(before.actions)).not.toContain('deleteRef');
    const after = tick([stuck], testing(), (b1.testingSince ?? T0) + timeoutMs + 1);
    expect(after.actions).toContainEqual(expect.objectContaining({ kind: 'deleteRef', name: b1.ref }));
    expect(kinds(after.actions)).not.toContain('eject');
  });

  it('a rerun stuck in its backoff does not outlive the timeout either', () => {
    const asked = tick([red(stuckInfra)], testing()).memory;
    const m = recordRerunRefused(asked, RUN, false, ALREADY, T0);
    const late = (b1.testingSince ?? T0) + POLICY.queueRef.batchTimeoutMin * 60_000 + 1;
    const r = tick([red(stuckInfra)], m, late);
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'deleteRef', name: b1.ref }));
    expect(kinds(r.actions)).not.toContain('eject');
  });
});
