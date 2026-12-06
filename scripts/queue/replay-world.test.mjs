/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Timeline → queue-bot PrState (build plan C-10), on the hand-built
// apps/queue-bot/test/replay/mini-timeline.json.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { checkStateAt, headAt, labelsAt, prStateAt, queueLabelTime, unresolvedAt } from './lib/replay-world.mjs';

const TL = JSON.parse(readFileSync(new URL('../../apps/queue-bot/test/replay/mini-timeline.json', import.meta.url), 'utf8'));
const T0 = TL.window.from;
const M = 60_000;
const pr = (n) => TL.prs.find((p) => p.number === n);

test('checkStateAt: missing before start, pending while running, conclusion once done', () => {
  const c = { startedAt: 10, completedAt: 20, conclusion: 'failure' };
  assert.equal(checkStateAt(c, 5), 'missing');
  assert.equal(checkStateAt(c, 10), 'pending');
  assert.equal(checkStateAt(c, 20), 'failure');
  assert.equal(checkStateAt(undefined, 20), 'missing');
});

test('labels and the label → merge clock start', () => {
  const p = {
    labels: [
      { t: 1, label: 'mergify-trial', add: true },
      { t: 2, label: 'queue', add: true },
      { t: 3, label: 'mergify-trial', add: false },
      { t: 4, label: 'queue', add: false },
      { t: 5, label: 'queue', add: true },
      { t: 6, label: 'queue:hold', add: true },
    ],
  };
  assert.deepEqual(labelsAt(p, 2), ['mergify-trial', 'queue']);
  assert.deepEqual(labelsAt(p, 6), ['queue', 'queue:hold']);
  assert.equal(queueLabelTime(p, 3), 1, 'still labelled through the second queue label');
  assert.equal(queueLabelTime(p, 4), null);
  assert.equal(queueLabelTime(p, 9), 5);
});

test('headAt follows pushes; before the first push it is the first head', () => {
  const p = pr(103);
  assert.equal(headAt(p, T0 - 10 * M).sha, p.heads[0].sha);
  assert.equal(headAt(p, T0 + 179 * M).sha, p.heads[0].sha);
  assert.equal(headAt(p, T0 + 180 * M).sha, p.heads[1].sha);
});

test('prStateAt reproduces readiness inputs at a moment', () => {
  const s = prStateAt(pr(101), T0 + 10 * M);
  assert.deepEqual(s.labels, ['mergify-trial']);
  assert.equal(s.mergeable, 'blocked');
  assert.equal(s.checks.CLA, 'success');
  assert.equal(s.reviewPostedAtHead, true);
  assert.equal(s.unresolvedThreads, 0);

  // Just after a push, the head's checks have not reported yet.
  const c2 = prStateAt(pr(103), T0 + 180 * M);
  assert.equal(c2.headSha, pr(103).heads[1].sha);
  assert.equal(c2.checks['PR review signal'], 'missing');
  assert.equal(c2.reviewPostedAtHead, false);
  assert.equal(prStateAt(pr(103), T0 + 186 * M).reviewPostedAtHead, true);

  // Draft until +60 min, one thread open +5..+90 min.
  const e = pr(105);
  assert.equal(prStateAt(e, T0 + 30 * M).draft, true);
  assert.equal(prStateAt(e, T0 + 60 * M).draft, false);
  assert.equal(unresolvedAt(e, T0 + 89 * M), 1);
  assert.equal(unresolvedAt(e, T0 + 90 * M), 0);
});

test('prStateAt is null outside the PR lifetime and honours the review-posted fallback', () => {
  assert.equal(prStateAt(pr(101), T0 - 61 * M), null, 'not yet created');
  assert.notEqual(prStateAt(pr(101), T0 + 70 * M), null, 'Mergify merged it, but in the replay only the bot merges');
  assert.equal(prStateAt(pr(101), T0 + 70 * M, { mergedStaysOpen: false }), null);
  const p = structuredClone(pr(101));
  delete p.heads[0].checks['Review posted'];
  assert.equal(prStateAt(p, T0 + 10 * M).reviewPostedAtHead, true);
  assert.equal(prStateAt(p, T0 + 10 * M, { reviewPostedFallback: false }).reviewPostedAtHead, false);
});
