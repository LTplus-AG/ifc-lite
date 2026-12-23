/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import type { Renderer } from '@ifc-lite/renderer';
import { Camera } from '../../../../../../packages/renderer/src/camera.js';
import { useViewerStore } from '@/store/index.js';
import { createViewportCameraCallbacks, type ViewportCameraCallbacksContext } from './viewport-camera-callbacks.js';

// What the viewport starts with, and keeps for a model without meshes.
const UNSET = { min: { x: -100, y: -100, z: -100 }, max: { x: 100, y: 100, z: 100 } };
type TileBox = { min: [number, number, number]; max: [number, number, number] };

function setup(tileBox: TileBox | null) {
  const camera = new Camera(), canvas = document.createElement('canvas');
  const scene = {
    getInstancedEntityIds: () => [], getInstancedEntityBounds: () => null, getGpuTessellatedEntityIds: () => [],
    getMeshes: () => [], getBatchedMeshes: () => [],
  };
  const box = { current: tileBox };
  const renderer = {
    getCamera: () => camera, getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }), getScene: () => scene,
    getModelBounds: () => null, gaussianSplats: { getBounds: () => null }, requestRender() {},
    getExternalTileLayer: () => (box.current ? { getBounds: () => box.current } : null),
  } as unknown as Renderer;
  const ref = <T>(current: T) => ({ current });
  const callbacks = createViewportCameraCallbacks({
    canvas, renderer, canvasRef: ref(canvas), rendererRef: ref(renderer), geometryRef: ref([]), geometryBoundsRef: ref(UNSET),
    typeHiddenRef: ref(undefined), hiddenEntitiesRef: ref(new Set()), isolatedEntitiesRef: ref(null), ifcDataStoreRef: ref(null),
    coordinateInfoRef: ref(undefined), selectedEntityIdRef: ref(null), selectedEntityIdsRef: ref(new Set()),
    clashHighlightColorsRef: ref(null), authoringOverlay: {}, updateCameraRotationRealtime() {}, calculateScale() {},
    getPickOptions: () => ({ isStreaming: false, hiddenIds: new Set(), isolatedIds: null }),
  } as unknown as ViewportCameraCallbacksContext);
  /** Where the camera looks once its move is over. */
  const settledTarget = () => {
    let now = performance.now();
    camera.setAnimationClock(() => now);
    for (let i = 0; i < 100; i++) { now += 50; camera.update(0.05); }
    const { x, y, z } = camera.getTarget();
    return [x, y, z].map(Math.round);
  };
  return { callbacks, camera, box, settledTarget };
}

beforeEach(() => {
  useViewerStore.getState().clearAllModels();
  useViewerStore.getState().upsertModel({
    id: 'large', name: 'large.ifc', ifcDataStore: null, geometryResult: null, visible: true, collapsed: false,
    schemaVersion: 'IFC4', loadedAt: 0, fileSize: 1, idOffset: 0, maxExpressId: 0xffffffff, isUnboundedStreaming: true,
  });
});
afterEach(() => { useViewerStore.getState().clearAllModels(); });

const CITY: TileBox = { min: [2000, 0, 4000], max: [8000, 300, 6000] };
const actions: [string, (c: ReturnType<typeof setup>['callbacks']) => void][] = [
  ['Home', (c) => c.home?.()],
  ['Fit all', (c) => c.fitAll?.()],
  ['a preset view', (c) => c.setPresetView?.('top')],
  ['a view cube corner', (c) => c.setPresetDirection?.({ x: 1, y: 1, z: 1 })],
];

for (const [name, act] of actions) {
  it(`${name} frames what a large streamed model draws (#14545)`, () => {
    const view = setup(CITY);
    act(view.callbacks);
    assert.deepEqual(view.settledTarget(), [5000, 150, 5000]);
  });
}

it('Home follows a streamed model that has grown since the last time (#14545)', () => {
  const view = setup({ min: [0, 0, 0], max: [10, 10, 10] });
  view.callbacks.home?.();
  assert.deepEqual(view.settledTarget(), [5, 5, 5]);
  view.box.current = CITY;
  view.callbacks.home?.();
  assert.deepEqual(view.settledTarget(), [5000, 150, 5000]);
});

it('without a streamed model Home keeps the box of the loaded geometry', () => {
  const view = setup(null);
  view.camera.setTarget(50, 50, 50);
  view.callbacks.home?.();
  assert.deepEqual(view.settledTarget().map(Math.abs), [0, 0, 0]);
});
