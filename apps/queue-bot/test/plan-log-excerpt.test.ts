/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * From the job-log download to the failure policy. Live sandbox PR #8, batch
 * b-0008, run 46701751253: a job killed with exit code 137 failed twice and
 * was ejected as `ci-failure (failed again after one rerun)`, because the
 * excerpt download failed silently (GitHub refused `Accept: text/plain`
 * with 415) and the catch-all rule decided without the log. Here the log is
 * served the way GitHub serves it (302 to a signed blob) and drives the
 * infra path; a log that cannot be read drives `classify_unknown`.
 */

import { describe, expect, it } from 'vitest';

import { step } from '../src/core/plan.js';
import type { Action, DoMemory, JobState, QueuePolicy, RunState } from '../src/core/world.js';
import { readJobLog } from '../src/github/job-logs.js';
import { API, harness } from './github/fake-github.js';
import { REQUIRED, T0, admitted, batch, job, memory, policy, pr, run, world } from './helpers.js';

const p1 = pr(1);
const b1 = batch('b-0001', p1);
const TIP = b1.refSha ?? '';
const STEP = 'Run .sandbox/job.sh "Build + WASM + Rust + Node"';
const BLOB = 'https://results.blob.example.test/logs/1.txt?sv=1&sig=SIGNED';
const LOG_137 = [
  '2026-12-01T17:36:39.1000000Z ##[group]Run .sandbox/job.sh "Build + WASM + Rust + Node"',
  '2026-12-01T17:36:39.2000000Z job: Build + WASM + Rust + Node  attempt: 1  mode: oom',
  '2026-12-01T17:36:39.3000000Z ##[error]Process completed with exit code 137.',
  '2026-12-01T17:36:40.8583360Z Cleaning up orphan processes',
].join('\n');

/** The sandbox policy: catch-all failures are rerun once, so only the classifier tells infra from a flake. */
const sandbox: QueuePolicy = policy((p) => {
  p.failure.rerunUnclassifiedOnce = true;
});

const testing = (extra: (m: DoMemory) => void = () => {}): DoMemory =>
  memory((m) => {
    admitted(m, p1);
    m.batches = [structuredClone(b1)];
    m.counters.batchSeq = 1;
    extra(m);
  });

const kinds = (actions: Action[]) => actions.map((a) => a.kind);

/** Reads the failed job's log through the client, as `readWorld` does, and builds its JobState. */
async function failedJob(blob: { status: number; body?: string }): Promise<JobState> {
  const { gh, client } = harness();
  gh.on('GET', `${API}/actions/jobs/1/logs`, { status: 302, headers: { location: BLOB } });
  gh.on('GET', '/logs/1.txt', blob);
  const log = await readJobLog(client, API, 1);
  const j = job(REQUIRED[0], 'failure', { failedStep: STEP });
  if (log.ok) {
    j.logExcerpt = log.excerpt;
    if (log.marker !== null) j.logMarker = log.marker;
  } else {
    j.logError = { stage: log.stage, status: log.status, detail: log.detail };
  }
  return j;
}

function red(failing: JobState, over: Partial<RunState> = {}): RunState {
  return run(TIP, [failing, ...REQUIRED.filter((n) => n !== failing.name).map((n) => job(n, 'success'))], { runId: 100, ...over });
}

describe('an exit-137 log takes the infra path, never the eject', () => {
  it('attempt 1: rerun once and count towards the breaker', async () => {
    const j = await failedJob({ status: 200, body: LOG_137 });
    expect(j.logMarker).toBe('##[error]Process completed with exit code 137.');
    const r = step(world({ policy: sandbox, prs: [p1], runs: [red(j)], memory: testing() }));
    expect(r.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
    expect(kinds(r.actions)).not.toContain('eject');
    expect(r.memory.counters.consecutiveInfra).toBe(1);
    expect(r.memory.batches[0].failures?.['100#1']).toMatchObject({ class: 'infra', action: 'rerun', rule: expect.stringContaining('exit code 137') });
  });

  it('attempt 2 red again: the breaker at infra_breaker_consecutive pauses, the PR stays queued', async () => {
    const j = await failedJob({ status: 200, body: LOG_137 });
    const first = step(world({ policy: sandbox, prs: [p1], runs: [red(j)], memory: testing() }));
    const again = step(world({ policy: sandbox, prs: [p1], runs: [red(j, { attempt: 2 })], memory: first.memory, now: T0 + 60_000 }));
    expect(sandbox.failure.infraBreakerConsecutive).toBe(2);
    expect(kinds(again.actions)).not.toContain('eject');
    expect(again.actions).toContainEqual(expect.objectContaining({ kind: 'pause', scope: 'safety' }));
    expect(again.memory.pause.safety).toMatchObject({ cause: 'breaker' });
    expect(again.memory.entries['1']).toMatchObject({ admitted: true, ejectedHead: null });
  });
});

describe('a log that could not be read is not evidence against the PR', () => {
  it('blob 403: classify_unknown is asked; no rerun as a flake, no eject', async () => {
    const j = await failedJob({ status: 403, body: '<Error><Code>AuthenticationFailed</Code></Error>' });
    expect(j.logExcerpt).toBeUndefined();
    expect(j.logError).toMatchObject({ stage: 'blob-fetch', status: 403 });
    const r = step(world({ policy: sandbox, prs: [p1], runs: [red(j)], memory: testing() }));
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'requestDecision', hook: 'classify_unknown', subject: 1 }));
    expect(kinds(r.actions)).not.toContain('rerunFailed');
    expect(kinds(r.actions)).not.toContain('eject');
    expect(r.memory.batches[0].failures?.['100#1']).toMatchObject({ class: 'unknown', action: 'decide', rule: expect.stringContaining('blob-fetch 403') });
  });
});
