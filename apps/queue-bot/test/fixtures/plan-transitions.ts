/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single-tick transition fixtures for `step`. Each names a world and what the
 * tick must (and must not) do. `includes` entries are matched with
 * `toMatchObject` against some action; `excludes` lists action kinds that
 * must not appear at all.
 */

import { expect } from 'vitest';

import { pauseQueue, resumeQueue } from '../../src/core/memory.js';
import { WORKFLOW_HOLD_REASON } from '../../src/core/readiness.js';
import type { ActionKind, DoMemory, JobState, ManualPause, RunState, SafetyPause, World } from '../../src/core/world.js';
import { failFastPolicy } from './fail-fast-jobs.js';
import {
  MAIN,
  REQUIRED,
  T0,
  admitted,
  batch,
  greenRun,
  job,
  memory,
  policy,
  pr,
  run,
  sha,
  world,
} from '../helpers.js';

export interface PlanFixture {
  name: string;
  world: () => World;
  includes?: Record<string, unknown>[];
  excludes?: ActionKind[];
  memory?: (m: DoMemory) => void;
}

const p1 = pr(1);
const p2 = pr(2);
const p3 = pr(3);
const b1 = batch('b-0001', p1);
const b2 = batch('b-0002', p2, { baseSha: b1.refSha ?? '' });

/** A run still going on a batch tip: the required checks have not reported yet. */
const running = (refSha: string, jobs: JobState[]): RunState =>
  run(refSha, [job(REQUIRED[0], null), job(REQUIRED[1], 'success'), job(REQUIRED[2], null), ...jobs], { status: 'in_progress' });
const NATIVE = 'Native adapter (merge-queue batch) / native-adapter';
const perfFail = job('Perf ratchet ceilings', 'failure', { failedStep: 'Check ceilings', url: 'https://example.invalid/job/9', logExcerpt: 'ceiling exceeded: parse_ms 812 > 800' });
/** Fail fast already asked classify_unknown (d-0001) about run 100 attempt 1 of the bottom batch. */
const earlyDecision = (m: DoMemory, answer: 'pr' | 'flake' | null): void => {
  m.batches[0].failures = { 'early:100#1': { class: 'unknown', action: 'decide', rule: 'step "Check ceilings" failed', decisionId: 'd-0001' } };
  m.decisions = [{ id: 'd-0001', hook: 'classify_unknown', subject: 1, headSha: p1.headSha, requestedAt: T0 - 60_000, deadline: T0 + 240_000, default: 'pr', answer }];
  m.counters.decisionSeq = 1;
};

const queuedTwo = (): DoMemory =>
  memory((m) => {
    admitted(m, p1, T0 - 120_000);
    admitted(m, p2, T0 - 60_000);
  });

const testing = (extra: (m: DoMemory) => void = () => {}): DoMemory =>
  memory((m) => {
    admitted(m, p1);
    m.batches = [structuredClone(b1)];
    m.counters.batchSeq = 1;
    extra(m);
  });

const decision = (id: string, deadline: number | null, answer: 'admit' | 'hold' | null = null) => ({
  id,
  hook: 'admit' as const,
  subject: 1,
  headSha: p1.headSha,
  requestedAt: T0 - 30_000,
  deadline,
  default: 'admit' as const,
  answer,
});

const pendingAdmit = (deadline: number | null, answer: 'admit' | 'hold' | null = null): DoMemory =>
  memory((m) => {
    m.entries['1'] = { headSha: p1.headSha, readySince: T0 - 30_000, admitted: false, admitDecisionId: 'd-0001', ejectedHead: null };
    m.decisions = [decision('d-0001', deadline, answer)];
    m.counters.decisionSeq = 1;
  });

const manualPause = (reason = 'release freeze'): ManualPause => ({ kind: 'manual', source: 'command', reason, since: T0 - 1 });
const safetyPause = (cause: SafetyPause['cause'] = 'tree-mismatch', reason = 'tree differs'): SafetyPause => ({
  kind: 'safety',
  cause,
  reason,
  since: T0 - 1,
});

/** p1 green in b-0001 on main, p2 testing in b-0002 on top, p3 queued behind both. */
const twoRunningOneQueued = (extra: (m: DoMemory) => void): DoMemory =>
  testing((m) => {
    admitted(m, p2);
    admitted(m, p3);
    m.batches.push(structuredClone(b2));
    m.counters.batchSeq = 2;
    extra(m);
  });

const workflowPr = (over: Parameters<typeof pr>[1] = {}) =>
  pr(1, { changesFiles: ['.github/workflows/test.yml', 'packages/x/src/index.ts'], ...over });

export const PLAN_FIXTURES: PlanFixture[] = [
  // --- WAITING → admission ------------------------------------------------
  {
    name: 'ready PR requests the admit decision and waits',
    world: () => world({ prs: [p1] }),
    includes: [
      { kind: 'requestDecision', hook: 'admit', subject: 1, deadline: T0 + 120_000, default: 'admit' },
      { kind: 'emitEvent', event: { kind: 'pr.ready', pr: 1 } },
      { kind: 'queueCheck', pr: 1, status: 'waiting', title: 'Waiting: admission decision pending' },
    ],
    excludes: ['buildBatch'],
    memory: (m) => expect(m.entries['1']).toMatchObject({ readySince: T0, admitted: false, admitDecisionId: 'd-0001' }),
  },
  {
    name: 'admit decision still open before its deadline: no second request, no build',
    world: () => world({ prs: [p1], memory: pendingAdmit(T0 + 60_000) }),
    excludes: ['requestDecision', 'buildBatch', 'emitEvent'],
  },
  {
    name: 'admit deadline passed: default admit, batch built on main',
    world: () => world({ prs: [p1], memory: pendingAdmit(T0 - 1) }),
    includes: [
      { kind: 'buildBatch', batchId: 'b-0001', ref: 'queue/main/b-0001', base: MAIN, prs: [1] },
      { kind: 'queueCheck', pr: 1, status: 'testing', title: 'Building queue/main/b-0001' },
    ],
  },
  {
    name: 'admit answered in time: built at once',
    world: () => world({ prs: [p1], memory: pendingAdmit(T0 + 60_000, 'admit') }),
    includes: [{ kind: 'buildBatch', prs: [1] }],
  },
  {
    name: 'admit answered hold: PR held, nothing built',
    world: () => world({ prs: [p1], memory: pendingAdmit(T0 + 60_000, 'hold') }),
    includes: [{ kind: 'queueCheck', pr: 1, status: 'held' }],
    excludes: ['buildBatch'],
  },
  {
    name: 'risk:high asks admit_high_risk with no deadline and default hold',
    world: () => world({ prs: [pr(1, { labels: ['queue', 'risk:high'] })] }),
    includes: [{ kind: 'requestDecision', hook: 'admit_high_risk', deadline: null, default: 'hold' }],
    excludes: ['buildBatch'],
  },
  {
    name: 'risk:high with no answer a day later still waits',
    world: () =>
      world({
        now: T0 + 86_400_000,
        prs: [pr(1, { labels: ['queue', 'risk:high'] })],
        memory: memory((m) => {
          m.entries['1'] = { headSha: p1.headSha, readySince: T0, admitted: false, admitDecisionId: 'd-0001', ejectedHead: null };
          m.decisions = [{ ...decision('d-0001', null), hook: 'admit_high_risk', default: 'hold' }];
        }),
      }),
    excludes: ['buildBatch', 'requestDecision'],
  },
  {
    name: 'kill switch on: no decision request, no Grok event, default admit applies now',
    world: () => world({ prs: [p1], switches: { queueEnabled: true, grokKill: 'on' } }),
    includes: [{ kind: 'buildBatch', prs: [1] }],
    excludes: ['requestDecision', 'emitEvent'],
  },
  {
    name: 'kill switch unknown fails closed like on',
    world: () => world({ prs: [p1], switches: { queueEnabled: true, grokKill: 'unknown' } }),
    includes: [{ kind: 'buildBatch', prs: [1] }],
    excludes: ['requestDecision', 'emitEvent'],
  },
  {
    name: 'kill switch on and risk:high: default hold applies',
    world: () => world({ prs: [pr(1, { labels: ['queue', 'risk:high'] })], switches: { queueEnabled: true, grokKill: 'on' } }),
    includes: [{ kind: 'queueCheck', pr: 1, status: 'held' }],
    excludes: ['buildBatch', 'requestDecision'],
  },
  // --- readiness keeps a PR WAITING --------------------------------------
  {
    name: 'draft PR waits and names the reason',
    world: () => world({ prs: [pr(1, { draft: true })] }),
    includes: [{ kind: 'queueCheck', pr: 1, status: 'waiting', title: 'Waiting: PR is a draft' }],
    excludes: ['requestDecision', 'buildBatch', 'emitEvent'],
  },
  {
    name: 'queue:hold shows as held',
    world: () => world({ prs: [pr(1, { labels: ['queue', 'queue:hold'] })] }),
    includes: [{ kind: 'queueCheck', status: 'held', title: 'Waiting: on hold (queue:hold)' }],
    excludes: ['buildBatch'],
  },
  {
    name: 'unresolved threads are counted in the title',
    world: () => world({ prs: [pr(1, { unresolvedThreads: 2 })] }),
    includes: [{ kind: 'queueCheck', title: 'Waiting: 2 unresolved review threads' }],
  },
  {
    name: 'fork PR with unapproved workflows waits',
    world: () => world({ prs: [pr(1, { headRepoIsFork: true })] }),
    includes: [{ kind: 'queueCheck', status: 'waiting', title: 'Waiting: fork PR: workflow runs await maintainer approval' }],
  },
  {
    name: 'a PR without a queue label is ignored',
    world: () => world({ prs: [pr(1, { labels: [] })] }),
    excludes: ['queueCheck', 'requestDecision', 'buildBatch'],
  },
  {
    name: 'mergify-trial counts as a queue label during the overlap',
    world: () => world({ prs: [pr(1, { labels: ['mergify-trial'] })], memory: memory((m) => admitted(m, p1)) }),
    includes: [{ kind: 'buildBatch', prs: [1] }],
  },
  // --- ordering ----------------------------------------------------------
  {
    name: 'hotfix jumps an older normal PR',
    world: () =>
      world({
        policy: policy((p) => (p.batching.parallel = 1)),
        prs: [p1, pr(2, { labels: ['queue', 'queue:hotfix'] })],
        memory: queuedTwo(),
      }),
    includes: [{ kind: 'buildBatch', prs: [2] }, { kind: 'queueCheck', pr: 1, title: 'Queued: position 1 of 1' }],
  },
  {
    name: 'release train beats high priority',
    world: () =>
      world({
        policy: policy((p) => (p.batching.parallel = 1)),
        prs: [p1, pr(2, { headRef: 'changeset-release/train-1' })],
        memory: memory((m) => {
          admitted(m, p1, T0 - 120_000);
          admitted(m, pr(2), T0 - 60_000);
          m.priorities['1'] = 'high';
        }),
      }),
    includes: [{ kind: 'buildBatch', prs: [2] }],
  },
  {
    name: 'high priority beats an older normal PR',
    world: () =>
      world({
        policy: policy((p) => (p.batching.parallel = 1)),
        prs: [p1, p2],
        memory: (() => {
          const m = queuedTwo();
          m.priorities['2'] = 'high';
          return m;
        })(),
      }),
    includes: [{ kind: 'buildBatch', prs: [2] }],
  },
  {
    name: 'normal PRs go FIFO by readiness time, not PR number',
    world: () =>
      world({
        policy: policy((p) => (p.batching.parallel = 1)),
        prs: [p1, p2],
        memory: memory((m) => {
          admitted(m, p1, T0 - 60_000);
          admitted(m, p2, T0 - 120_000);
        }),
      }),
    includes: [{ kind: 'buildBatch', prs: [2] }],
  },
  {
    name: 'equal readiness time falls back to PR number',
    world: () =>
      world({
        policy: policy((p) => (p.batching.parallel = 1)),
        prs: [p2, p1],
        memory: memory((m) => {
          admitted(m, p1, T0);
          admitted(m, p2, T0);
        }),
      }),
    includes: [{ kind: 'buildBatch', prs: [1] }],
  },
  // --- parallel stacking -------------------------------------------------
  {
    name: 'parallel 2: the second batch waits until the first tip exists',
    world: () => world({ prs: [p1, p2], memory: queuedTwo() }),
    includes: [{ kind: 'buildBatch', prs: [1] }, { kind: 'queueCheck', pr: 2, status: 'queued' }],
    memory: (m) => expect(m.batches.map((b) => b.id)).toEqual(['b-0001']),
  },
  {
    name: 'parallel 2: the second batch stacks on the first tip',
    world: () =>
      world({ prs: [p1, p2], runs: [], memory: testing((m) => admitted(m, p2)) }),
    includes: [
      { kind: 'buildBatch', batchId: 'b-0002', base: b1.refSha, prs: [2] },
      { kind: 'queueCheck', pr: 2, title: 'Building queue/main/b-0002 (1 ahead)' },
    ],
  },
  {
    name: 'parallel limit reached: the third PR stays queued',
    world: () =>
      world({
        prs: [p1, p2, p3],
        policy: policy((p) => (p.batching.parallel = 2)),
        memory: testing((m) => {
          admitted(m, p2);
          admitted(m, p3);
          m.batches.push(structuredClone(b2));
          m.counters.batchSeq = 2;
        }),
      }),
    includes: [{ kind: 'queueCheck', pr: 3, status: 'queued', title: 'Queued: position 1 of 1' }],
    excludes: ['buildBatch'],
  },
  {
    // .github/queue-bot.yml ships parallel 3: a third batch stacks on the second tip.
    name: 'parallel 3 (the shipped policy): the third batch stacks on the second tip',
    world: () =>
      world({
        prs: [p1, p2, p3],
        memory: testing((m) => {
          admitted(m, p2);
          admitted(m, p3);
          m.batches.push(structuredClone(b2));
          m.counters.batchSeq = 2;
        }),
      }),
    includes: [
      { kind: 'buildBatch', batchId: 'b-0003', base: b2.refSha, prs: [3] },
      { kind: 'queueCheck', pr: 3, title: 'Building queue/main/b-0003 (2 ahead)' },
    ],
  },
  // --- singletons (ceilings) ---------------------------------------------
  {
    name: 'a singleton at the head waits for the running batch to finish',
    world: () =>
      world({
        prs: [p1, pr(2, { changesFiles: ['tests/perf-ratchets/ceilings.json'] })],
        memory: testing((m) => admitted(m, pr(2))),
      }),
    excludes: ['buildBatch'],
  },
  {
    name: 'a singleton runs alone: nothing stacks beside it in the same tick',
    world: () =>
      world({
        prs: [pr(1, { changesFiles: ['tests/perf-ratchets/x/ceilings.json'] }), p2],
        memory: queuedTwo(),
      }),
    includes: [{ kind: 'buildBatch', prs: [1] }],
    memory: (m) => {
      expect(m.batches).toHaveLength(1);
      expect(m.batches[0].singleton).toBe(true);
    },
  },
  {
    name: 'an active singleton batch blocks every other build',
    world: () =>
      world({
        prs: [p1, p2],
        memory: testing((m) => {
          m.batches[0].singleton = true;
          admitted(m, p2);
        }),
      }),
    excludes: ['buildBatch'],
  },
  // --- release train (changeset-release/*) -------------------------------
  {
    name: 'a release train at the head waits for the running batch instead of stacking on it',
    world: () =>
      world({
        prs: [p1, pr(2, { headRef: 'changeset-release/main' })],
        memory: testing((m) => admitted(m, pr(2))),
      }),
    excludes: ['buildBatch'],
    includes: [{ kind: 'queueCheck', pr: 2, status: 'queued', title: 'Queued: position 1 of 1' }],
  },
  {
    name: 'a release train holds the freed slot: an ordinary PR behind it does not stack first',
    world: () =>
      world({
        prs: [p1, pr(2, { headRef: 'changeset-release/main' }), p3],
        memory: testing((m) => {
          admitted(m, pr(2), T0 - 30_000);
          admitted(m, p3, T0 - 90_000);
        }),
      }),
    excludes: ['buildBatch'],
  },
  {
    name: 'a release train on an empty stack starts on main, ahead of an older ordinary PR',
    world: () => world({ prs: [p1, pr(2, { headRef: 'changeset-release/main' })], memory: queuedTwo() }),
    includes: [{ kind: 'buildBatch', batchId: 'b-0001', base: MAIN, prs: [2] }],
    memory: (m) => expect(m.batches.map((b) => b.entries[0].pr)).toEqual([2]),
  },
  {
    name: 'an ordinary PR may stack on a running release train',
    world: () => {
      const train = pr(1, { headRef: 'changeset-release/main' });
      return world({ prs: [train, p2], memory: testing((m) => admitted(m, p2)) });
    },
    includes: [{ kind: 'buildBatch', batchId: 'b-0002', base: b1.refSha, prs: [2] }],
  },
  // --- TESTING → MERGED --------------------------------------------------
  {
    name: 'tests still running: no merge, no eject',
    world: () => world({ prs: [p1], runs: [run(b1.refSha ?? '', [job(REQUIRED[0], 'success'), job(REQUIRED[1], null)])], memory: testing() }),
    excludes: ['mergeEntry', 'eject', 'deleteRef'],
  },
  {
    name: 'green batch on main merges with the tested tree',
    world: () => world({ prs: [p1], runs: [greenRun(b1.refSha ?? '')], memory: testing() }),
    includes: [{ kind: 'mergeEntry', batchId: 'b-0001', pr: 1, headSha: p1.headSha, expectTree: 'tree-b-0001' }],
  },
  {
    name: 'a green stacked batch waits for the batch below it',
    world: () =>
      world({
        prs: [p1, p2],
        runs: [greenRun(b2.refSha ?? '')],
        memory: testing((m) => {
          admitted(m, p2);
          m.batches.push(structuredClone(b2));
        }),
      }),
    excludes: ['mergeEntry'],
  },
  {
    name: 'a skipped required check is not a pass: no merge, classify_unknown is asked',
    world: () =>
      world({
        prs: [p1],
        runs: [run(b1.refSha ?? '', REQUIRED.map((n, i) => job(n, i === 2 ? 'skipped' : 'success')))],
        memory: testing(),
      }),
    includes: [{ kind: 'requestDecision', hook: 'classify_unknown', subject: 1 }],
    excludes: ['mergeEntry', 'eject'],
  },
  {
    name: 'a failing non-required job does not block the merge',
    world: () =>
      world({
        prs: [p1],
        runs: [run(b1.refSha ?? '', [...REQUIRED.map((n) => job(n, 'success')), job('Docs preview', 'failure')])],
        memory: testing(),
      }),
    includes: [{ kind: 'mergeEntry', pr: 1 }],
    excludes: ['eject'],
  },
  {
    name: 'the latest attempt of a rerun job wins',
    world: () =>
      world({
        prs: [p1],
        runs: [
          run(b1.refSha ?? '', [job(REQUIRED[0], 'failure')], { attempt: 1 }),
          greenRun(b1.refSha ?? '', { attempt: 2 }),
        ],
        memory: testing(),
      }),
    includes: [{ kind: 'mergeEntry', pr: 1 }],
    excludes: ['eject'],
  },
  {
    name: 'a passed batch without a recorded tree pages instead of merging',
    world: () =>
      world({
        prs: [p1],
        runs: [greenRun(b1.refSha ?? '')],
        memory: testing((m) => (m.batches[0].entries[0].tree = null)),
      }),
    includes: [{ kind: 'alert', severity: 'page' }],
    excludes: ['mergeEntry'],
  },
  {
    name: 'a required PR check still pending holds the merge of a green batch, without ejecting',
    world: () =>
      world({ prs: [pr(1, { checks: { CLA: 'success', 'PR review signal': 'pending', 'PR viewer selection': 'success' } })], runs: [greenRun(b1.refSha ?? '')], memory: testing() }),
    includes: [{ kind: 'queueCheck', pr: 1, status: 'testing', title: expect.stringContaining('waiting to merge: ') }],
    excludes: ['mergeEntry', 'eject', 'deleteRef'],
  },
  {
    name: 'a pending signal on a later entry does not hold the merge of the first',
    world: () =>
      world({
        prs: [p1, pr(2, { checks: { CLA: 'success', 'PR review signal': 'pending', 'PR viewer selection': 'success' } })],
        runs: [greenRun(b1.refSha ?? '')],
        memory: testing((m) => {
          admitted(m, p2);
          m.batches[0].entries.push({ pr: 2, headSha: p2.headSha, tree: 'tree-b-0001-2', merged: false });
        }),
      }),
    includes: [
      { kind: 'mergeEntry', pr: 1 },
      { kind: 'queueCheck', pr: 1, title: expect.stringContaining('Merging from') },
    ],
    excludes: ['eject', 'deleteRef'],
  },
  {
    name: 'risk:high added to an admitted PR at the same head asks admit_high_risk again',
    world: () =>
      world({
        prs: [pr(1, { labels: ['queue', 'risk:high'] })],
        switches: { queueEnabled: true, grokKill: 'off' },
        memory: memory((m) => {
          m.pause.manual = { kind: 'manual', source: 'command', reason: 'builds paused', since: T0 };
          admitted(m, p1);
        }),
      }),
    includes: [{ kind: 'requestDecision', hook: 'admit_high_risk', subject: 1 }],
    excludes: ['buildBatch'],
  },
  {
    name: 'risk:high added while the ordinary admit decision is open replaces it',
    world: () =>
      world({
        prs: [pr(1, { labels: ['queue', 'risk:high'] })],
        memory: memory((m) => {
          m.entries['1'] = { headSha: p1.headSha, readySince: T0, admitted: false, admitDecisionId: 'd-0001', ejectedHead: null };
          m.decisions = [decision('d-0001', null, 'admit')];
          m.counters.decisionSeq = 1;
        }),
      }),
    includes: [{ kind: 'requestDecision', decisionId: 'd-0002', hook: 'admit_high_risk' }],
    excludes: ['buildBatch'],
  },
  {
    name: 'mergeable unknown after a merge does not eject a tested PR',
    world: () => world({ prs: [pr(1, { mergeable: 'unknown' })], runs: [greenRun(b1.refSha ?? '')], memory: testing() }),
    includes: [{ kind: 'mergeEntry', pr: 1 }],
    excludes: ['eject', 'deleteRef'],
  },
  {
    name: 'a stacked batch on the merged tip stays valid and merges',
    world: () =>
      world({
        base: { ref: 'main', sha: sha('merged1'), tree: 'tree-b-0001' },
        prs: [p2],
        runs: [greenRun(b2.refSha ?? '')],
        memory: memory((m) => {
          m.baseSha = sha('merged1');
          m.baseEquivalent = b1.refSha;
          admitted(m, p2);
          m.batches = [structuredClone(b2)];
        }),
      }),
    includes: [{ kind: 'mergeEntry', pr: 2, expectTree: 'tree-b-0002' }],
    excludes: ['pause', 'deleteRef'],
  },
  // --- TESTING → EJECTED -------------------------------------------------
  {
    name: 'a red required check ejects with evidence and deletes the ref',
    world: () =>
      world({
        prs: [p1],
        runs: [
          run(b1.refSha ?? '', [
            job(REQUIRED[0], 'success'),
            job(REQUIRED[1], 'failure', { failedStep: 'Run viewer tests', url: 'https://example.invalid/job/1', logExcerpt: 'not ok 1 - viewer selection' }),
            job(REQUIRED[2], 'success'),
          ]),
        ],
        memory: testing(),
      }),
    includes: [
      {
        kind: 'eject',
        pr: 1,
        reason: 'ci-failure',
        evidence: 'Viewer tests (shard 0) (step: Run viewer tests) https://example.invalid/job/1',
      },
      { kind: 'deleteRef', name: 'queue/main/b-0001' },
      { kind: 'emitEvent', event: { kind: 'pr.ejected', pr: 1, reason: 'ci-failure' } },
      { kind: 'queueCheck', pr: 1, status: 'waiting', title: 'Ejected: ci-failure. Push a fix to requeue' },
    ],
    excludes: ['mergeEntry', 'buildBatch'],
    memory: (m) => {
      expect(m.batches).toEqual([]);
      expect(m.entries['1'].ejectedHead).toBe(p1.headSha);
    },
  },
  {
    name: 'a failure under a stacked batch rebuilds the one above on main without the culprit',
    world: () =>
      world({
        prs: [p1, p2],
        runs: [run(b1.refSha ?? '', [job(REQUIRED[0], 'failure', { failedStep: 'Run build', logExcerpt: 'Error: build failed' })])],
        memory: testing((m) => {
          admitted(m, p2);
          m.batches.push(structuredClone(b2));
          m.counters.batchSeq = 2;
        }),
      }),
    includes: [
      { kind: 'eject', pr: 1 },
      { kind: 'deleteRef', name: 'queue/main/b-0001' },
      { kind: 'deleteRef', name: 'queue/main/b-0002' },
      { kind: 'buildBatch', batchId: 'b-0003', base: MAIN, prs: [2] },
    ],
  },
  {
    name: 'an ejected head is not requeued until it changes',
    world: () =>
      world({
        prs: [p1],
        memory: memory((m) => {
          m.entries['1'] = { headSha: p1.headSha, readySince: null, admitted: false, admitDecisionId: null, ejectedHead: p1.headSha };
        }),
      }),
    includes: [{ kind: 'queueCheck', pr: 1, title: 'Ejected. Push a fix to requeue' }],
    excludes: ['buildBatch', 'requestDecision'],
  },
  {
    name: 'a fix pushed after an ejection starts admission again',
    world: () =>
      world({
        prs: [pr(1, { headSha: sha('fix1') })],
        memory: memory((m) => {
          m.entries['1'] = { headSha: p1.headSha, readySince: null, admitted: false, admitDecisionId: null, ejectedHead: p1.headSha };
        }),
      }),
    includes: [{ kind: 'requestDecision', hook: 'admit', subject: 1 }],
  },
  {
    name: 'a conflict from the tree builder ejects as conflict',
    world: () =>
      world({
        prs: [p1],
        memory: testing((m) => {
          Object.assign(m.batches[0], { status: 'building', refSha: null, testingSince: null, conflict: { pr: 1, detail: '409 merge conflict' } });
        }),
      }),
    includes: [
      { kind: 'eject', pr: 1, reason: 'conflict', evidence: '409 merge conflict' },
      { kind: 'emitEvent', event: { kind: 'pr.conflict', pr: 1 } },
      { kind: 'deleteRef', name: 'queue/main/b-0001' },
    ],
  },
  // --- fail fast (queue_ref.fail_fast_jobs = FAIL_FAST_JOBS, whatever the committed policy says) ---
  {
    name: 'fail fast: a gated job failing with no signature asks classify_unknown now, as the aggregate would at the end',
    world: () => world({ policy: failFastPolicy(), prs: [p1], runs: [running(b1.refSha ?? '', [perfFail, job(NATIVE, null)])], memory: testing() }),
    includes: [{ kind: 'requestDecision', hook: 'classify_unknown', subject: 1, default: 'pr' }],
    excludes: ['eject', 'deleteRef', 'cancelRuns', 'rerunFailed'],
    memory: (m) => expect(m.batches[0].failures?.['early:100#1']).toMatchObject({ class: 'unknown', action: 'decide', decisionId: 'd-0001' }),
  },
  {
    name: 'fail fast: an early real failure answered pr ejects, drops the batch and cancels its CI before the aggregate reports',
    world: () =>
      world({
        policy: failFastPolicy(),
        prs: [p1],
        runs: [running(b1.refSha ?? '', [perfFail, job(NATIVE, null)])],
        memory: testing((m) => earlyDecision(m, 'pr')),
      }),
    includes: [
      {
        kind: 'eject',
        pr: 1,
        reason: 'ci-failure',
        evidence: 'Perf ratchet ceilings (step: Check ceilings) https://example.invalid/job/9 (failed before the run finished; the required aggregate gates it)',
      },
      { kind: 'deleteRef', name: 'queue/main/b-0001' },
      { kind: 'cancelRuns', batchId: 'b-0001', ref: 'queue/main/b-0001', sha: b1.refSha },
      { kind: 'emitEvent', event: { kind: 'pr.ejected', pr: 1, reason: 'ci-failure' } },
    ],
    excludes: ['mergeEntry', 'rerunFailed', 'requestDecision'],
    memory: (m) => {
      expect(m.batches).toEqual([]);
      expect(m.entries['1'].ejectedHead).toBe(p1.headSha);
    },
  },
  {
    name: 'fail fast: with the kill switch on, an early real failure takes the classify_unknown default (pr) and ejects now',
    world: () =>
      world({ policy: failFastPolicy(), switches: { queueEnabled: true, grokKill: 'on' }, prs: [p1], runs: [running(b1.refSha ?? '', [perfFail])], memory: testing() }),
    includes: [
      { kind: 'eject', pr: 1, reason: 'ci-failure' },
      { kind: 'deleteRef', name: 'queue/main/b-0001' },
      { kind: 'cancelRuns', batchId: 'b-0001', ref: 'queue/main/b-0001', sha: b1.refSha },
    ],
    excludes: ['requestDecision'],
  },
  {
    name: 'fail fast on the bottom batch: both tips lose their CI and the one above rebuilds on main',
    world: () =>
      world({
        policy: failFastPolicy(),
        switches: { queueEnabled: true, grokKill: 'on' },
        prs: [p1, p2],
        runs: [running(b1.refSha ?? '', [job('Lint', 'failure', { failedStep: 'oxlint', logExcerpt: 'error: no-unused-vars' })]), running(b2.refSha ?? '', [])],
        memory: testing((m) => {
          admitted(m, p2);
          m.batches.push(structuredClone(b2));
          m.counters.batchSeq = 2;
        }),
      }),
    includes: [
      { kind: 'eject', pr: 1, reason: 'ci-failure' },
      { kind: 'cancelRuns', batchId: 'b-0001', ref: 'queue/main/b-0001', sha: b1.refSha },
      { kind: 'cancelRuns', batchId: 'b-0002', ref: 'queue/main/b-0002', sha: b2.refSha },
      { kind: 'buildBatch', batchId: 'b-0003', base: MAIN, prs: [2] },
    ],
  },
  {
    name: 'fail fast never acts on a stacked batch: its early failure may be the batch below, still testing',
    world: () =>
      world({
        policy: failFastPolicy(),
        switches: { queueEnabled: true, grokKill: 'on' },
        prs: [p1, p2],
        runs: [running(b1.refSha ?? '', []), running(b2.refSha ?? '', [job('Lint', 'failure', { failedStep: 'oxlint', logExcerpt: 'error: no-unused-vars' })])],
        memory: testing((m) => {
          admitted(m, p2);
          m.batches.push(structuredClone(b2));
          m.counters.batchSeq = 2;
        }),
      }),
    excludes: ['eject', 'deleteRef', 'cancelRuns', 'requestDecision', 'buildBatch'],
    memory: (m) => expect(m.batches.map((b) => [b.id, b.failures])).toEqual([['b-0001', undefined], ['b-0002', undefined]]),
  },
  {
    name: 'fail fast: a flake suspect is not ejected early; the run finishes and the aggregate is judged as before',
    world: () =>
      world({
        policy: failFastPolicy(),
        prs: [p1],
        runs: [running(b1.refSha ?? '', [job('Node tests (shard 2/4)', 'failure', { failedStep: 'Package tests (shard 2/4)', logExcerpt: 'Error: Test timed out in 5000ms' })])],
        memory: testing(),
      }),
    excludes: ['eject', 'deleteRef', 'cancelRuns', 'rerunFailed', 'requestDecision'],
    memory: (m) => expect(m.batches.map((b) => b.id)).toEqual(['b-0001']),
  },
  {
    name: 'fail fast: an infra failure waits for the run, keeping the breaker semantics',
    world: () =>
      world({
        policy: failFastPolicy(),
        prs: [p1],
        runs: [running(b1.refSha ?? '', [job('Rust tests', 'failure', { failedStep: 'cargo test', logExcerpt: 'Process completed with exit code 137.' })])],
        memory: testing(),
      }),
    excludes: ['eject', 'deleteRef', 'cancelRuns', 'rerunFailed', 'pause', 'requestDecision'],
    memory: (m) => expect(m.counters.consecutiveInfra).toBe(0),
  },
  {
    name: 'fail fast: advisory and continue-on-error jobs failing are ignored',
    world: () =>
      world({
        policy: failFastPolicy(),
        switches: { queueEnabled: true, grokKill: 'on' },
        prs: [p1],
        runs: [
          running(b1.refSha ?? '', [
            job('Viewer tests, advisory (selected for this PR)', 'failure', { failedStep: 'Run selected', logExcerpt: 'not ok 3' }),
            job('Typecheck (TS7 shadow)', 'failure', { failedStep: 'tsgo', logExcerpt: 'error TS2322' }),
            job('Native adapter reuse', 'failure', { failedStep: 'Wait', logExcerpt: 'gave up' }),
          ]),
        ],
        memory: testing(),
      }),
    excludes: ['eject', 'deleteRef', 'cancelRuns', 'requestDecision'],
  },
  {
    name: 'fail fast: a viewer shard retrying inside its job (CI_SHARD_RETRY) does not count until it concludes',
    world: () =>
      world({
        policy: failFastPolicy(),
        switches: { queueEnabled: true, grokKill: 'on' },
        prs: [p1],
        runs: [running(b1.refSha ?? '', [job('Viewer tests (shard 3)', null, { failedStep: 'Run viewer tests', logExcerpt: 'not ok 7' })])],
        memory: testing(),
      }),
    excludes: ['eject', 'deleteRef', 'cancelRuns', 'requestDecision'],
  },
  {
    name: 'fail fast: a cancelled gated job is not a real failure',
    world: () => world({ policy: failFastPolicy(), switches: { queueEnabled: true, grokKill: 'on' }, prs: [p1], runs: [running(b1.refSha ?? '', [job('Rust tests', 'cancelled')])], memory: testing() }),
    excludes: ['eject', 'deleteRef', 'cancelRuns', 'requestDecision'],
  },
  {
    name: 'fail fast is off with an empty or absent fail_fast_jobs list',
    world: () => world({ policy: policy((p) => (p.queueRef.failFastJobs = [])), switches: { queueEnabled: true, grokKill: 'on' }, prs: [p1], runs: [running(b1.refSha ?? '', [perfFail])], memory: testing() }),
    excludes: ['eject', 'deleteRef', 'cancelRuns', 'requestDecision'],
  },
  {
    name: 'fail fast: a red required check is still judged by the failure policy, not here',
    world: () =>
      world({
        policy: failFastPolicy(),
        prs: [p1],
        runs: [running(b1.refSha ?? '', [job(REQUIRED[1], 'failure', { failedStep: 'Run viewer tests', logExcerpt: 'Error: Test timed out in 5000ms' })])],
        memory: testing(),
      }),
    excludes: ['eject', 'deleteRef', 'cancelRuns', 'rerunFailed'],
  },
  {
    name: 'an early decision still open when the run fails is reused by the failure policy, never asked twice',
    world: () =>
      world({
        policy: failFastPolicy(),
        prs: [p1],
        runs: [run(b1.refSha ?? '', [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), job(REQUIRED[1], 'success'), job(REQUIRED[2], 'success'), perfFail])],
        memory: testing((m) => earlyDecision(m, null)),
      }),
    excludes: ['requestDecision', 'eject', 'rerunFailed', 'deleteRef'],
    memory: (m) => {
      expect(m.batches[0].failures?.['100#1']).toMatchObject({ class: 'unknown', action: 'decide', decisionId: 'd-0001' });
      expect(m.decisions.map((d) => d.id)).toEqual(['d-0001']);
    },
  },
  {
    name: 'an early decision answered flake is reused when the run fails: the failed jobs are rerun once, no second decision',
    world: () =>
      world({
        policy: failFastPolicy(),
        prs: [p1],
        runs: [run(b1.refSha ?? '', [job(REQUIRED[0], 'failure', { failedStep: 'Gate on dependencies' }), job(REQUIRED[1], 'success'), job(REQUIRED[2], 'success'), perfFail])],
        memory: testing((m) => earlyDecision(m, 'flake')),
      }),
    includes: [{ kind: 'rerunFailed', runId: 100 }],
    excludes: ['requestDecision', 'eject', 'deleteRef'],
  },
  // --- discarded batches lose their CI -----------------------------------
  {
    name: 'a discarded batch (new head pushed) has its queue-ref CI cancelled',
    world: () => world({ prs: [pr(1, { headSha: sha('new1') })], runs: [running(b1.refSha ?? '', [])], memory: testing() }),
    includes: [
      { kind: 'deleteRef', name: 'queue/main/b-0001' },
      { kind: 'cancelRuns', batchId: 'b-0001', ref: 'queue/main/b-0001', sha: b1.refSha },
    ],
  },
  {
    name: 'a timed-out batch has its CI cancelled before it is rebuilt',
    world: () => world({ prs: [p1], runs: [running(b1.refSha ?? '', [])], memory: testing((m) => (m.batches[0].testingSince = T0 - 91 * 60_000)) }),
    includes: [
      { kind: 'cancelRuns', batchId: 'b-0001', ref: 'queue/main/b-0001', sha: b1.refSha },
      { kind: 'buildBatch', batchId: 'b-0002', base: MAIN, prs: [1] },
    ],
  },
  {
    name: 'a batch dropped before its tip existed has no CI to cancel',
    world: () =>
      world({
        prs: [p1],
        memory: testing((m) => {
          Object.assign(m.batches[0], { status: 'building', refSha: null, testingSince: null, conflict: { pr: 1, detail: '409 merge conflict' } });
        }),
      }),
    includes: [{ kind: 'deleteRef', name: 'queue/main/b-0001' }],
    excludes: ['cancelRuns'],
  },
  {
    name: 'a stray queue ref is deleted, but no run is cancelled for it (not a batch)',
    world: () => world({ queueRefs: [{ name: 'queue/main/b-0099', sha: sha('stray') }] }),
    includes: [{ kind: 'deleteRef', name: 'queue/main/b-0099' }],
    excludes: ['cancelRuns'],
  },
  // --- mid-test changes --------------------------------------------------
  {
    name: 'a head push mid-test drops the batch without ejecting; PR back to WAITING',
    world: () =>
      world({
        prs: [pr(1, { headSha: sha('new1'), reviewPostedAtHead: false })],
        runs: [greenRun(b1.refSha ?? '')],
        memory: testing(),
      }),
    includes: [
      { kind: 'deleteRef', name: 'queue/main/b-0001' },
      { kind: 'queueCheck', pr: 1, status: 'waiting' },
    ],
    excludes: ['eject', 'mergeEntry'],
    memory: (m) => expect(m.entries['1']).toMatchObject({ headSha: sha('new1'), admitted: false }),
  },
  {
    name: 'unlabel mid-test (PR gone from the world) drops the batch and closes the check',
    world: () =>
      world({
        prs: [],
        runs: [greenRun(b1.refSha ?? '')],
        memory: testing((m) => (m.lastCheck['1'] = { headSha: p1.headSha, status: 'testing', title: 'Testing in queue/main/b-0001' })),
      }),
    includes: [
      { kind: 'deleteRef', name: 'queue/main/b-0001' },
      { kind: 'queueCheck', pr: 1, status: 'waiting', title: 'Not queued: removed from the queue' },
    ],
    excludes: ['eject', 'mergeEntry'],
    memory: (m) => expect(m.entries['1']).toBeUndefined(),
  },
  {
    name: 'unlabel mid-test (PR still listed without the label) drops the batch',
    world: () => world({ prs: [pr(1, { labels: [] })], runs: [greenRun(b1.refSha ?? '')], memory: testing() }),
    includes: [{ kind: 'deleteRef', name: 'queue/main/b-0001' }],
    excludes: ['eject', 'mergeEntry'],
  },
  {
    name: 'a new review thread mid-test ejects as not-ready',
    world: () => world({ prs: [pr(1, { unresolvedThreads: 1 })], runs: [greenRun(b1.refSha ?? '')], memory: testing() }),
    includes: [
      { kind: 'eject', pr: 1, reason: 'not-ready', evidence: '1 unresolved review thread' },
      { kind: 'deleteRef', name: 'queue/main/b-0001' },
    ],
    excludes: ['mergeEntry'],
    memory: (m) => expect(m.entries['1'].ejectedHead).toBeNull(),
  },
  {
    name: 'queue:hold mid-test pulls the PR out without ejecting',
    world: () => world({ prs: [pr(1, { labels: ['queue', 'queue:hold'] })], memory: testing() }),
    includes: [{ kind: 'deleteRef', name: 'queue/main/b-0001' }, { kind: 'queueCheck', pr: 1, status: 'held' }],
    excludes: ['eject'],
  },
  {
    name: 'a batch past batch_timeout_min is rebuilt and the PR keeps its place',
    world: () => world({ now: T0 + 90 * 60_000, prs: [p1], memory: testing() }),
    includes: [
      { kind: 'alert', severity: 'info' },
      { kind: 'deleteRef', name: 'queue/main/b-0001' },
      { kind: 'buildBatch', batchId: 'b-0002', prs: [1] },
    ],
    excludes: ['eject'],
  },
  {
    name: 'a batch stuck in building past batch_timeout_min is rebuilt',
    world: () =>
      world({
        now: T0 + 91 * 60_000,
        prs: [p1],
        memory: testing((m) => Object.assign(m.batches[0], { status: 'building', refSha: null, testingSince: null, createdAt: T0 })),
      }),
    includes: [
      { kind: 'alert', severity: 'info', text: 'queue/main/b-0001 never finished building after 90 min; rebuilding (PRs keep their place)' },
      { kind: 'deleteRef', name: 'queue/main/b-0001' },
      { kind: 'buildBatch', batchId: 'b-0002', prs: [1] },
    ],
  },
  {
    name: 'a batch built on a stale base is rebuilt on the current main',
    world: () => world({ prs: [p1], memory: testing((m) => (m.batches[0].baseSha = sha('old'))) }),
    includes: [{ kind: 'deleteRef', name: 'queue/main/b-0001' }, { kind: 'buildBatch', base: MAIN, prs: [1] }],
  },
  // --- base moved by someone else ----------------------------------------
  {
    name: 'main moved outside the queue: safety pause and page, never merge',
    world: () =>
      world({ base: { ref: 'main', sha: sha('rogue'), tree: 'tree-rogue' }, prs: [p1], runs: [greenRun(b1.refSha ?? '')], memory: testing() }),
    includes: [{ kind: 'pause', scope: 'safety' }, { kind: 'alert', severity: 'page' }],
    excludes: ['mergeEntry', 'buildBatch'],
    memory: (m) => expect(m.pause.safety?.cause).toBe('base-moved'),
  },
  {
    name: 'already safety-paused for a base move: no repeat page, still no merge',
    world: () =>
      world({
        base: { ref: 'main', sha: sha('rogue'), tree: 'tree-rogue' },
        prs: [p1],
        runs: [greenRun(b1.refSha ?? '')],
        memory: testing((m) => (m.pause.safety = safetyPause('base-moved', 'x'))),
      }),
    excludes: ['pause', 'alert', 'mergeEntry', 'buildBatch'],
  },
  // --- manual vs safety pause --------------------------------------------
  {
    name: 'manual pause: queued PRs are told so and nothing is built',
    world: () =>
      world({
        prs: [p1],
        memory: memory((m) => {
          admitted(m, p1);
          m.pause.manual = manualPause();
        }),
      }),
    includes: [{ kind: 'queueCheck', pr: 1, title: 'Queued: position 1 of 1 (queue paused: release freeze)' }],
    excludes: ['buildBatch'],
  },
  {
    name: 'manual pause: a batch whose test finished green still merges, nothing new starts',
    world: () =>
      world({
        prs: [p1, p2, p3],
        runs: [greenRun(b1.refSha ?? '')],
        memory: twoRunningOneQueued((m) => (m.pause.manual = manualPause())),
      }),
    includes: [
      { kind: 'mergeEntry', batchId: 'b-0001', pr: 1, headSha: p1.headSha, expectTree: 'tree-b-0001' },
      { kind: 'queueCheck', pr: 2, title: 'Testing in queue/main/b-0002 (1 ahead) (queue paused: release freeze; merges when green)' },
      { kind: 'queueCheck', pr: 3, title: 'Queued: position 1 of 1 (queue paused: release freeze)' },
    ],
    excludes: ['buildBatch', 'deleteRef', 'eject'],
  },
  {
    name: 'manual pause: the running batch above merges next, in order, once it is on main',
    world: () =>
      world({
        base: { ref: 'main', sha: sha('main2'), tree: 'tree-b-0001' },
        prs: [p2, p3],
        runs: [greenRun(b2.refSha ?? '')],
        memory: memory((m) => {
          m.baseSha = sha('main2');
          m.baseEquivalent = b1.refSha;
          admitted(m, p2);
          admitted(m, p3);
          m.batches = [structuredClone(b2)];
          m.counters.batchSeq = 2;
          m.pause.manual = manualPause();
        }),
      }),
    includes: [{ kind: 'mergeEntry', batchId: 'b-0002', pr: 2, expectTree: 'tree-b-0002' }],
    excludes: ['buildBatch', 'pause'],
  },
  {
    name: 'a Grok-decided manual pause behaves like /queue pause: green merges, no build',
    world: () =>
      world({
        prs: [p1, p2],
        runs: [greenRun(b1.refSha ?? '')],
        memory: testing((m) => {
          admitted(m, p2);
          m.pause = pauseQueue(m, { kind: 'manual', source: 'grok', reason: 'grok: main red' }, T0 - 1).pause;
        }),
      }),
    includes: [{ kind: 'mergeEntry', pr: 1 }],
    excludes: ['buildBatch'],
  },
  {
    name: 'safety pause (tree mismatch): a green batch does not merge and nothing is built',
    world: () =>
      world({
        prs: [p1, p2],
        runs: [greenRun(b1.refSha ?? '')],
        memory: testing((m) => {
          admitted(m, p2);
          m.pause.safety = safetyPause();
        }),
      }),
    includes: [
      {
        kind: 'queueCheck',
        pr: 1,
        title: 'Testing in queue/main/b-0001 (queue safety-paused: tree differs; nothing merges until a maintainer resumes)',
      },
    ],
    excludes: ['mergeEntry', 'buildBatch', 'pause'],
  },
  {
    name: 'safety pause (unknown merge outcome): nothing merges',
    world: () =>
      world({
        prs: [p1],
        runs: [greenRun(b1.refSha ?? '')],
        memory: testing((m) => (m.pause.safety = safetyPause('merge-unknown', 'merge of #1 timed out'))),
      }),
    excludes: ['mergeEntry', 'buildBatch'],
  },
  {
    name: 'safety and manual pause together: safety wins, nothing merges',
    world: () =>
      world({
        prs: [p1, p2, p3],
        runs: [greenRun(b1.refSha ?? '')],
        memory: twoRunningOneQueued((m) => {
          m.pause.manual = manualPause();
          m.pause.safety = safetyPause('breaker', 'infra failed twice');
        }),
      }),
    includes: [
      { kind: 'queueCheck', pr: 3, title: 'Queued: position 1 of 1 (queue safety-paused: infra failed twice; nothing merges until a maintainer resumes)' },
    ],
    excludes: ['mergeEntry', 'buildBatch'],
  },
  {
    name: 'main moving during a manual pause adds a safety pause on top',
    world: () =>
      world({
        base: { ref: 'main', sha: sha('rogue'), tree: 'tree-rogue' },
        prs: [p1],
        runs: [greenRun(b1.refSha ?? '')],
        memory: testing((m) => (m.pause.manual = manualPause())),
      }),
    includes: [{ kind: 'pause', scope: 'safety' }, { kind: 'alert', severity: 'page' }],
    excludes: ['mergeEntry', 'buildBatch'],
    memory: (m) => {
      expect(m.pause.manual).toMatchObject({ reason: 'release freeze' });
      expect(m.pause.safety).toMatchObject({ cause: 'base-moved' });
    },
  },
  {
    name: 'resume lifts a manual pause: building starts again',
    world: () =>
      world({
        prs: [p1],
        memory: resumeQueue(
          memory((m) => {
            admitted(m, p1);
            m.pause.manual = manualPause();
          }),
          { scope: 'manual' },
        ),
      }),
    includes: [{ kind: 'buildBatch', base: MAIN, prs: [1] }],
    memory: (m) => expect(m.pause).toEqual({ manual: null, safety: null }),
  },
  {
    name: 'a manual resume leaves an active safety pause: still no merge, no build',
    world: () =>
      world({
        prs: [p1, p2],
        runs: [greenRun(b1.refSha ?? '')],
        memory: resumeQueue(
          testing((m) => {
            admitted(m, p2);
            m.pause.manual = manualPause();
            m.pause.safety = safetyPause();
          }),
          { scope: 'manual' },
        ),
      }),
    excludes: ['mergeEntry', 'buildBatch'],
    memory: (m) => {
      expect(m.pause.manual).toBeNull();
      expect(m.pause.safety).toMatchObject({ kind: 'safety', cause: 'tree-mismatch' });
    },
  },
  {
    name: 'a safety resume while main is still diverged pauses for safety again and pages',
    world: () =>
      world({
        base: { ref: 'main', sha: sha('rogue2'), tree: 'tree-rogue2' },
        prs: [p1],
        memory: resumeQueue(
          memory((m) => {
            admitted(m, p1);
            m.pause.safety = safetyPause('base-moved', 'main moved');
          }),
          { scope: 'safety', baseSha: sha('rogue') },
        ),
      }),
    includes: [{ kind: 'pause', scope: 'safety' }, { kind: 'alert', severity: 'page' }],
    excludes: ['mergeEntry', 'buildBatch'],
    memory: (m) => expect(m.pause.safety).toMatchObject({ cause: 'base-moved', since: T0 }),
  },
  {
    name: 'a safety resume that adopts the real main rebuilds on it',
    world: () =>
      world({
        base: { ref: 'main', sha: sha('rogue'), tree: 'tree-rogue' },
        prs: [p1],
        memory: resumeQueue(
          testing((m) => (m.pause.safety = safetyPause('base-moved', 'main moved'))),
          { scope: 'safety', baseSha: sha('rogue') },
        ),
      }),
    includes: [{ kind: 'deleteRef', name: 'queue/main/b-0001' }, { kind: 'buildBatch', base: sha('rogue'), prs: [1] }],
    excludes: ['pause', 'alert'],
  },
  // --- workflow-change hold ----------------------------------------------
  {
    name: 'workflow change without confirmation is held and names the command',
    world: () => world({ prs: [workflowPr()] }),
    includes: [{ kind: 'queueCheck', pr: 1, status: 'held', title: WORKFLOW_HOLD_REASON }],
    excludes: ['requestDecision', 'buildBatch', 'emitEvent'],
  },
  {
    name: 'workflow change confirmed by a maintainer at the current head is admitted and built',
    world: () => {
      const p = workflowPr({ workflowApproval: { by: 'louistrue', atHeadSha: p1.headSha, grokRun: null } });
      return world({ prs: [p], memory: memory((m) => admitted(m, p)) });
    },
    includes: [{ kind: 'buildBatch', prs: [1] }],
  },
  {
    name: 'workflow confirmation at an older head is void after a push',
    world: () => world({ prs: [workflowPr({ workflowApproval: { by: 'louistrue', atHeadSha: sha('old'), grokRun: null } })] }),
    includes: [{ kind: 'queueCheck', pr: 1, status: 'held', title: WORKFLOW_HOLD_REASON }],
    excludes: ['buildBatch', 'requestDecision'],
  },
  {
    name: 'workflow confirmation carrying the grok-bot-run marker does not count',
    world: () =>
      world({ prs: [workflowPr({ workflowApproval: { by: 'louistrue', atHeadSha: p1.headSha, grokRun: 'run-42' } })] }),
    includes: [{ kind: 'queueCheck', pr: 1, status: 'held', title: WORKFLOW_HOLD_REASON }],
    excludes: ['buildBatch', 'requestDecision'],
  },
  {
    name: 'workflow confirmation by someone who is not a maintainer does not count',
    world: () => world({ prs: [workflowPr({ workflowApproval: { by: 'someone-else', atHeadSha: p1.headSha, grokRun: null } })] }),
    includes: [{ kind: 'queueCheck', pr: 1, status: 'held', title: WORKFLOW_HOLD_REASON }],
    excludes: ['buildBatch'],
  },
  {
    name: 'a PR without workflow files needs no confirmation',
    world: () => world({ prs: [pr(1, { changesFiles: ['.github/queue-bot.yml', 'docs/workflows/x.md'] })], memory: memory((m) => admitted(m, p1)) }),
    includes: [{ kind: 'buildBatch', prs: [1] }],
  },
  {
    name: 'first tick adopts main and builds',
    world: () => world({ prs: [p1], memory: (() => { const m = memory((x) => admitted(x, p1)); m.baseSha = null; return m; })() }),
    includes: [{ kind: 'buildBatch', base: MAIN }],
    excludes: ['pause'],
    memory: (m) => expect(m.baseSha).toBe(MAIN),
  },
  // --- QUEUE_ENABLED off (report-only) -----------------------------------
  {
    name: 'queue disabled: the build is reported as shadow only',
    world: () => world({ switches: { queueEnabled: false, grokKill: 'off' }, prs: [p1], memory: memory((m) => admitted(m, p1)) }),
    includes: [
      { kind: 'shadow', would: { kind: 'buildBatch', prs: [1] } },
      { kind: 'queueCheck', pr: 1, status: 'queued', title: 'Queued (report-only): position 1 of 1' },
    ],
    excludes: ['buildBatch'],
    memory: (m) => expect(m.batches).toEqual([]),
  },
  {
    name: 'queue disabled: main moving (Mergify merging) is followed, not paused',
    world: () => world({ switches: { queueEnabled: false, grokKill: 'off' }, base: { ref: 'main', sha: sha('mergify'), tree: 't' } }),
    excludes: ['pause', 'alert'],
    memory: (m) => expect(m.baseSha).toBe(sha('mergify')),
  },
  {
    name: 'queue switched off mid-batch: a green batch is not merged',
    world: () => world({ switches: { queueEnabled: false, grokKill: 'off' }, prs: [p1], runs: [greenRun(b1.refSha ?? '')], memory: testing() }),
    includes: [{ kind: 'queueCheck', pr: 1, title: 'Testing in queue/main/b-0001: merges suspended (queue disabled)' }],
    excludes: ['mergeEntry', 'deleteRef', 'eject'],
  },
  {
    name: 'queue disabled still asks Grok the admit decision (shadow run)',
    world: () => world({ switches: { queueEnabled: false, grokKill: 'off' }, prs: [p1] }),
    includes: [{ kind: 'requestDecision', hook: 'admit' }],
  },
  // --- refs and checks hygiene -------------------------------------------
  {
    name: 'a stray queue ref with no batch is deleted',
    world: () => world({ queueRefs: [{ name: 'queue/main/b-0099', sha: sha('stray') }, { name: 'feature/x', sha: sha('f') }] }),
    includes: [{ kind: 'deleteRef', name: 'queue/main/b-0099' }],
    memory: () => {},
  },
  {
    name: 'an unchanged Queue check is not reposted',
    world: () =>
      world({
        prs: [pr(1, { draft: true })],
        memory: memory((m) => (m.lastCheck['1'] = { headSha: p1.headSha, status: 'waiting', title: 'Waiting: PR is a draft' })),
      }),
    excludes: ['queueCheck'],
  },
];
