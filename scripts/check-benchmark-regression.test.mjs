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

const checkerPath = fileURLToPath(new URL('./check-benchmark-regression.js', import.meta.url));
const metricNames = [
  'firstBatchWaitMs',
  'firstVisibleGeometryMs',
  'streamCompleteMs',
  'spatialReadyMs',
  'metadataCompleteMs',
  'totalWallClockMs',
];

function metrics(firstBatchWaitMs = 100) {
  return Object.fromEntries(metricNames.map((name) => [name, name === 'firstBatchWaitMs' ? firstBatchWaitMs : 100]));
}

function invokeChecker({ current, baseline, advisory = true, markdown = false }) {
  const root = mkdtempSync(join(tmpdir(), 'ifc-benchmark-check-'));
  const resultsDir = join(root, 'results');
  mkdirSync(resultsDir);
  const baselinePath = join(root, 'baseline.json');
  const reportPath = join(root, 'report.md');
  writeFileSync(baselinePath, JSON.stringify({ 'sample.ifc': baseline }));
  writeFileSync(join(resultsDir, 'viewer-sample.json'), JSON.stringify(current));
  const args = [checkerPath, ...(advisory ? ['--advisory'] : []), ...(markdown ? ['--markdown', reportPath] : [])];
  const result = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    env: { ...process.env, BENCHMARK_BASELINE: baselinePath, BENCHMARK_RESULTS_DIR: resultsDir },
  });
  const report = markdown ? readFileSync(reportPath, 'utf8') : '';
  rmSync(root, { recursive: true, force: true });
  return { ...result, output: `${result.stdout}${result.stderr}`, report };
}

function baseline() {
  return {
    timestamp: '2026-07-01T00:00:00.000Z',
    environment: 'github-actions ubuntu-latest',
    metrics: metrics(),
  };
}

function current(firstBatchWaitMs, firstBatchWaitSource) {
  return {
    file: 'sample.ifc',
    environment: { uploadMode: 'timed' },
    metrics: metrics(firstBatchWaitMs),
    firstBatchWaitSource,
  };
}

test('PR #13126: route mismatch is partial, named in markdown, and fails non-advisory mode', () => {
  const result = invokeChecker({
    current: current(125, 'fast-path-claim'),
    baseline: baseline(), // Legacy baseline has no source and defaults to geometry-pool.
    advisory: false,
    markdown: true,
  });
  assert.equal(result.status, 1);
  // @source-text-assertion-ok the checker's stdout and the report it writes are the artefact under test, not source text.
  assert.match(result.output, /Partial verdict/);
  // @source-text-assertion-ok the checker's stdout and the report it writes are the artefact under test, not source text.
  assert.match(result.output, /first-batch timing\(s\) had a different route/);
  // @source-text-assertion-ok the checker's stdout and the report it writes are the artefact under test, not source text.
  assert.match(result.output, /No complete verdict/);
  assert.doesNotMatch(result.output, /No threshold regressions detected\./);
  // @source-text-assertion-ok the checker's stdout and the report it writes are the artefact under test, not source text.
  assert.match(result.report, /fast-path-claim \/ geometry-pool/);
  // @source-text-assertion-ok the checker's stdout and the report it writes are the artefact under test, not source text.
  assert.match(result.report, /NOT compared: .*first-batch timing/);
});

test('PR #13126: a legitimate no-pool result is N/A and does not trip lost-metric handling', () => {
  const result = invokeChecker({
    current: current(null, 'not-applicable'),
    baseline: baseline(),
    markdown: true,
  });
  assert.equal(result.status, 0);
  // @source-text-assertion-ok the checker's stdout and the report it writes are the artefact under test, not source text.
  assert.match(result.output, /firstBatchWaitMs: N\/A \(this load used no worker pool\)/);
  assert.doesNotMatch(result.output, /not produced by this run/);
  // @source-text-assertion-ok the checker's stdout and the report it writes are the artefact under test, not source text.
  assert.match(result.report, /\| firstBatchWaitMs \| N\/A \|/);
});

test('PR #13126: a missing comparable pool timing remains a hard lost-metric fault', () => {
  const result = invokeChecker({
    current: current(null, null),
    baseline: baseline(),
  });
  assert.equal(result.status, 1);
  // @source-text-assertion-ok the checker's stdout and the report it writes are the artefact under test, not source text.
  assert.match(result.output, /metric\(s\) the BASELINE had are not produced by this run/);
  // @source-text-assertion-ok the checker's stdout and the report it writes are the artefact under test, not source text.
  assert.match(result.output, /sample\.ifc :: firstBatchWaitMs/);
});

test('PR #13126: a baseline that never recorded the first-batch timing is not a route mismatch', () => {
  const { firstBatchWaitMs: _dropped, ...partialMetrics } = metrics();
  const result = invokeChecker({
    current: current(125, 'fast-path-claim'),
    baseline: { ...baseline(), metrics: partialMetrics },
  });
  assert.doesNotMatch(result.output, /had a different route/);
});
