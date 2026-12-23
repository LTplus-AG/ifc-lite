/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A streamed first model owns no id range: it is alone in the scene, and its store reads ids from
 * disk instead of listing them. The end of its load must not mistake it for a failed one (#14655).
 *
 * The real `loadFile`, streaming session and hierarchy panel. The workers and the GPU are stand-ins.
 */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { act } from 'react';
import { federationRegistry } from '@ifc-lite/renderer/core';
import type { Renderer } from '@ifc-lite/renderer';
import { HierarchyPanel } from '@/components/viewer/HierarchyPanel.js';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary.js';
import { getGlobalRenderer, setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { EntityBlockIndex, serializeBlocksToBuffer } from '@/lib/unbounded/entity-block-index.js';
import { UNBOUNDED_MANIFEST_VERSION, type UnboundedManifest } from '@/lib/unbounded/opfs-storage-host.js';
import { serializeTilesMeta } from '@/lib/unbounded/tile-codec.js';
import {
  serializeSpatialTree, SPATIAL_BUILDING, SPATIAL_PROJECT, SPATIAL_SITE, SPATIAL_STOREY,
} from '@/lib/unbounded/unbounded-spatial-tree.js';
import { hashStripeSample } from '@/lib/unbounded/unbounded-stripe-hash.js';
import { streamingFileKey } from '@/lib/unbounded/unbounded-warm-index.js';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
import { resolveEntityRef, useViewerStore } from '@/store';
import { fromGlobalIdFromModels } from '@/store/globalId.js';
import { cleanup, render, settle } from '@/test/render.js';
import { GEOMETRY_OUTPUT_REVISION } from './geometryCacheKey.js';
import { useIfcLoader } from './useIfcLoader.js';

// The tree is virtualized, and happy-dom reports no layout.
for (const [key, value] of Object.entries({ offsetHeight: 600, offsetWidth: 400, clientHeight: 600, clientWidth: 400 })) {
  Object.defineProperty(HTMLElement.prototype, key, { configurable: true, value });
}

const state = () => useViewerStore.getState();
const none = new Uint32Array(0);
const step = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;";
/** Far above any id the store lists. */
const WALL = 4_000_000_000;
const stripeHashes = [hashStripeSample(new TextEncoder().encode(step))];
const nodes = ([[1, SPATIAL_PROJECT, 'Harbour'], [20, SPATIAL_SITE, 'Quay'], [21, SPATIAL_BUILDING, 'Shed'], [22, SPATIAL_STOREY, 'Loft']] as const)
  .map(([expressId, kind, name], i, all) => ({ expressId, kind, name, elevation: 0, parentId: all[i - 1]?.[0] ?? 0, containedCount: 0 }));
const tiles = [{ tileId: 1, min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number], sampleProductId: WALL, productCount: 1, rgba8: 0 }];

function blocks() {
  const index = new EntityBlockIndex(64);
  index.appendBatch(Uint32Array.of(1), Uint32Array.of(WALL), Uint32Array.of(55), Uint32Array.of(0), Uint32Array.of(20));
  return index.finalize();
}

async function savedIndex(file: File) {
  const empty = { count: 0, fences: [] };
  const manifest: UnboundedManifest = {
    version: UNBOUNDED_MANIFEST_VERSION, geometryRevision: GEOMETRY_OUTPUT_REVISION,
    fingerprint: await streamingFileKey(file), fileName: file.name, fileSize: file.size, lastModified: 0,
    schema: 'IFC4', stripeHashes, lengthScale: 1, planeAngleToRadians: 1,
    knownRepMapIds: [], rtcZup: [0, 0, 0], needsShift: false, boundsMinYup: [0, 0, 0], boundsMaxYup: [1, 1, 1], tileCount: 1,
    totalEntities: 5, totalProducts: 1, oversizedIdCount: 0, truncatedRecordCount: 0, preambleBase64: btoa(step),
    tableFences: { props: empty, types: empty, voids: empty, styles: empty, materials: empty, tileProducts: empty,
      guid: { count: 0, fenceHi: [], fenceLo: [] } },
    tileRing: { activeSeg: 0, segSizes: [0, 0, 0], entries: [] },
  };
  return { manifest, blocksBuf: serializeBlocksToBuffer(blocks()), tilesMetaBuf: serializeTilesMeta(tiles), spatialTreeBuf: serializeSpatialTree({ nodes }) };
}

/** Every worker of the session: storage, scan and mesher. The scan waits for `scan`. */
function installWorkers(saved: object | null, scan: Promise<'indexed' | 'broken'>) {
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    onmessage?: (event: MessageEvent) => void;
    terminate() {}
    postMessage({ id, kind }: { id?: number; kind?: string }) {
      const answer = (data: object) => queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
      if (kind === 'checkWarm') answer({ id, ok: true, hit: !!saved, ...saved });
      else if (kind === 'scout') answer({ kind: 'scoutDone', scout: {
        schema: 'IFC4', lengthScale: 1, planeAngleToRadians: 1, rtcZup: [0, 0, 0], needsShift: false,
        preamble: new TextEncoder().encode(step), blocks: blocks(), firstProductIds: none, repMapIds: none,
        voidKeys: none, voidVals: none, styleKeys: none, styleVals: none, matKeys: none, matVals: none, typeKeys: none, typeVals: none,
        window0BoundsMin: [0, 0, 0], window0BoundsMax: [1, 1, 1],
      } });
      else if (kind === 'scanFull') void scan.then((end) => {
        if (end === 'broken') return answer({ kind: 'error', message: 'the disk went away' });
        const table = { keys: none, values: none };
        answer({ kind: 'scanBatch', bytesScanned: step.length, totalEntities: 5, batch: {
          props: table, types: table, voids: table, styles: table, materials: table, tileProducts: table, guid: { hi: none, lo: none, ids: none },
        } });
        answer({ kind: 'scanComplete', result: {
          blocks: blocks(), knownRepMapIds: none, stripeHashes, tiles, spatialTree: { nodes },
          boundsMinYup: [0, 0, 0], boundsMaxYup: [1, 1, 1], totalEntities: 5, totalProducts: 1, oversizedIdCount: 0, truncatedRecordCount: 0,
        } });
      });
      else if (id !== undefined) answer({ id, ok: true, supported: true, buffer: null });
    }
  } });
}

function rendererStub(): Renderer {
  const device = {
    limits: { maxBufferSize: 2 ** 28, maxStorageBufferBindingSize: 2 ** 27 },
    createBuffer: ({ size }: { size: number }) => ({ size, destroy() {}, getMappedRange: () => new ArrayBuffer(size), unmap() {} }),
    createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createShaderModule: () => ({}), createRenderPipeline: () => ({}),
    createBindGroup: () => ({}), pushErrorScope() {}, popErrorScope: async () => null, addEventListener() {}, removeEventListener() {},
    queue: { writeBuffer() {}, onSubmittedWorkDone: async () => {} },
  };
  let layer: { destroy(): void } | null = null;
  return {
    getGPUDevice: () => device, getPipeline: () => ({}), isReady: () => true, getScene: () => null, getModelPlacementBounds: () => null, requestRender: () => {},
    getExternalTileLayer: () => layer, setExternalTileLayer: (next: typeof layer) => { if (layer !== next) layer?.destroy(); layer = next; },
    getCamera: () => ({ fitToBounds() {} }),
  } as unknown as Renderer;
}

const replaced: [object, string, PropertyDescriptor | undefined][] = [];
function replace(target: object, key: string, value: unknown) {
  replaced.push([target, key, Object.getOwnPropertyDescriptor(target, key)]);
  Object.defineProperty(target, key, { configurable: true, value });
}
const previousRenderer = getGlobalRenderer();
let api: ReturnType<typeof useIfcLoader>;
function Probe() { api = useIfcLoader(); return null; }

beforeEach(() => {
  for (const level of ['log', 'warn', 'error'] as const) mock.method(console, level, () => undefined);
  replace(globalThis, 'Worker', undefined);
  replace(globalThis, 'location', new URL('https://example.test/?perf.unbounded=1'));
  replace(globalThis, 'GPUBufferUsage', { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 });
  replace(globalThis, 'GPUTextureUsage', { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 });
  replace(globalThis, 'GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  replace(globalThis, 'GPUMapMode', { READ: 1, WRITE: 2 });
  replace(navigator, 'gpu', {});
  replace(navigator, 'storage', { getDirectory: async () => ({}), estimate: async () => ({ quota: 2 ** 34, usage: 0 }), persist: async () => true });
  setGlobalRendererRef({ current: rendererStub() });
  state().resetViewerState();
  state().clearAllModels();
  useViewerStore.setState({ mergeLayers: false });
});
afterEach(() => {
  cleanup();
  state().clearAllModels();
  setGlobalRendererRef({ current: previousRenderer });
  for (const [target, key, descriptor] of replaced.splice(0).reverse()) {
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else Reflect.deleteProperty(target, key);
  }
  mock.restoreAll();
});

async function until(what: string, reached: () => boolean): Promise<void> {
  for (let turn = 0; turn < 400 && !reached(); turn++) await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
  assert.ok(reached(), what);
}

/** Loads as the user does, to the end of `loadFile`. A first index is still being built then. */
async function load(from: 'the file' | 'the saved index', scan: Promise<'indexed' | 'broken'>): Promise<HTMLElement> {
  const file = new File([step], 'harbour.ifc', { lastModified: 0 });
  installWorkers(from === 'the saved index' ? await savedIndex(file) : null, scan);
  const page = render(<><Probe /><SourceHostProvider><ChunkErrorBoundary label="Hierarchy panel"><HierarchyPanel /></ChunkErrorBoundary></SourceHostProvider></>);
  const errors: string[] = [];
  await act(async () => { await api.loadFile(file, { kind: 'primary', modelId: 'harbour' }, { onLoadError: (message) => errors.push(message) }); });
  assert.deepEqual(errors, []);
  assert.equal(state().models.get('harbour')?.isUnboundedStreaming, true);
  return page;
}

for (const from of ['the file', 'the saved index'] as const) {
  it(`lists a model streamed from ${from}, and a click leads back to it (#14655)`, async () => {
    const page = await load(from, Promise.resolve('indexed'));
    await until('the model is indexed', () => state().models.get('harbour')?.geometryLoadState === 'interactive');
    await settle();
    for (const { name } of nodes.slice(0, 3)) assert.ok(page.textContent?.includes(name), `${name} is missing in "${page.textContent}"`);
    assert.equal(federationRegistry.hasModel('harbour'), false);
    assert.equal(state().models.get('harbour')?.maxExpressId, 0xffffffff);
    for (const expressId of [1, WALL]) {
      assert.equal(state().toGlobalId('harbour', expressId), expressId, 'tiles draw raw express ids');
      assert.deepEqual(resolveEntityRef(expressId), { modelId: 'harbour', expressId });
      assert.deepEqual(fromGlobalIdFromModels(state().models, expressId), { modelId: 'harbour', expressId });
    }
  });
}

it('leaves a streamed model whose index breaks alone in the scene, without a range (#14655)', async () => {
  let breakScan!: (end: 'broken') => void;
  await load('the file', new Promise((resolve) => { breakScan = resolve; }));
  breakScan('broken');
  await until('the failure is shown', () => state().models.get('harbour')?.loadState === 'error');
  assert.equal(federationRegistry.hasModel('harbour'), false);
  assert.deepEqual(resolveEntityRef(WALL), { modelId: 'harbour', expressId: WALL });
  const refused: string[] = [];
  await act(async () => { await api.loadFile(new File(['ISO-10303-21;'], 'added.ifc'), { kind: 'federated', modelId: 'added' }, { onLoadError: (message) => refused.push(message) }); });
  assert.equal(refused.length, 1);
  assert.deepEqual([...state().models.keys()], ['harbour'], 'so no other model can take its ids');
});
