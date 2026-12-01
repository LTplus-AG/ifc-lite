/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Timeline normalisation for the queue replay (build plan C-10): GitHub
// responses → the compact records the replay reads.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  LATE_CHANGESET_STEP,
  REQUIRED_JOBS,
  compactRun,
  draftHistory,
  foldConclusion,
  headsFromCommits,
  isLateChangesetFalsePositive,
  latestCheck,
  parseQueueDraft,
  requiredSettledAt,
  requiredVerdict,
} from './lib/history-normalize.mjs';
import { closeThreads, fillMissingHeads } from './lib/history-threads.mjs';

test('REQUIRED_JOBS matches queue_ref.required_checks in .github/queue-bot.yml', () => {
  const yml = readFileSync(new URL('../../.github/queue-bot.yml', import.meta.url), 'utf8');
  const line = /required_checks:\s*\[(.*)\]/.exec(yml)[1];
  const names = [...line.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(names, REQUIRED_JOBS);
});

test('parseQueueDraft reads the PR under test and the stack from the title', () => {
  assert.deepEqual(parseQueueDraft('merge queue: checking #12200 on main (049e59f), stacked on #12231', ''), {
    prUnderTest: 12200,
    stackedOn: [12231],
    queue: null,
  });
  assert.deepEqual(parseQueueDraft('merge queue: checking #5 on main (abcdef0), stacked on #3 and #4', '').stackedOn, [3, 4]);
  assert.deepEqual(parseQueueDraft('merge queue: checking #5 on main (abcdef0)', '').stackedOn, []);
});

test('parseQueueDraft falls back to the body once the title says merged', () => {
  const body = [
    'Mergify opened it for batch **x** of the `ceilings` queue, to test [#9](/o/r/pull/9) before it merges.',
    '',
    '### Queued ahead of this batch',
    '',
    'This pull request entered the queue before this batch and is not part of it.',
    '',
    '- [#7](/o/r/pull/7)',
    '- [#8](/o/r/pull/8)',
    '',
    '<details>',
    '- [#99](/o/r/pull/99)',
  ].join('\n');
  assert.deepEqual(parseQueueDraft('merge queue: merged #9: fix(viewer): something about #42', body), {
    prUnderTest: 9,
    stackedOn: [7, 8],
    queue: 'ceilings',
  });
});

test('draftHistory derives the initial draft state from the first toggle', () => {
  assert.deepEqual(draftHistory(0, false, [{ t: 10, draft: false }]), [
    { t: 0, draft: true },
    { t: 10, draft: false },
  ]);
  assert.deepEqual(draftHistory(0, true, [{ t: 10, draft: true }]), [
    { t: 0, draft: false },
    { t: 10, draft: true },
  ]);
  assert.deepEqual(draftHistory(0, true, []), [{ t: 0, draft: true }]);
});

test('headsFromCommits keeps commits CI saw, ordered by first reaction, first push wins', () => {
  const heads = headsFromCommits([
    { oid: 'a', firstSuiteAt: null, firstStatusAt: null, checks: {} },
    { oid: 'b', firstSuiteAt: 200, firstStatusAt: 150, checks: { CLA: 1 } },
    { oid: 'c', firstSuiteAt: 100, firstStatusAt: null, checks: {} },
    { oid: 'b', firstSuiteAt: 900, firstStatusAt: null, checks: {} },
  ]);
  assert.deepEqual(
    heads.map((h) => [h.sha, h.t]),
    [
      ['c', 100],
      ['b', 150],
    ],
  );
});

test('latestCheck and foldConclusion', () => {
  assert.equal(latestCheck([]), null);
  assert.deepEqual(
    latestCheck([
      { startedAt: 5, completedAt: 6, conclusion: 'failure' },
      { startedAt: 9, completedAt: null, conclusion: 'pending' },
    ]),
    { startedAt: 9, completedAt: null, conclusion: 'pending' },
  );
  assert.equal(foldConclusion('COMPLETED', 'NEUTRAL'), 'success');
  assert.equal(foldConclusion('IN_PROGRESS', null), 'pending');
  assert.equal(foldConclusion('COMPLETED', 'STARTUP_FAILURE'), 'failure');
  assert.equal(foldConclusion('COMPLETED', 'SKIPPED'), 'skipped');
});

const iso = (m) => new Date(Date.UTC(2026, 10, 30, 0, m)).toISOString();
const job = (name, attempt, start, end, conclusion, failedStep) => ({
  name,
  run_attempt: attempt,
  status: 'completed',
  conclusion,
  started_at: iso(start),
  completed_at: iso(end),
  steps: failedStep ? [{ name: 'Set up job', conclusion: 'success' }, { name: failedStep, conclusion: 'failure' }] : [],
});

test('compactRun splits attempts, records required jobs and the first failed step', () => {
  const run = { id: 77, head_sha: 'q', run_attempt: 2, conclusion: 'success', run_started_at: iso(0) };
  const attempts = compactRun(run, [
    job('Detect changes', 1, 0, 1, 'failure', LATE_CHANGESET_STEP),
    job(REQUIRED_JOBS[0], 1, 1, 2, 'failure', 'Gate on dependencies'),
    job('Detect changes', 2, 10, 11, 'success'),
    ...REQUIRED_JOBS.map((n, i) => job(n, 2, 11, 40 + i, 'success')),
  ]);
  assert.equal(attempts.length, 2);
  const [a1, a2] = attempts;
  assert.equal(a1.attempt, 1);
  assert.equal(a1.conclusion, null, 'only the latest attempt carries the run conclusion');
  assert.equal(requiredVerdict(a1), 'failure');
  assert.equal(isLateChangesetFalsePositive(a1), true);
  assert.equal(requiredSettledAt(a1), Date.parse(iso(2)));
  assert.deepEqual(
    a1.failed.map((f) => [f.name, f.failedStep]),
    [
      ['Detect changes', LATE_CHANGESET_STEP],
      [REQUIRED_JOBS[0], 'Gate on dependencies'],
    ],
  );
  assert.equal(requiredVerdict(a2), 'success');
  assert.equal(requiredSettledAt(a2), Date.parse(iso(42)));
  assert.equal(a2.conclusion, 'success');
});

test('requiredVerdict: a missing or skipped required job is incomplete, never a pass', () => {
  const base = { required: Object.fromEntries(REQUIRED_JOBS.map((n) => [n, { conclusion: 'success', completedAt: 1 }])) };
  assert.equal(requiredVerdict(base), 'success');
  assert.equal(requiredVerdict({ required: { ...base.required, [REQUIRED_JOBS[1]]: null } }), 'incomplete');
  assert.equal(requiredVerdict({ required: { ...base.required, [REQUIRED_JOBS[1]]: { conclusion: 'skipped', completedAt: 1 } } }), 'incomplete');
  assert.equal(requiredVerdict({ required: { ...base.required, [REQUIRED_JOBS[2]]: { conclusion: 'cancelled', completedAt: 1 } } }), 'failure');
});

test('closeThreads: resolved at the first of next queue draft, next push, last comment; unresolved stays open', () => {
  const pr = {
    number: 5,
    heads: [
      { sha: 'a', t: 0 },
      { sha: 'b', t: 500 },
    ],
    mergedAt: 2000,
    closedAt: 2000,
    threads: [
      { openedAt: 100, resolved: true, lastCommentAt: 300 },
      { openedAt: 100, resolved: true, lastCommentAt: 100 },
      { openedAt: 600, resolved: true, lastCommentAt: 600 },
      { openedAt: 700, resolved: false, lastCommentAt: 800 },
    ],
  };
  closeThreads([pr], [{ prUnderTest: 5, createdAt: 400 }, { prUnderTest: 6, createdAt: 50 }]);
  assert.deepEqual(pr.threads, [
    { openedAt: 100, resolvedAt: 300 },
    { openedAt: 100, resolvedAt: 400 },
    { openedAt: 600, resolvedAt: 2000 },
    { openedAt: 700, resolvedAt: null },
  ]);
});

test('fillMissingHeads: one synthetic head at the first queue entry, else creation', () => {
  const prs = [
    { number: 1, createdAt: 10, heads: [], lastCommit: 'x' },
    { number: 2, createdAt: 20, heads: [], lastCommit: 'y' },
    { number: 3, createdAt: 30, heads: [{ sha: 'z', t: 31, checks: {} }], lastCommit: 'z' },
  ];
  const n = fillMissingHeads(prs, [{ prUnderTest: 1, createdAt: 500 }, { prUnderTest: 1, createdAt: 400 }]);
  assert.equal(n, 2);
  assert.deepEqual(prs[0].heads, [{ sha: 'x', t: 400, checks: {}, synthetic: true }]);
  assert.equal(prs[1].heads[0].t, 20);
  assert.equal(prs[2].heads.length, 1);
  assert.ok(prs.every((p) => !('lastCommit' in p)));
});
