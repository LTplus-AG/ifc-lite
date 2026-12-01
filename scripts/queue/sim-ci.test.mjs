/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Simulated CI for the queue replay (build plan C-10): recorded outcome per
// PR head, collateral failures removed.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { REQUIRED_JOBS } from './lib/history-normalize.mjs';
import { SimulatedCi, jobsAt, median, recordedAttempts, rootCauseJobs } from './lib/sim-ci.mjs';

const TL = JSON.parse(readFileSync(new URL('../../apps/queue-bot/test/replay/mini-timeline.json', import.meta.url), 'utf8'));
const M = 60_000;
const sha = (n, i = 0) => TL.prs.find((p) => p.number === n).heads[i].sha;

test('recordedAttempts classifies each recorded attempt', () => {
  const byRun = Object.fromEntries(recordedAttempts(TL).map((a) => [a.runId, a.cls]));
  assert.deepEqual(byRun, {
    1: 'success',
    2: 'late-changeset-fp',
    3: 'success',
    4: 'own-failure', // stacked on #102, but #102's failed run settled before this one started
    5: 'own-failure',
    6: 'success',
  });
});

test('a failure overlapping a failed run of the PR ahead is collateral', () => {
  const tl = structuredClone(TL);
  // #102's false-positive run now overlaps #103's failing run.
  tl.queueDrafts.find((d) => d.number === 902).runs[0].required[REQUIRED_JOBS[0]].completedAt = TL.window.from + 40 * M;
  const a = recordedAttempts(tl).find((x) => x.runId === 4);
  assert.equal(a.cls, 'ahead-collateral');
});

test('SimulatedCi replays the recorded outcome for the same head, then repeats the last', () => {
  const ci = new SimulatedCi(TL);
  assert.equal(ci.medianGreenMs, 40 * M);
  const d1 = ci.next(104, sha(104));
  assert.equal(d1.verdict, 'failure');
  assert.equal(d1.basis, 'recorded');
  assert.equal(d1.durationMs, 2 * M);
  const d2 = ci.next(104, sha(104));
  assert.equal(d2.verdict, 'success');
  assert.equal(d2.durationMs, 40 * M);
  assert.equal(ci.next(104, sha(104)).basis, 'repeat');
});

test('SimulatedCi drops the late-changeset false positive and marks heads it never saw', () => {
  const ci = new SimulatedCi(TL);
  const b = ci.next(102, sha(102));
  assert.equal(b.verdict, 'success', 'the green run on the later draft, not the false positive');
  assert.equal(b.runId, 3);
  const c2 = ci.next(103, sha(103, 1));
  assert.deepEqual([c2.verdict, c2.basis, c2.durationMs], ['success', 'no-record', 40 * M]);

  const tl = structuredClone(TL);
  tl.queueDrafts = tl.queueDrafts.filter((d) => d.number !== 903);
  const only = new SimulatedCi(tl).next(102, sha(102));
  assert.deepEqual([only.verdict, only.basis], ['success', 'collateral-only']);
});

test('rootCauseJobs drops aggregate gates unless nothing else failed', () => {
  const gate = { name: REQUIRED_JOBS[0], failedStep: 'Gate on dependencies' };
  const root = { name: 'Detect changes', failedStep: 'x' };
  assert.deepEqual(rootCauseJobs([gate, root]), [root]);
  assert.deepEqual(rootCauseJobs([gate]), [gate]);
});

test('jobsAt: in progress until the outcome settles, then the recorded required results', () => {
  const outcome = {
    verdict: 'failure',
    durationMs: 10 * M,
    failed: [
      { name: 'Detect changes', conclusion: 'failure', failedStep: 'runner' },
      { name: REQUIRED_JOBS[0], conclusion: 'failure', failedStep: 'Gate on dependencies' },
    ],
  };
  assert.ok(jobsAt(outcome, 0, 9 * M).every((j) => j.status === 'in_progress'));
  const done = jobsAt(outcome, 0, 10 * M);
  assert.deepEqual(
    done.map((j) => [j.name, j.conclusion]),
    REQUIRED_JOBS.map((n, i) => [n, i === 0 ? 'failure' : 'success']),
  );
  assert.equal(done[0].failedStep, 'Detect changes: runner');
});

test('median', () => {
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 3);
});
