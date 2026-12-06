/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractFirstGeometryBreakdown,
  formatBreakdownMarkdown,
  median,
  summarizeSamples,
} from './first-geometry-breakdown.mjs';

function sampleTrace(overrides = {}) {
  const t0 = 1000;
  return {
    loadId: 'load-1',
    attrs: { loadPath: 'wasm', workerCount: 4 },
    start: t0,
    end: t0 + 1800,
    spans: [
      { name: 'file.read', thread: 'main', start: t0 + 10, end: t0 + 35 },
      { name: 'engine.init', thread: 'main', start: t0 + 45, end: t0 + 165 },
      { name: 'geometry.pool', thread: 'main', start: t0 + 180, end: t0 + 1200 },
      { name: 'geometry.workerReady', thread: 'main', start: t0 + 250, end: t0 + 250, attrs: { worker: 0 } },
      { name: 'geometry.workerReady', thread: 'main', start: t0 + 310, end: t0 + 310, attrs: { worker: 3 } },
      { name: 'geometry.shardScan', thread: 'main', start: t0 + 190, end: t0 + 440 },
      { name: 'shard.stitch', thread: 'main', start: t0 + 440, end: t0 + 460 },
      { name: 'geometry.entityIndex', thread: 'main', start: t0 + 465, end: t0 + 465, milestone: true },
      { name: 'prepass.styles', thread: 'main', start: t0 + 540, end: t0 + 540, milestone: true },
      { name: 'worker.sourceInstall', thread: 'geom-0', start: t0 + 260, end: t0 + 320 },
      { name: 'worker.batch.wasm', thread: 'geom-0', start: t0 + 550, end: t0 + 670 },
      { name: 'worker.batch.collect', thread: 'geom-0', start: t0 + 670, end: t0 + 685 },
      { name: 'worker.batch.post', thread: 'geom-0', start: t0 + 685, end: t0 + 690 },
      { name: 'geometry.firstBatch', thread: 'main', start: t0 + 700, end: t0 + 700, milestone: true },
      { name: 'geometry.firstAppend', thread: 'main', start: t0 + 715, end: t0 + 715, milestone: true },
      { name: 'stream.queue', thread: 'main', start: t0 + 720, end: t0 + 725 },
      { name: 'camera.fit', thread: 'main', start: t0 + 726, end: t0 + 730 },
      { name: 'scene.flushPending', thread: 'main', start: t0 + 740, end: t0 + 790 },
      { name: 'geometry.firstVisible', thread: 'main', start: t0 + 800, end: t0 + 800, milestone: true },
      { name: 'prepass.complete', thread: 'main', start: t0 + 600, end: t0 + 600, milestone: true },
      { name: 'geometry.streamComplete', thread: 'main', start: t0 + 1200, end: t0 + 1200, milestone: true },
      { name: 'parser.start', thread: 'main', start: t0 + 170, end: t0 + 170, milestone: true },
      { name: 'parser.spatialReady', thread: 'main', start: t0 + 900, end: t0 + 900, milestone: true },
      { name: 'parser.complete', thread: 'main', start: t0 + 1500, end: t0 + 1500, milestone: true },
      { name: 'scene.finalize', thread: 'main', start: t0 + 1250, end: t0 + 1350 },
    ],
    ...overrides,
  };
}

describe('first-geometry-breakdown', () => {
  it('computes medians accurately for odd and even sample counts', () => {
    assert.equal(median([30, 10, 20]), 20);
    assert.equal(median([40, 10, 20, 30]), 25);
    assert.equal(median([null, undefined, Number.NaN]), null);
  });

  it('extracts click-to-first-pixel slices and WebGPU present time from a load trace', () => {
    const breakdown = extractFirstGeometryBreakdown(sampleTrace(), {
      pickAt: 988,
      presentTimes: [1200, 1730, 1795, 1850],
      wasmResource: { fetchStart: 1005, responseEnd: 1117.4, duration: 112.4, transferSize: 3_500_000 },
      gpuInit: {
        adapterCalls: [{ start: 1020, end: 1035 }],
        deviceCalls: [{ start: 1035, end: 1042 }],
        pipelineCalls: [{ start: 1042, end: 1120 }, { start: 1120, end: 1150 }],
      },
      firstBatchMeshes: 42,
      totalBatches: 8,
      totalMeshes: 317,
    });

    assert.equal(breakdown.pickToLoadStartMs, 12);
    assert.equal(breakdown.fileReadMs, 25);
    assert.equal(breakdown.engineInitMs, 120);
    assert.equal(breakdown.poolStartMs, 180);
    assert.equal(breakdown.workerBootMs, 130);
    assert.equal(breakdown.shardScanMs, 250);
    assert.equal(breakdown.shardStitchMs, 20);
    assert.equal(breakdown.firstBatchWaitMs, 520);
    assert.equal(breakdown.firstBatchAtMs, 700);
    assert.equal(breakdown.firstWorkerWasmMs, 120);
    assert.equal(breakdown.firstGpuUploadMs, 50);
    assert.equal(breakdown.firstVisibleGeometryMs, 800);
    // 1730 precedes scene.flushPending.start (1740), so 1795 is the first presented frame.
    assert.equal(breakdown.firstPresentedFrameMs, 795);
    assert.equal(breakdown.slicePrePoolMs, 180);
    assert.equal(breakdown.slicePoolToEntityIndexMs, 285);
    assert.equal(breakdown.sliceEntityIndexToStylesMs, 75);
    assert.equal(breakdown.sliceStylesToFirstBatchMs, 160);
    assert.equal(breakdown.sliceFirstBatchToAppendMs, 15);
    assert.equal(breakdown.sliceAppendToFirstVisibleMs, 85);
    assert.equal(breakdown.sliceAppendToFirstGpuUploadMs, 75);
    assert.equal(breakdown.sliceGpuUploadToPresentMs, 5);
    assert.equal(breakdown.wasmFetchMs, 112.4);
    assert.equal(breakdown.gpuAdapterMs, 15);
    assert.equal(breakdown.gpuDeviceMs, 7);
    assert.equal(breakdown.gpuPipelinesMs, 108);
    assert.equal(breakdown.gpuPipelineCount, 2);
    assert.equal(breakdown.totalMeshes, 317);
  });

  it('summarizes interleaved A/B rounds with medians and speedup ratios', () => {
    const baseA = extractFirstGeometryBreakdown(sampleTrace(), { totalMeshes: 317 });
    const fastTrace = sampleTrace({
      spans: sampleTrace().spans.map((sp) => (sp.name === 'geometry.firstVisible' ? { ...sp, start: 1160, end: 1160 } : sp)),
    });
    const branchA = extractFirstGeometryBreakdown(fastTrace, { totalMeshes: 317 });

    const summary = summarizeSamples([
      { scenario: 'cold-fzk', side: 'base', ok: true, breakdown: baseA, outputIdentity: 'sig=abc' },
      { scenario: 'cold-fzk', side: 'branch', ok: true, breakdown: branchA, outputIdentity: 'sig=abc' },
      { scenario: 'cold-fzk', side: 'branch', ok: false, breakdown: null },
    ]);

    assert.equal(summary.scenarios['cold-fzk'].sides.base.medians.firstVisibleGeometryMs, 800);
    assert.equal(summary.scenarios['cold-fzk'].sides.branch.medians.firstVisibleGeometryMs, 160);
    assert.equal(summary.scenarios['cold-fzk'].sides.branch.failed, 1);
    assert.equal(summary.scenarios['cold-fzk'].comparison.firstVisibleGeometryMs.speedup, 5);

    const md = formatBreakdownMarkdown(summary);
    assert.match(md, /Scenario: cold-fzk/);
    assert.match(md, /5x/);
  });
});
