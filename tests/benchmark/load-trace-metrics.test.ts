/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { metricsFromLoadTrace, type LoadTraceSnapshotJson } from './load-trace-metrics.js';

function snapshot(spans: LoadTraceSnapshotJson['spans']): LoadTraceSnapshotJson {
  return { loadId: 'benchmark-load', attrs: {}, start: 100, end: 500, spans };
}

test('PR #13126: first batch wait uses the normal pool epoch when its span exists', () => {
  const metrics = metricsFromLoadTrace(snapshot([
    { name: 'geometry.pool', thread: 'main', start: 200, end: null },
    { name: 'geometry.firstBatch', thread: 'main', start: 320, end: 350 },
    { name: 'geometry.fastPathClaim', thread: 'main', start: 110, end: 120 },
    { name: 'geometry.fastPathFirstBatch', thread: 'main', start: 380, end: 390 },
  ]));
  assert.equal(metrics.firstBatchWaitMs, 150);
});

test('PR #13126: first batch wait uses claim to first received batch without a load pool span', () => {
  const metrics = metricsFromLoadTrace(snapshot([
    { name: 'geometry.fastPathClaim', thread: 'main', start: 120, end: 140 },
    { name: 'geometry.fastPathFirstBatch', thread: 'main', start: 310, end: 330 },
  ]));
  assert.equal(metrics.firstBatchWaitMs, 190);
});

test('PR #13126: an observed pool with a missing first-batch span stays unmeasured', () => {
  const metrics = metricsFromLoadTrace(snapshot([
    { name: 'geometry.pool', thread: 'main', start: 200, end: null },
    { name: 'geometry.fastPathClaim', thread: 'main', start: 100, end: 110 },
    { name: 'geometry.fastPathFirstBatch', thread: 'main', start: 300, end: 310 },
  ]));
  assert.equal(metrics.firstBatchWaitMs, undefined);
});
