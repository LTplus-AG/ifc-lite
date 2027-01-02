/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { Renderer } from '@ifc-lite/renderer';
import { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import { Camera } from '../../../../../../packages/renderer/src/camera.js';
import { toast } from '@/components/ui/toast.js';
import { EntityBlockIndex } from '@/lib/unbounded/entity-block-index.js';
import { OpfsRequestError } from '@/lib/unbounded/opfs-storage-error.js';
import { encodeTilePayload } from '@/lib/unbounded/tile-codec.js';
import { UnboundedDataStore } from '@/lib/unbounded/unbounded-data-store.js';
import { bindTileLayerIndex } from '@/lib/unbounded/unbounded-layer-binding.js';
import { useViewerStore } from '@/store/index.js';
import { createViewportCameraCallbacks, type ViewportCameraCallbacksContext } from './viewport-camera-callbacks.js';

// What the viewport starts with, and keeps for a model without meshes.
const UNSET = { min: { x: -100, y: -100, z: -100 }, max: { x: 100, y: 100, z: 100 } };
type TileBox = { min: [number, number, number]; max: [number, number, number] };

/** Views of the current test. A camera flight left running would keep the process alive after a failed test. */
const views: (() => number[])[] = [];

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
  const rendererRef: { current: Renderer | null } = { current: renderer };
  const callbacks = createViewportCameraCallbacks({
    canvas, renderer, canvasRef: ref(canvas), rendererRef, geometryRef: ref([]), geometryBoundsRef: ref(UNSET),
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
  views.push(settledTarget);
  /** What the 3D view does with its renderer when it closes. */
  const close = () => { rendererRef.current = null; };
  return { callbacks, camera, box, settledTarget, close };
}

beforeEach(() => {
  useViewerStore.getState().clearAllModels();
  useViewerStore.getState().upsertModel({
    id: 'large', name: 'large.ifc', ifcDataStore: null, geometryResult: null, visible: true, collapsed: false,
    schemaVersion: 'IFC4', loadedAt: 0, fileSize: 1, idOffset: 0, maxExpressId: 0xffffffff, isUnboundedStreaming: true,
  });
});
afterEach(() => {
  for (const settle of views.splice(0)) settle();
  useViewerStore.getState().clearAllModels();
});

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

/** A GPU for a layer that draws nothing. */
function standInGpu(): GPUDevice {
  const g = globalThis as Record<string, unknown>, made = () => ({});
  g.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 };
  g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  const device = {
    limits: { maxBufferSize: 2 ** 28 }, createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }),
    createBindGroupLayout: made, createPipelineLayout: made, createShaderModule: made, createRenderPipeline: made, createBindGroup: made,
    queue: { writeBuffer() {}, onSubmittedWorkDone: async () => {} },
  };
  return device as never;
}

it('Home frames the whole streamed model while no tile is loaded and none has a stand-in box (#14545)', () => {
  const lost = { tileId: 1, min: CITY.min, max: CITY.max, productCount: 9, rgba8: 0, sampleProductId: 1, suppressHlod: true };
  for (const [tiles, target] of [[[lost], [5000, 150, 5000]], [[{ ...lost, unplaced: true }], [0, 0, 0]]] as const) {
    const layer = new UnboundedTileLayer(standInGpu());
    const view = setup(null);
    const bindArgs = {
      layer, renderer: { requestRender() {} }, isActiveLayer: () => true, store: {}, tiles,
      boundsMinYup: CITY.min, boundsMaxYup: CITY.max, meshers: {}, opfs: {}, signal: new AbortController().signal, onWarning: assert.fail, onStorageLost: assert.fail,
    };
    bindTileLayerIndex(bindArgs as never);
    view.box.current = layer.getBounds();
    view.callbacks.home?.();
    assert.deepEqual(view.settledTarget().map(v => v || 0), target, 'a model whose place nobody knows says nothing');
    layer.destroy();
  }
});

it('without a streamed model Home keeps the box of the loaded geometry', () => {
  const view = setup(null);
  view.camera.setTarget(50, 50, 50);
  view.callbacks.home?.();
  assert.deepEqual(view.settledTarget().map(Math.abs), [0, 0, 0]);
});

/** Express ID -> where the element is. Element 30 has no geometry, 31 cannot be read, 32 is over the mesh budget, 33 refers to a record the file does not have. No tile is loaded. */
const ELEMENTS = new Map<number, TileBox>([
  [448, { min: [100, 0, 40], max: [104, 4, 60] }],
  [900, { min: [300, 0, 40], max: [304, 4, 60] }],
]);

/** A streamed model behind the real store, tile binding and demand. Only the mesher worker and the GPU layer are stand-ins. */
function streamedModel(selected: { id: number | null; ids: Set<number> }, options: { indexed?: boolean; mesh?: (ids: number[]) => Promise<void> } = {}) {
  const view = setup(CITY, selected);
  const meshed: number[][] = [];
  const meshers = {
    async mesh({ tileId, productIds }: { tileId: number; productIds: Uint32Array }, signal: AbortSignal) {
      meshed.push([...productIds]);
      await Promise.race([options.mesh?.([...productIds]), new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); })]);
      if (productIds.includes(32)) throw new RangeError('IFC tile mesh budget exceeded');
      const found = [...productIds].flatMap(id => ELEMENTS.get(id) ?? []);
      const axis = (pick: 'min' | 'max', i: number) => Math[pick](...found.map(box => box[pick][i]!));
      const corner = (pick: 'min' | 'max'): [number, number, number] => found.length ? [axis(pick, 0), axis(pick, 1), axis(pick, 2)] : [0, 0, 0];
      return {
        missingDependencies: productIds.includes(33) ? 1 : 0, missingProducts: new Uint32Array(), failedProducts: productIds.filter(id => id === 31),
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
  const session = new AbortController(), lost: Error[] = [];
  /** What the session does with its model when it ends, whatever the reason. */
  const end = () => { session.abort(); store.endSession(); };
  if (options.indexed !== false) {
    store.updateIndex(new EntityBlockIndex(64), 1000, 1);
    bindTileLayerIndex({
      layer: { setHlodBoxes() {}, setOnCameraFrame() {}, hasTile: () => false }, renderer: { requestRender() {} },
      isActiveLayer: () => true, store, tiles: [], boundsMinYup: CITY.min, boundsMaxYup: CITY.max, meshers,
      opfs: { findTilesForProducts: async () => new Uint32Array() },
      signal: session.signal, onWarning: assert.fail,
      // The real session ends a moment later too, not within this call.
      onStorageLost: (error: Error) => { lost.push(error); void Promise.reject(error).catch(end); },
    } as unknown as Parameters<typeof bindTileLayerIndex>[0]);
  }
  useViewerStore.getState().updateModel('large', { ifcDataStore: store });
  return { ...view, meshed, session, lost, end };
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
  ['an element that cannot be read', 31, {}, /Could not find/],
  ['an element over the mesh budget', 32, {}, /Could not find/],
  ['an element with a missing record', 33, {}, /Could not find/],
  ['a mesher that fails', 448, { mesh: async () => { throw new Error('mesher failed'); } }, /Could not find/],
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

const waitingMesh = () => {
  const held = { release: () => {} };
  return { held, mesh: () => new Promise<void>(resolve => { held.release = resolve; }) };
};
const poseOf = (camera: Camera) => [camera.getPosition(), camera.getTarget(), camera.getFOV()];

const moves: [string, (view: ReturnType<typeof setup>) => void][] = [
  ['an orbit', ({ camera }) => camera.orbit(40, 10)],
  ['a wheel step', ({ camera }) => camera.zoom(-50, false, 400, 300, 800, 600)],
  ['a pan', ({ camera }) => camera.pan(30, 0)],
  ['a step in walk mode', ({ camera }) => { const { x, y, z } = camera.getPosition(); camera.setPosition(x + 1, y, z); }],
  ['the toolbar zoom', ({ callbacks }) => callbacks.zoomIn?.()],
  ['a set rotation', ({ callbacks }) => callbacks.setCameraRotation?.({ azimuth: 10, elevation: 20 })],
  ['a change of the field of view alone', ({ camera }) => camera.setFOV(camera.getFOV() / 2)],
  ['a rotation', ({ callbacks }) => callbacks.rotateLeft?.()],
  ['a clash region', ({ callbacks }) => callbacks.frameClashRegion?.({ x: 0, y: 0, z: 0 }, { x: 9, y: 9, z: 9 })],
];
for (const [name, move] of moves) {
  it(`${name} wins over a Frame that is still being read (#14750)`, async () => {
    const shown = toasts(), { held, mesh } = waitingMesh();
    const view = streamedModel({ id: 448, ids: new Set() }, { mesh });
    view.callbacks.frameSelection?.();
    await settle();
    assert.deepEqual(view.meshed, [[448]]);
    move(view);
    held.release();
    await settle();
    view.settledTarget();
    const moved = poseOf(view.camera);
    const alone = streamedModel({ id: 448, ids: new Set() });
    move(alone);
    alone.settledTarget();
    assert.deepEqual(moved, poseOf(alone.camera));
    assert.deepEqual(shown, []);
  });
}

it('a move that was running before Frame does not stop it (#14750)', async () => {
  const { held, mesh } = waitingMesh();
  const view = streamedModel({ id: 448, ids: new Set() }, { mesh });
  view.callbacks.home?.();
  view.callbacks.frameSelection?.();
  view.settledTarget();
  await wait(100);
  held.release();
  await settle();
  assert.deepEqual(view.settledTarget(), [102, 2, 50]);
});

it('a box that takes long is announced, a quick one is not (#14750)', async () => {
  const shown = toasts();
  const quick = streamedModel({ id: null, ids: new Set() });
  quick.callbacks.frameEntities?.([448]);
  await wait(1050);
  quick.settledTarget();
  assert.deepEqual(shown, []);
  const slow = streamedModel({ id: null, ids: new Set() }, { mesh: () => wait(1100) });
  slow.callbacks.frameEntities?.([448]);
  await wait(1200);
  assert.deepEqual(slow.settledTarget(), [102, 2, 50]);
  assert.deepEqual(shown, ['Looking for the selection in the file…']);
});

const many = (first: number[]) => [...first, ...Array.from({ length: 1100 }, (_, i) => 10_000 + i)];
for (const [name, ids, message] of [
  ['one of them cannot be read', [448, 31], /outside the view/],
  ['one of them is over the mesh budget', [448, 32], /outside the view/],
  ['one of them lacks a record', [448, 33], /outside the view/],
  ['there are too many to measure all', many([448]), /outside the view/],
  ['there are too many to rule out geometry', many([]), /Could not find/],
] as const) {
  it(`Frame does not hide that ${name} (#14750)`, async () => {
    const shown = toasts();
    const view = streamedModel({ id: null, ids: new Set(ids) });
    const before = view.settledTarget();
    view.callbacks.frameSelection?.();
    await settle();
    assert.equal(shown.length, 1);
    assert.match(shown[0]!, message);
    assert.deepEqual(view.settledTarget(), ids[0] === 448 ? [102, 2, 50] : before);
  });
}

it('stored files that are gone end the session instead of blaming the selection (#14750, #14704)', async () => {
  const shown = toasts(), logged = mock.method(console, 'error', () => {});
  const gone = new OpfsRequestError('A requested file could not be found', 'lookupTileSideData', 'NotFoundError');
  const view = streamedModel({ id: 448, ids: new Set() }, { mesh: async () => { throw gone; } });
  const before = view.settledTarget();
  assert.equal(await view.callbacks.frameSelection?.(), false);
  assert.deepEqual(view.lost, [gone], 'the session hears of it once');
  assert.ok(view.session.signal.aborted);
  assert.deepEqual(shown, [], 'the session shows its own message with Retry');
  assert.equal(logged.mock.callCount(), 0);
  assert.deepEqual(view.settledTarget(), before);
});

for (const indexed of [true, false]) {
  it(`Frame asks to load the file again once the session has ended ${indexed ? 'after' : 'during'} indexing (#14898)`, async () => {
    const shown = toasts();
    const view = streamedModel({ id: 448, ids: new Set() }, { indexed });
    const before = view.settledTarget();
    view.end();
    assert.equal(await view.callbacks.frameSelection?.(), false);
    assert.deepEqual(shown, ['This model can no longer be read. Load the file again to zoom to elements']);
    assert.deepEqual(view.meshed, []);
    assert.deepEqual(view.settledTarget(), before);
  });
}

for (const end of ['the model or its 3D view goes away', 'something else is selected'] as const) {
  it(`Frame ends without a message when ${end} (#14750)`, async () => {
    mock.method(console, 'error', () => {});
    const shown = toasts(), { mesh } = waitingMesh();
    const selected = { id: 448, ids: new Set<number>() };
    const view = streamedModel(selected, { mesh });
    view.callbacks.frameSelection?.();
    await settle();
    if (end === 'something else is selected') selected.id = 900;
    else view.session.abort();
    await wait(1100);
    assert.deepEqual(shown, []);
  });
}

it('a Frame that never gets an answer ends at its deadline and frees the reader (#14750)', async () => {
  mock.method(console, 'error', () => {});
  const shown = toasts(), deadlines: AbortController[] = [], waiting = [() => new Promise<void>(() => {})];
  mock.method(AbortSignal, 'timeout', () => { const timer = new AbortController(); deadlines.push(timer); return timer.signal; });
  const view = streamedModel({ id: null, ids: new Set() }, { mesh: async () => { await waiting.pop()?.(); } });
  view.callbacks.frameEntities?.([448]);
  await settle();
  assert.equal(deadlines.length, 1);
  deadlines[0]!.abort(new DOMException('timed out', 'TimeoutError'));
  await settle();
  assert.equal(shown.length, 1);
  assert.match(shown[0]!, /Could not find/);
  view.callbacks.frameEntities?.([900]);
  await settle();
  assert.deepEqual(view.settledTarget(), [302, 2, 50]);
});

// A frozen interval: nothing may depend on a check that happens to run between the end of Home and the next move.
const afterHome: [string, (view: ReturnType<typeof setup>) => void][] = [
  ['a pan just after Home has ended', (view) => { view.settledTarget(); view.camera.pan(30, 0); }],
  ['a pan during Home', ({ camera }) => camera.pan(30, 0)],
  ['another view started during Home', ({ callbacks }) => callbacks.setPresetView?.('top')],
];
for (const [name, move] of afterHome) {
  it(`${name} wins over a Frame that is still being read (#14750)`, async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    const { held, mesh } = waitingMesh();
    const view = streamedModel({ id: 448, ids: new Set() }, { mesh });
    view.callbacks.home?.();
    view.callbacks.frameSelection?.();
    await settle();
    move(view);
    held.release();
    await settle();
    view.settledTarget();
    mock.timers.reset();
    const alone = streamedModel({ id: 448, ids: new Set() });
    alone.callbacks.home?.();
    move(alone);
    alone.settledTarget();
    assert.deepEqual(poseOf(view.camera), poseOf(alone.camera));
  });
}

it('setting the same selection again does not stop a Frame that is still being read (#14750)', async () => {
  const { held, mesh } = waitingMesh();
  const selected = { id: 448, ids: new Set([448, 900]) };
  const view = streamedModel(selected, { mesh });
  view.callbacks.frameSelection?.();
  await settle();
  selected.ids = new Set([448, 900]);
  await wait(100);
  held.release();
  await settle();
  assert.deepEqual(view.settledTarget(), [202, 2, 50]);
});

it('what was measured before the deadline counts, also within a part that had to be halved (#14750)', async () => {
  const shown = toasts(), deadlines: AbortController[] = [];
  mock.method(AbortSignal, 'timeout', () => { const timer = new AbortController(); deadlines.push(timer); return timer.signal; });
  const view = streamedModel({ id: null, ids: new Set() }, { mesh: async (ids) => {
    if (ids.length > 1) throw new RangeError('IFC tile mesh budget exceeded');
    if (ids[0] === 900) await new Promise<void>(() => {});
  } });
  view.callbacks.frameEntities?.([448, 900]);
  await settle();
  assert.deepEqual(view.meshed, [[448, 900], [448], [900]]);
  deadlines[0]!.abort(new DOMException('timed out', 'TimeoutError'));
  await settle();
  assert.deepEqual(view.settledTarget(), [102, 2, 50]);
  assert.equal(shown.length, 1);
  assert.match(shown[0]!, /outside the view/);
});

/** How many intervals started since this call are still running. */
function countIntervals(): () => number {
  const running = new Set<unknown>(), start = globalThis.setInterval, stop = globalThis.clearInterval;
  mock.method(globalThis, 'setInterval', (...args: Parameters<typeof start>) => { const id = start(...args); running.add(id); return id; });
  mock.method(globalThis, 'clearInterval', (id: Parameters<typeof stop>[0]) => { running.delete(id); stop(id); });
  return () => running.size;
}

it('the camera is watched only while an element is being measured, not during the flight to it (#14750)', async () => {
  const running = countIntervals(), { held, mesh } = waitingMesh();
  const view = streamedModel({ id: 448, ids: new Set() }, { mesh });
  view.callbacks.frameSelection?.();
  await settle();
  assert.equal(running(), 1);
  held.release();
  await settle();
  assert.equal(view.camera.isTweening(), true, 'the flight is still running');
  assert.equal(running(), 0);
});

it('closing the 3D view ends a Frame that is still being read, without a message (#14750)', async () => {
  const shown = toasts(), running = countIntervals(), { mesh } = waitingMesh();
  const view = streamedModel({ id: 448, ids: new Set() }, { mesh });
  view.callbacks.frameSelection?.();
  await settle();
  assert.equal(running(), 1);
  view.close();
  await wait(100);
  assert.equal(running(), 0);
  await wait(1000);
  assert.deepEqual(shown, []);
});
