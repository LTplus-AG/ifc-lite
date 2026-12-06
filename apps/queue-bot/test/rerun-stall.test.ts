/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Live sandbox bug on ea1debddc8: a flaky required job failed while other
 * jobs of run 46698896575 were still running; the tick asked for the rerun at
 * once, GitHub answered 403 "This workflow is already running" (it reruns
 * failed jobs only after the whole run completed), and the once-per-run rerun
 * was used up, so the batch sat in TESTING until `batch_timeout_min`.
 */

import { describe, expect, it } from 'vitest';

import { recordRerunRefused } from '../src/core/memory.js';
import { MAX_RERUN_REFUSALS, rerunBackoffMs } from '../src/core/plan-failure.js';
import { step } from '../src/core/plan.js';
import type { Action, DoMemory, JobState, RunState } from '../src/core/world.js';
import { REQUIRED, T0, admitted, batch, job, memory, pr, run, world } from './helpers.js';

const p1 = pr(1);
const b1 = batch('b-0001', p1);
const TIP = b1.refSha ?? '';
const RUN = 46698896575;

const flaky = job(REQUIRED[2], 'failure', { failedStep: 'Run tests', logExcerpt: 'Error: Test timed out in 5000ms.' });
const infra = job(REQUIRED[2], 'failure', { failedStep: 'Run build', logExcerpt: '##[error]Process completed with exit code 137.' });

/** The flaky job red on attempt `attempt`; the other required jobs `others` (null = still running). */
function attempt(n: number, failing: JobState, others: JobState['conclusion'] = 'success'): RunState {
  const rest = REQUIRED.filter((x) => x !== failing.name).map((x) => job(x, others));
  return run(TIP, [failing, ...rest], { runId: RUN, attempt: n, status: others === null ? 'in_progress' : 'completed' });
}
const green2 = run(TIP, REQUIRED.map((x) => job(x, 'success')), { runId: RUN, attempt: 2 });

const testing = (): DoMemory =>
  memory((m) => {
    admitted(m, p1);
    m.batches = [structuredClone(b1)];
    m.counters.batchSeq = 1;
  });

const kinds = (actions: Action[]) => actions.map((a) => a.kind);
const tick = (runs: RunState[], m: DoMemory, now = T0) => step(world({ prs: [p1], runs, memory: m, now }));
/** What the runtime records when GitHub did not accept the rerun of RUN. */
const refuse = (m: DoMemory, wait: boolean, now: number, detail = wait ? 'rate limited' : '422 boom') =>
  recordRerunRefused(m, RUN, wait, detail, now);

describe('rerun waits for the whole run to complete', () => {
  it('a flake suspect failing while other jobs still run: no rerun yet, batch stays testing, nothing recorded', () => {
    const r = tick([attempt(1, flaky, null)], testing());
    expect(kinds(r.actions)).not.toContain('rerunFailed');
    expect(kinds(r.actions)).not.toContain('eject');
    expect(kinds(r.actions)).not.toContain('deleteRef');
    expect(r.memory.batches.map((b) => b.id)).toEqual(['b-0001']);
    expect(r.memory.batches[0].failures ?? {}).toEqual({});
    expect(r.memory.batches[0].reruns ?? []).toEqual([]);
  });

  it('an infra failure while the run is going is not counted towards the breaker yet', () => {
    const r = tick([attempt(1, infra, null)], testing());
    expect(kinds(r.actions)).not.toContain('rerunFailed');
    expect(r.memory.counters.consecutiveInfra).toBe(0);
  });

  it('once the run completed the rerun is asked, once', () => {
    const waiting = tick([attempt(1, flaky, null)], testing()).memory;
    const r = tick([attempt(1, flaky)], waiting, T0 + 60_000);
    expect(r.actions).toContainEqual({ kind: 'rerunFailed', runId: RUN });
    expect(r.memory.batches[0].reruns).toEqual([RUN]);
    const again = tick([attempt(1, flaky)], r.memory, T0 + 65_000);
    expect(kinds(again.actions)).not.toContain('rerunFailed');
  });
});

describe('a rerun request GitHub did not accept is asked again', () => {
  const asked = () => tick([attempt(1, flaky)], testing()).memory;

  it('a refusal hands the rerun back: not in reruns, no rerun record, counted once', () => {
    const m = refuse(asked(), false, T0);
    expect(m.batches[0].reruns).toEqual([]);
    expect(m.batches[0].failures).toEqual({});
    expect(m.batches[0].rerunRequests?.[String(RUN)]).toMatchObject({ refused: 1, at: T0 });
  });

  it('retried on a later tick after the backoff, not before', () => {
    const m = refuse(asked(), false, T0);
    expect(kinds(tick([attempt(1, flaky)], m, T0 + 5_000).actions)).not.toContain('rerunFailed');
    const later = tick([attempt(1, flaky)], m, T0 + rerunBackoffMs(1));
    expect(later.actions).toContainEqual({ kind: 'rerunFailed', runId: RUN });
    expect(kinds(later.actions)).not.toContain('eject');
  });

  it('a wait (our own rate limit or budget) is not counted as a refusal', () => {
    const m = refuse(asked(), true, T0, 'rate limited until the reset');
    expect(m.batches[0].rerunRequests?.[String(RUN)]).toMatchObject({ refused: 0 });
    expect(kinds(tick([attempt(1, flaky)], m, T0 + 5_000).actions)).not.toContain('rerunFailed');
    expect(tick([attempt(1, flaky)], m, T0 + rerunBackoffMs(0)).actions).toContainEqual({ kind: 'rerunFailed', runId: RUN });
  });

  it('an infra rerun asked again is the same failure: the breaker counter does not climb', () => {
    const first = tick([attempt(1, infra)], testing());
    expect(first.memory.counters.consecutiveInfra).toBe(1);
    const m = refuse(first.memory, false, T0);
    const r = tick([attempt(1, infra)], m, T0 + rerunBackoffMs(1));
    expect(r.actions).toContainEqual({ kind: 'rerunFailed', runId: RUN });
    expect(r.memory.counters.consecutiveInfra).toBe(1);
  });

  it(`after ${MAX_RERUN_REFUSALS} refusals a flake suspect falls back to pr, with the reason in the record and an alert`, () => {
    let m = asked();
    let now = T0;
    for (let i = 0; i < MAX_RERUN_REFUSALS; i++) {
      m = refuse(m, false, now);
      now += rerunBackoffMs(i + 1);
      if (i < MAX_RERUN_REFUSALS - 1) {
        const r = tick([attempt(1, flaky)], m, now);
        expect(r.actions).toContainEqual({ kind: 'rerunFailed', runId: RUN });
        m = r.memory;
      }
    }
    const r = tick([attempt(1, flaky)], m, now);
    expect(kinds(r.actions)).not.toContain('rerunFailed');
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'eject', pr: 1, reason: 'ci-failure' }));
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'alert', text: expect.stringContaining(`refused the rerun of run ${RUN} 3 times`) }));
  });

  it('an infra failure whose rerun was refused out rebuilds the batch and never ejects', () => {
    const m = refuse(tick([attempt(1, infra)], testing()).memory, false, T0);
    // Earlier requests were refused too (each asked after its backoff, as above).
    const req = m.batches[0].rerunRequests?.[String(RUN)];
    if (req) req.refused = MAX_RERUN_REFUSALS;
    const r = tick([attempt(1, infra)], m, T0 + 600_000);
    expect(kinds(r.actions)).not.toContain('eject');
    expect(kinds(r.actions)).toContain('deleteRef');
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'alert', text: expect.stringContaining('rebuilding, PRs keep their place') }));
  });
});

describe('happy path', () => {
  it('failed while running, rerun after completion, attempt 2 green: merges', () => {
    const m1 = tick([attempt(1, flaky, null)], testing()).memory;
    const r2 = tick([attempt(1, flaky)], m1, T0 + 60_000);
    expect(r2.actions).toContainEqual({ kind: 'rerunFailed', runId: RUN });
    const r3 = tick([attempt(1, flaky), green2], r2.memory, T0 + 600_000);
    expect(r3.actions).toContainEqual(expect.objectContaining({ kind: 'mergeEntry', pr: 1 }));
    expect(kinds(r3.actions)).not.toContain('eject');
  });
});
