/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { step } from '../src/core/plan.js';
import type { DoMemory, JobState } from '../src/core/world.js';
import { REQUIRED, T0, admitted, job, memory, multiBatch, policy, pr, run, world } from './helpers.js';

const node = 'Node tests (shard 1/4)';
const requiredNode = policy((p) => { p.queueRef.requiredChecks = [node]; });

function fixture(numbers: number[]) {
  const prs = numbers.map((n) => pr(n));
  const batch = multiBatch('b-0001', prs);
  const initial = memory((m) => {
    for (const p of prs) admitted(m, p);
    m.batches = [batch];
    m.counters.batchSeq = 1;
  });
  function tick(result: JobState, previous?: DoMemory, superseded = false, attempt = previous ? 2 : 1) {
    const runs = [run(batch.refSha ?? '', [result], { attempt })];
    if (superseded) runs.push(run(batch.refSha ?? '', [job(node, 'success')], { runId: 101, attempt }));
    return step(world({
      prs, policy: requiredNode, memory: previous ?? initial, now: T0 + (attempt - 1) * 60_000,
      runs,
    }));
  }
  return tick;
}

it('#15101: Node tests hitting the time limit twice ejects the PR without pausing the queue', () => {
  const tick = fixture([1]);
  // A killed process can leave the same exit code as an OOM on a lost runner.
  const timeout = job(node, 'timed_out', { logExcerpt: 'Process completed with exit code 137.' });
  const first = tick(timeout);
  expect(first.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
  const second = tick(timeout, first.memory);
  expect(second.memory.pause.safety).toBeNull();
  expect(second.actions).toContainEqual(expect.objectContaining({
    kind: 'eject', pr: 1, reason: 'ci-failure',
    evidence: expect.stringMatching(/Node tests.*timed out.*after one rerun/i),
  }));
});

// JobState has no cancellation actor. Until a newer result supersedes it, a
// cancellation with no failed step looks identical in both cases.
type Outcome = 'merge' | 'reject' | 'retry' | 'infra' | 'pause' | 'ask';
const outcomes: [string, JobState, Outcome, Outcome, boolean?][] = [
  ['success', job(node, 'success'), 'merge', 'merge'],
  ['neutral', job(node, 'neutral'), 'merge', 'merge'],
  ['failure', job(node, 'failure', { failedStep: 'Tests', logExcerpt: 'AssertionError' }), 'reject', 'reject'],
  ['time limit', job(node, 'timed_out'), 'retry', 'reject'],
  ['cancelled by a person', job(node, 'cancelled'), 'infra', 'pause'],
  ['cancelled as superseded', job(node, 'cancelled'), 'infra', 'pause'],
  ['superseded by a newer green run', job(node, 'cancelled'), 'merge', 'merge', true],
  ['lost runner', job(node, 'failure', { logExcerpt: 'The runner has received a shutdown signal' }), 'infra', 'pause'],
  ['never started', job(node, null, { status: 'queued' }), 'infra', 'pause'],
  ['skipped', job(node, 'skipped'), 'ask', 'ask'],
];

describe.each([[1], [1, 2]].map((numbers) => ({ numbers })))('#15101: PRs $numbers', ({ numbers }) => {
  it.each(outcomes)('%s on the first attempt and after a retry', (_, result, first, second, superseded = false) => {
    const tick = fixture(numbers);
    const initial = tick(result, undefined, superseded);
    // A first-attempt success, definite failure or open decision cannot
    // itself start attempt 2. Exercise those results after a retryable flake.
    const retry = first === 'retry' || first === 'infra' ? initial
      : tick(job(node, 'failure', { logExcerpt: 'Test timed out in 5000ms' }));
    const repeated = tick(result, retry.memory, superseded);
    for (const [state, outcome] of [[initial, first], [repeated, second]] as const) {
      const { actions, memory: m } = state;
      const rerun = outcome === 'retry' || outcome === 'infra';
      const eject = outcome === 'reject' && numbers.length === 1;
      const split = outcome === 'reject' && numbers.length > 1;
      expect(actions.flatMap((a) => a.kind === 'rerunFailed' ? [a.runId] : [])).toEqual(rerun ? [100] : []);
      if (rerun) expect(m.batches[0].entries.map((e) => e.pr)).toEqual(numbers);
      expect(actions.flatMap((a) => a.kind === 'mergeEntry' ? [a.pr] : [])).toEqual(outcome === 'merge' ? [1] : []);
      expect(actions.flatMap((a) => a.kind === 'eject' ? [a.pr] : [])).toEqual(eject ? [1] : []);
      expect(numbers.map((n) => m.entries[String(n)].group)).toEqual(
        split ? ['b-0001/0', 'b-0001/1'] : numbers.map(() => undefined),
      );
      if (split && result.conclusion === 'timed_out') {
        expect(actions).toContainEqual(expect.objectContaining({
          kind: 'alert', text: expect.stringMatching(/Node tests.*timed out.*retesting #1, then #2/),
        }));
      }
      expect(actions.some((a) => a.kind === 'requestDecision')).toBe(outcome === 'ask');
      expect(actions.some((a) => a.kind === 'pause')).toBe(outcome === 'pause');
      expect(m.pause.safety?.cause).toBe(outcome === 'pause' ? 'breaker' : undefined);
      expect(m.counters.consecutiveInfra).toBe(outcome === 'infra' ? 1 : 0);
      if (outcome === 'pause') expect(numbers.every((n) => m.entries[String(n)].admitted)).toBe(true);
    }
  });
});

it('#15101: a gated Node shard waits for the run, retries once and names the shard on ejection', () => {
  const pull = pr(1);
  const batch = multiBatch('b-0001', [pull]);
  const initial = memory((m) => {
    admitted(m, pull);
    m.batches = [batch];
    m.counters.consecutiveInfra = 1;
  });
  function tick(previous: DoMemory, attempt: number, running = false) {
    const gate = running ? job(REQUIRED[0], null) : job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' });
    const jobs = [gate, ...REQUIRED.slice(1).map((name) => job(name, 'success')), job(node, 'timed_out')];
    return step(world({
      prs: [pull], memory: previous, now: T0 + attempt * 60_000,
      runs: [run(batch.refSha ?? '', jobs, { attempt, status: running ? 'in_progress' : 'completed' })],
    }));
  }
  const pending = tick(initial, 1, true);
  expect(pending.actions.map((a) => a.kind)).not.toContain('requestDecision');
  expect(pending.actions.map((a) => a.kind)).not.toContain('rerunFailed');
  const first = tick(pending.memory, 1);
  expect(first.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
  const repeated = tick(first.memory, 2);
  expect(repeated.memory.pause.safety).toBeNull();
  expect(repeated.actions).toContainEqual(expect.objectContaining({
    kind: 'eject', pr: 1, evidence: expect.stringContaining(node + ' (timed out)'),
  }));
});

it('#15101: losing the runner does not spend the timeout retry', () => {
  const tick = fixture([1]);
  const lost = tick(job(node, 'failure', { logExcerpt: 'The runner has received a shutdown signal' }));
  const timeout = tick(job(node, 'timed_out'), lost.memory);
  expect(timeout.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
  expect(timeout.memory.pause.safety).toBeNull();
  const repeated = tick(job(node, 'timed_out'), timeout.memory, false, 3);
  expect(repeated.actions).toContainEqual(expect.objectContaining({ kind: 'eject', pr: 1 }));
  expect(repeated.memory.pause.safety).toBeNull();
});

it('#15101: another workflow with the same shard name cannot take the gate’s timeout retry', () => {
  const pull = pr(1);
  const batch = multiBatch('b-0001', [pull]);
  const tip = batch.refSha ?? '';
  const initial = memory((m) => {
    admitted(m, pull);
    m.batches = [batch];
  });
  function tick(previous: DoMemory, attempt: number) {
    const gate = job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies', logExcerpt: 'node-tests: cancelled' });
    const jobs = [gate, ...REQUIRED.slice(1).map((name) => job(name, 'success')), job(node, attempt === 1 ? 'cancelled' : 'timed_out')];
    return step(world({
      prs: [pull], memory: previous, now: T0 + attempt * 60_000,
      runs: [run(tip, jobs, { attempt }), run(tip, [job(node, 'success')], { runId: 200, attempt })],
    }));
  }
  const lost = tick(initial, 1);
  expect(lost.memory.counters.consecutiveInfra).toBe(1);
  const timeout = tick(lost.memory, 2);
  expect(timeout.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
  expect(tick(timeout.memory, 3).actions).toContainEqual(expect.objectContaining({ kind: 'eject', pr: 1 }));
});
