/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cooperative yielding and abort cancellation in `usePlanCutDrawing` (#13104).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { cleanup, render, renderCommits, waitFor } from '@/test/render.js';
import { notifyReleasedGeometryMetadataChanged } from '@/lib/geometry-backing/released-geometry-metadata';
import { releaseCpuMeshBuffers } from '@/lib/geometry-cpu-release';
import { loadDrawing2DHeavy } from '@/lib/drawing/load-drawing-2d-heavy';
import { usePlanCutDrawing, type PlanCutRequest, type PlanCutResult } from './usePlanCut';

const { Drawing2DGenerator } = await loadDrawing2DHeavy();

afterEach(() => {
  cleanup();
});

function cutBoxMesh(expressId: number, xOffset: number): MeshData {
  const x0 = xOffset;
  const x1 = xOffset + 0.5;
  const y0 = 0;
  const y1 = 2.4;
  const z0 = 0;
  const z1 = 0.3;
  const positions = new Float32Array([
    x0, y0, z0,
    x1, y0, z0,
    x1, y1, z0,
    x0, y1, z0,
    x0, y0, z1,
    x1, y0, z1,
    x1, y1, z1,
    x0, y1, z1,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ]);
  return {
    expressId,
    ifcType: 'IfcWall',
    modelIndex: 0,
    positions,
    normals: new Float32Array(positions.length),
    indices,
    color: [1, 1, 1, 1],
  };
}

function Harness({ request, onResult }: { request: PlanCutRequest | null; onResult: (res: PlanCutResult) => void }) {
  const res = usePlanCutDrawing(request);
  onResult(res);
  return null;
}

describe('usePlanCutDrawing cooperative yielding and abort (#13104)', () => {
  it('streams batches cooperatively with an AbortSignal so queued tasks run mid-cut', async () => {
    const meshes = Array.from({ length: 300 }, (_, i) => cutBoxMesh(1000 + i, i * 1.0));
    const request: PlanCutRequest = {
      key: 'coop-cut-1',
      scope: 'm1:1',
      meshes,
      cutY: 1.2,
      map: (x, z) => [x, z],
    };

    const origGenerateFromSource = Drawing2DGenerator.prototype.generateFromSource;
    let batchCount = 0;
    let seenSignal: AbortSignal | undefined;
    let midCutTaskRan = false;
    let sawMidCutTaskBeforeFinish = false;

    Drawing2DGenerator.prototype.generateFromSource = function (source, config, options, profiles) {
      seenSignal = options?.signal;
      const wrappedSource = {
        async *pass(passName: 'geometry' | 'occlusion') {
          for await (const batch of source.pass(passName)) {
            if (passName === 'geometry') {
              batchCount++;
              if (batchCount === 1) {
                setTimeout(() => { midCutTaskRan = true; }, 0);
              } else if (midCutTaskRan) {
                sawMidCutTaskBeforeFinish = true;
              }
            }
            yield batch;
          }
        },
      };
      return origGenerateFromSource.call(this, wrappedSource, config, options, profiles);
    };

    try {
      let latest: PlanCutResult | null = null;
      render(<Harness request={request} onResult={(r) => { latest = r; }} />);
      await waitFor(() => Boolean(latest?.settled && !latest.loading), 'cooperative plan cut settles');

      assert.ok(seenSignal instanceof AbortSignal, 'expected usePlanCutDrawing to pass an AbortSignal');
      assert.ok(batchCount > 1, `expected multiple streamed batches, got ${batchCount}`);
      assert.equal(sawMidCutTaskBeforeFinish, true, 'expected queued timer task to run between streamed batches');
      assert.equal(latest!.failed, false);
      assert.ok(latest!.polygons.length > 0, 'expected cut polygons for 300 walls');
    } finally {
      Drawing2DGenerator.prototype.generateFromSource = origGenerateFromSource;
    }
  });

  it('aborts an in-flight plan cut cleanly when request key changes mid-cut', async () => {
    const meshes1 = Array.from({ length: 300 }, (_, i) => cutBoxMesh(2000 + i, i * 1.0));
    const meshes2 = Array.from({ length: 20 }, (_, i) => cutBoxMesh(3000 + i, i * 1.0));
    const req1: PlanCutRequest = { key: 'cut-a', scope: 'm1:1', meshes: meshes1, cutY: 1.2, map: (x, z) => [x, z] };
    const req2: PlanCutRequest = { key: 'cut-b', scope: 'm1:1', meshes: meshes2, cutY: 1.2, map: (x, z) => [x, z] };

    const origGenerateFromSource = Drawing2DGenerator.prototype.generateFromSource;
    const origWarn = console.warn;
    const warnings: unknown[][] = [];
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };

    let calls = 0;
    let firstSignal: AbortSignal | undefined;
    let firstMeshesYielded = 0;
    let latest: PlanCutResult | null = null;
    let resolveFirstBatch: (() => void) | null = null;
    const firstBatch = new Promise<void>((resolve) => { resolveFirstBatch = resolve; });

    Drawing2DGenerator.prototype.generateFromSource = function (source, config, options, profiles) {
      const idx = ++calls;
      if (idx === 1) firstSignal = options?.signal;
      const wrappedSource = {
        async *pass(passName: 'geometry' | 'occlusion') {
          let batchIdx = 0;
          for await (const batch of source.pass(passName)) {
            if (idx === 1 && passName === 'geometry') {
              batchIdx++;
              firstMeshesYielded += batch.length;
              if (batchIdx === 1) {
                resolveFirstBatch?.();
                resolveFirstBatch = null;
              }
            }
            yield batch;
          }
        },
      };
      return origGenerateFromSource.call(this, wrappedSource, config, options, profiles);
    };

    try {
      const mounted = renderCommits(
        <Harness request={req1} onResult={(r) => { latest = r; }} />,
        () => latest,
      );
      await firstBatch;
      mounted.rerender(<Harness request={req2} onResult={(r) => { latest = r; }} />);

      await waitFor(() => Boolean(calls >= 2 && latest?.settled && !latest.loading), 'second plan cut settles after aborting first');

      assert.ok(firstSignal instanceof AbortSignal, 'expected first cut to receive an AbortSignal');
      assert.equal(firstSignal.aborted, true, 'expected first cut signal to abort when request key changes');
      assert.ok(firstMeshesYielded < meshes1.length, `expected abort before yielding all ${meshes1.length} meshes, got ${firstMeshesYielded}`);
      assert.equal(
        warnings.filter((entry) => String(entry[0]).includes('[plan-cut] generation failed')).length,
        0,
        'intentional abort must not log a plan-cut failure warning',
      );
      assert.equal(latest!.failed, false);
      assert.ok(latest!.polygons.length > 0, 'expected cut polygons for the replacement request');
    } finally {
      Drawing2DGenerator.prototype.generateFromSource = origGenerateFromSource;
      console.warn = origWarn;
    }
  });

  it('does not publish a partial cut when releaseCpuMeshBuffers empties buffers during a cooperative yield', async () => {
    const meshes = Array.from({ length: 300 }, (_, i) => cutBoxMesh(4000 + i, i * 1.0));
    const request: PlanCutRequest = {
      key: 'release-mid-cut',
      scope: 'm1:1',
      meshes,
      cutY: 1.2,
      map: (x, z) => [x, z],
    };

    const origGenerateFromSource = Drawing2DGenerator.prototype.generateFromSource;
    const origWarn = console.warn;
    console.warn = () => {};
    let triggeredRelease = false;

    Drawing2DGenerator.prototype.generateFromSource = function (source, config, options, profiles) {
      const wrappedSource = {
        async *pass(passName: 'geometry' | 'occlusion') {
          for await (const batch of source.pass(passName)) {
            if (passName === 'geometry' && !triggeredRelease) {
              triggeredRelease = true;
              setTimeout(() => { releaseCpuMeshBuffers(meshes); }, 0);
            }
            yield batch;
          }
        },
      };
      return origGenerateFromSource.call(this, wrappedSource, config, options, profiles);
    };

    try {
      let latest: PlanCutResult | null = null;
      render(<Harness request={request} onResult={(r) => { latest = r; }} />);
      await waitFor(() => Boolean(latest?.settled && !latest.loading), 'mid-cut release settles as failed');

      assert.equal(triggeredRelease, true, 'expected mid-cut CPU release to trigger after first batch');
      assert.equal(latest!.failed, true, 'mid-cut CPU release without backing must fail rather than publish a partial cut');
      assert.equal(latest!.polygons.length, 0);
    } finally {
      Drawing2DGenerator.prototype.generateFromSource = origGenerateFromSource;
      console.warn = origWarn;
    }
  });

  it('discards the in-flight pass and retries to publish a full cut when release revision changes mid-cut', async () => {
    const meshes = Array.from({ length: 300 }, (_, i) => cutBoxMesh(5000 + i, i * 1.0));
    const request: PlanCutRequest = {
      key: 'rev-change-mid-cut',
      scope: 'm1:1',
      meshes,
      cutY: 1.2,
      map: (x, z) => [x, z],
    };

    const origGenerateFromSource = Drawing2DGenerator.prototype.generateFromSource;
    let calls = 0;
    let firstPassYielded = 0;

    Drawing2DGenerator.prototype.generateFromSource = function (source, config, options, profiles) {
      const attempt = ++calls;
      const wrappedSource = {
        async *pass(passName: 'geometry' | 'occlusion') {
          let batchIdx = 0;
          for await (const batch of source.pass(passName)) {
            if (attempt === 1 && passName === 'geometry') {
              batchIdx++;
              firstPassYielded += batch.length;
              if (batchIdx === 1) {
                setTimeout(() => { notifyReleasedGeometryMetadataChanged(); }, 0);
              }
            }
            yield batch;
          }
        },
      };
      return origGenerateFromSource.call(this, wrappedSource, config, options, profiles);
    };

    try {
      let latest: PlanCutResult | null = null;
      render(<Harness request={request} onResult={(r) => { latest = r; }} />);
      await waitFor(() => Boolean(calls >= 2 && latest?.settled && !latest.loading), 'retried cut settles cleanly');

      assert.equal(calls, 2, 'expected revision change during yield to abort pass 1 and retry pass 2');
      assert.ok(firstPassYielded < meshes.length, `expected pass 1 to abort before yielding all ${meshes.length} meshes, got ${firstPassYielded}`);
      assert.equal(latest!.failed, false);
      assert.equal(latest!.polygons.length, 300, 'expected full 300-wall cut after retry');
    } finally {
      Drawing2DGenerator.prototype.generateFromSource = origGenerateFromSource;
    }
  });
});
