/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Report math for the queue replay (build plan C-10).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { botMetrics, draftMerged, mergifyMetrics, percentile } from './lib/queue-metrics.mjs';

const TL = JSON.parse(readFileSync(new URL('../../apps/queue-bot/test/replay/mini-timeline.json', import.meta.url), 'utf8'));
const M = 60_000;

test('percentile is nearest-rank', () => {
  assert.equal(percentile([], 50), null);
  assert.equal(percentile([5], 90), 5);
  const xs = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  assert.equal(percentile(xs, 50), 50);
  assert.equal(percentile(xs, 90), 90);
  assert.equal(percentile([1, 2, 3], 50), 2);
});

test('draftMerged: the PR merged by Mergify while the draft was open', () => {
  const prs = new Map(TL.prs.map((p) => [p.number, p]));
  const d = (n) => TL.queueDrafts.find((x) => x.number === n);
  assert.equal(draftMerged(d(901), prs), true);
  assert.equal(draftMerged(d(902), prs), false, 'closed long before #102 merged');
  assert.equal(draftMerged(d(903), prs), true);
});

test('mergifyMetrics reproduces the headline numbers of the fixture', () => {
  const m = mergifyMetrics(TL);
  assert.equal(m.merges, 3);
  // Label → merge: #101 10→70 = 60, #102 20→125 = 105, #104 40→175 = 135 (minutes).
  assert.deepEqual(m.labelToMerge.map((x) => x / M), [60, 105, 135]);
  assert.equal(m.p50 / M, 105);
  assert.equal(m.p90 / M, 135);
  assert.equal(m.runs, 6);
  assert.equal(m.runsNotMerged, 3);
  assert.equal(m.runsPerMerge, 2);
  assert.equal(m.lateChangesetFp.length, 1);
  assert.deepEqual(m.draftOutcomes, { merged: 3, 'late-changeset-fp': 1, 'own-failure': 2 });
});

test('mergifyMetrics splits own failures by the classifier', () => {
  const m = mergifyMetrics(TL, { classify: (jobs) => (jobs.some((j) => j.failedStep === 'Set up job') ? 'infra' : 'pr') });
  assert.equal(m.attemptClasses['own-failure (infra)'], 1);
  assert.equal(m.attemptClasses['own-failure (pr)'], 1);
});

test('botMetrics from a replay result', () => {
  const result = {
    merges: [
      { pr: 1, t: 100 * M, labelAt: 40 * M },
      { pr: 2, t: 200 * M, labelAt: 20 * M },
      { pr: 3, t: 300 * M, labelAt: null },
    ],
    window: { from: 0, to: 1000 * M },
    runs: [
      { discardedAt: null, mergedAt: 100 * M, attempts: [{ startedAt: 50 * M, outcome: { basis: 'recorded', durationMs: 40 * M } }] },
      // Dropped 10 min in, before its 40-minute verdict: started, no verdict.
      { discardedAt: 70 * M, mergedAt: null, attempts: [{ startedAt: 60 * M, outcome: { basis: 'recorded', durationMs: 40 * M } }] },
      { discardedAt: null, mergedAt: 200 * M, attempts: [{ startedAt: 150 * M, outcome: { basis: 'no-record', durationMs: 40 * M } }] },
      { discardedAt: null, mergedAt: 300 * M, attempts: [{ startedAt: 250 * M, outcome: { basis: 'recorded', durationMs: 40 * M } }] },
    ],
    ejections: [{ cls: 'pr', reason: 'ci-failure' }],
    rebuilds: [{ why: 'ahead-ejected' }, { why: 'new-head' }],
  };
  const b = botMetrics(result);
  assert.equal(b.merges, 3);
  assert.deepEqual(b.labelToMerge.map((x) => x / M), [60, 180]);
  assert.equal(b.runsNotMerged, 1);
  assert.equal(b.verdictRuns, 3);
  assert.equal(b.verdictRunsNotMerged, 0);
  assert.equal(b.runHours, (3 * 40 + 10) / 60);
  assert.equal(b.runsPerMerge, 4 / 3);
  assert.deepEqual(b.ejectionsByClass, { pr: 1 });
  assert.deepEqual(b.rebuildsByWhy, { 'ahead-ejected': 1, 'new-head': 1 });
  assert.deepEqual(b.runBasis, { recorded: 3, 'no-record': 1 });
});

test('verdicts include ties at discard and the window end, but exclude unfinished attempts', () => {
  const attempt = (start, duration) => ({ startedAt: start * M, outcome: { basis: 'recorded', durationMs: duration * M } });
  const result = {
    window: { from: 10 * M, to: 30 * M },
    merges: [],
    ejections: [],
    rebuilds: [],
    runs: [
      { mergedAt: null, discardedAt: 20 * M, attempts: [attempt(10, 10)] },
      { mergedAt: null, discardedAt: 20 * M, attempts: [attempt(10, 11)] },
      { mergedAt: null, discardedAt: null, attempts: [attempt(20, 10)] },
      { mergedAt: null, discardedAt: null, attempts: [attempt(20, 11)] },
      { mergedAt: null, discardedAt: null, attempts: [attempt(9, 3), attempt(12, 8)] },
    ],
  };
  const b = botMetrics(result);
  assert.equal(b.runs, 5);
  assert.equal(b.verdictRuns, 3);
  assert.equal(b.verdictRunsNotMerged, 3);
  assert.equal(b.runHours, 48 / 60);
});

test('a failed attempt and its successful retry count separately under one run', () => {
  const result = {
    window: { from: 0, to: 40 * M },
    merges: [{ pr: 104, t: 30 * M, labelAt: null }],
    ejections: [],
    rebuilds: [],
    runs: [{
      runId: 1,
      mergedAt: 30 * M,
      discardedAt: null,
      attempts: [
        { startedAt: 0, outcome: { verdict: 'failure', basis: 'recorded', durationMs: 10 * M } },
        { startedAt: 20 * M, outcome: { verdict: 'success', basis: 'repeat', durationMs: 10 * M } },
      ],
    }],
  };
  const b = botMetrics(result);
  assert.equal(b.runs, 2);
  assert.equal(b.verdictRuns, 2);
  assert.equal(b.verdictRunsNotMerged, 1);
  assert.equal(b.runsNotMerged, 1);
  assert.equal(b.runsPerMerge, 2);
  assert.equal(b.runHours, 20 / 60, 'wall time excludes the gap between attempts');
  assert.deepEqual(b.runBasis, { recorded: 1, repeat: 1 });
});

test('the recorded week reproduces the PR #12251 counts (129 failed queue runs, 51 late-changeset false positives)', async () => {
  const { readTimeline } = await import('./lib/timeline-io.mjs');
  const week = readTimeline(new URL('../../apps/queue-bot/test/replay/week-2026-11-24.json.gz', import.meta.url).pathname);
  const m = mergifyMetrics(week);
  assert.equal(m.failedAttempts, 129);
  assert.equal(m.lateChangesetFp.length, 51);
  assert.equal(new Set(m.lateChangesetFp.map((a) => a.draft)).size, 27);
  assert.equal(m.merges, 276);
});
