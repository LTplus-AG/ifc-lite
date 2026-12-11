/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { collectCorrectnessDigest, comparePngsInPage } from './reopen-benchmark-probes.mjs';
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

  it('#12981 rejects fixture lists that would run zero samples', () => {
    for (const fixtures of ['', ' ', ', ,']) {
      assert.throws(() => parseArgs(['--fixtures', fixtures]), /Invalid --fixtures/);
    }
  });

  it('#12981 requires an operand for every value-taking option', () => {
    for (const flag of ['--fixtures', '--iters', '--dist', '--dist-a', '--dist-b',
      '--port', '--out', '--timeout-ms', '--query', '--max-pixel-diff-pct']) {
      for (const rest of [[], ['--offline'], ['--unknown'], ['-h']]) {
        assert.throws(() => parseArgs([flag, ...rest]), { message: new RegExp(flag) });
      }
    }
    assert.equal(parseArgs(['--out', '-report.json', '--offline']).out, '-report.json');
    assert.equal(parseArgs(['--out', './--report.json', '--offline']).offline, true);
  });
});

function passingSample() {
  return {
    cold: { interactiveMs: 500 },
    reopen: { interactiveMs: 120, loadPath: 'cache', cacheTier: 'opfs', snapshotAdopted: true },
    correctness: {
      entityCountMatch: true, spatialNodeCountMatch: true, storeysMatch: true, pickMatch: true,
      sampledGuidsChecked: 20, propMismatches: 0, pixelDiffCount: 0, pixelDiffPct: 0,
      pixelMeanAbsDiff: 0, projectionMaxAbsDiff: 0, reopenCrossOriginIsolated: true,
    },
  };
}

function evaluateInPage(globals) {
  return {
    evaluate: (fn, arg) => runInNewContext(`(${fn})`, globals)(arg),
  };
}

describe('reopen-benchmark correctness parity', () => {
  it('requires at least one sampled property GUID to be checked before passing parity', () => {
    const opts = { query: '', maxPixelDiffPct: 0, offline: false };
    const sample = passingSample();
    assert.equal(evaluateSamplePass(sample, opts), true);
    sample.correctness.sampledGuidsChecked = 0;
    assert.equal(evaluateSamplePass(sample, opts), false);
  });

  it('#12981 samples a populated property set even on the last of 120 GUIDs', async () => {
    const ids = Array.from({ length: 120 }, (_, index) => index + 1);
    let status = 'Opened';
    const page = evaluateInPage({
      __ifc_lite_viewer_store__: { getState: () => ({
        ifcDataStore: {
          entities: { count: ids.length, globalId: ids, expressId: ids },
          strings: new Map(ids.map(id => [id, `guid-${id}`])),
          getProperties: id => id === 120 ? [{ name: 'Pset', properties: [{ name: 'Status', value: status }] }] : [],
        },
      }) },
    });
    const cold = await collectCorrectnessDigest(page);
    assert.deepEqual(Array.from(cold.sampledGuids), ['guid-120']);

    status = 'Changed';
    const reopen = await collectCorrectnessDigest(page, cold.sampledGuids);
    assert.notEqual(reopen.propHashes['guid-120'], cold.propHashes['guid-120']);
  });

  it('#12981 gates on the unrounded percentage of changed pixels', async () => {
    const width = 1280, height = 720;
    const cold = new Uint8ClampedArray(width * height * 4);
    const reopen = cold.slice();
    for (let i = 0; i < 40; i++) reopen[i * 4] = 1;
    const page = evaluateInPage({
      atob, Blob,
      createImageBitmap: async blob => ({
        width, height, data: new Uint8Array(await blob.arrayBuffer())[0] === 0 ? cold : reopen,
        close() {},
      }),
      OffscreenCanvas: class {
        getContext() {
          let data;
          return { drawImage: image => { data = image.data; }, getImageData: () => ({ data }) };
        }
      },
    });
    const diff = await comparePngsInPage(page, Buffer.of(0), Buffer.of(1));
    const sample = passingSample();
    sample.correctness.pixelDiffCount = diff.diffPixels;
    sample.correctness.pixelDiffPct = diff.diffPct;
    sample.correctness.pixelMeanAbsDiff = diff.meanAbsDiff;
    const opts = { query: '', offline: false };
    assert.equal(diff.diffPixels, 40);
    assert.equal(evaluateSamplePass(sample, { ...opts, maxPixelDiffPct: 0.001 }), false);
    assert.equal(evaluateSamplePass(sample, { ...opts, maxPixelDiffPct: 0.005 }), true);
  });
});
