/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { step } from '../src/core/plan.js';
import { RateLimitError } from '../src/github/errors.js';
import { readRuns } from '../src/github/read-runs.js';
import { QUEUE_ACTION_REQUEST_RESERVE } from '../src/github/workflow-approval.js';
import { API, harness, type FakeResponse } from './github/fake-github.js';
import { REQUIRED, T0, admitted, batch, memory, policy, pr, world } from './helpers.js';

// #15101: GitHub job 160424245902, run 51886399106. Only the annotation
// identifies the limit. The failing upload ran after the cancellation.
const shard = {
  id: 160424245902, name: 'Node tests (shard 3/4)', status: 'completed', conclusion: 'cancelled',
  steps: [
    { name: 'Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', conclusion: 'cancelled' },
    { name: 'Upload section-export oracle receipts', conclusion: 'failure' },
  ],
};
const limit = {
  path: '.github', start_line: 1, end_line: 1, annotation_level: 'failure', title: '',
  message: 'The job has exceeded the maximum execution time of 25m0s',
};
const annotations = `${API}/check-runs/${shard.id}/annotations`;

function fixture(gated: boolean, reply: FakeResponse = { status: 200, body: [limit] }, budget = 100, steps = shard.steps) {
  const { gh, client } = harness({ requestBudget: budget, maxRetries: 0 });
  const pull = pr(1);
  const b = batch('b-0001', pull);
  const initial = memory((m) => {
    admitted(m, pull);
    m.batches = [b];
  });
  const p = policy((config) => { if (!gated) config.queueRef.requiredChecks = [shard.name]; });
  const id = 51886399106;
  const gate = {
    id: 901, name: REQUIRED[0], status: 'completed', conclusion: 'failure',
    steps: [{ name: 'Gate on dependencies', conclusion: 'failure' }],
  };
  const target = { ...shard, steps };
  const jobs = gated ? [gate, ...REQUIRED.slice(1).map((name) => ({ name, status: 'completed', conclusion: 'success' })), target] : [target];
  gh.on('GET', `${API}/actions/runs`, ...[1, 2].map((run_attempt) => ({
    status: 200, body: { workflow_runs: [{ id, run_attempt, head_sha: b.refSha, head_branch: b.ref, status: 'completed' }] },
  })));
  gh.on('GET', /\/attempts\/[12]\/jobs$/, { status: 200, body: { jobs } });
  gh.on('GET', `${API}/actions/jobs/901/logs`, { status: 200, body: 'node-tests: cancelled' });
  gh.on('GET', annotations, reply);
  async function tick(previous = initial) {
    const runs = await readRuns(client, API, previous, p.queueRef.requiredChecks, p.queueRef.failFastJobs);
    return step(world({ memory: previous, prs: [pull], runs, policy: p, now: T0 + runs[0].attempt * 60_000 }));
  }
  return { tick, gh, client, initial };
}

it.each([false, true])('#15101: an annotated cancellation gets one timeout retry (gated: %s)', async (gated) => {
  const { tick } = fixture(gated);
  const first = await tick();
  expect(first.actions).toContainEqual({ kind: 'rerunFailed', runId: 51886399106 });
  expect(first.memory.counters.consecutiveInfra).toBe(0);
  const second = await tick(first.memory);
  expect(second.memory.pause.safety).toBeNull();
  const eject = second.actions.find((a) => a.kind === 'eject');
  expect(eject?.evidence).toContain(shard.name + ' (timed out)');
  expect(eject?.evidence).not.toContain('Upload');
});

it('#15101: limited request budget preserves the action reserve and never assumes a timeout', async () => {
  // Two listing calls and a gate log. Leave the remaining excerpt allowance intact.
  const { gh, client, tick } = fixture(true, undefined, QUEUE_ACTION_REQUEST_RESERVE + 6);
  expect((await tick()).memory.counters.consecutiveInfra).toBe(1);
  expect(gh.calls('GET', annotations)).toHaveLength(0);
  expect(client.remainingBudget).toBeGreaterThanOrEqual(QUEUE_ACTION_REQUEST_RESERVE);
});

it.each([
  { ...limit, message: 'The run was canceled by @maintainer.' },
  { ...limit, message: 'The step has exceeded the maximum execution time of 25m0s' },
  { ...limit, path: 'app.ts' },
])('#15101: a different annotation keeps the cancellation-only gate policy ($message, $path)', async (annotation) => {
  const { tick } = fixture(true, { status: 200, body: [annotation] });
  const first = await tick();
  expect(first.memory.counters.consecutiveInfra).toBe(1);
  expect((await tick(first.memory)).memory.pause.safety?.cause).toBe('breaker');
});

const cancelled = { status: 200, body: [{ ...limit, message: 'The run was canceled by @maintainer.' }] };
const unreadable = { status: 503, body: [] };
const failed = { name: 'Tests', conclusion: 'failure' };

describe.each([false, true])('#15101: cancelled job step order (gated: %s)', (gated) => {
  it.each([cancelled, unreadable])('ignores an upload failure after cancellation (HTTP $status)', async (reply) => {
    const { tick } = fixture(gated, reply);
    const first = await tick();
    expect(first.memory.counters.consecutiveInfra).toBe(1);
    expect((await tick(first.memory)).memory.pause.safety?.cause).toBe('breaker');
  });

  it.each([cancelled, unreadable])('keeps a failure before cancellation (HTTP $status)', async (reply) => {
    const { tick } = fixture(gated, reply, 100, [failed, shard.steps[0]]);
    const first = await tick();
    expect(first.actions.map((a) => a.kind)).toContain('requestDecision');
    expect(first.memory.counters.consecutiveInfra).toBe(0);
  });

  it.each([cancelled, unreadable])('preserves existing policy without a cancelled step (HTTP $status)', async (reply) => {
    const { tick } = fixture(gated, reply, 100, [failed]);
    const first = await tick();
    expect(first.actions.map((a) => a.kind)).toContain(gated ? 'rerunFailed' : 'requestDecision');
    expect(first.memory.counters.consecutiveInfra).toBe(gated ? 1 : 0);
  });
});

it('#15101: a rate limit interrupts the tick before judging the cancellation', async () => {
  const { tick } = fixture(false, { status: 403, headers: { 'retry-after': '7' } });
  await expect(tick()).rejects.toBeInstanceOf(RateLimitError);
});

it('#15101: a rerun in flight spends no more requests on the same cancellation', async () => {
  const { tick, gh, initial } = fixture(false);
  initial.batches[0].failures = { '51886399106#1': { class: 'infra', action: 'rerun', rule: 'cancelled' } };
  await tick();
  expect(gh.calls('GET', annotations)).toHaveLength(0);
});
