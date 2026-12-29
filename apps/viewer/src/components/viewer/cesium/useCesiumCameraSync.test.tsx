/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import type { CesiumBridge } from '@/lib/geo/cesium-bridge';
import type { GroundHeight } from '@/lib/geo/ground-height';
import { cleanup, render } from '@/test/render';
import { loadCesium } from './cesium-module';
import { useCesiumCameraSync, type UseCesiumCameraSyncParams } from './useCesiumCameraSync';

const saved = { request: globalThis.requestAnimationFrame, now: performance.now };
afterEach(() => {
  cleanup();
  globalThis.requestAnimationFrame = saved.request;
  performance.now = saved.now;
  setGlobalRendererRef({ current: null });
  useViewerStore.setState({ cesiumTerrainClipY: null, cesiumTerrainSource: null });
});

const ground = (height: number) => ({ ok: true, height }) as GroundHeight;

/** The camera at 10 m in the 3D world; `frames(ms)` returns the heights it is drawn at over that time. */
async function world(frame = { placementHeight: 0, modelCenterY: 0, viewerUpScale: 1 }) {
  const cameraY = () => frame.modelCenterY + (10 - frame.placementHeight) / frame.viewerUpScale;
  await loadCesium();
  let next: FrameRequestCallback | null = null, now = 0;
  const drawn: number[] = [];
  globalThis.requestAnimationFrame = (callback) => { next = callback; return 1; };
  performance.now = () => now;
  setGlobalRendererRef({ current: { getCamera: () => ({
    getPosition: () => ({ x: 0, y: cameraY(), z: 0 }), getTarget: () => ({ x: 1, y: cameraY(), z: 0 }), getUp: () => ({ x: 0, y: 1, z: 0 }), getFOV: () => 1,
  }) } as unknown as Renderer });
  const bridge = {
    ...frame,
    syncCamera: (_cesium: unknown, _viewer: unknown, position: { y: number }, target: { y: number }) => {
      assert.equal(position.y, target.y, 'the camera and target stay level');
      drawn.push(frame.placementHeight + frame.viewerUpScale * (position.y - frame.modelCenterY));
    },
  } as unknown as CesiumBridge;
  const refs = { status: 'ready', viewerRef: { current: {} }, bridgeRef: { current: bridge }, cameraBridgeRef: { current: null },
    rafRef: { current: null } } as unknown as UseCesiumCameraSyncParams;
  function Host() { useCesiumCameraSync(refs); return null; }
  render(<Host />);
  return (ms: number) => {
    // The camera uses the committed frame even when the model is previewing a draft.
    refs.cameraBridgeRef.current = { ...bridge, ...frame };
    drawn.length = 0;
    for (const end = now + ms; now < end; now += 20) next?.(now);
    return drawn.map(Math.round);
  };
}

it('while the height at a new place is still being read, the camera stays on the ground it had (#14679)', async () => {
  useViewerStore.setState({ cesiumTerrainClipY: 1660, cesiumTerrainSource: ground(1660) });
  const frames = await world();
  assert.deepEqual(new Set(frames(200)), new Set([1660]));
  useViewerStore.setState({ cesiumTerrainClipY: null, cesiumTerrainSource: null });
  assert.deepEqual(new Set(frames(3000)), new Set([1660]), 'no dive below the ground and up again');
  useViewerStore.setState({ cesiumTerrainClipY: 1500, cesiumTerrainSource: ground(1500) });
  const settled = frames(1200);
  assert.ok(settled.every((y, i) => i === 0 || y <= settled[i - 1]) && settled.at(-1) === 1500, 'then it glides to the new one');
});

it('a new place without a height lets the camera down to its own height (#14679)', async () => {
  useViewerStore.setState({ cesiumTerrainClipY: 1660, cesiumTerrainSource: ground(1660) });
  const frames = await world();
  frames(200);
  useViewerStore.setState({ cesiumTerrainClipY: null, cesiumTerrainSource: { ok: false, reason: 'no-data' } });
  const settled = frames(1200);
  assert.ok(settled[0] === 1660 && settled.at(-1) === 10 && settled.some((y) => y > 700 && y < 1000), 'over a second, not at once');
});

it('nothing holds the camera before the first height (#14679)', async () => {
  useViewerStore.setState({ cesiumTerrainClipY: null, cesiumTerrainSource: null });
  assert.deepEqual(new Set((await world())(500)), new Set([10]));
});

it('Scale × FactorZ edits keep a raised camera at the same world height (#14679)', async () => {
  const frame = { placementHeight: 0, modelCenterY: 0, viewerUpScale: 1 };
  useViewerStore.setState({ cesiumTerrainClipY: 1000, cesiumTerrainSource: ground(1000) });
  const frames = await world(frame);
  assert.deepEqual(frames(20), [1000]);
  frame.viewerUpScale = 2;
  useViewerStore.setState({ cesiumTerrainClipY: 500 });
  assert.deepEqual(frames(20), [1000], 'no jump to 1990 m on the first frame');
  // While a new ground read is pending, the previous floor still means 1000 m.
  frame.viewerUpScale = 0.5;
  frame.placementHeight = 200;
  frame.modelCenterY = 30;
  useViewerStore.setState({ cesiumTerrainClipY: null, cesiumTerrainSource: null });
  assert.deepEqual(new Set(frames(1200)), new Set([1000]));
});

it('a negative FactorZ raises both camera and target in world space (#14679)', async () => {
  useViewerStore.setState({ cesiumTerrainClipY: -1000, cesiumTerrainSource: ground(1000) });
  const frames = await world({ placementHeight: 0, modelCenterY: 0, viewerUpScale: -1 });
  assert.deepEqual(frames(20), [1000], 'moving down the inverted viewer axis raises the camera');
});
