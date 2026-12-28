/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { Renderer } from '@ifc-lite/renderer';
import { getGlobalRenderer, markGlobalRendererConfigured, setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { dismiss, getToasts } from '@/components/ui/toast-store.js';
import { useViewerStore } from '@/store/index.js';
import { cleanup, waitFor } from '@/test/render.js';
import type { UnboundedManifest } from '../../lib/unbounded/opfs-storage-host.js';
import { encodeTilePayload, serializeTilesMeta, type UnboundedTileMeta } from '../../lib/unbounded/tile-codec.js';
import { GEOMETRY_OUTPUT_REVISION } from '../geometryCacheKey.js';
import { loadUnboundedIfc } from './unboundedIfcLoad.js';

const previousRenderer = getGlobalRenderer();
const gpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
const storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
const worker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');

afterEach(() => {
  cleanup();
  for (const { id } of getToasts()) dismiss(id);
  setGlobalRendererRef({ current: previousRenderer });
  for (const [key, descriptor] of [['gpu', gpu], ['storage', storage]] as const) {
    if (descriptor) Object.defineProperty(navigator, key, descriptor);
    else Reflect.deleteProperty(navigator, key);
  }
  if (worker) Object.defineProperty(globalThis, 'Worker', worker);
  else Reflect.deleteProperty(globalThis, 'Worker');
});

const withWebGPU = () => Object.defineProperty(navigator, 'gpu', { configurable: true, value: {} });

async function makeWarmFixture(name: string, maxId = 1, records = '') {
  const { EntityBlockIndex, serializeBlocksToBuffer } = await import('../../lib/unbounded/entity-block-index.js');
  const { serializeTilesMeta } = await import('../../lib/unbounded/tile-codec.js');
  const { serializeSpatialTree } = await import('../../lib/unbounded/unbounded-spatial-tree.js');
  const { streamingFileKey } = await import('../../lib/unbounded/unbounded-warm-index.js');
  const { UNBOUNDED_MANIFEST_VERSION } = await import('../../lib/unbounded/opfs-storage-host.js');
  const file = new File([new Uint8Array(55), records.padEnd(49, ' ')], name, { lastModified: 0 });
  const fingerprint = await streamingFileKey(file);
  const blockIndex = new EntityBlockIndex(64);
  blockIndex.appendBatch(Uint32Array.of(1), Uint32Array.of(maxId), Uint32Array.of(55), Uint32Array.of(0), Uint32Array.of(Math.max(20, records.length)));
  const blocks = blockIndex.finalize();
  const empty = { count: 0, fences: [] };
  const manifest: UnboundedManifest = {
    version: UNBOUNDED_MANIFEST_VERSION, geometryRevision: GEOMETRY_OUTPUT_REVISION,
    fingerprint, fileName: file.name, fileSize: file.size, lastModified: 0,
    schema: 'IFC4', stripeHashes: ['0123456789abcdef'], lengthScale: 0.001, planeAngleToRadians: Math.PI / 180,
    knownRepMapIds: [], rtcZup: [0, 0, 0], needsShift: false,
    boundsMinYup: [0, 0, 0], boundsMaxYup: [1, 1, 1], tileCount: 1,
    totalEntities: 1, totalProducts: 1, oversizedIdCount: 0, truncatedRecordCount: 0,
    preambleBase64: btoa("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;"),
    tableFences: { props: empty, types: empty, voids: empty, styles: empty, materials: empty, tileProducts: empty,
      guid: { count: 0, fenceHi: [], fenceLo: [] } },
    tileRing: { activeSeg: 0, segSizes: [0, 0, 0], entries: [] },
  };
  const warmPayload = {
    hit: true,
    manifest,
    blocksBuf: serializeBlocksToBuffer(blocks),
    tilesMetaBuf: serializeTilesMeta([{ tileId: 1, min: [0, 0, 0], max: [1, 1, 1], sampleProductId: 1, productCount: 1, rgba8: 0 }]),
    spatialTreeBuf: serializeSpatialTree({ nodes: [] }),
  };
  return { file, blocks, warmPayload };
}

function withFakeGpuGlobals<T>(fn: (fakeDevice: GPUDevice) => Promise<T>): Promise<T> {
  const keys = ['GPUBufferUsage', 'GPUTextureUsage', 'GPUShaderStage', 'GPUMapMode'] as const;
  const saved = keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  Object.defineProperties(globalThis, {
    GPUBufferUsage: { configurable: true, value: { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 } },
    GPUTextureUsage: { configurable: true, value: { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 } },
    GPUShaderStage: { configurable: true, value: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 } },
    GPUMapMode: { configurable: true, value: { READ: 1, WRITE: 2 } },
  });
  const fakeDevice = {
    label: 'live-device',
    limits: { maxBufferSize: 256 * 1024 * 1024, maxStorageBufferBindingSize: 128 * 1024 * 1024 },
    createBuffer: ({ size }: { size: number }) => ({ size, destroy() {}, getMappedRange: () => new ArrayBuffer(size), unmap() {} }),
    createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createShaderModule: () => ({}),
    createRenderPipeline: () => ({}), createBindGroup: () => ({}),
    pushErrorScope() {}, popErrorScope: async () => null,
    queue: { writeBuffer() {}, onSubmittedWorkDone: async () => {} },
    addEventListener() {}, removeEventListener() {},
  } as unknown as GPUDevice;
  return fn(fakeDevice).finally(() => {
    for (const [k, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else Reflect.deleteProperty(globalThis, k);
    }
  });
}

function makeStubRenderer(
  initialDevice: GPUDevice | null,
  onSetExternalTileLayer?: (next: unknown) => void,
  options?: { callbackBeforeInstall?: boolean },
) {
  let device = initialDevice;
  type StubLayer = {
    getStats?: () => { hlodBoxCount: number };
    hasTile?: (id: number) => boolean;
    destroy?: () => void;
    onCameraFrame?: ((eye: readonly [number, number, number], fovY: number, vpH: number) => void) | null;
  };
  let layer: StubLayer | null = null;
  let renderCalls = 0;
  let fitCalls = 0;
  let position = { x: 10, y: 20, z: 30 };
  let target = { x: 0, y: 0, z: 0 };
  let up = { x: 0, y: 1, z: 0 };
  let fov = Math.PI / 4;
  let projectionMode: 'perspective' | 'orthographic' = 'perspective';
  let orthoSize = 15;
  const deviceLostListeners = new Set<(info: { message: string; reason: string }) => void>();
  const renderer = {
    getGPUDevice: () => device,
    getPipeline: () => (device ? {} : null),
    getExternalTileLayer: () => layer,
    setExternalTileLayer: (next: StubLayer | null) => {
      if (options?.callbackBeforeInstall) onSetExternalTileLayer?.(next);
      if (layer && layer !== next) layer.destroy?.();
      layer = next;
      if (!options?.callbackBeforeInstall) onSetExternalTileLayer?.(next);
    },
    onDeviceLost: (listener: (info: { message: string; reason: string }) => void) => {
      deviceLostListeners.add(listener);
      return () => { deviceLostListeners.delete(listener); };
    },
    getCamera: () => ({
      getPosition: () => ({ ...position }),
      getTarget: () => ({ ...target }),
      getUp: () => ({ ...up }),
      getFOV: () => fov,
      getAspect: () => 1.5,
      getActiveLensShift: () => ({ x: 0, y: 0 }),
      getProjectionMode: () => projectionMode,
      getOrthoSize: () => orthoSize,
      setPosition: (x: number, y: number, z: number) => { position = { x, y, z }; },
      setTarget: (x: number, y: number, z: number) => { target = { x, y, z }; },
      setUp: (x: number, y: number, z: number) => { up = { x, y, z }; },
      setFOV: (next: number) => { fov = next; },
      setProjectionMode: (mode: 'perspective' | 'orthographic') => { projectionMode = mode; },
      setOrthoSize: (size: number) => { orthoSize = size; },
      fitToBounds: (min: { x: number; y: number; z: number }, max: { x: number; y: number; z: number }) => {
        fitCalls++;
        target = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 };
        // The real camera ends up on its own target for a box without size.
        const sized = max.x > min.x || max.y > min.y || max.z > min.z;
        position = sized ? { x: max.x + 7, y: max.y + 5, z: max.z + 7 } : { ...target };
      },
    }),
    requestRender: () => { renderCalls++; },
    getScene: () => null,
  } as unknown as Renderer;
  return {
    renderer,
    setDevice: (next: GPUDevice | null) => { device = next; },
    emitDeviceLost: () => {
      if (layer) { layer.destroy?.(); layer = null; }
      device = null;
      for (const listener of [...deviceLostListeners]) listener({ message: 'simulated gpu loss', reason: 'unknown' });
    },
    unmount: () => {
      if (layer) { layer.destroy?.(); layer = null; }
      device = null;
    },
    layer: () => layer,
    renderCalls: () => renderCalls,
    fitCalls: () => fitCalls,
    cameraPose: () => ({ position: { ...position }, target: { ...target }, projectionMode, orthoSize }),
  };
}

const NOWHERE = { boundsMinYup: [-50, -50, -50] as [number, number, number], boundsMaxYup: [50, 50, 50] as [number, number, number] };
const unplacedTiles = (places: readonly number[]): UnboundedTileMeta[] => places.map((_, i) => (
  { tileId: i + 1, min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5], sampleProductId: i + 1, productCount: 1, rgba8: 0, suppressHlod: true, unplaced: true }));
const tileAt = (tileId: number, at: number) => encodeTilePayload({
  tileId, originYup: [0, 0, 0], boundsMin: [at, 0, 0], boundsMax: [at + 10, 10, 10],
  productIds: Uint32Array.of(tileId), productColors: Uint32Array.of(0xff123456),
  opaquePages: [{ vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 }],
  transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: 1, instanceCount: 0,
});

/**
 * Answer the storage and scan workers for one cold scan or one saved index. A cold scan starts after `scout`;
 * its result waits for `release` and fails when it rejects. No saved index matches its file, so each is rebuilt.
 */
function serveStreamingIndex({
  open, file, blocks, warmPayload, lengthScale, spatialTree, nodes, totalEntities = 1, scout = Promise.resolve(), release = Promise.resolve(),
  fails = () => undefined, unplacedAt, rebuiltTiles,
}: {
  open: 'cold' | 'warm'; lengthScale: number; spatialTree: ArrayBuffer; nodes: object[]; totalEntities?: number;
  scout?: Promise<void>; release?: Promise<void>;
  /** The browser's error for a request to the storage worker. */
  fails?: (kind: string) => { name: string; error: string } | undefined;
  /** The scan finds no position for any object, and gives its usual box for that. The tiles 1, 2, ... are 10 m boxes at these places. */
  unplacedAt?: readonly number[];
  /** A replacement scan can find different products from the cached index. */
  rebuiltTiles?: UnboundedTileMeta[];
} & Awaited<ReturnType<typeof makeWarmFixture>>) {
  const warm = open === 'warm'
    ? { ...warmPayload, manifest: { ...warmPayload.manifest, lengthScale, totalEntities, ...(unplacedAt && { ...NOWHERE, tileCount: unplacedAt.length }) },
      spatialTreeBuf: spatialTree, ...(unplacedAt && { tilesMetaBuf: serializeTilesMeta(unplacedTiles(unplacedAt)) }) }
    : { hit: false };
  const none = new Uint32Array(0);
  const pairs = { keys: none, values: none };
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { getDirectory: async () => ({}), estimate: async () => ({ quota: 10 * 1024 ** 3, usage: 0 }), persist: async () => true },
  });
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    onmessage?: (event: MessageEvent) => void;
    postMessage(msg: { id?: number; kind?: string; tileId?: number }) {
      const reply = (data: object) => queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
      const failure = msg.id !== undefined && msg.kind ? fails(msg.kind) : undefined;
      if (failure) reply({ id: msg.id, ok: false, ...failure });
      else if (msg.kind === 'probeSyncAccessHandle') reply({ id: msg.id, ok: true, supported: true });
      else if (msg.kind === 'checkWarm') reply({ id: msg.id, ok: true, ...warm });
      else if (msg.kind === 'readCachedTile') reply({ id: msg.id, ok: true, buffer: unplacedAt ? tileAt(msg.tileId!, unplacedAt[msg.tileId! - 1]!) : null });
      else if (msg.kind === 'scout') void scout.then(() => reply({ kind: 'scoutDone', scout: {
        schema: 'IFC4', lengthScale, planeAngleToRadians: Math.PI / 180, rtcZup: [0, 0, 0], needsShift: false,
        preamble: new TextEncoder().encode("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;"),
        blocks, firstProductIds: none, repMapIds: none, voidKeys: none, voidVals: none, styleKeys: none, styleVals: none,
        matKeys: none, matVals: none, typeKeys: none, typeVals: none, window0BoundsMin: [0, 0, 0], window0BoundsMax: [1, 1, 1],
      } }));
      else if (msg.kind === 'scanFull') void release.then(() => {
        reply({ kind: 'scanBatch', bytesScanned: file.size, totalEntities, batch: {
          props: pairs, types: pairs, voids: pairs, styles: pairs, materials: pairs, tileProducts: pairs,
          guid: { hi: none, lo: none, ids: none },
        } });
        reply({ kind: 'scanComplete', result: {
          blocks, knownRepMapIds: none, stripeHashes: ['0123456789abcdef'], spatialTree: { nodes },
          tiles: rebuiltTiles ?? (unplacedAt ? unplacedTiles(unplacedAt) : [{ tileId: 1, min: [0, 0, 0], max: [1, 1, 1], sampleProductId: 1, productCount: 1, rgba8: 0 }]),
          ...(unplacedAt ? NOWHERE : { boundsMinYup: [0, 0, 0], boundsMaxYup: [1, 1, 1] }),
          totalEntities, totalProducts: rebuiltTiles?.reduce((n, t) => n + t.productCount, 0) ?? 1,
          oversizedIdCount: 0, truncatedRecordCount: 0,
        } });
      }, (error: Error) => reply({ kind: 'error', error: error.message }));
      else if (msg.id !== undefined) reply({ id: msg.id, ok: true });
    }
    terminate() {}
  } });
}

function addStreamingModel(id: string) {
  useViewerStore.getState().upsertModel({
    id, name: `${id}.ifc`, ifcDataStore: null, geometryResult: null,
    visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: 104,
    idOffset: 0, maxExpressId: 0xffffffff, loadState: 'streaming-geometry', isUnboundedStreaming: true,
  });
}

// #14994: the saved index and its replacement both have no placement.
// A valid cached mesh can reach the camera before stripe verification retires it.
for (const frameSaved of [false, true]) {
  it(`frames the surviving sibling after invalidating ${frameSaved ? 'a framed' : 'an unframed'} index (#14994)`, async () => {
    withWebGPU();
    await withFakeGpuGlobals(async device => {
      const fixture = await makeWarmFixture('stale-unplaced.ifc', 37);
      const { file, warmPayload } = fixture;
      const oldX = 80_000, currentX = 8_000, good = 1, failed = 37;
      const rebuilt = { ...unplacedTiles([currentX])[0]!, productCount: 2, sampleProductId: failed };
      serveStreamingIndex({ ...fixture, open: 'warm', lengthScale: 1, totalEntities: 2, nodes: [],
        spatialTree: warmPayload.spatialTreeBuf, unplacedAt: [oldX], rebuiltTiles: [rebuilt] });

      // Only the old tile is cached. The new tile must be meshed, and only
      // the valid sibling contributes bounds. Keep the two IDs distinct.
      let invalidated = false;
      const batches: number[][] = [], saved: number[] = [];
      const Base = globalThis.Worker;
      Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class extends Base {
        override postMessage(msg: { id?: number; kind?: string; tileId?: number; task?: { tileId: number; productIds: Uint32Array } }) {
          const reply = (data: object) => queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
          if (msg.kind === 'invalidate') invalidated = true;
          if (msg.kind === 'writeCachedTile') saved.push(msg.tileId!);
          if (msg.kind === 'readCachedTile' && (invalidated || msg.tileId === 0)) {
            reply({ id: msg.id, ok: true, buffer: null });
          } else if (msg.kind === 'readTileProducts') {
            reply({ id: msg.id, ok: true, productIds: Uint32Array.of(failed, good) });
          } else if (msg.kind === 'mesh') {
            const { tileId, productIds } = msg.task!;
            batches.push([...productIds]);
            reply({ kind: 'tile', heapBytes: 0, result: {
              buffer: tileAt(tileId, currentX), missingDependencies: 0, missingProducts: new Uint32Array(),
              failedProducts: productIds.filter(id => id === failed),
            } });
          } else super.postMessage(msg);
        }
      } });

      const { renderer, layer, cameraPose } = makeStubRenderer(device);
      markGlobalRendererConfigured(renderer);
      setGlobalRendererRef({ current: renderer });
      useViewerStore.getState().clearAllModels();
      const model = () => useViewerStore.getState().models.get('reentry');
      const draw = () => {
        const { x, y, z } = cameraPose().position;
        layer()!.onCameraFrame!([x, y, z], 1, 800);
      };
      let verify!: () => void;
      const gate = new Promise<void>(resolve => { verify = resolve; });
      try {
        await loadUnboundedIfc({
          file, modelId: 'reentry', signal: new AbortController().signal, isCurrent: () => true,
          begin: () => addStreamingModel('reentry'), settle: () => {}, onError: message => assert.fail(message),
          publish() {
            // Admission is complete. Delay the verifier's read without changing
            // its bytes or the fixture's deliberately stale stripe hash.
            const slice = file.slice.bind(file);
            Object.defineProperty(file, 'slice', { value(start?: number, end?: number) {
              const blob = slice(start, end);
              if (start === 0 && end === file.size) {
                const read = blob.arrayBuffer.bind(blob);
                Object.defineProperty(blob, 'arrayBuffer', { value: () => gate.then(() => read()) });
              }
              return blob;
            } });
          },
        });
        assert.equal(model()?.cacheState, 'hit');
        const oldStore = model()?.ifcDataStore;
        assert.ok(oldStore);
        const oldLayer = layer();
        assert.ok(oldLayer);
        if (frameSaved) {
          draw();
          await waitFor(() => cameraPose().target.x === oldX + 5, 'cached mesh frames the original view');
        } else {
          assert.equal(cameraPose().target.x, 0);
        }
        assert.equal(invalidated, false);
        assert.deepEqual(batches, []);
        verify();
        await waitFor(() => model()?.cacheState === 'none' && model()?.metadataLoadState === 'lazy', 'replacement index');
        const currentLayer = layer(), currentStore = model()?.ifcDataStore;
        assert.ok(invalidated && currentLayer && currentLayer !== oldLayer);
        assert.ok(currentStore && currentStore !== oldStore, 'the coordinator installed a new index');
        const indexPose = cameraPose();
        draw();
        await waitFor(() => model()?.streamingUnshown?.undrawable === 1, 'one filtered product');
        assert.ok(batches.length > 0);
        for (const ids of batches) assert.deepEqual(ids, [failed, good]);
        assert.deepEqual(model()?.streamingUnshown, { undrawable: 1, unplaced: 0, uncertain: false });
        assert.deepEqual(saved, [], 'partial geometry must stay out of the cache');
        assert.deepEqual(cameraPose().target, { x: currentX + 5, y: 5, z: 5 }, 'only the replacement mesh locates the model');
        await waitFor(() => { draw(); return layer()?.hasTile?.(1) === true; }, 'valid sibling becomes resident');
        assert.deepEqual(model()?.streamingUnshown, { undrawable: 1, unplaced: 0, uncertain: false });
        assert.deepEqual(saved, []);

        if (!frameSaved) {
          // Return deliberately to the loader's exact pre-tile pose. The
          // pose comparison alone cannot protect this choice on remount.
          const camera = renderer.getCamera();
          const { position, target } = indexPose;
          camera.setPosition(position.x, position.y, position.z);
          camera.setTarget(target.x, target.y, target.z);
          assert.deepEqual(cameraPose(), indexPose);
          const before = batches.length;
          const next = makeStubRenderer(device);
          markGlobalRendererConfigured(next.renderer);
          setGlobalRendererRef({ current: next.renderer });
          const rebound = next.layer();
          assert.ok(rebound && rebound !== currentLayer);
          assert.equal(model()?.ifcDataStore, currentStore);
          rebound.onCameraFrame!([position.x, position.y, position.z], 1, 800);
          await waitFor(() => batches.length > before, 'same index resolves the tile on its new layer');
          await setImmediate(); // flush the queued worker reply and first-placement callback
          assert.deepEqual(batches[before], [failed, good]);
          assert.equal(next.fitCalls(), 0, 'a renderer change alone cannot rearm first placement');
          assert.deepEqual(next.cameraPose(), indexPose);
          assert.deepEqual(model()?.streamingUnshown, { undrawable: 1, unplaced: 0, uncertain: false });
          assert.deepEqual(saved, []);
        }
      } finally {
        verify();
        useViewerStore.getState().clearAllModels();
      }
    });
  });
}
