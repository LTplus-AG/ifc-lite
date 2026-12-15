/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The C-5 failure policy (`src/core/plan-failure.ts`), tick by tick: a red
 * required check on a queue ref is classified and then rerun once, counted
 * towards the infra breaker, sent to a `classify_unknown` decision, or
 * ejected. The sandbox run that found the gap is replayed at the end.
 */

import { describe, expect, it } from 'vitest';

import { recordRerunRefused } from '../src/core/memory.js';
import { PlanContext } from '../src/core/plan-context.js';
import { decisionVerdict } from '../src/core/plan-failure.js';
import { step } from '../src/core/plan.js';
import type { Action, Command, DoMemory, JobState, QueuePolicy, RunState, World } from '../src/core/world.js';
import { REQUIRED, T0, admitted, batch, greenRun, job, memory, multiBatch, outcomes, policy, pr, run, world } from './helpers.js';

const p1 = pr(1);
const p2 = pr(2);
const b1 = batch('b-0001', p1);
const TIP = b1.refSha ?? '';

const testing = (extra: (m: DoMemory) => void = () => {}): DoMemory =>
  memory((m) => {
    admitted(m, p1);
    m.batches = [structuredClone(b1)];
    m.counters.batchSeq = 1;
    extra(m);
  });

/** One red required job on the tip, the rest green. */
function red(failing: JobState, over: Partial<RunState> = {}): RunState {
  return run(TIP, [failing, ...REQUIRED.filter((n) => n !== failing.name).map((n) => job(n, 'success'))], { runId: 100, ...over });
}

const flakeJob = job(REQUIRED[1], 'failure', { failedStep: 'Run viewer tests', logExcerpt: 'FAIL src/a.test.ts\nError: Test timed out in 5000ms.' });
const infraJob = job(REQUIRED[0], 'failure', { failedStep: 'Run build', logExcerpt: '##[error]Process completed with exit code 137.' });
const realJob = job(REQUIRED[1], 'failure', { failedStep: 'Run viewer tests', logExcerpt: 'FAIL src/a.test.ts\nAssertionError: expected 3 to be 4', url: 'https://example.invalid/job/9' });
const unknownJob = job(REQUIRED[2], 'failure'); // failed with no step: nothing to go on

function tick(w: World): { actions: Action[]; memory: DoMemory } {
  return step(w);
}

const kinds = (actions: Action[]) => actions.map((a) => (a.kind === 'shadow' ? `shadow:${a.would.kind}` : a.kind));

describe('C-5 flake suspect: rerun once, then decide', () => {
  it('a flake signature on attempt 1 reruns the failed jobs and keeps the batch testing', () => {
    const r = tick(world({ prs: [p1], runs: [red(flakeJob)], memory: testing() }));
    expect(r.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
    expect(kinds(r.actions)).not.toContain('eject');
    expect(kinds(r.actions)).not.toContain('deleteRef');
    expect(r.memory.batches.map((b) => b.id)).toEqual(['b-0001']);
    expect(r.memory.batches[0].reruns).toEqual([100]);
    expect(r.memory.batches[0].failures?.['100#1']).toMatchObject({ class: 'flake-suspect', action: 'rerun' });
  });

  it('the same red attempt read again before GitHub shows the rerun changes nothing', () => {
    const first = tick(world({ prs: [p1], runs: [red(flakeJob)], memory: testing() }));
    const again = tick(world({ prs: [p1], runs: [red(flakeJob)], memory: first.memory, now: T0 + 5_000 }));
    expect(kinds(again.actions)).not.toContain('rerunFailed');
    expect(kinds(again.actions)).not.toContain('eject');
    expect(again.memory.batches[0].reruns).toEqual([100]);
  });

  it('attempt 2 green merges the batch', () => {
    const first = tick(world({ prs: [p1], runs: [red(flakeJob)], memory: testing() }));
    const pass = tick(world({ prs: [p1], runs: [greenRun(TIP, { runId: 100, attempt: 2 })], memory: first.memory, now: T0 + 60_000 }));
    expect(pass.actions).toContainEqual(expect.objectContaining({ kind: 'mergeEntry', pr: 1, expectTree: 'tree-b-0001' }));
  });

  it('attempt 2 red again is a real failure: ejected, said so in the evidence', () => {
    const first = tick(world({ prs: [p1], runs: [red(flakeJob)], memory: testing() }));
    const again = tick(world({ prs: [p1], runs: [red(flakeJob, { attempt: 2 })], memory: first.memory, now: T0 + 60_000 }));
    expect(kinds(again.actions)).not.toContain('rerunFailed');
    const eject = again.actions.find((a) => a.kind === 'eject');
    expect(eject).toMatchObject({ kind: 'eject', pr: 1, reason: 'ci-failure' });
    expect(eject && 'evidence' in eject ? eject.evidence : '').toContain('failed again after one rerun');
    expect(again.memory.batches).toEqual([]);
  });

  it('a second workflow failing while the first one\'s rerun is in flight gets its own rerun, not an eject', () => {
    // Workflow A (run 100) failed with a flake: rerun requested.
    const first = tick(world({ prs: [p1], runs: [red(flakeJob)], memory: testing() }));
    // Next read: GitHub still shows A#1 red (its rerun not visible yet), and workflow B (run 200) failed too.
    const flakeB = job(REQUIRED[2], 'failure', { failedStep: 'Run e2e', logExcerpt: 'Error: Test timed out in 5000ms.' });
    const runA = run(TIP, [flakeJob, job(REQUIRED[0], 'success')], { runId: 100 });
    const runB = run(TIP, [flakeB], { runId: 200 });
    const both = tick(world({ prs: [p1], runs: [runA, runB], memory: first.memory, now: T0 + 30_000 }));
    expect(kinds(both.actions)).not.toContain('eject');
    expect(both.actions).toContainEqual({ kind: 'rerunFailed', runId: 200 });
    expect(both.actions).not.toContainEqual({ kind: 'rerunFailed', runId: 100 });
    expect(both.memory.batches[0].reruns).toEqual([100, 200]);
    // Read again unchanged: both reruns in flight, nothing happens.
    const wait = tick(world({ prs: [p1], runs: [runA, runB], memory: both.memory, now: T0 + 40_000 }));
    expect(kinds(wait.actions)).not.toContain('eject');
    expect(kinds(wait.actions)).not.toContain('rerunFailed');
    // A's rerun reports red: that is the failure after one rerun, and it ejects.
    const again = tick(world({ prs: [p1], runs: [{ ...runA, attempt: 2 }, runB], memory: wait.memory, now: T0 + 90_000 }));
    expect(again.actions.find((a) => a.kind === 'eject')).toMatchObject({ pr: 1, reason: 'ci-failure' });
  });

  it('a run being rerun keeps its passing jobs: an older run\'s red job of the same name stays overridden', () => {
    // Run 50 (older) has a real red REQUIRED[0]; run 100 passed REQUIRED[0] and flaked REQUIRED[1].
    const oldRed = run(TIP, [job(REQUIRED[0], 'failure', { failedStep: 'Run build', logExcerpt: 'AssertionError: expected 3 to be 4' })], { runId: 50 });
    const first = tick(world({ prs: [p1], runs: [oldRed, red(flakeJob)], memory: testing() }));
    expect(first.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
    // Read again before run 100's rerun shows: its green REQUIRED[0] still wins, so the batch waits.
    const wait = tick(world({ prs: [p1], runs: [oldRed, red(flakeJob)], memory: first.memory, now: T0 + 5_000 }));
    expect(kinds(wait.actions)).not.toContain('eject');
    expect(kinds(wait.actions)).not.toContain('rerunFailed');
    expect(wait.memory.batches.map((b) => b.id)).toEqual(['b-0001']);
  });

  it('a run being rerun outranks an older run\'s red job of the same name until the rerun shows', () => {
    // Run 50 (older) has a real failure for REQUIRED[1]; run 100 flaked the same job.
    const oldReal = run(TIP, [realJob], { runId: 50 });
    const first = tick(world({ prs: [p1], runs: [oldReal, red(flakeJob)], memory: testing() }));
    expect(first.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
    const wait = tick(world({ prs: [p1], runs: [oldReal, red(flakeJob)], memory: first.memory, now: T0 + 5_000 }));
    expect(kinds(wait.actions)).not.toContain('eject');
    expect(kinds(wait.actions)).not.toContain('rerunFailed');
    expect(wait.memory.batches.map((b) => b.id)).toEqual(['b-0001']);
  });

  it('two runs failing in one tick: a refused rerun of one keeps the other in flight', () => {
    const flakeB = job(REQUIRED[2], 'failure', { failedStep: 'Run e2e', logExcerpt: 'Error: Test timed out in 5000ms.' });
    const runA = run(TIP, [flakeJob, job(REQUIRED[0], 'success')], { runId: 100 });
    const runB = run(TIP, [flakeB], { runId: 200 });
    const first = tick(world({ prs: [p1], runs: [runA, runB], memory: testing() }));
    expect(first.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
    expect(first.actions).toContainEqual({ kind: 'rerunFailed', runId: 200 });
    // GitHub accepts A's rerun and refuses B's.
    const refused = recordRerunRefused(first.memory, 200, false, '403 refused', T0 + 1_000);
    expect(Object.keys(refused.batches[0].failures ?? {})).toEqual(['100#1']);
    // After B's backoff, A#1 is still shown red: only B is asked again, nothing ejects.
    const later = tick(world({ prs: [p1], runs: [runA, runB], memory: refused, now: T0 + 300_000 }));
    expect(kinds(later.actions)).not.toContain('eject');
    expect(later.actions).toContainEqual({ kind: 'rerunFailed', runId: 200 });
    expect(later.actions).not.toContainEqual({ kind: 'rerunFailed', runId: 100 });
  });

  it('rerun_flake_once off: a flake suspect ejects at once', () => {
    const strict = policy((p) => {
      p.failure.rerunFlakeOnce = false;
    });
    const r = tick(world({ policy: strict, prs: [p1], runs: [red(flakeJob)], memory: testing() }));
    expect(kinds(r.actions)).toContain('eject');
    expect(kinds(r.actions)).not.toContain('rerunFailed');
  });
});

describe('C-5 infra: never ejected; the breaker pauses with every PR kept', () => {
  it('a first infra failure reruns once and ejects nobody', () => {
    const r = tick(world({ prs: [p1], runs: [red(infraJob)], memory: testing() }));
    expect(r.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
    expect(kinds(r.actions)).not.toContain('eject');
    expect(r.memory.counters.consecutiveInfra).toBe(1);
  });

  it('the second infra failure in a row trips the breaker: safety pause, page, PR stays queued', () => {
    const r = tick(world({ prs: [p1], runs: [red(infraJob)], memory: testing((m) => (m.counters.consecutiveInfra = 1)) }));
    expect(kinds(r.actions)).not.toContain('eject');
    expect(kinds(r.actions)).not.toContain('mergeEntry');
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'pause', scope: 'safety' }));
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'alert', severity: 'page' }));
    expect(r.actions).toContainEqual({ kind: 'deleteRef', name: 'queue/main/b-0001' });
    expect(r.memory.pause.safety).toMatchObject({ cause: 'breaker' });
    expect(r.memory.entries['1']).toMatchObject({ admitted: true, ejectedHead: null });
    expect(kinds(r.actions)).not.toContain('buildBatch');

    // Next tick: still paused, nothing rebuilt, nobody ejected, the PR shows as queued.
    const next = tick(world({ prs: [p1], memory: r.memory, now: T0 + 60_000 }));
    expect(kinds(next.actions)).not.toContain('buildBatch');
    expect(kinds(next.actions)).not.toContain('eject');
    // The breaker tick already posted the queued check naming the pause; unchanged, so not reposted.
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'queueCheck', pr: 1, status: 'queued', title: expect.stringContaining('circuit breaker') }));
    expect(next.memory.lastCheck['1']).toMatchObject({ status: 'queued' });
  });

  it('an infra failure again after its rerun, below the breaker, rebuilds with PRs in place', () => {
    const lenient = policy((p) => {
      p.failure.infraBreakerConsecutive = 5;
    });
    const first = tick(world({ policy: lenient, prs: [p1], runs: [red(infraJob)], memory: testing() }));
    const again = tick(world({ policy: lenient, prs: [p1], runs: [red(infraJob, { attempt: 2 })], memory: first.memory, now: T0 + 60_000 }));
    expect(kinds(again.actions)).not.toContain('eject');
    expect(again.actions).toContainEqual({ kind: 'deleteRef', name: 'queue/main/b-0001' });
    expect(again.memory.entries['1']).toMatchObject({ admitted: true });
    expect(again.memory.pause.safety).toBeNull();
  });

  it('a real failure resets the consecutive-infra count', () => {
    const r = tick(world({ prs: [p1], runs: [red(realJob)], memory: testing((m) => (m.counters.consecutiveInfra = 1)) }));
    expect(kinds(r.actions)).toContain('eject');
    expect(r.memory.counters.consecutiveInfra).toBe(0);
  });

  it('property: no PR is ever ejected for infra, whatever the sequence of attempts', () => {
    for (let breakerAt = 1; breakerAt <= 4; breakerAt++) {
      const pol = policy((p) => {
        p.failure.infraBreakerConsecutive = breakerAt;
      });
      for (let startCount = 0; startCount < breakerAt; startCount++) {
        let mem = testing((m) => (m.counters.consecutiveInfra = startCount));
        for (let attempt = 1; attempt <= 4; attempt++) {
          const r = tick(world({ policy: pol, prs: [p1], runs: [red(infraJob, { attempt })], memory: mem, now: T0 + attempt * 60_000 }));
          expect(kinds(r.actions)).not.toContain('eject');
          expect(kinds(r.actions)).not.toContain('mergeEntry');
          mem = r.memory;
          if (mem.batches.length === 0) break;
        }
        expect(mem.entries['1']).toMatchObject({ admitted: true, ejectedHead: null });
      }
    }
  });
});

describe('C-5 unknown: a classify_unknown decision with the policy default', () => {
  it('asks the decision and waits; nothing is ejected or merged', () => {
    const r = tick(world({ prs: [p1], runs: [red(unknownJob)], memory: testing() }));
    const req = r.actions.find((a) => a.kind === 'requestDecision');
    expect(req).toMatchObject({ kind: 'requestDecision', hook: 'classify_unknown', subject: 1, default: 'pr', deadline: T0 + 300_000 });
    expect(kinds(r.actions)).not.toContain('eject');
    expect(r.memory.batches).toHaveLength(1);
    expect(r.memory.decisions.map((d) => d.hook)).toEqual(['classify_unknown']);
  });

  const asked = () => tick(world({ prs: [p1], runs: [red(unknownJob)], memory: testing() })).memory;

  it('still open before the deadline: no second request, keeps waiting', () => {
    const r = tick(world({ prs: [p1], runs: [red(unknownJob)], memory: asked(), now: T0 + 60_000 }));
    expect(kinds(r.actions)).not.toContain('requestDecision');
    expect(kinds(r.actions)).not.toContain('eject');
    expect(r.memory.decisions).toHaveLength(1);
  });

  it('deadline passed: the default (pr) ejects', () => {
    const r = tick(world({ prs: [p1], runs: [red(unknownJob)], memory: asked(), now: T0 + 300_000 }));
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'eject', pr: 1, reason: 'ci-failure' }));
  });

  it('records the default it takes, so an answer first read later is settled (#13724)', () => {
    const memory = asked();
    const ctx = new PlanContext(world({ prs: [p1], runs: [red(unknownJob)], memory, now: T0 + 300_000 }), memory);
    expect(decisionVerdict(ctx, memory.decisions[0].id)).toBe('pr');
    expect(ctx.mem.decisions[0].answer).toBe('pr');
  });

  it('a classify_unknown policy with no deadline asks with no deadline', () => {
    const open = policy((p) => { p.hooks.classifyUnknown = { deadlineS: null, default: 'pr' }; });
    const r = tick(world({ policy: open, prs: [p1], runs: [red(unknownJob)], memory: testing() }));
    expect(r.actions).toContainEqual(expect.objectContaining({ kind: 'requestDecision', hook: 'classify_unknown', deadline: null }));
    expect(r.memory.decisions[0]).toMatchObject({ deadline: null, answer: null });
    expect(kinds(r.actions)).not.toContain('eject');
  });

  it('a decision with no deadline stays open: no default once a deadline would have passed (#13704 review)', () => {
    const m = asked();
    m.decisions[0].deadline = null;
    const r = tick(world({ prs: [p1], runs: [red(unknownJob)], memory: m, now: T0 + 600_000 })); // past the 300 s a deadline would be, inside the batch timeout
    expect(kinds(r.actions)).not.toContain('eject');
    expect(r.memory.decisions[0]).toMatchObject({ id: 'd-0001', answer: null });
  });

  it('answered flake: the failed jobs are rerun once', () => {
    const m = asked();
    m.decisions[0].answer = 'flake';
    const r = tick(world({ prs: [p1], runs: [red(unknownJob)], memory: m, now: T0 + 60_000 }));
    expect(r.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
    expect(kinds(r.actions)).not.toContain('eject');
  });

  it('answered infra: counted towards the breaker, never ejected', () => {
    const m = asked();
    m.decisions[0].answer = 'infra';
    const r = tick(world({ prs: [p1], runs: [red(unknownJob)], memory: m, now: T0 + 60_000 }));
    expect(kinds(r.actions)).not.toContain('eject');
    expect(r.memory.counters.consecutiveInfra).toBe(1);
  });

  it('kill switch on: nobody can answer, the default applies at once', () => {
    const r = tick(world({ prs: [p1], runs: [red(unknownJob)], memory: testing(), switches: { queueEnabled: true, grokKill: 'on' } }));
    expect(kinds(r.actions)).not.toContain('requestDecision');
    expect(kinds(r.actions)).toContain('eject');
  });

  const multiTesting = () => {
    const p3 = pr(3);
    return memory((m) => {
      [p1, p2, p3].forEach((p, i) => admitted(m, p, T0 - 60_000 + i));
      m.recentOutcomes = outcomes(20);
      m.batches = [multiBatch('b-0001', [p1, p2, p3])];
      m.counters.batchSeq = 1;
    });
  };

  it('a multi-PR batch failing as unknown scopes classify_unknown to the batch and accepts /queue decide from any member PR', () => {
    // parallel 2 < 3 PRs, so the bisect halves the batch rather than splitting it into singles.
    const size3Halves = policy((p) => {
      p.batching.maxSize = 3;
      p.batching.parallel = 2;
    });
    const p3 = pr(3);
    const p4 = pr(4);
    const r = tick(world({ policy: size3Halves, prs: [p1, p2, p3], runs: [red(unknownJob)], memory: multiTesting() }));
    const req = r.actions.find((a) => a.kind === 'requestDecision');
    expect(req).toMatchObject({ kind: 'requestDecision', hook: 'classify_unknown', subject: 'queue' });
    expect(r.memory.decisions[0]).toMatchObject({ id: 'd-0001', subject: 'queue', headSha: null });

    const decide = (target: number, verdict: string, commentId: number): Command => ({
      commentId,
      target,
      author: 'dev',
      authorCanWrite: true,
      body: `/queue decide d-0001 ${verdict}`,
      grokRun: null,
      createdAt: T0 + 10_000,
    });

    // Unrelated PR #4 is still rejected.
    const rejected = tick(world({ policy: size3Halves, prs: [p1, p2, p3, p4], runs: [red(unknownJob)], memory: r.memory, commands: [decide(4, 'flake', 501)], now: T0 + 20_000 }));
    expect(rejected.actions).toContainEqual(expect.objectContaining({ kind: 'comment', target: 4, body: expect.stringContaining('not about this PR') }));
    expect(rejected.memory.decisions[0].answer).toBeNull();

    // Batch member #2 can answer `flake` -> rerun, and cleanup drops the settled batch decision.
    const rerunTick = tick(world({ policy: size3Halves, prs: [p1, p2, p3], runs: [red(unknownJob)], memory: rejected.memory, commands: [decide(2, 'flake', 502)], now: T0 + 30_000 }));
    expect(rerunTick.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
    expect(rerunTick.actions).toContainEqual(expect.objectContaining({ kind: 'comment', target: 2, body: expect.stringContaining('Decision `d-0001` (classify_unknown): flake') }));
    expect(rerunTick.memory.batches[0].failures?.['100#1']).toMatchObject({ action: 'rerun' });
    expect(rerunTick.memory.decisions).toEqual([]);

    // Batch member #2 answering `pr` on the open decision bisects and drops `d-0001` from memory during cleanup.
    const bisectTick = tick(world({ policy: size3Halves, prs: [p1, p2, p3], runs: [red(unknownJob)], memory: rejected.memory, commands: [decide(2, 'pr', 503)], now: T0 + 30_000 }));
    expect(kinds(bisectTick.actions)).not.toContain('eject');
    expect(['1', '2', '3'].map((k) => bisectTick.memory.entries[k].group)).toEqual(['b-0001/0', 'b-0001/0', 'b-0001/1']);
    expect(bisectTick.memory.decisions).toEqual([]);
  });
});

describe('a CI failure on a batch with a member read in part (#13704 review)', () => {
  it.each([[{}], [{ labels: [] }]])('ejects, reruns, discards and cancels nothing until it reads in full (%j)', (extra) => {
    for (const job of [realJob, flakeJob, unknownJob]) {
      const r = tick(world({ prs: [pr(1, { readIncomplete: true, ...extra })], runs: [red(job)], memory: testing() }));
      for (const kind of ['eject', 'rerunFailed', 'deleteRef', 'cancelRuns', 'requestDecision'] as const) expect(kinds(r.actions)).not.toContain(kind);
      expect(r.memory.batches.map((b) => b.id)).toEqual(['b-0001']);
    }
    expect(tick(world({ prs: [p1], runs: [red(realJob)], memory: testing() })).actions).toContainEqual(expect.objectContaining({ kind: 'eject', pr: 1 }));
  });
});

describe('C-5 pr: eject as before', () => {
  it('a named step failing with no signature ejects with evidence on ifc-lite', () => {
    const r = tick(world({ prs: [p1, p2], runs: [red(realJob)], memory: testing((m) => admitted(m, p2)) }));
    expect(r.actions).toContainEqual(
      expect.objectContaining({ kind: 'eject', pr: 1, evidence: 'Viewer tests (shard 0) (step: Run viewer tests) https://example.invalid/job/9' }),
    );
    expect(kinds(r.actions)).not.toContain('rerunFailed');
  });
});

describe('the live sandbox run: a job that fails on attempt 1 only', () => {
  // `.sandbox/job.sh` in the sandbox CI mirror, mode `flake`, attempt 1. The step
  // is the generic `run:` step; the log names no signature a real CI would print.
  const sandboxFlake = job(REQUIRED[1], 'failure', {
    failedStep: 'Run .sandbox/job.sh "Viewer tests (shard 0)"',
    logExcerpt: 'job: Viewer tests (shard 0)  attempt: 1  mode: flake\n##[error]simulated flake in Viewer tests (shard 0) (passes on rerun)\n##[error]Process completed with exit code 1.',
  });
  const sandbox: QueuePolicy = policy((p) => {
    p.failure.rerunUnclassifiedOnce = true;
  });

  it('with the ifc-lite policy it is a real failure (what the sandbox saw): ejected', () => {
    const r = tick(world({ prs: [p1], runs: [red(sandboxFlake)], memory: testing() }));
    expect(kinds(r.actions)).toContain('eject');
  });

  it('with rerun_unclassified_once it is rerun once, then merges when attempt 2 passes', () => {
    const first = tick(world({ policy: sandbox, prs: [p1], runs: [red(sandboxFlake)], memory: testing() }));
    expect(first.actions).toContainEqual({ kind: 'rerunFailed', runId: 100 });
    expect(kinds(first.actions)).not.toContain('eject');
    const pass = tick(world({ policy: sandbox, prs: [p1], runs: [greenRun(TIP, { runId: 100, attempt: 2 })], memory: first.memory, now: T0 + 60_000 }));
    expect(kinds(pass.actions)).toContain('mergeEntry');
  });

  it('with rerun_unclassified_once a second failure ejects (mode red fails every attempt)', () => {
    const first = tick(world({ policy: sandbox, prs: [p1], runs: [red(sandboxFlake)], memory: testing() }));
    const again = tick(world({ policy: sandbox, prs: [p1], runs: [red(sandboxFlake, { attempt: 2 })], memory: first.memory, now: T0 + 60_000 }));
    expect(kinds(again.actions)).toContain('eject');
  });

  it('report-only mode never reruns or ejects (the queue is not evaluating batches)', () => {
    const r = tick(world({ policy: sandbox, prs: [p1], runs: [red(sandboxFlake)], memory: testing(), switches: { queueEnabled: false, grokKill: 'off' } }));
    expect(kinds(r.actions)).not.toContain('rerunFailed');
    expect(kinds(r.actions)).not.toContain('eject');
  });
});
