/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A required job skipped on a queue ref is not a pass. It means the lane did
 * not run; Mergify's `check-success` never accepted `skipped` either. The
 * verdict fails, `classify.ts` makes it `unknown`, and the `classify_unknown`
 * decision (default `pr`) decides; the `Gate on dependencies` aggregate stays
 * non-causal next to it.
 */

import { describe, expect, it } from 'vitest';

import { classifyBatch, classifyJob } from '../src/core/classify.js';
import { evaluateRuns } from '../src/core/plan-batches.js';
import { failureEvidence } from '../src/core/plan-eject.js';
import { step } from '../src/core/plan.js';
import type { DoMemory, JobState } from '../src/core/world.js';
import { POLICY, REQUIRED, T0, admitted, batch, job, memory, pr, run, world } from './helpers.js';

const TIP = 'tip'.padEnd(40, '0');
const p1 = pr(1);
const b1 = batch('b-0001', p1);

const jobsWith = (name: string, j: JobState): JobState[] => REQUIRED.map((n) => (n === name ? j : job(n, 'success')));

describe('evaluateRuns: skipped required jobs', () => {
  it('a skipped required job fails the verdict instead of passing it', () => {
    const skipped = job(REQUIRED[2], 'skipped');
    const r = evaluateRuns(TIP, [run(TIP, jobsWith(REQUIRED[2], skipped), { runId: 7 })], REQUIRED);
    expect(r).toEqual({ state: 'failed', failed: [skipped], runId: 7, runs: [{ runId: 7, attempt: 1 }] });
  });

  it('a skipped NON-required job does not matter', () => {
    const r = evaluateRuns(TIP, [run(TIP, [...REQUIRED.map((n) => job(n, 'success')), job('Docs preview', 'skipped')])], REQUIRED);
    expect(r).toEqual({ state: 'passed' });
  });

  it('a rerun attempt that ran the job wins over the skipped attempt', () => {
    const r = evaluateRuns(
      TIP,
      [run(TIP, jobsWith(REQUIRED[2], job(REQUIRED[2], 'skipped')), { runId: 7, attempt: 1 }), run(TIP, REQUIRED.map((n) => job(n, 'success')), { runId: 7, attempt: 2 })],
      REQUIRED,
    );
    expect(r).toEqual({ state: 'passed' });
  });

  it('neutral still passes; an unfinished job is still pending', () => {
    expect(evaluateRuns(TIP, [run(TIP, jobsWith(REQUIRED[0], job(REQUIRED[0], 'neutral')))], REQUIRED)).toEqual({ state: 'passed' });
    expect(evaluateRuns(TIP, [run(TIP, jobsWith(REQUIRED[0], job(REQUIRED[0], null, { status: 'in_progress' })), { status: 'in_progress' })], REQUIRED)).toEqual({ state: 'pending' });
  });
});

describe('classifying a skipped required job', () => {
  it('is unknown, never pr or infra by signature', () => {
    // Even a log that would match an infra signature cannot make a job that never ran infra.
    const c = classifyJob(job(REQUIRED[2], 'skipped', { logExcerpt: 'exit code 137' }), POLICY);
    expect(c).toEqual({ class: 'unknown', rule: 'required job skipped: its lane did not run' });
  });

  it('the Gate on dependencies aggregate is still ignored next to it', () => {
    const gate = job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' });
    const c = classifyBatch([gate, job(REQUIRED[2], 'skipped')], POLICY);
    expect(c.class).toBe('unknown');
    expect(c.jobs).toHaveLength(1);
    expect(c.jobs[0].rule).toBe('required job skipped: its lane did not run');
  });

  it('a real pr failure next to a skipped job still makes the batch pr', () => {
    const real = job(REQUIRED[1], 'failure', { failedStep: 'Run viewer tests', logExcerpt: 'AssertionError: expected 3 to be 4' });
    expect(classifyBatch([real, job(REQUIRED[2], 'skipped')], POLICY).class).toBe('pr');
  });

  it('eject evidence says the job did not run', () => {
    expect(failureEvidence([job(REQUIRED[2], 'skipped', { url: 'https://example.invalid/job/3' })])).toBe(`${REQUIRED[2]} (skipped: did not run) https://example.invalid/job/3`);
  });
});

describe('plan: a batch whose required job was skipped', () => {
  const testing = (): DoMemory =>
    memory((m) => {
      admitted(m, p1);
      m.batches = [structuredClone(b1)];
      m.counters.batchSeq = 1;
    });
  const skippedRun = () => run(b1.refSha ?? '', jobsWith(REQUIRED[2], job(REQUIRED[2], 'skipped')), { runId: 100 });

  it('does not merge; asks classify_unknown and keeps the batch', () => {
    const r = step(world({ prs: [p1], runs: [skippedRun()], memory: testing() }));
    expect(r.actions.map((a) => a.kind)).not.toContain('mergeEntry');
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'requestDecision', hook: 'classify_unknown', subject: 1, default: 'pr' }));
    expect(r.memory.batches).toHaveLength(1);
  });

  it('at the deadline the default ejects with evidence naming the skipped job', () => {
    const asked = step(world({ prs: [p1], runs: [skippedRun()], memory: testing() })).memory;
    const r = step(world({ prs: [p1], runs: [skippedRun()], memory: asked, now: T0 + 300_000 }));
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'eject', pr: 1, reason: 'ci-failure', evidence: expect.stringContaining('(skipped: did not run)') }));
    expect(r.actions.map((a) => a.kind)).not.toContain('mergeEntry');
  });
});
