/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fail fast (`src/core/plan-fail-fast.ts`) across ticks: an early `unknown`
 * decision followed to its answer, the run's own result still judged by the
 * C-5 failure policy afterwards, and the cases that must never act early.
 */

import { describe, expect, it } from 'vitest';

import { jobNameMatches } from '../src/core/glob.js';
import { step } from '../src/core/plan.js';
import type { Action, DoMemory, JobState, RunState, Verdict } from '../src/core/world.js';
import { failFastPolicy } from './fixtures/fail-fast-jobs.js';
import { REQUIRED, T0, admitted, batch, job, memory, policy, pr, run, world as baseWorld } from './helpers.js';

/** Worlds here run with fail fast on, whether or not the committed policy sets `fail_fast_jobs`. */
const world: typeof baseWorld = (over = {}) => baseWorld({ policy: failFastPolicy(), ...over });
const p1 = pr(1);
const b1 = batch('b-0001', p1);
const TIP = b1.refSha ?? '';

const testing = (extra: (m: DoMemory) => void = () => {}): DoMemory =>
  memory((m) => {
    admitted(m, p1);
    m.batches = [structuredClone(b1)];
    m.counters.batchSeq = 1;
    extra(m);
  });

/** The tip's run still going, required checks unreported, plus `jobs`. */
function running(jobs: JobState[], over: Partial<RunState> = {}): RunState {
  return run(TIP, [job(REQUIRED[0], null), job(REQUIRED[1], 'success'), job(REQUIRED[2], null), ...jobs], { runId: 100, status: 'in_progress', ...over });
}

const unknownJob = job('Docs site build (mkdocs --strict)', 'timed_out', { failedStep: 'mkdocs build', logExcerpt: 'building' });
const realJob = job('Node guards', 'failure', { failedStep: 'Guards', logExcerpt: 'AssertionError: expected 3 to be 4' });
const kinds = (actions: Action[]) => actions.map((a) => a.kind);

/** Ticks once to open the early decision, then once more with it answered (or not). */
function answered(answer: Verdict | null, now = T0 + 60_000) {
  const first = step(world({ prs: [p1], runs: [running([unknownJob])], memory: testing() }));
  const m = structuredClone(first.memory);
  m.decisions[0].answer = answer;
  return { first, second: step(world({ now, prs: [p1], runs: [running([unknownJob])], memory: m })) };
}

describe('fail fast: an early unknown failure', () => {
  it('opens one decision under an early: key and keeps the batch testing', () => {
    const { first } = answered(null);
    expect(first.actions.filter((a) => a.kind === 'requestDecision')).toHaveLength(1);
    expect(first.memory.batches[0].failures?.['early:100#1']).toMatchObject({ class: 'unknown', action: 'decide', decisionId: 'd-0001' });
  });

  it('is ejected and its CI cancelled as soon as the decision answers pr', () => {
    const { second } = answered('pr');
    expect(kinds(second.actions)).toEqual(expect.arrayContaining(['eject', 'deleteRef', 'cancelRuns']));
    expect(second.memory.batches).toEqual([]);
  });

  it('is ejected once the decision deadline passes with the default pr', () => {
    const { second } = answered(null, T0 + 301_000);
    expect(kinds(second.actions)).toContain('eject');
  });

  it('waits, asking nothing more, while the decision is open', () => {
    const { second } = answered(null);
    expect(kinds(second.actions)).not.toContain('requestDecision');
    expect(kinds(second.actions)).not.toContain('eject');
  });

  it('waits for the run when the decision answers flake; the finished run then reuses the answer: one rerun, no second decision', () => {
    const { second } = answered('flake');
    expect(kinds(second.actions)).not.toContain('eject');
    expect(second.memory.batches.map((b) => b.id)).toEqual(['b-0001']);
    // The run finishes and the aggregate fails because of the gated job ("Gate on dependencies": unknown).
    const done = run(TIP, [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), job(REQUIRED[1], 'success'), job(REQUIRED[2], 'success'), unknownJob], { runId: 100 });
    const third = step(world({ now: T0 + 120_000, prs: [p1], runs: [done], memory: second.memory }));
    expect(kinds(third.actions)).not.toContain('requestDecision');
    expect(third.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
    expect(third.memory.batches[0].failures?.['100#1']).toMatchObject({ class: 'flake-suspect', action: 'rerun' });
  });

  it('a decision still open when the run fails is waited on under both keys, then its pr answer ejects', () => {
    const { first } = answered(null);
    const done = run(TIP, [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), job(REQUIRED[1], 'success'), job(REQUIRED[2], 'success'), unknownJob], { runId: 100 });
    const second = step(world({ now: T0 + 60_000, prs: [p1], runs: [done], memory: first.memory }));
    expect(kinds(second.actions)).not.toContain('requestDecision');
    expect(second.memory.batches[0].failures?.['100#1']).toMatchObject({ action: 'decide', decisionId: 'd-0001' });
    const m = structuredClone(second.memory);
    m.decisions[0].answer = 'pr';
    const third = step(world({ now: T0 + 90_000, prs: [p1], runs: [done], memory: m }));
    expect(kinds(third.actions)).toEqual(expect.arrayContaining(['eject', 'deleteRef', 'cancelRuns']));
  });

  it('a reused early answer never overrides a real failure the finished run shows: a red required job is judged on its own', () => {
    const { second } = answered('flake');
    const real = job(REQUIRED[1], 'failure', { failedStep: 'Run viewer tests', logExcerpt: 'AssertionError: expected 3 to be 4' });
    const done = run(TIP, [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), real, job(REQUIRED[2], 'success'), unknownJob], { runId: 100 });
    const third = step(world({ now: T0 + 120_000, prs: [p1], runs: [done], memory: second.memory }));
    expect(kinds(third.actions)).toContain('eject');
    expect(kinds(third.actions)).not.toContain('rerunFailed');
  });

  it('opens a decision when a second, distinct gated job fails in the same run after an earlier flake verdict', () => {
    const { second } = answered('flake');
    const r = step(world({ now: T0 + 120_000, prs: [p1], runs: [running([unknownJob, realJob])], memory: second.memory }));
    expect(kinds(r.actions)).toContain('requestDecision');
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'requestDecision', decisionId: 'd-0002' }));
    expect(r.memory.decisions).toEqual([expect.objectContaining({ id: 'd-0002', answer: null })]);
    expect(r.memory.batches[0].failures?.['early:100#1']).toMatchObject({
      decisionId: 'd-0002',
      failedJobs: ['Node guards'],
    });
  });

  it('ejects at once under the kill switch when a second gated job fails after an earlier flake verdict', () => {
    const { second } = answered('flake');
    const r = step(
      world({
        now: T0 + 120_000,
        switches: { queueEnabled: true, grokKill: 'on' },
        prs: [p1],
        runs: [running([unknownJob, realJob])],
        memory: second.memory,
      }),
    );
    expect(kinds(r.actions)).toEqual(expect.arrayContaining(['eject', 'deleteRef', 'cancelRuns']));
    expect(r.actions.find((a) => a.kind === 'eject')).toMatchObject({ evidence: expect.stringContaining('Node guards') });
    expect(r.memory.batches).toEqual([]);
  });

  it('does not reuse an earlier early flake decision when the finished run also failed a second gated job', () => {
    const { second } = answered('flake');
    const done = run(TIP, [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), job(REQUIRED[1], 'success'), job(REQUIRED[2], 'success'), unknownJob, realJob], { runId: 100 });
    const third = step(world({ now: T0 + 120_000, prs: [p1], runs: [done], memory: second.memory }));
    expect(kinds(third.actions)).toContain('requestDecision');
    expect(kinds(third.actions)).not.toContain('rerunFailed');
    expect(third.memory.batches[0].failures?.['100#1']).toMatchObject({ action: 'decide', decisionId: 'd-0002' });
  });
});

describe('fail fast: a conclusion before the job settles', () => {
  it('acts on a failing conclusion GitHub already reports while the job still reads in_progress', () => {
    const early = { ...realJob, status: 'in_progress' as const };
    const r = step(world({ prs: [p1], runs: [running([early])], memory: testing() }));
    expect(kinds(r.actions)).toContain('requestDecision');
    expect(r.memory.batches[0].failures?.['early:100#1']).toBeDefined();
  });
});

describe('fail fast: never early', () => {
  it('does nothing when the policy lists no fail-fast jobs', () => {
    const r = step(baseWorld({ policy: policy((p) => (p.queueRef.failFastJobs = [])), switches: { queueEnabled: true, grokKill: 'on' }, prs: [p1], runs: [running([realJob])], memory: testing() }));
    expect(kinds(r.actions)).not.toContain('eject');
    expect(kinds(r.actions)).not.toContain('cancelRuns');
  });

  it('leaves a completed run to the aggregate: a gated failure there is not acted on early', () => {
    // The aggregate is absent from the finished run (so the required checks read pending): not fail-fast's call.
    const done = run(TIP, [job(REQUIRED[1], 'success'), job(REQUIRED[2], 'success'), realJob], { runId: 100, status: 'completed' });
    const r = step(world({ prs: [p1], runs: [done], memory: testing() }));
    expect(kinds(r.actions)).not.toContain('eject');
    expect(r.memory.batches[0].failures).toBeUndefined();
  });

  it('waits for a failed job whose log excerpt was not read this tick instead of opening a decision on no evidence', () => {
    const notRead = job('Docs site build (mkdocs --strict)', 'failure', { failedStep: 'mkdocs build', logError: { stage: 'not-read', status: null } });
    const r = step(world({ prs: [p1], runs: [running([notRead])], memory: testing() }));
    expect(kinds(r.actions)).not.toContain('requestDecision');
    expect(kinds(r.actions)).not.toContain('eject');
  });

  it('ignores a failed attempt superseded by a rerun still going', () => {
    const r = step(
      world({
        prs: [p1],
        runs: [running([realJob], { attempt: 1, status: 'completed' }), running([job('Node guards', null)], { attempt: 2 })],
        memory: testing(),
      }),
    );
    expect(kinds(r.actions)).not.toContain('eject');
  });

  it('classifies sufficient fully-read failures beside an unread job without stalling or blaming the unread job', () => {
    const notRead = job('Lint', 'failure', { failedStep: 'oxlint', logError: { stage: 'not-read', status: null } });
    const read1 = job('Node guards', 'failure', { failedStep: 'Guards', logExcerpt: 'AssertionError: 1' });
    const read2 = job('Typecheck', 'failure', { failedStep: 'Typecheck', logExcerpt: 'TS2322' });
    const read3 = job('Docs site build (mkdocs --strict)', 'failure', { failedStep: 'mkdocs', logExcerpt: 'Strict error' });
    const r = step(world({ prs: [p1], runs: [running([read1, read2, read3, notRead])], memory: testing() }));
    expect(kinds(r.actions)).toContain('requestDecision');
    expect(kinds(r.actions)).not.toContain('eject');
    expect(r.memory.batches[0].failures?.['early:100#1']?.failedJobs).toEqual([
      'Docs site build (mkdocs --strict)',
      'Node guards',
      'Typecheck',
    ]);
    // Under the kill switch, ejects using only the read failures and never cites the unread fourth job.
    const kill = step(world({ switches: { queueEnabled: true, grokKill: 'on' }, prs: [p1], runs: [running([read1, read2, read3, notRead])], memory: testing() }));
    expect(kinds(kill.actions)).toEqual(expect.arrayContaining(['eject', 'deleteRef', 'cancelRuns']));
    const eject = kill.actions.find((a) => a.kind === 'eject');
    expect(eject && eject.kind === 'eject' ? eject.evidence : '').not.toContain('Lint');
  });

  it('defers when the only read failure beside an unread job is a flake suspect', () => {
    const flake = job('Node guards', 'failure', { failedStep: 'Guards', logExcerpt: 'Test timed out in 5000ms' });
    const notRead = job('Lint', 'failure', { failedStep: 'oxlint', logError: { stage: 'not-read', status: null } });
    const r = step(world({ prs: [p1], runs: [running([flake, notRead])], memory: testing() }));
    expect(kinds(r.actions)).not.toContain('requestDecision');
    expect(kinds(r.actions)).not.toContain('eject');
  });

  it('waits for a failed job whose log excerpt could not be read (logs-request) even under the kill switch', () => {
    const failedRead = job('Docs site build (mkdocs --strict)', 'failure', {
      failedStep: 'mkdocs build',
      logError: { stage: 'logs-request', status: 500, detail: 'HTTP 500' },
    });
    const r = step(world({ switches: { queueEnabled: true, grokKill: 'on' }, prs: [p1], runs: [running([failedRead])], memory: testing() }));
    expect(kinds(r.actions)).not.toContain('requestDecision');
    expect(kinds(r.actions)).not.toContain('eject');
    expect(r.memory.batches[0].failures).toBeUndefined();
  });

  it('records read non-ejecting fail-fast jobs in earlyChecked and judges a fourth PR-failing job on the next tick', () => {
    const f1 = job('Node guards', 'failure', { failedStep: 'Guards', logExcerpt: 'Test timed out in 5000ms' });
    const f2 = job('Typecheck', 'failure', { failedStep: 'Typecheck', logExcerpt: 'Test timed out in 5000ms' });
    const f3 = job('Docs site build (mkdocs --strict)', 'failure', { failedStep: 'mkdocs', logExcerpt: 'Test timed out in 5000ms' });
    const unreadPr = job('Lint', 'failure', { failedStep: 'oxlint', logError: { stage: 'not-read', status: null } });

    const tick1 = step(world({ prs: [p1], runs: [running([f1, f2, f3, unreadPr])], memory: testing() }));
    expect(kinds(tick1.actions)).not.toContain('requestDecision');
    expect(kinds(tick1.actions)).not.toContain('eject');
    expect(tick1.memory.batches[0].earlyChecked?.['100#1']).toEqual([
      'Docs site build (mkdocs --strict)',
      'Node guards',
      'Typecheck',
    ]);

    const readPr = job('Lint', 'failure', { failedStep: 'oxlint', logExcerpt: 'error: forbidden pattern' });
    const f3Unread = job('Docs site build (mkdocs --strict)', 'failure', { failedStep: 'mkdocs', logError: { stage: 'not-read', status: null } });
    const tick2 = step(world({ prs: [p1], runs: [running([f1, f2, f3Unread, readPr])], memory: tick1.memory }));
    expect(kinds(tick2.actions)).toContain('requestDecision');
    expect(tick2.memory.batches[0].failures?.['early:100#1']?.failedJobs).toEqual(['Lint']);

    const kill = step(world({ switches: { queueEnabled: true, grokKill: 'on' }, prs: [p1], runs: [running([f1, f2, f3Unread, readPr])], memory: tick1.memory }));
    expect(kinds(kill.actions)).toEqual(expect.arrayContaining(['eject', 'deleteRef', 'cancelRuns']));
    const eject = kill.actions.find((a) => a.kind === 'eject');
    const evidence = eject && eject.kind === 'eject' ? eject.evidence : '';
    expect(evidence).toContain('Lint');
    expect(evidence).not.toContain('Node guards');
  });

  it('never ejects a no-signature failure without classify_unknown while Grok can answer', () => {
    const r = step(world({ prs: [p1], runs: [running([realJob])], memory: testing() }));
    expect(kinds(r.actions)).toContain('requestDecision');
    expect(kinds(r.actions)).not.toContain('eject');
    expect(r.memory.batches[0].failures?.['early:100#1']?.rule).toContain('no signature');
  });

  it('acts on an answered pr decision even when that tick fails to download the job log', () => {
    const first = step(world({ prs: [p1], runs: [running([unknownJob])], memory: testing() }));
    const m = structuredClone(first.memory);
    m.decisions[0].answer = 'pr';
    const unreadAgain = job('Docs site build (mkdocs --strict)', 'timed_out', {
      failedStep: 'mkdocs build',
      logError: { stage: 'logs-request', status: 500, detail: 'HTTP 500' },
    });
    const second = step(world({ now: T0 + 60_000, prs: [p1], runs: [running([unreadAgain])], memory: m }));
    expect(kinds(second.actions)).toEqual(expect.arrayContaining(['eject', 'deleteRef', 'cancelRuns']));
    expect(second.actions.find((a) => a.kind === 'eject')).toMatchObject({ evidence: expect.stringContaining('Docs site build (mkdocs --strict)') });
    expect(second.memory.batches).toEqual([]);
  });

  it('keys early decisions per workflow run so a finished run reuses its own early answer while another run still runs', () => {
    const run100 = running([unknownJob], { runId: 100 });
    const run101 = run(TIP, [realJob], { runId: 101, status: 'in_progress' });
    const first = step(world({ prs: [p1], runs: [run100, run101], memory: testing() }));
    expect(first.actions.filter((a) => a.kind === 'requestDecision')).toHaveLength(2);
    expect(first.memory.batches[0].failures?.['early:100#1']).toMatchObject({ action: 'decide', decisionId: 'd-0001' });
    expect(first.memory.batches[0].failures?.['early:101#1']).toMatchObject({ action: 'decide', decisionId: 'd-0002' });
    expect(first.memory.batches[0].failures?.['early:100#1,101#1']).toBeUndefined();

    const m = structuredClone(first.memory);
    m.decisions[0].answer = 'flake';
    const done100 = run(TIP, [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), job(REQUIRED[1], 'success'), job(REQUIRED[2], 'success'), unknownJob], { runId: 100 });
    const second = step(world({ now: T0 + 120_000, prs: [p1], runs: [done100, run101], memory: m }));
    expect(kinds(second.actions)).not.toContain('requestDecision');
    expect(second.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
    expect(second.memory.batches[0].failures?.['100#1']).toMatchObject({ class: 'flake-suspect', action: 'rerun' });
  });

  it('leaves a later non-pr kill-switch failure uncovered so run completion opens a fresh decision', () => {
    const { second } = answered('flake');
    const killTick = step(
      world({
        now: T0 + 120_000,
        policy: failFastPolicy((p) => (p.hooks.classifyUnknown.default = 'infra')),
        switches: { queueEnabled: true, grokKill: 'on' },
        prs: [p1],
        runs: [running([unknownJob, realJob])],
        memory: second.memory,
      }),
    );
    expect(killTick.memory.batches[0].failures?.['early:100#1']?.failedJobs).toEqual(['Docs site build (mkdocs --strict)']);

    const done = run(TIP, [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), job(REQUIRED[1], 'success'), job(REQUIRED[2], 'success'), unknownJob, realJob], { runId: 100 });
    const third = step(world({ now: T0 + 180_000, prs: [p1], runs: [done], memory: killTick.memory }));
    expect(kinds(third.actions)).toContain('requestDecision');
    expect(kinds(third.actions)).not.toContain('rerunFailed');
    expect(third.memory.batches[0].failures?.['100#1']).toMatchObject({ action: 'decide', decisionId: 'd-0002' });
  });

  it('does not reuse an early flake decision when the finished run also fails because a required check was skipped', () => {
    const { second } = answered('flake');
    const done = run(TIP, [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), job(REQUIRED[1], 'skipped'), job(REQUIRED[2], 'success'), unknownJob], { runId: 100 });
    const third = step(world({ now: T0 + 120_000, prs: [p1], runs: [done], memory: second.memory }));
    expect(kinds(third.actions)).toContain('requestDecision');
    expect(kinds(third.actions)).not.toContain('rerunFailed');
    expect(third.memory.batches[0].failures?.['100#1']).toMatchObject({ action: 'decide', decisionId: 'd-0002' });
  });

  it('does not reuse an early flake decision when the finished run also has a timed-out required check', () => {
    const { second } = answered('flake');
    const timedOutReq = job(REQUIRED[1], 'timed_out', { failedStep: 'Run viewer tests' });
    const done = run(TIP, [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), timedOutReq, job(REQUIRED[2], 'success'), unknownJob], { runId: 100 });
    const third = step(world({ now: T0 + 120_000, prs: [p1], runs: [done], memory: second.memory }));
    expect(kinds(third.actions)).toContain('requestDecision');
    expect(kinds(third.actions)).not.toContain('rerunFailed');
    expect(third.memory.batches[0].failures?.['100#1']).toMatchObject({ action: 'decide', decisionId: 'd-0002' });
  });

  it('does not reuse an early flake decision when the finished run also has a failed required check with no log excerpt', () => {
    const { second } = answered('flake');
    const unreadReq = job(REQUIRED[1], 'failure', { failedStep: 'Run viewer tests', logError: { stage: 'not-read', status: null } });
    const done = run(TIP, [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), unreadReq, job(REQUIRED[2], 'success'), unknownJob], { runId: 100 });
    const third = step(world({ now: T0 + 120_000, prs: [p1], runs: [done], memory: second.memory }));
    expect(kinds(third.actions)).toContain('requestDecision');
    expect(kinds(third.actions)).not.toContain('rerunFailed');
    expect(third.memory.batches[0].failures?.['100#1']).toMatchObject({ action: 'decide', decisionId: 'd-0002' });
  });

  it('revalidates an answered early flake across an intermediate pending tick before a required check becomes skipped', () => {
    const { second } = answered('flake');
    const pendingReq = job(REQUIRED[1], null);
    const intermediate = run(
      TIP,
      [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), pendingReq, job(REQUIRED[2], 'success'), unknownJob],
      { runId: 100, status: 'in_progress' },
    );
    const mid = step(world({ now: T0 + 90_000, prs: [p1], runs: [intermediate], memory: second.memory }));
    expect(kinds(mid.actions)).not.toContain('rerunFailed');
    expect(kinds(mid.actions)).not.toContain('requestDecision');
    expect(mid.memory.batches[0].failures?.['100#1']).toBeUndefined();

    const done = run(
      TIP,
      [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), job(REQUIRED[1], 'skipped'), job(REQUIRED[2], 'success'), unknownJob],
      { runId: 100, status: 'completed' },
    );
    const final = step(world({ now: T0 + 120_000, prs: [p1], runs: [done], memory: mid.memory }));
    expect(kinds(final.actions)).toContain('requestDecision');
    expect(kinds(final.actions)).not.toContain('rerunFailed');
    expect(final.memory.batches[0].failures?.['100#1']).toMatchObject({ action: 'decide', decisionId: 'd-0002' });
  });

  it('revalidates a pending early reuse record in handleFailure once a previously pending required check becomes skipped', () => {
    const { first } = answered(null);
    const intermediate = run(
      TIP,
      [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), job(REQUIRED[1], null), job(REQUIRED[2], 'success'), unknownJob],
      { runId: 100, status: 'in_progress' },
    );
    const mid = step(world({ now: T0 + 60_000, prs: [p1], runs: [intermediate], memory: first.memory }));
    expect(kinds(mid.actions)).not.toContain('requestDecision');
    expect(mid.memory.batches[0].failures?.['100#1']).toMatchObject({ action: 'decide', decisionId: 'd-0001' });

    const m = structuredClone(mid.memory);
    m.decisions[0].answer = 'flake';
    const done = run(
      TIP,
      [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), job(REQUIRED[1], 'skipped'), job(REQUIRED[2], 'success'), unknownJob],
      { runId: 100, status: 'completed' },
    );
    const final = step(world({ now: T0 + 120_000, prs: [p1], runs: [done], memory: m }));
    expect(kinds(final.actions)).toContain('requestDecision');
    expect(kinds(final.actions)).not.toContain('rerunFailed');
    expect(final.memory.batches[0].failures?.['100#1']).toMatchObject({ action: 'decide', decisionId: 'd-0002' });
  });

  it('does not mark an earlier flake job covered by a later infra decision so completion asks fresh instead of tripping breaker', () => {
    const infraPolicy = failFastPolicy((p) => {
      p.failure.infraBreakerConsecutive = 1;
    });
    const { second } = answered('flake');
    const tick3 = step(world({ policy: infraPolicy, now: T0 + 120_000, prs: [p1], runs: [running([unknownJob, realJob])], memory: second.memory }));
    expect(tick3.memory.batches[0].failures?.['early:100#1']).toMatchObject({ decisionId: 'd-0002', failedJobs: ['Node guards'] });

    const m = structuredClone(tick3.memory);
    m.decisions[0].answer = 'infra';
    const tick4 = step(world({ policy: infraPolicy, now: T0 + 180_000, prs: [p1], runs: [running([unknownJob, realJob])], memory: m }));
    expect(tick4.memory.batches).toHaveLength(1);

    const done = run(TIP, [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), job(REQUIRED[1], 'success'), job(REQUIRED[2], 'success'), unknownJob, realJob], { runId: 100 });
    const tick5 = step(world({ policy: infraPolicy, now: T0 + 240_000, prs: [p1], runs: [done], memory: tick4.memory }));
    expect(kinds(tick5.actions)).not.toContain('pause');
    expect(tick5.memory.pause.safety).toBeNull();
    expect(kinds(tick5.actions)).toContain('requestDecision');
    expect(tick5.memory.batches[0].failures?.['100#1']).toMatchObject({ action: 'decide', decisionId: 'd-0003' });
  });

  it('bisects a multi-PR bottom batch on an early pr decision without ejecting anyone and cancels running CI', () => {
    const p2 = pr(2);
    const multiBatch = {
      ...b1,
      entries: [
        { pr: p1.number, headSha: p1.headSha, tree: 'tree-1', merged: false },
        { pr: p2.number, headSha: p2.headSha, tree: 'tree-12', merged: false },
      ],
      tipTree: 'tree-12',
    };
    const multiMem = testing((m) => {
      admitted(m, p2);
      m.batches = [multiBatch];
    });
    const first = step(world({ prs: [p1, p2], runs: [running([realJob])], memory: multiMem }));
    expect(first.actions).toContainEqual(expect.objectContaining({ kind: 'requestDecision', hook: 'classify_unknown', subject: 'queue' }));
    expect(first.memory.decisions[0]).toMatchObject({ subject: 'queue', headSha: null });
    const nextMem = structuredClone(first.memory);
    nextMem.decisions[0].answer = 'pr';
    const second = step(world({ now: T0 + 60_000, prs: [p1, p2], runs: [running([realJob])], memory: nextMem }));
    expect(kinds(second.actions)).toEqual(expect.arrayContaining(['deleteRef', 'cancelRuns', 'buildBatch']));
    expect(kinds(second.actions)).not.toContain('eject');
    expect(second.memory.entries['1'].group).toBe('b-0001/0');
    expect(second.memory.entries['2'].group).toBe('b-0001/1');
    expect(second.actions.find((a) => a.kind === 'buildBatch')).toMatchObject({ prs: [1] });
    expect(second.actions).toContainEqual(
      expect.objectContaining({
        kind: 'alert',
        severity: 'info',
        text: expect.stringContaining('failed before the run finished'),
      }),
    );
  });

  it('keeps a failed stacked batch unjudged while bottom fail-fast waits, then drops both without ejecting stacked PR on early pr', () => {
    const p2 = pr(2);
    const b2 = batch('b-0002', p2, { baseSha: TIP });
    const redStack = run(b2.refSha ?? '', [job(REQUIRED[0], 'failure', { failedStep: 'Run build', logExcerpt: 'Error: build failed' })], { runId: 200 });
    const stackMem = testing((m) => {
      admitted(m, p2);
      m.batches.push(structuredClone(b2));
      m.counters.batchSeq = 2;
    });

    const tick1 = step(world({ prs: [p1, p2], runs: [running([realJob]), redStack], memory: stackMem }));
    expect(kinds(tick1.actions)).toContain('requestDecision');
    expect(kinds(tick1.actions)).not.toContain('eject');
    expect(kinds(tick1.actions)).not.toContain('deleteRef');
    expect(tick1.memory.batches).toHaveLength(2);

    const m = structuredClone(tick1.memory);
    m.decisions[0].answer = 'pr';
    const tick2 = step(world({ now: T0 + 60_000, prs: [p1, p2], runs: [running([realJob]), redStack], memory: m }));
    expect(tick2.actions).toContainEqual(expect.objectContaining({ kind: 'eject', pr: 1, reason: 'ci-failure' }));
    expect(tick2.actions.filter((a) => a.kind === 'eject')).toHaveLength(1);
    expect(tick2.actions).toContainEqual({ kind: 'deleteRef', name: b1.ref });
    expect(tick2.actions).toContainEqual({ kind: 'deleteRef', name: b2.ref });
    expect(tick2.actions).toContainEqual({ kind: 'cancelRuns', batchId: 'b-0001', ref: b1.ref, sha: TIP });
    expect(tick2.actions).toContainEqual({ kind: 'cancelRuns', batchId: 'b-0002', ref: b2.ref, sha: b2.refSha });
    expect(tick2.memory.entries['2'].ejectedHead).toBeNull();
  });

  it('bisects a multi-PR bottom batch on attempt 2 after an early flake verdict reruns attempt 1', () => {
    const p2 = pr(2);
    const multiBatch = {
      ...b1,
      entries: [
        { pr: p1.number, headSha: p1.headSha, tree: 'tree-1', merged: false },
        { pr: p2.number, headSha: p2.headSha, tree: 'tree-12', merged: false },
      ],
      tipTree: 'tree-12',
    };
    const multiMem = testing((m) => {
      admitted(m, p2);
      m.batches = [multiBatch];
    });
    const tick1 = step(world({ prs: [p1, p2], runs: [running([unknownJob])], memory: multiMem }));
    const m = structuredClone(tick1.memory);
    m.decisions[0].answer = 'flake';

    const done1 = run(TIP, [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), job(REQUIRED[1], 'success'), job(REQUIRED[2], 'success'), unknownJob], { runId: 100 });
    const tick2 = step(world({ now: T0 + 120_000, prs: [p1, p2], runs: [done1], memory: m }));
    expect(tick2.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
    expect(kinds(tick2.actions)).not.toContain('eject');

    const red2 = run(TIP, [job(REQUIRED[0], 'failure', { failedStep: 'Run build', logExcerpt: 'Error: build failed' }), job(REQUIRED[1], 'success'), job(REQUIRED[2], 'success')], {
      runId: 100,
      attempt: 2,
    });
    const tick3 = step(world({ now: T0 + 180_000, prs: [p1, p2], runs: [red2], memory: tick2.memory }));
    expect(kinds(tick3.actions)).not.toContain('eject');
    expect(kinds(tick3.actions)).toEqual(expect.arrayContaining(['deleteRef', 'cancelRuns', 'buildBatch']));
    expect(tick3.memory.entries['1'].group).toBe('b-0001/0');
    expect(tick3.memory.entries['2'].group).toBe('b-0001/1');
  });
});

describe('jobNameMatches', () => {
  it('lets * span any characters, slashes included, and keeps the rest literal', () => {
    expect(jobNameMatches('Node tests (shard 3/4)', ['Node tests (shard */4)'])).toBe(true);
    expect(jobNameMatches('Native adapter (merge-queue batch) / native-adapter', ['Native adapter (merge-queue batch) / native-adapter'])).toBe(true);
    expect(jobNameMatches('Viewer tests, advisory (selected for this PR)', ['Viewer tests (shard *)'])).toBe(false);
    expect(jobNameMatches('Rust tests', ['Rust tests (*)'])).toBe(false);
    expect(jobNameMatches('Lint.x', ['Lint'])).toBe(false);
    expect(jobNameMatches('Docs site build (mkdocs --strict)', ['Docs site build (mkdocs --strict)'])).toBe(true);
  });
});

describe('an unreadable run on the tip (#13643)', () => {
  // Run 101's job list could not be read in full: no jobs, and nothing older may stand in for them.
  const unreadable = run(TIP, [], { runId: 101, status: 'in_progress', unreadable: true });

  it("does not pass the batch on an older run's green required jobs", () => {
    const r = step(world({ prs: [p1], runs: [run(TIP, REQUIRED.map((n) => job(n, 'success')), { runId: 100 }), unreadable], memory: testing() }));
    expect(kinds(r.actions)).not.toContain('mergeEntry');
    expect(r.memory.batches.map((b) => [b.id, b.status])).toEqual([['b-0001', 'testing']]);
  });

  it("does not act early on an older running run's failed fail-fast job", () => {
    const r = step(world({ prs: [p1], runs: [running([realJob]), unreadable], memory: testing() }));
    expect(kinds(r.actions)).not.toContain('requestDecision');
    expect(kinds(r.actions)).not.toContain('eject');
    expect(r.memory.batches[0].failures).toBeUndefined();
  });

  it('still times out: a tip held pending by an unreadable run is rebuilt after batch_timeout_min (#13654)', () => {
    const r = step(world({ now: T0 + 91 * 60_000, prs: [p1], runs: [unreadable], memory: testing() }));
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'alert', text: expect.stringContaining('timed out') }));
    expect(kinds(r.actions)).toContain('deleteRef');
  });
});
