/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The browser drops the stored files of a streamed model, and a second file is refused beside it (#14726). The user
 * then sees the model, or a message that says what happened: never an empty view and "Ready".
 *
 * The real loader, add, error card, streaming session, storage client, storage session and tile demand, on files in memory. The
 * scanner, the mesher and the GPU are stand-ins.
 */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { act } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { Toaster } from '@/components/ui/toast.js';
import { dismiss, getToasts } from '@/components/ui/toast-store.js';
import { ViewportLoadErrorCard } from '@/components/viewer/ViewportLoadErrorCard.js';
import { getGlobalRenderer, markGlobalRendererConfigured, setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { activityCanceller, useActivityJournal } from '@/lib/activity/activity-journal.js';
import { EntityBlockIndex } from '@/lib/unbounded/entity-block-index.js';
import { fnv1a64Ascii } from '@/lib/unbounded/sorted-guid-table.js';
import { encodeTilePayload } from '@/lib/unbounded/tile-codec.js';
import type { UnboundedDataStore } from '@/lib/unbounded/unbounded-data-store.js';
import { SPATIAL_PROJECT } from '@/lib/unbounded/unbounded-spatial-tree.js';
import { hashStripeSample } from '@/lib/unbounded/unbounded-stripe-hash.js';
import { useViewerStore } from '@/store';
import { resolve as translate } from '@/i18n/registry';
import { UNBOUNDED_FEDERATION_REASON } from '@/store/unboundedStreaming.js';
import { MemoryOpfs, MemoryStorageWorker } from '@/test/memory-opfs.js';
import { cleanup, click, render } from '@/test/render.js';
import { useIfcFederation } from '../useIfcFederation.js';
import { useIfcLoader } from '../useIfcLoader.js';

const state = () => useViewerStore.getState();
const none = new Uint32Array(0);
const WALL = 7;
const GUID = '0000000000000000000001';
const step = `ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;#${WALL}=IFCWALL('${GUID}',$,'Wall',$,$,$,$,$,$);ENDSEC;`;
const at = step.indexOf(`#${WALL}`);
const bounds = { boundsMinYup: [0, 0, 0], boundsMaxYup: [1, 1, 1] };

function blocks() {
  const index = new EntityBlockIndex(64);
  index.appendBatch(Uint32Array.of(1), Uint32Array.of(WALL), Uint32Array.of(at), Uint32Array.of(0), Uint32Array.of(step.length - at));
  return index.finalize();
}

const tile = () => encodeTilePayload({
  tileId: 1, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1], productIds: Uint32Array.of(WALL), productColors: Uint32Array.of(1),
  opaquePages: [], transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: 1, instanceCount: 0,
});

const guids = () => { const { hi, lo } = fnv1a64Ascii(GUID); return { guidHashHi: Uint32Array.of(hi), guidHashLo: Uint32Array.of(lo), guidIds: Uint32Array.of(WALL) }; };

/** What happens to the storage, or beside the load, when the load reaches a stage. */
let on: Record<string, (() => unknown) | undefined>;
let opfs: MemoryOpfs;

const named = (name: string, message: string) => Object.assign(new Error(message), { name });
/** The ways in which stored files can go. The first two are measured in Chrome 159 (#14704), the others were reported (#14726). */
const losses = {
  'files gone, open ones fail': () => { opfs.dropped = 'private'; },
  'files gone, open ones work': () => { opfs.dropped = 'normal'; },
  'state changed': () => {
    opfs.onOpen = opfs.onRead = () => { throw named('InvalidStateError', 'An operation that depends on state cached in an interface object was made but the state had changed since it was read from disk.'); };
  },
};

class SessionWorker {
  constructor(url: string | URL) {
    if (`${url}`.includes('opfs-storage')) return new MemoryStorageWorker(opfs) as unknown as SessionWorker;
    if (!/unbounded/.test(`${url}`)) this.postMessage = async () => { this.onerror?.(Object.assign(new Event('error'), { message: 'unavailable in node' })); };
  }
  onmessage?: (event: MessageEvent) => void;
  onerror?: (event: Event) => void;
  private asked = 0;
  addEventListener(type: string, listener: (event: Event) => void) { if (type === 'message') this.onmessage = listener; else if (type === 'error') this.onerror = listener; }
  removeEventListener() {}
  terminate() { this.onmessage = undefined; }
  async postMessage({ kind }: { kind: string }): Promise<void> {
    await Promise.resolve();
    const answer = (data: object) => this.onmessage?.(new MessageEvent('message', { data }));
    if (kind === 'scout') answer({ kind: 'scoutDone', scout: {
      schema: 'IFC4', lengthScale: 1, planeAngleToRadians: 1, rtcZup: [0, 0, 0], needsShift: false,
      preamble: new TextEncoder().encode(step.slice(0, at)), blocks: blocks(), firstProductIds: none, repMapIds: none,
      voidKeys: none, voidVals: none, styleKeys: none, styleVals: none, matKeys: none, matVals: none, typeKeys: none, typeVals: none,
      window0BoundsMin: [0, 0, 0], window0BoundsMax: [1, 1, 1],
    } });
    else if (kind === 'scanFull') {
      await on['before the index']?.();
      answer({ kind: 'scanBatch', bytesScanned: at, totalEntities: 0, batch: { propKeys: Uint32Array.of(WALL), propVals: Uint32Array.of(1), ...guids() } });
      await on['during the index']?.();
      answer({ kind: 'scanBatch', bytesScanned: step.length, totalEntities: 1, batch: { tileKeys: Uint32Array.of(1), tileProductIds: Uint32Array.of(WALL) } });
      answer({ kind: 'scanComplete', result: {
        blocks: blocks(), knownRepMapIds: none, stripeHashes: [hashStripeSample(new TextEncoder().encode(step))],
        tiles: [{ tileId: 1, min: [0, 0, 0], max: [1, 1, 1], sampleProductId: WALL, productCount: 1, rgba8: 0 }],
        spatialTree: { nodes: [{ expressId: 1, kind: SPATIAL_PROJECT, name: 'Harbour', elevation: 0, parentId: 0, containedCount: 0 }] },
        ...bounds, totalEntities: 1, totalProducts: 1, oversizedIdCount: 0, truncatedRecordCount: 0,
      } });
    } else if (kind === 'mesh' || kind === 'lookupDone') {
      if (kind === 'mesh') { this.asked = 0; await on['before the tile is meshed']?.(); }
      if (this.asked++ === 0) return answer({ kind: 'lookup', ids: Uint32Array.of(WALL) });
      await on['before the tile is saved']?.();
      answer({ kind: 'tile', heapBytes: 0, result: { buffer: tile(), missingDependencies: 0, missingProducts: none, failedProducts: none } });
    }
  }
}

type Layer = { destroy(): void; hasTile(id: number): boolean; onCameraFrame?: ((eye: readonly number[], fov: number, height: number) => void) | null };
let layer: Layer | null;
function rendererStub(): Renderer {
  const device = {
    limits: { maxBufferSize: 2 ** 28, maxStorageBufferBindingSize: 2 ** 27 },
    createBuffer: ({ size }: { size: number }) => ({ size, destroy() {}, getMappedRange: () => new ArrayBuffer(size), unmap() {} }),
    createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createShaderModule: () => ({}), createRenderPipeline: () => ({}),
    createBindGroup: () => ({}), pushErrorScope() {}, popErrorScope: async () => null, addEventListener() {}, removeEventListener() {},
    queue: { writeBuffer() {}, onSubmittedWorkDone: async () => {} },
  };
  layer = null;
  return {
    getGPUDevice: () => device, getPipeline: () => ({}), isReady: () => true, getScene: () => null, getModelPlacementBounds: () => null, requestRender: () => {}, isGpuTessellationEnabled: () => false,
    getExternalTileLayer: () => layer, setExternalTileLayer: (next: Layer | null) => { if (layer !== next) layer?.destroy(); layer = next; },
    getCamera: () => ({
      fitToBounds() {}, getPosition: () => ({ x: 5, y: 5, z: 5 }), getTarget: () => ({ x: 0, y: 0, z: 0 }), getUp: () => ({ x: 0, y: 1, z: 0 }),
      getFOV: () => 1, getAspect: () => 1.5, getActiveLensShift: () => ({ x: 0, y: 0 }), getProjectionMode: () => 'perspective', getOrthoSize: () => 10,
    }),
  } as unknown as Renderer;
}

const replaced: [object, string, PropertyDescriptor | undefined][] = [];
function replace(target: object, key: string, value: unknown) {
  replaced.push([target, key, Object.getOwnPropertyDescriptor(target, key)]);
  Object.defineProperty(target, key, { configurable: true, value });
}
const previousRenderer = getGlobalRenderer();
let open: ReturnType<typeof useIfcLoader>['loadFile'];
let add: ReturnType<typeof useIfcFederation>['addModel'];
function Probe() { const loader = useIfcLoader(); open = loader.loadFile; add = useIfcFederation(loader.loadFile).addModel; return null; }

beforeEach(() => {
  for (const level of ['log', 'warn', 'error', 'debug'] as const) mock.method(console, level, () => undefined);
  opfs = new MemoryOpfs();
  on = {};
  replace(globalThis, 'Worker', SessionWorker);
  replace(globalThis, 'location', new URL('https://example.test/?perf.unbounded=1'));
  replace(globalThis, 'GPUBufferUsage', { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 });
  replace(globalThis, 'GPUTextureUsage', { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 });
  replace(globalThis, 'GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  replace(globalThis, 'GPUMapMode', { READ: 1, WRITE: 2 });
  replace(navigator, 'gpu', {});
  replace(navigator, 'storage', { getDirectory: async () => ({}), estimate: async () => ({ quota: 2 ** 34, usage: 0 }), persist: async () => true });
  const renderer = rendererStub();
  markGlobalRendererConfigured(renderer);
  setGlobalRendererRef({ current: renderer });
  state().resetViewerState();
  state().clearAllModels();
  useViewerStore.setState({ mergeLayers: false });
});
afterEach(() => {
  cleanup();
  for (const { id } of getToasts()) dismiss(id);
  state().clearAllModels();
  setGlobalRendererRef({ current: previousRenderer });
  for (const [target, key, descriptor] of replaced.splice(0).reverse()) {
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else Reflect.deleteProperty(target, key);
  }
  mock.restoreAll();
});

async function until(what: string, reached: () => boolean): Promise<void> {
  for (let turn = 0; turn < 300 && !reached(); turn++) await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
  assert.ok(reached(), what);
}
const quiet = () => act(async () => { await new Promise((done) => setTimeout(done, 60)); });

const model = () => state().models.get('harbour');
const store = () => model()!.ifcDataStore as unknown as UnboundedDataStore;
const file = () => new File([step], 'harbour.ifc', { lastModified: 0 });
const refuse = (options?: Parameters<typeof add>[1]) => add(new File(['ISO-10303-21;'], 'added.ifc'), options);

/** The model has its index, or has ended with an error. */
const ended = () => model()?.metadataLoadState === 'lazy' || model()?.loadState === 'error';
async function finish(): Promise<void> {
  for (let turn = 0; turn < 40 && !ended(); turn++) await quiet();
  await quiet();
}
const draw = async () => { layer?.onCameraFrame?.([5, 5, 5], 1, 800); await quiet(); await quiet(); };

/** The viewport and the foreground loading flag. The background index has its own activity. */
function seen(page: HTMLElement) {
  const card = page.querySelector('[data-viewport-load-error-card]');
  return {
    drawn: layer?.hasTile(1) ?? false, state: model()?.loadState, foregroundDone: !state().loading,
    says: card?.querySelector('p + p')?.textContent ?? null,
    retry: [...card?.querySelectorAll('button') ?? []].some((button) => button.textContent?.includes('Retry')),
    toasts: [...document.querySelectorAll('[data-toast-seq]')].map((row) => row.textContent),
  };
}
const LOST = /can no longer read the working files.*Load the file again/;
const REFUSED = 'Adding federated models is unavailable in read-only streaming mode';

/** The message about the lost files is there with its Retry, in place of the browser's own words. */
function assertExplained(page: HTMLElement): void {
  const now = seen(page);
  assert.ok(LOST.test(now.says ?? '') && now.retry && now.foregroundDone, `no message about the lost files: ${JSON.stringify(now)}`);
}
/** The refusal is told beside that message, not in its place. */
function assertRefusalTold(page: HTMLElement): void {
  assertExplained(page);
  assert.deepEqual(seen(page).toasts, [REFUSED], 'the refusal is told once');
}
const page = () => render(<><Probe /><ViewportLoadErrorCard /><Toaster /></>);

/** Runs a load to its end. At `stage`, `happens` is called. */
async function run(stage: string, happens: () => unknown): Promise<HTMLElement> {
  const shown = page();
  if (stage === 'before opening') await happens();
  on = { [stage]: happens };
  await act(async () => { await open(file(), { kind: 'primary', modelId: 'harbour' }); });
  await finish();
  if (stage === 'after the index') await act(async () => { await happens(); });
  await draw();
  if (stage === 'after the first draw') await act(async () => { await happens(); });
  await quiet();
  return shown;
}

function lastHarbourLoad() {
  return useActivityJournal.getState().jobs.filter(job => job.kind === 'load' && job.subject === 'harbour.ifc').at(-1);
}

for (const end of ['index complete', 'model removed'] as const) {
  it(`#14726 a refused add cannot finish the streamed load while the index is pending (${end})`, async () => {
    page();
    let resume!: () => void;
    const paused = new Promise<void>(resolve => { resume = resolve; });
    on['before the index'] = () => paused;
    await act(async () => { await open(file(), { kind: 'primary', modelId: 'harbour' }); });
    const job = lastHarbourLoad();
    assert.ok(job);
    const outcome = () => useActivityJournal.getState().jobs.find(row => row.id === job.id)?.outcome;
    try {
      assert.equal(model()?.metadataLoadState, 'bootstrapping');
      assert.equal(state().loading, false, 'the foreground loader released its spinner');
      assert.equal(job.outcome, 'running');
      assert.equal(job.phase, 'Indexing IFC file…');
      assert.equal(activityCanceller(job.id), null, 'the preview no longer owns Cancel');
      await act(async () => { assert.equal(await refuse(), null); });
      assert.equal(outcome(), 'running');
      if (end === 'model removed') act(() => { state().clearAllModels(); });
    } finally {
      resume();
    }
    if (end === 'model removed') {
      assert.equal(outcome(), 'cancelled');
    } else {
      await until('the background index is available', () => model()?.metadataLoadState === 'lazy');
      assert.equal(outcome(), 'completed');
      assert.equal(await store().findByGlobalIdAsync(GUID), WALL);
    }
  });
}

it('#14726 a storage failure during indexing fails the original load activity', async () => {
  const shown = await run('during the index', losses['state changed']);
  assertExplained(shown);
  assert.equal(lastHarbourLoad()?.outcome, 'failed');
  assert.match(lastHarbourLoad()?.detail ?? '', LOST);
});

for (const [loss, stage] of [
  ['files gone, open ones fail', 'before opening'], ['files gone, open ones fail', 'before the index'], ['files gone, open ones fail', 'after the index'],
  ['files gone, open ones work', 'during the index'], ['state changed', 'during the index'],
] as const) {
  it(`LOST ${stage}, then an add is refused [${loss}]: the message and its Retry stay (#14726)`, async () => {
    const shown = await run(stage, losses[loss]);
    assertExplained(shown);
    const refusals: string[] = [];
    await act(async () => { assert.equal(await refuse({ onError: (message) => refusals.push(message) }), null); });
    assertRefusalTold(shown);
    assert.deepEqual(refusals, [translate(UNBOUNDED_FEDERATION_REASON)], 'the caller of the add learns the reason');
  });
}

for (const stage of ['before the index', 'after the index'] as const) it(`LOST ${stage}, just after a refused add: the lost files are what the message says (#14726)`, async () => {
  let adding: Promise<unknown> | undefined;
  const shown = await run(stage, () => { adding = refuse(); losses['files gone, open ones fail'](); });
  await act(async () => { await adding; });
  assertExplained(shown);
});

for (const stage of ['while it is opened', 'before its first tile is read'] as const) it(`LOST STORED INDEX ${stage}, then an add is refused: the message and its Retry stay (#14726)`, async () => {
  const lose = losses['files gone, open ones fail'];
  await run('never', () => {});
  assert.equal(seen(document.body).drawn, true, 'the first opening shows the model and stores its index');
  await act(async () => { state().clearAllModels(); });
  cleanup();
  await quiet();
  if (stage === 'while it is opened') opfs.onRead = () => { opfs.onRead = undefined; lose(); };
  const shown = await run('after the index', stage === 'while it is opened' ? () => {} : lose);
  await act(async () => { await refuse(); });
  assertRefusalTold(shown);
});

for (const stage of ['before the index', 'during the index', 'after the index', 'before the tile is meshed', 'before the tile is saved', 'after the first draw'] as const) {
  it(`REFUSED ADD ${stage}, and nothing is lost: the model is shown (#14726)`, async () => {
    let adding: Promise<unknown> | undefined;
    const shown = await run(stage, () => { adding = refuse(); });
    await act(async () => { await adding; });
    const now = seen(shown);
    assert.deepEqual([now.drawn, now.state, now.says, now.toasts], [true, 'complete', translate(UNBOUNDED_FEDERATION_REASON), []], JSON.stringify(now));
    assert.equal(await store().findByGlobalIdAsync(GUID), WALL);
  });
}

it('RETRY opens the model after its files were lost and two adds were refused (#14726)', async () => {
  const shown = await run('during the index', losses['files gone, open ones fail']);
  for (let added = 0; added < 2; added++) await act(async () => { await refuse(); });
  opfs.dropped = undefined;
  opfs.files.clear();
  on = {};
  const retry = [...shown.querySelectorAll('button')].find((button) => button.textContent?.includes('Retry'));
  assert.ok(retry, JSON.stringify(seen(shown)));
  click(retry);
  await until('the model is indexed', () => model()?.metadataLoadState === 'lazy');
  await draw();
  const now = seen(shown);
  assert.deepEqual([now.drawn, now.state, now.says], [true, 'complete', null], JSON.stringify(now));
});

/** The page is hidden for another one, and shown again if the browser `kept` it for Back. */
function leave(kept: boolean): void {
  for (const type of kept ? ['pagehide', 'pageshow'] : ['pagehide']) window.dispatchEvent(Object.assign(new Event(type), { persisted: kept }));
}

for (const stage of ['before the index', 'during the index', 'after the index', 'before the tile is saved', 'after the first draw'] as const) {
  it(`BACK to a page the browser kept, left ${stage}: the model is shown and can be searched (#14726)`, async () => {
    const shown = await run(stage, () => leave(true));
    const now = seen(shown);
    assert.deepEqual([now.drawn, now.state, now.says, now.toasts], [true, 'complete', null, []], JSON.stringify(now));
    assert.equal(await store().findByGlobalIdAsync(GUID), WALL);
  });
}

it('BACK to a page the browser kept, but its stored files are gone: the message and Retry are there (#14726)', async () => {
  const shown = await run('after the first draw', () => { leave(true); losses['files gone, open ones fail'](); });
  await act(async () => { await assert.rejects(store().findByGlobalIdAsync(GUID)); });
  await quiet();
  assertExplained(shown);
});

it('LEFT for good, also after a first Back: the session ends and frees its files (#14726)', async () => {
  await run('after the first draw', () => leave(true));
  assert.ok(layer, 'the session goes on after the first Back');
  await act(async () => { leave(false); });
  await quiet();
  assert.equal(layer, null, 'the session has ended');
  const folder = await opfs.host({}).getKeyDir('harbour', false);
  (await folder.openSync('props.sst')).close();
});
