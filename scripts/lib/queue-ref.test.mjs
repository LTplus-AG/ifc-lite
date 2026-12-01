/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { QUEUE_REF_PREFIXES, isQueueRef, queueRefExpression } from './queue-ref.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('the prefix list is exactly Mergify\'s and the queue bot\'s', () => {
  assert.deepEqual(QUEUE_REF_PREFIXES, ['mergify/merge-queue/', 'queue/']);
});

test('isQueueRef accepts both prefixes and nothing else', () => {
  for (const ok of ['mergify/merge-queue/abc123', 'queue/main/42', 'queue/x']) assert.equal(isQueueRef(ok), true, ok);
  for (const no of ['main', 'fix/queue/x', 'fix/mergify/merge-queue/x', 'queue', 'mergify/merge-queue', 'queued/x', '', null, undefined]) {
    assert.equal(isQueueRef(no), false, String(no));
  }
});

test('isQueueRef ignores case, like Actions startsWith', () => {
  // Actions `startsWith` is case-insensitive, so `Queue/x` is a batch in the
  // workflows; the JS lane decision must reach the same verdict.
  for (const ok of ['Queue/x', 'QUEUE/main/1', 'Mergify/Merge-Queue/abc']) assert.equal(isQueueRef(ok), true, ok);
  assert.equal(isQueueRef('queue/x'), true);
});

test('queueRefExpression spells both prefixes for a workflow', () => {
  assert.equal(
    queueRefExpression('github.head_ref'),
    "(startsWith(github.head_ref, 'mergify/merge-queue/') || startsWith(github.head_ref, 'queue/'))",
  );
});

test('every workflow that names the Mergify prefix names the queue/ prefix on the same ref', () => {
  // Exact per-file counts of paired guards: a guard dropped (or added) in any
  // workflow fails here, not only an unpaired prefix.
  const expected = {
    'claude-review.yml': 1,
    'issue-queue.yml': 1,
    'pr-agent-review.yml': 2,
    'pr-review-signal.yml': 1,
    'pr-risk-label.yml': 1,
    'pr-unresolved-threads.yml': 1,
    'test.yml': 7,
  };
  const dir = join(ROOT, '.github', 'workflows');
  const seen = {};
  for (const f of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
      for (const m of line.matchAll(/startsWith\(([^,()]+), 'mergify\/merge-queue\/'\)/g)) {
        seen[f] = (seen[f] ?? 0) + 1;
        assert.ok(line.includes(`startsWith(${m[1]}, 'queue/')`), `${f}: ${line.trim()}`);
      }
    }
  }
  assert.deepEqual(seen, expected);
});
