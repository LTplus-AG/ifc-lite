/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSamplePass, parseArgs } from './reopen-benchmark.mjs';

describe('reopen-benchmark CLI argument parser', () => {
  it('parses dist, fixture list, runs, offline mode, and query flags', () => {
    const opts = parseArgs([
      '--dist', '/tmp/custom-viewer-dist',
      '--iters', '5',
      '--offline',
      '--query', 'perf.opfsCache=0',
      '--fixtures', 'tests/models/ara3d/AC20-FZK-Haus.ifc',
      '--out', '/tmp/report.json',
    ]);
    assert.equal(opts.dist, '/tmp/custom-viewer-dist');
    assert.equal(opts.iters, 5);
    assert.equal(opts.offline, true);
    assert.equal(opts.query, 'perf.opfsCache=0');
    assert.deepEqual(opts.fixtures, ['tests/models/ara3d/AC20-FZK-Haus.ifc']);
    assert.equal(opts.out, '/tmp/report.json');
  });

  it('rejects unknown CLI flags and invalid numeric bounds', () => {
    assert.throws(() => parseArgs(['--bogus']), /Unknown argument/);
    for (const bad of [['--iters', 'NaN'], ['--iters', '0'], ['--iters', '-2'], ['--iters', '1.5']]) {
      assert.throws(() => parseArgs(bad), /Invalid --iters/);
    }
    assert.throws(() => parseArgs(['--port', 'abc']), /Invalid --port/);
    assert.throws(() => parseArgs(['--timeout-ms', '0']), /Invalid --timeout-ms/);
    assert.throws(() => parseArgs(['--dist-a', '/tmp/a']), /both --dist-a and --dist-b/);
    assert.throws(() => parseArgs(['--dist-b', '/tmp/b']), /both --dist-a and --dist-b/);
    assert.throws(() => parseArgs(['--max-pixel-diff-pct', '-1']), /Invalid --max-pixel-diff-pct/);
    assert.equal(parseArgs(['--max-pixel-diff-pct', '0.05']).maxPixelDiffPct, 0.05);
  });

  it('requires at least one sampled property GUID to be checked before passing parity', () => {
    const opts = { query: '', maxPixelDiffPct: 0, offline: false };
    const sample = {
      cold: { interactiveMs: 500 },
      reopen: { interactiveMs: 120, loadPath: 'cache', cacheTier: 'opfs', snapshotAdopted: true },
      correctness: {
        entityCountMatch: true, spatialNodeCountMatch: true, storeysMatch: true, pickMatch: true,
        sampledGuidsChecked: 20, propMismatches: 0, pixelDiffCount: 0, pixelDiffPct: 0,
        pixelMeanAbsDiff: 0, projectionMaxAbsDiff: 0, reopenCrossOriginIsolated: true,
      },
    };
    assert.equal(evaluateSamplePass(sample, opts), true);
    assert.equal(evaluateSamplePass({ ...sample, correctness: { ...sample.correctness, sampledGuidsChecked: 0 } }, opts), false);
  });
});
