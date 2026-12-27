/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { step } from '../src/core/plan.js';
import type { JobState, RunState } from '../src/core/world.js';
import { REQUIRED, T0, admitted, batch, job, memory, pr, run, world } from './helpers.js';

const pull = pr(13044);
const queued = batch('b-0075', pull, { testingSince: T0 - 76 * 60_000 });
const tip = queued.refSha ?? '';

// Run 47829800411: four of twenty viewer shards cancelled, the other required
// jobs passed, and the gate exited 1 after accepting the reused adapter verdict.
function cancelledGateRun(): RunState {
  const cancelled = new Set([1, 11, 12, 13]);
  return run(tip, [
    job(REQUIRED[0], 'failure', {
      failedStep: 'Gate on dependencies',
      logExcerpt: 'viewer-tests: cancelled\nnative-adapter: verdict reused from run 47817646411\n##[error]Process completed with exit code 1.',
    }),
    job(REQUIRED[2], 'success'),
    ...Array.from({ length: 20 }, (_, i) => job(`Viewer tests (shard ${i})`, cancelled.has(i) ? 'cancelled' : 'success')),
    job('Node tests (shard 1/4)', 'success'),
    job('Docs checks (docs-only PRs)', 'skipped'),
    job('Native adapter reuse', 'success'),
    job('Native adapter verdict', 'skipped'),
    job('Viewer shards status (full lane)', 'skipped'),
  ], { runId: 47829800411, ref: queued.ref });
}

function tick(runs: RunState[]) {
  return step(world({
    prs: [pull],
    runs,
    memory: memory((m) => {
      admitted(m, pull);
      m.batches = [structuredClone(queued)];
      m.counters.batchSeq = 75;
    }),
  }));
}

describe('dependency gate with cancelled jobs', () => {
  it('reruns batch b-0075 as infra and keeps #13044 queued', () => {
    const result = tick([cancelledGateRun()]);
    expect(result.actions).toContainEqual({ kind: 'rerunFailed', runId: 47829800411 });
    expect(result.actions.map(({ kind }) => kind)).not.toContain('eject');
    expect(result.memory.batches[0].failures?.['47829800411#1']).toMatchObject({ class: 'infra', action: 'rerun' });
  });

  it('preserves the unknown decision with an independent dependency failure', () => {
    const failed = cancelledGateRun();
    failed.jobs.push(job('Node tests (shard 2/4)', 'failure'));
    expect(tick([failed]).memory.batches[0].failures?.['47829800411#1']).toMatchObject({ class: 'unknown', action: 'decide' });
  });

  it('#15101: counts a timeout alongside cancelled siblings as a retry, never infra', () => {
    const failed = cancelledGateRun();
    failed.jobs.push(job('Node tests (shard 2/4)', 'timed_out'));
    const result = tick([failed]);
    expect(result.actions).toContainEqual({ kind: 'rerunFailed', runId: failed.runId });
    expect(result.memory.counters.consecutiveInfra).toBe(0);
  });

  it('#15101: an additional failed dependency prevents attributing the gate to a timeout alone', () => {
    const failed = cancelledGateRun();
    failed.jobs.push(job('Node tests (shard 2/4)', 'timed_out'), job('Lint', 'failure'));
    expect(tick([failed]).actions.map((a) => a.kind)).toContain('requestDecision');
  });

  it('keeps the gate unknown when its log download fails', () => {
    const failed = cancelledGateRun();
    delete failed.jobs[0].logExcerpt;
    failed.jobs[0].logError = { stage: 'blob-fetch', status: 503 };
    expect(tick([failed]).memory.batches[0].failures?.['47829800411#1']).toMatchObject({ class: 'unknown', action: 'decide' });
  });

  it('counts a sibling missing its conclusion in a completed run as cancelled', () => {
    const failed = cancelledGateRun();
    failed.jobs.push(job('Node tests (shard 2/4)', null));
    expect(tick([failed]).actions).toContainEqual({ kind: 'rerunFailed', runId: failed.runId });
  });

  it('keeps the gate unknown while a sibling has no conclusion in an unfinished run', () => {
    const failed = cancelledGateRun();
    failed.status = 'in_progress';
    failed.jobs.push(job('Node tests (shard 2/4)', null));
    expect(tick([failed]).memory.batches[0].failures?.['47829800411#1']).toMatchObject({ class: 'unknown', action: 'decide' });
  });

  it('ignores advisory failures', () => {
    const failed = cancelledGateRun();
    failed.jobs.push(job('Viewer tests, advisory (selected for this PR)', 'failure'));
    expect(tick([failed]).actions).toContainEqual({ kind: 'rerunFailed', runId: failed.runId });
  });

  it('requires a cancellation in the gate’s own run', () => {
    const failed = cancelledGateRun();
    const cancelled: JobState[] = failed.jobs.filter((j) => j.conclusion === 'cancelled');
    failed.jobs = failed.jobs.filter((j) => j.conclusion !== 'cancelled');
    const unrelated = run(tip, cancelled, { runId: failed.runId + 1 });
    expect(tick([failed, unrelated]).memory.batches[0].failures?.['47829800411#1']).toMatchObject({ class: 'unknown', action: 'decide' });
  });

  it('preserves the unknown decision when the gate also rejects the adapter verdict', () => {
    const failed = cancelledGateRun();
    failed.jobs[0].logExcerpt += '\n##[error]the native adapter was skipped on a batch that triggers it, and no reused run is named';
    expect(tick([failed]).memory.batches[0].failures?.['47829800411#1']).toMatchObject({ class: 'unknown', action: 'decide' });
  });
});
