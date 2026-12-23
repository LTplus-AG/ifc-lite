/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { Renderer } from '@ifc-lite/renderer';
import { Camera } from '../../../../../../packages/renderer/src/camera.js';
import { toast } from '@/components/ui/toast.js';
import { EntityBlockIndex } from '@/lib/unbounded/entity-block-index.js';
import { encodeTilePayload } from '@/lib/unbounded/tile-codec.js';
import { UnboundedDataStore } from '@/lib/unbounded/unbounded-data-store.js';
import { bindTileLayerIndex } from '@/lib/unbounded/unbounded-layer-binding.js';
import { useViewerStore } from '@/store/index.js';
import { createViewportCameraCallbacks, type ViewportCameraCallbacksContext } from './viewport-camera-callbacks.js';

// What the viewport starts with, and keeps for a model without meshes.
const UNSET = { min: { x: -100, y: -100, z: -100 }, max: { x: 100, y: 100, z: 100 } };
type TileBox = { min: [number, number, number]; max: [number, number, number] };

function setup(tileBox: TileBox | null, selected: { id: number | null; ids: Set<number> } = { id: null, ids: new Set() }) {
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
    coordinateInfoRef: ref(undefined), selectedEntityIdRef: { get current() { return selected.id; } }, selectedEntityIdsRef: { get current() { return selected.ids; } },
    clashHighlightColorsRef: ref(null), authoringOverlay: {}, updateCameraRotationRealtime() {}, calculateScale() {},
    getPickOptions: () => ({ isStreaming: false, hiddenIds: new Set(), isolatedIds: null }),
  } as unknown as ViewportCameraCallbacksContext);
  useViewerStore.getState().setCameraCallbacks(callbacks);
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

/** Express ID -> where the element is. Element 30 has no geometry, and no tile is loaded. */
const ELEMENTS = new Map<number, TileBox>([
  [448, { min: [100, 0, 40], max: [104, 4, 60] }],
  [900, { min: [300, 0, 40], max: [304, 4, 60] }],
]);

/** A streamed model behind the real store, tile binding and demand. Only the mesher worker and the GPU layer are stand-ins. */
function streamedModel(selected: { id: number | null; ids: Set<number> }, options: { indexed?: boolean; mesh?: () => Promise<void> } = {}) {
  const view = setup(CITY, selected);
  const meshed: number[][] = [];
  const meshers = {
    async mesh({ tileId, productIds }: { tileId: number; productIds: Uint32Array }) {
      meshed.push([...productIds]);
      await options.mesh?.();
      const found = [...productIds].flatMap(id => ELEMENTS.get(id) ?? []);
      const axis = (pick: 'min' | 'max', i: number) => Math[pick](...found.map(box => box[pick][i]!));
      const corner = (pick: 'min' | 'max'): [number, number, number] => found.length ? [axis(pick, 0), axis(pick, 1), axis(pick, 2)] : [0, 0, 0];
      return {
        missingDependencies: 0, missingProducts: new Uint32Array(), failedProducts: new Uint32Array(),
        buffer: encodeTilePayload({
          tileId, originYup: [0, 0, 0], boundsMin: corner('min'), boundsMax: corner('max'),
          productIds, productColors: new Uint32Array(productIds.length), opaquePages: [], transparentPages: [],
          prototypes: [], instancedGroups: [], flatTriangles: found.length, instanceCount: 0,
        }),
      };
    },
  };
  const store = new UnboundedDataStore(new Blob(['x']), new EntityBlockIndex(64), {
    lookupGuid: async () => [], lookupEntityRels: async () => ({ psetIds: [], typeIds: [] }),
  });
  const session = new AbortController();
  if (options.indexed !== false) {
    store.updateIndex(new EntityBlockIndex(64), 1000, 1);
    bindTileLayerIndex({
      layer: { setHlodBoxes() {}, setOnCameraFrame() {}, hasTile: () => false }, renderer: { requestRender() {} },
      isActiveLayer: () => true, store, tiles: [], boundsMinYup: CITY.min, boundsMaxYup: CITY.max, meshers, opfs: {},
      signal: session.signal, onWarning: assert.fail,
    } as unknown as Parameters<typeof bindTileLayerIndex>[0]);
  }
  useViewerStore.getState().updateModel('large', { ifcDataStore: store });
  return { ...view, meshed, session };
}

function toasts() {
  const shown: string[] = [];
  for (const kind of ['info', 'error'] as const) mock.method(toast, kind, (message: string) => { shown.push(message); return ''; });
  return shown;
}
afterEach(() => mock.restoreAll());
const settle = () => wait(20);

it('Frame moves to an element of a streamed model whose tile is not loaded (#14750)', async () => {
  const view = streamedModel({ id: 448, ids: new Set() });
  view.callbacks.frameSelection?.();
  await settle();
  assert.deepEqual(view.settledTarget(), [102, 2, 50]);
  assert.deepEqual(view.meshed, [[448]], 'only the selected element is read');
});

it('Frame takes in every selected element of a streamed model (#14750)', async () => {
  const view = streamedModel({ id: 900, ids: new Set([448, 30, 900]) });
  view.callbacks.frameSelection?.();
  await settle();
  assert.deepEqual(view.settledTarget(), [202, 2, 50]);
});

it('frameEntities moves to the given elements of a streamed model (#14750)', async () => {
  const view = streamedModel({ id: null, ids: new Set() });
  view.callbacks.frameEntities?.([900]);
  await settle();
  assert.deepEqual(view.settledTarget(), [302, 2, 50]);
});

it('a large set of streamed elements is measured in parts (#14750)', async () => {
  const view = streamedModel({ id: null, ids: new Set() });
  view.callbacks.frameEntities?.([448, ...Array.from({ length: 200 }, (_, i) => 10_000 + i), 900]);
  await settle();
  assert.deepEqual(view.settledTarget(), [202, 2, 50]);
  assert.ok(view.meshed.length > 1 && view.meshed.every(ids => ids.length <= 128));
});

for (const [name, selected, options, message] of [
  ['an element without geometry', 30, {}, /no geometry/],
  ['a file that is still being indexed', 448, { indexed: false }, /indexed/],
  ['an element that cannot be read', 448, { mesh: async () => { throw new Error('mesher failed'); } }, /Could not find/],
] as const) {
  it(`Frame says why the camera stays for ${name} (#14750)`, async () => {
    mock.method(console, 'error', () => {});
    const shown = toasts();
    const view = streamedModel({ id: selected, ids: new Set() }, options);
    const before = view.settledTarget();
    view.callbacks.frameSelection?.();
    await settle();
    assert.deepEqual(view.settledTarget(), before);
    assert.equal(shown.length, 1);
    assert.match(shown[0]!, message);
  });
}

it('a late box does not take the camera back after another choice (#14750)', async () => {
  for (const change of ['selection', 'home'] as const) {
    let release = () => {};
    const selected = { id: 448, ids: new Set<number>() };
    const view = streamedModel(selected, { mesh: () => new Promise(resolve => { release = resolve; }) });
    view.callbacks.frameSelection?.();
    await settle();
    assert.deepEqual(view.meshed, [[448]]);
    if (change === 'home') view.callbacks.home?.();
    else selected.id = 900;
    const expected = view.settledTarget();
    release();
    await settle();
    assert.deepEqual(view.settledTarget(), expected, change);
  }
});

it('the newest Frame wins while an earlier one is still being read (#14750)', async () => {
  const waiting: (() => void)[] = [];
  const view = streamedModel({ id: null, ids: new Set() }, { mesh: () => new Promise(resolve => { waiting.push(resolve); }) });
  view.callbacks.frameEntities?.([448]);
  await settle();
  view.callbacks.frameEntities?.([900]);
  waiting[0]!();
  await settle();
  waiting[1]!();
  await settle();
  assert.deepEqual(view.settledTarget(), [302, 2, 50]);
});
