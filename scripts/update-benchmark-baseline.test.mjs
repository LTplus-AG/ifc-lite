/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const updaterPath = fileURLToPath(new URL('./update-benchmark-baseline.mjs', import.meta.url));

test('PR #13126: baseline update preserves no-pool timings and infers legacy pool provenance', () => {
  const root = mkdtempSync(join(tmpdir(), 'ifc-benchmark-baseline-'));
  const resultsDir = join(root, 'results');
  mkdirSync(resultsDir);
  const baselinePath = join(root, 'baseline.json');
  const baseline = {
    'old-pool.ifc': { timestamp: '2026-07-01T00:00:00.000Z', metrics: { firstBatchWaitMs: 100 } },
    'new-no-pool.ifc': { timestamp: '2026-07-01T00:00:00.000Z', metrics: { totalWallClockMs: 500 } },
  };
  writeFileSync(baselinePath, JSON.stringify(baseline));
  const results = [
    {
      file: 'old-pool.ifc',
      timestamp: '2026-12-08T00:00:00.000Z',
      environment: { uploadMode: 'timed' },
      firstBatchWaitSource: 'not-applicable',
      metrics: { firstBatchWaitMs: null, totalWallClockMs: 450 },
    },
    {
      file: 'new-no-pool.ifc',
      timestamp: '2026-12-08T00:00:00.000Z',
      environment: { uploadMode: 'timed' },
      firstBatchWaitSource: 'not-applicable',
      metrics: { firstBatchWaitMs: null, totalWallClockMs: 450 },
    },
    {
      file: 'legacy-pool.ifc',
      timestamp: '2026-12-08T00:00:00.000Z',
      environment: { uploadMode: 'timed' },
      metrics: { firstBatchWaitMs: 125, totalWallClockMs: 450 },
    },
    {
      file: 'legacy-null-pool.ifc',
      timestamp: '2026-12-08T00:00:00.000Z',
      environment: { uploadMode: 'timed' },
      firstBatchWaitSource: null,
      metrics: { firstBatchWaitMs: 130, totalWallClockMs: 450 },
    },
  ];
  for (const [index, result] of results.entries()) {
    writeFileSync(join(resultsDir, `viewer-${index}.json`), JSON.stringify(result));
  }

  const run = spawnSync(process.execPath, [updaterPath], {
    encoding: 'utf8',
    env: { ...process.env, BENCHMARK_BASELINE: baselinePath, BENCHMARK_RESULTS_DIR: resultsDir },
  });
  assert.equal(run.status, 0, run.stderr);
  const updated = JSON.parse(readFileSync(baselinePath, 'utf8'));
  assert.equal(updated['legacy-pool.ifc'].metrics.firstBatchWaitMs, 125);
  assert.equal(updated['legacy-pool.ifc'].firstBatchWaitSource, 'geometry-pool');
  assert.equal(updated['legacy-null-pool.ifc'].metrics.firstBatchWaitMs, 130);
  assert.equal(updated['legacy-null-pool.ifc'].firstBatchWaitSource, 'geometry-pool');
  assert.equal(updated['old-pool.ifc'].metrics.firstBatchWaitMs, 100);
  assert.equal(updated['old-pool.ifc'].firstBatchWaitSource, 'geometry-pool');
  assert.equal(updated['new-no-pool.ifc'].metrics.firstBatchWaitMs, undefined);
  assert.equal(updated['new-no-pool.ifc'].firstBatchWaitSource, 'not-applicable');
  for (const entry of Object.values(updated)) {
    assert.ok(!(typeof entry.metrics.firstBatchWaitMs === 'number' && entry.firstBatchWaitSource === null));
  }
  rmSync(root, { recursive: true, force: true });
});
