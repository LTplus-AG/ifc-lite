/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A streamed first model owns no id range: it is alone in the scene, and its store reads ids from
 * disk instead of listing them. The end of its load must not mistake it for a failed one (#14655),
 * and a model added while the file is not yet known to stream must not join it (#14656, #14695).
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
import { ViewportLoadErrorCard } from '@/components/viewer/ViewportLoadErrorCard.js';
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
import { resolve as translate } from '@/i18n/registry';
import { UNBOUNDED_FEDERATION_REASON } from '@/store/unboundedStreaming.js';
import { runLandXmlWorker } from '@/test/landxml-worker.js';
import { deferred } from '@/test/race.js';
import { cleanup, click, render, settle } from '@/test/render.js';
import { scanTestRenderer } from '@/test/scan-federation.js';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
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

/** Every worker of the session: storage, scan and mesher. The scan waits for `scan`. A point cloud's decoder has its two points once `points` is there. A LandXML parser waits for `beforeMessage` each time. */
function installWorkers(saved: object | null, scan: Promise<'indexed' | 'broken'>, points: Promise<void> = Promise.resolve(), beforeMessage: (message: object) => Promise<void> = async () => {}) {
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    onmessage?: (event: MessageEvent) => void;
    onerror?: (event: Event) => void;
    decoded = false;
    ended = false;
    answered?: (answer: { federatedStreaming?: boolean }) => void;
    constructor(url: string | URL, options?: WorkerOptions) {
      // Any other worker reports itself unavailable, which its callers handle.
      if (/landXml\.worker/.test(`${url}`)) this.postMessage = (message) => this.parseLandXml(message);
      else if (!/unbounded|opfs/.test(`${url}`) && options?.name !== 'ifclite-pointcloud-decode') this.postMessage = () => queueMicrotask(() => this.onerror?.(Object.assign(new Event('error'), { message: 'unavailable in node' })));
    }
    addEventListener(type: string, listener: (event: Event) => void) { if (type === 'message') this.onmessage = listener; else if (type === 'error') this.onerror = listener; }
    removeEventListener() {}
    terminate() { this.ended = true; }
    parseLandXml(message: { file?: File; federatedStreaming?: boolean }) {
      if (!message.file) return this.answered?.(message);
      void runLandXmlWorker(message.file, async (part) => {
        await beforeMessage(part);
        return new Promise((resolve) => {
          this.answered = resolve;
          if (!this.ended) this.onmessage?.(new MessageEvent('message', { data: structuredClone(part) }));
        });
      });
    }
    postMessage({ id, kind, requestId }: { id?: number; kind?: string; requestId?: number; file?: File; federatedStreaming?: boolean }) {
      const answer = (data: object) => queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
      const bbox = { min: [0, 0, 0], max: [1, 1, 1] };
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
      else if (kind === 'open' || kind === 'reopen') answer({ kind: 'opened', requestId, sourceId: 1, info: { totalPointCount: 2, bbox, hasColor: false, hasClassification: false, hasIntensity: false } });
      else if (kind === 'next') void points.then(() => {
        answer({ kind: 'chunk', requestId, sourceId: 1, chunk: this.decoded ? null : { positions: new Float32Array([0, 0, 0, 1, 1, 1]).buffer, pointCount: 2, normalState: 'absent', bbox } });
        this.decoded = true;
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
/** Another component's loader, which the first one's checks do not reach. */
let panel: ReturnType<typeof useIfcLoader>;
function Panel() { panel = useIfcLoader(); return null; }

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
  mock.timers.reset();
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
  it(`lists a model streamed from ${from}, and its ids lead back to it (#14655)`, async () => {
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

  it(`selects the element of a clicked hierarchy row in a model streamed from ${from} (#14655)`, async () => {
    const page = await load(from, Promise.resolve('indexed'));
    await until('the model is indexed', () => state().models.get('harbour')?.geometryLoadState === 'interactive');
    await settle();
    for (const { name, expressId } of nodes.slice(0, 3)) {
      const rows = [...page.querySelectorAll('[role="treeitem"]')].filter((row) => row.textContent?.includes(name));
      assert.equal(rows.length, 1, `one row for ${name}`);
      click(rows[0]!);
      assert.equal(state().selectedEntityId, expressId, `the global id of ${name}`);
      assert.deepEqual(state().selectedEntity, { modelId: 'harbour', expressId });
      assert.deepEqual([...page.querySelectorAll('[role="treeitem"][aria-selected="true"]')].map((row) => row.textContent?.includes(name)), [true], `only the row of ${name} is marked`);
    }
  });
}

it('opens the same file when Retry is pressed after the browser said nothing about its storage (#14704)', async () => {
  const { estimate } = navigator.storage;
  navigator.storage.estimate = async () => { throw new Error('not now'); };
  installWorkers(null, Promise.resolve('indexed'));
  const page = render(<><Probe /><ViewportLoadErrorCard /></>);
  await act(async () => { await api.loadFile(new File([step], 'harbour.ifc', { lastModified: 0 }), { kind: 'primary', modelId: 'harbour' }); });
  assert.match(page.textContent ?? '', /could not be checked/);
  assert.equal(state().models.size, 0);
  navigator.storage.estimate = estimate;
  click([...page.querySelectorAll('button')].find((button) => button.textContent?.includes('Retry'))!);
  await until('the model is indexed', () => state().models.get('harbour')?.geometryLoadState === 'interactive');
  assert.equal(state().models.get('harbour')?.name, 'harbour.ifc');
  assert.equal(state().error, null);
  assert.equal(page.textContent, '');
});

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

/** Opens the streamed file, but holds it before the scene shows that it streams. */
async function openHeld(): Promise<{ release(): Promise<void> }> {
  const quota = deferred();
  replace(navigator, 'storage', { getDirectory: async () => ({}), estimate: async () => { await quota.promise; return { quota: 2 ** 34, usage: 0 }; }, persist: async () => true });
  render(<><Probe /><Panel /></>);
  const errors: string[] = [];
  const opening = api.loadFile(new File([step], 'harbour.ifc', { lastModified: 0 }), { kind: 'primary', modelId: 'harbour' }, { onLoadError: (message) => errors.push(message) });
  return {
    async release() {
      assert.equal(state().models.get('harbour')?.isUnboundedStreaming ?? false, false, 'the add started before the file was known to stream');
      quota.resolve();
      await act(async () => { await opening; });
      assert.deepEqual(errors, []);
      assert.equal(state().models.get('harbour')?.isUnboundedStreaming, true);
    },
  };
}

function add(file: File): { ended: Promise<void>; refused: string[] } {
  const refused: string[] = [];
  return { refused, ended: panel.loadFile(file, { kind: 'federated', modelId: 'added' }, { onLoadError: (message) => refused.push(message) }) };
}

function assertAlone(refused: string[]): void {
  assert.deepEqual([...state().models.keys()], ['harbour']);
  assert.deepEqual(refused, [translate(UNBOUNDED_FEDERATION_REASON)]);
  assert.equal(state().error, translate(UNBOUNDED_FEDERATION_REASON));
  assert.equal(state().loading, false);
  assert.equal(federationRegistry.hasModel('added'), false);
  assert.deepEqual(resolveEntityRef(WALL), { modelId: 'harbour', expressId: WALL });
}

it('refuses a model whose load began before the file was known to stream (#14656)', async () => {
  installWorkers(null, Promise.resolve('indexed'));
  const harbour = await openHeld();
  const file = new File([buildTriangleGlb(43)], 'added.glb'), reading = deferred(), read = deferred();
  const arrayBuffer = file.arrayBuffer.bind(file);
  file.arrayBuffer = async () => { reading.resolve(); await read.promise; return arrayBuffer(); };
  const { ended, refused } = add(file);
  await reading.promise;
  await harbour.release();
  await act(async () => { read.resolve(); await ended; });
  assertAlone(refused);
});

it('takes a refused scan off the screen (#14656)', async () => {
  const chunk = deferred();
  installWorkers(null, Promise.resolve('indexed'), chunk.promise);
  const { renderer } = scanTestRenderer();
  setGlobalRendererRef({ current: Object.assign(renderer, rendererStub(), { whenReady: async () => {} }) });
  const harbour = await openHeld();
  const { ended, refused } = add(new File(['0 0 0\n1 1 1\n'], 'site.xyz'));
  await until(`the scan is streaming: ${state().error}`, () => renderer.getPointCloudAssetCount() === 1);
  await harbour.release();
  assert.equal(renderer.getPointCloudAssetCount(), 1, 'the scan is still there');
  await act(async () => { chunk.resolve(); await ended; });
  assertAlone(refused);
  assert.equal(renderer.getPointCloudAssetCount(), 0);
  assert.equal(state().pointCloudAssetCount, 0);
});

it('refuses a LandXML file before it takes ids or draws (#14656)', async () => {
  installWorkers(null, Promise.resolve('indexed'));
  const harbour = await openHeld();
  const phases = new Set<string | undefined>(), stop = useViewerStore.subscribe((now) => phases.add(now.progress?.phase));
  try {
    // Long enough that its fingerprint also reads past the start, which only happens once the load is under way.
    const file = new File([`<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">${' '.repeat(2 ** 20)}</LandXML>`], 'survey.xml');
    const reading = deferred(), read = deferred(), slice = file.slice.bind(file);
    file.slice = (start = 0, ...rest) => {
      const part = slice(start, ...rest);
      if (start > 0) { const bytes = part.arrayBuffer.bind(part); part.arrayBuffer = async () => { reading.resolve(); await read.promise; return bytes(); }; }
      return part;
    };
    const { ended, refused } = add(file);
    await reading.promise;
    await harbour.release();
    await act(async () => { read.resolve(); await ended; });
    assertAlone(refused);
    assert.equal(phases.has('Parsing LandXML TIN surfaces'), false);
  } finally { stop(); }
});

/** A survey of two surfaces, whose parser stops before `held`, and a renderer that shows what is drawn. */
async function holdSurvey(held: (message: object) => boolean) {
  const reached = deferred(), go = deferred(), drawn = new Set<number>(), everDrawn: number[] = [];
  installWorkers(null, Promise.resolve('indexed'), undefined, async (message) => { if (held(message)) { reached.resolve(); await go.promise; } });
  const scene = { removeMeshesForEntities: (ids: Iterable<number>) => { for (const id of ids) drawn.delete(id); }, drainColdTier: async () => {}, setColdGeometryProvider() {}, getInstancedModelIndices: () => [] };
  setGlobalRendererRef({ current: Object.assign(rendererStub(), {
    getScene: () => scene,
    addMeshes(meshes: { expressId: number }[]) { for (const { expressId } of meshes) { drawn.add(expressId); everDrawn.push(expressId); } return { ok: true }; },
  }) as unknown as Renderer });
  const reserve = mock.method(federationRegistry, 'reserveModel');
  const harbour = await openHeld();
  const surface = (at: number) => `<Surface name="TIN ${at}"><Definition surfType="TIN"><Pnts><P id="1">${at} ${at} 0</P><P id="2">${at} ${at + 10} 0</P><P id="3">${at + 10} ${at} 2</P></Pnts><Faces><F>1 2 3</F></Faces></Definition></Surface>`;
  const adding = add(new File([`<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2"><Units><Metric linearUnit="meter" elevationUnit="meter"/></Units><Surfaces>${surface(0)}${surface(20)}</Surfaces></LandXML>`], 'survey.xml'));
  let over = false;
  void adding.ended.then(() => { over = true; });
  await Promise.race([reached.promise, adding.ended.then(() => assert.fail(`the survey ended before it was held: ${adding.refused}`))]);
  return { harbour, go, drawn, everDrawn, reserved: () => reserve.mock.calls.length, refused: adding.refused, end: () => until('the survey ends', () => over) };
}
const isSecondPart = (message: object) => 'component' in message && (message.component as { mesh: { expressId: number } }).mesh.expressId === 2;

it('stops a LandXML file that is still parsing before it takes ids or draws (#14695)', async () => {
  // The check every 25 ms stays out of it, so that the step itself has to notice.
  mock.timers.enable({ apis: ['setInterval'] });
  const survey = await holdSurvey((message) => 'federatedAdmissionComplete' in message);
  await survey.harbour.release();
  survey.go.resolve();
  await survey.end();
  assert.deepEqual(survey.everDrawn, [], 'nothing was drawn beside the streamed file');
  assert.equal(survey.reserved(), 0, 'no ids were taken');
  assertAlone(survey.refused);
});

it('takes a LandXML file that is partly drawn off the screen at its next part (#14695)', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const survey = await holdSurvey(isSecondPart);
  assert.equal(survey.drawn.size, 1, 'the first part is on the screen');
  await survey.harbour.release();
  survey.go.resolve();
  await survey.end();
  assert.deepEqual([...survey.drawn], []);
  assert.equal(survey.everDrawn.length, 1, 'the second part was never drawn');
  assertAlone(survey.refused);
});

it('takes a partly drawn LandXML file off the screen while its parser is still busy (#14695)', async () => {
  const survey = await holdSurvey(isSecondPart);
  assert.equal(survey.drawn.size, 1, 'the first part is on the screen');
  await survey.harbour.release();
  try { await survey.end(); } finally { survey.go.resolve(); }
  assert.deepEqual([...survey.drawn], []);
  assertAlone(survey.refused);
  await settle();
  assert.equal(survey.everDrawn.length, 1);
});
