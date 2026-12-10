/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { Renderer } from '@ifc-lite/renderer/core';
import type { PointCloudAsset } from '@ifc-lite/geometry';
import { cleanup, renderCommits, waitFor } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { usePointCloudSync } from './usePointCloudSync.js';

afterEach(() => {
  cleanup();
  useViewerStore.getState().setPointCloudAssetCount(0);
  useViewerStore.getState().setPointCloudClassCounts('ifcx', null);
});

it('uploads the same inline IFCx points after the renderer import settles on a lost device (#13016)', async ({ mock }) => {
  const points: PointCloudAsset[] = [{
    expressId: 1,
    chunk: {
      positions: new Float32Array([0, 0, 0, 1, 0, 0]),
      classifications: new Uint8Array([2, 2]),
      pointCount: 2,
      bbox: { min: [0, 0, 0], max: [1, 0, 0] },
    },
  }];
  const renderer = new Renderer(document.createElement('canvas'));
  const rendererRef = { current: renderer };
  const uploaded: Array<ReadonlyArray<PointCloudAsset>> = [];
  let attempts = 0;
  let ready = true;
  let importSettledDuringLoss = false;
  mock.method(renderer, 'isReady', () => {
    if (!ready) importSettledDuringLoss = true;
    return ready;
  });
  mock.method(renderer, 'setPointClouds', (assets: ReadonlyArray<PointCloudAsset>) => {
    assert.ok(ready, 'the viewer must never upload to the lost device');
    if (++attempts === 1) throw new Error('Point cloud rendering is not included in @ifc-lite/renderer/core');
    uploaded.push(assets);
  });
  mock.method(renderer, 'getPointCloudAssetCount', () => uploaded.at(-1)?.length ?? 0);

  function ViewportAssets({ epoch }: { epoch: number }) {
    usePointCloudSync({ rendererRef, isInitialized: true, gpuRecoveryEpoch: epoch, pointClouds: points, hasMeshes: true });
    return null;
  }

  const ui = renderCommits(<ViewportAssets epoch={0} />, () => uploaded.length);
  assert.equal(attempts, 1, 'the first upload needed the full renderer');
  ready = false;
  await waitFor(() => importSettledDuringLoss, 'the lazy import checks device readiness after the loss');
  assert.equal(attempts, 1);
  assert.deepEqual(uploaded, []);

  ready = true;
  ui.rerender(<ViewportAssets epoch={1} />);
  assert.deepEqual(uploaded, [points]);
  assert.equal(useViewerStore.getState().pointCloudAssetCount, 1);
  assert.deepEqual(useViewerStore.getState().pointCloudClassCounts.ifcx, { 2: 2 });
});
