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

import type { ActionKind, DoMemory, World } from '../../src/core/world.js';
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
    name: 'a skipped required check counts as passing',
    world: () =>
      world({
        prs: [p1],
        runs: [run(b1.refSha ?? '', REQUIRED.map((n, i) => job(n, i === 2 ? 'skipped' : 'success')))],
        memory: testing(),
      }),
    includes: [{ kind: 'mergeEntry', pr: 1 }],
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
            job(REQUIRED[1], 'failure', { failedStep: 'Run viewer tests', url: 'https://example.invalid/job/1' }),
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
        runs: [run(b1.refSha ?? '', [job(REQUIRED[0], 'failure')])],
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
    name: 'main moved outside the queue: pause and page, never merge',
    world: () =>
      world({ base: { ref: 'main', sha: sha('rogue'), tree: 'tree-rogue' }, prs: [p1], runs: [greenRun(b1.refSha ?? '')], memory: testing() }),
    includes: [{ kind: 'pause' }, { kind: 'alert', severity: 'page' }],
    excludes: ['mergeEntry', 'buildBatch'],
    memory: (m) => expect(m.paused?.kind).toBe('base-moved'),
  },
  {
    name: 'already paused for a base move: no repeat page, still no merge',
    world: () =>
      world({
        base: { ref: 'main', sha: sha('rogue'), tree: 'tree-rogue' },
        prs: [p1],
        runs: [greenRun(b1.refSha ?? '')],
        memory: testing((m) => (m.paused = { kind: 'base-moved', reason: 'x', since: T0 - 1 })),
      }),
    excludes: ['pause', 'alert', 'mergeEntry', 'buildBatch'],
  },
  {
    name: 'manual pause: queued PRs are told so and nothing is built',
    world: () =>
      world({
        prs: [p1],
        memory: memory((m) => {
          admitted(m, p1);
          m.paused = { kind: 'manual', reason: 'release freeze', since: T0 - 1 };
        }),
      }),
    includes: [{ kind: 'queueCheck', pr: 1, title: 'Queued: position 1 of 1 (queue paused: release freeze)' }],
    excludes: ['buildBatch'],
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
