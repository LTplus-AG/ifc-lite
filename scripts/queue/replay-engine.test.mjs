/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The replay engine driving the real queue-bot core (build plan C-10) over
// the hand-built mini timeline.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { classifierFor, loadCoreAndPolicy } from './lib/load-core.mjs';
import { replay } from './lib/replay-engine.mjs';
import { divergences, renderReport } from './lib/replay-report.mjs';

const TL = JSON.parse(readFileSync(new URL('../../apps/queue-bot/test/replay/mini-timeline.json', import.meta.url), 'utf8'));
const T0 = TL.window.from;
const M = 60_000;
const { core, policy } = await loadCoreAndPolicy();
const result = replay(TL, core, policy, { parallel: 2 });
const mergedAt = (n) => result.merges.find((m) => m.pr === n)?.t ?? null;

test('every merge is a tested batch: one run per merge, merged after its run settled', () => {
  for (const m of result.merges) {
    const run = result.runs.find((r) => r.pr === m.pr && r.mergedAt === m.t);
    assert.ok(run, `#${m.pr} merged from a run`);
    const { startedAt, outcome } = run.attempts.at(-1);
    assert.equal(outcome.verdict, 'success');
    assert.ok(m.t >= startedAt + outcome.durationMs);
  }
});

test('#101 merges once its recorded 40-minute green run settles', () => {
  // Labelled at +10, admitted and built on the next ticks, green 40 min later.
  const t = mergedAt(101);
  assert.ok(t >= T0 + 50 * M && t <= T0 + 54 * M, `merged at +${(t - T0) / M} min`);
});

test('#102 is not ejected for the late-changeset false positive and merges earlier than Mergify did', () => {
  assert.ok(!result.ejections.some((e) => e.pr === 102));
  assert.ok(mergedAt(102) < T0 + 125 * M);
});

test('#103 is ejected by the default decision for a logless failure at c1 and merges at c2', () => {
  const e = result.ejections.find((x) => x.pr === 103);
  assert.deepEqual([e.reason, e.cls], ['ci-failure', 'unknown']);
  assert.ok(mergedAt(103) > T0 + 186 * M, 'only after the new head and its checks');
});

test('#104 fails a setup step while stacked on #103, is not judged until #103 settles, and merges the same head', () => {
  // A stacked batch contains the PR below it, so its failure is judged only once
  // the batch below has passed. #103 failed instead, which dropped #104's batch
  // unjudged: no rerun, no ejection, and the rebuild on main went green.
  const [stacked, rebuilt] = result.runs.filter((r) => r.pr === 104);
  assert.equal(stacked.stackDepth, 1);
  assert.deepEqual(stacked.attempts.map(({ outcome }) => outcome.verdict), ['failure']);
  assert.ok(stacked.discardedAt !== null && stacked.mergedAt === null);
  assert.equal(rebuilt.stackDepth, 0);
  assert.equal(rebuilt.headSha, stacked.headSha);
  assert.ok(rebuilt.mergedAt !== null);
  assert.equal(rebuilt.mergedAt, mergedAt(104));
  assert.ok(!result.ejections.some((e) => e.pr === 104));
});

test('#105 waits for undraft and its thread, then merges on an assumed green run', () => {
  const run = result.runs.find((r) => r.pr === 105);
  assert.ok(run.startedAt >= T0 + 90 * M);
  assert.equal(run.attempts[0].outcome.basis, 'no-record');
  assert.ok(mergedAt(105) !== null);
});

test('never more than `parallel` batches testing at once', () => {
  for (const r of result.runs) {
    const end = r.mergedAt ?? r.discardedAt ?? Infinity;
    const overlapping = result.runs.filter((o) => o.startedAt <= r.startedAt && (o.mergedAt ?? o.discardedAt ?? Infinity) > r.startedAt);
    assert.ok(overlapping.length <= 2, `${overlapping.length} batches at +${(r.startedAt - T0) / M} min`);
    assert.ok(end >= r.startedAt);
  }
});

test('divergence classes and the report', () => {
  const { markdown, mergify, rows } = renderReport(TL, result, { classify: classifierFor(core, policy) });
  const cls = Object.fromEntries(divergences(TL, result, mergify).map((r) => [r.pr, r.cls]));
  assert.equal(cls[102], 'earlier: Mergify ejected it on a late-changeset false positive');
  assert.equal(result.ejections.find((e) => e.pr === 103).retriedGreen, false);
  assert.equal(cls[103], 'bot merged, Mergify did not merge in window');
  assert.equal(rows.length, 5);
  assert.match(markdown, /\| Runs per merge \| 2\.00 \|/);
  assert.match(markdown, /own-failure \(infra\) 1/);
});
