/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `rerunFailed` at apply time. GitHub answers 403 "This workflow is already
 * running" until the whole run completed (live sandbox, run 46698896575). A
 * request it did not accept must not use the once-per-run rerun up: the
 * outcome hands it back to the planner and the ledger does not keep the key.
 */

import { describe, expect, it } from 'vitest';

import { rerunBackoffMs } from '../../src/core/plan-failure.js';
import type { DoMemory, RunState, World } from '../../src/core/world.js';
import { executeAction, type ExecuteContext } from '../../src/github/apply.js';
import type { ReadWorldOptions, ReadWorldResult } from '../../src/github/read-world.js';
import type { LedgerEntry } from '../../src/runtime/state.js';
import { runTick, type TickDeps } from '../../src/runtime/tick.js';
import { API, REPO, harness } from '../github/fake-github.js';
import { REQUIRED, T0, admitted, batch, job, memory, pr, run, world } from '../helpers.js';
import { MemoryStorage } from './doubles.js';

const RUN = 46698896575;
const RERUN = `${API}/actions/runs/${RUN}/rerun-failed-jobs`;
const ALREADY = { status: 403, body: { message: 'This workflow is already running' } };
const P = pr(42);
const B = batch('b-0001', P);

const ctx = (h: ReturnType<typeof harness>): ExecuteContext => ({ client: h.client, repo: REPO, controlIssue: 0 });
const prepared = { key: `-|-|${RUN}|rerunFailed`, action: { kind: 'rerunFailed' as const, runId: RUN } };

describe('executeAction rerunFailed', () => {
  it('accepted: done', async () => {
    const h = harness();
    h.gh.on('POST', RERUN, { status: 201, body: {} });
    expect(await executeAction(prepared, ctx(h))).toEqual({ status: 'done', detail: `rerun of run ${RUN} requested` });
  });

  it('403 already running: failed, retryable, counted (the planner asks only once the run reads completed)', async () => {
    const h = harness();
    h.gh.on('POST', RERUN, ALREADY);
    const out = await executeAction(prepared, ctx(h));
    expect(out).toMatchObject({ status: 'failed', retryable: true, effects: [{ kind: 'rerunRefused', runId: RUN, wait: false }] });
    expect(out.detail).toContain('already running');
    expect(out.detail).toContain('although the run read completed');
  });

  it('our own rate limit is a wait, not a refusal', async () => {
    const h = harness();
    h.gh.on('POST', RERUN, { status: 403, body: { message: 'API rate limit exceeded' }, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(T0 / 1000) + 60) } });
    const out = await executeAction(prepared, ctx(h));
    expect(out).toMatchObject({ status: 'failed', retryable: true, effects: [{ kind: 'rerunRefused', runId: RUN, wait: true }] });
  });

  it('any other refusal is counted', async () => {
    const h = harness();
    h.gh.on('POST', RERUN, { status: 422, body: { message: 'Unprocessable' } });
    const out = await executeAction(prepared, ctx(h));
    expect(out).toMatchObject({ status: 'failed', retryable: true, effects: [{ kind: 'rerunRefused', runId: RUN, wait: false }] });
  });
});

describe('runTick: a rerun GitHub did not accept is asked again on a later tick', () => {
  const flaky = job(REQUIRED[2], 'failure', { failedStep: 'Run tests', logExcerpt: 'Error: Test timed out in 5000ms.' });
  const red: RunState = run(B.refSha ?? '', [flaky, ...REQUIRED.slice(0, 2).map((n) => job(n, 'success'))], { runId: RUN });

  function read(opts: ReadWorldOptions): Promise<ReadWorldResult> {
    const w: World = world({ prs: [P], runs: [red], memory: opts.memory, now: opts.now });
    return Promise.resolve({ world: w, meta: new Map([[42, { title: 't', body: '', author: 'dev' }]]), grokCommits: [], requests: 0 });
  }

  it('403 first, accepted after the backoff: two requests, the second one done and kept in the ledger', async () => {
    const storage = new MemoryStorage();
    storage.data.set(
      'memory',
      memory((m) => {
        admitted(m, P);
        m.batches.push(structuredClone(B));
      }),
    );
    storage.data.set('cursor', { since: T0 - 1, seen: [] });
    const h = harness();
    h.gh.on('POST', RERUN, ALREADY, { status: 201, body: {} });
    h.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    let now = T0;
    let n = 0;
    const deps: TickDeps = { storage, client: h.client, repo: REPO, now: () => now, grokManagerEnabled: true, budget: 100, readWorld: read, newId: () => `t-${++n}` };

    const first = await runTick(deps);
    expect(first.report.actions.find((a) => a.kind === 'rerunFailed')).toMatchObject({ status: 'failed' });
    const ledger = storage.data.get('ledger') as Record<string, LedgerEntry>;
    expect(Object.keys(ledger).filter((k) => k.endsWith('rerunFailed'))).toEqual([]);
    const m = storage.data.get('memory') as DoMemory;
    expect(m.batches[0].reruns).toEqual([]);
    expect(m.batches[0].rerunRequests?.[String(RUN)]).toMatchObject({ refused: 1 });

    now = T0 + 5_000; // inside the backoff: not asked
    await runTick(deps);
    expect(h.gh.calls('POST', RERUN)).toHaveLength(1);

    now = T0 + rerunBackoffMs(1);
    const third = await runTick(deps);
    expect(h.gh.calls('POST', RERUN)).toHaveLength(2);
    expect(third.report.actions.find((a) => a.kind === 'rerunFailed')).toMatchObject({ status: 'done' });
    expect((storage.data.get('ledger') as Record<string, LedgerEntry>)[`-|-|${RUN}|rerunFailed`]).toMatchObject({ status: 'done' });
    expect((storage.data.get('memory') as DoMemory).batches[0].reruns).toEqual([RUN]);
  });
});
