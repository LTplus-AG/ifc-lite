/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The browser drops the stored files of a streamed model, or a second file is refused beside it, at each stage of the
 * load (#14726). The user then sees the model, or a message that says what happened: never an empty view and "Ready".
 *
 * The real loader, add, error card, streaming session, storage client, storage session and tile demand, on files in memory. The
 * scanner, the mesher and the GPU are stand-ins.
 */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock, type TestContext } from 'node:test';
import { act } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { Toaster } from '@/components/ui/toast.js';
import { ViewportLoadErrorCard } from '@/components/viewer/ViewportLoadErrorCard.js';
import { getGlobalRenderer, markGlobalRendererConfigured, setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { EntityBlockIndex } from '@/lib/unbounded/entity-block-index.js';
import { fnv1a64Ascii } from '@/lib/unbounded/sorted-guid-table.js';
import { encodeTilePayload } from '@/lib/unbounded/tile-codec.js';
import type { UnboundedDataStore } from '@/lib/unbounded/unbounded-data-store.js';
import { SPATIAL_PROJECT } from '@/lib/unbounded/unbounded-spatial-tree.js';
import { hashStripeSample } from '@/lib/unbounded/unbounded-stripe-hash.js';
import { useViewerStore } from '@/store';
import { UNBOUNDED_FEDERATION_REFUSAL_MESSAGE } from '@/store/unboundedStreaming.js';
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
let opfs: LossyOpfs;

const named = (name: string, message: string) => Object.assign(new Error(message), { name });
class LossyOpfs extends MemoryOpfs {
  /** Each write reports 4294967292 bytes (-4), as in #14726. */
  cut = false;
  override host(...args: Parameters<MemoryOpfs['host']>) {
    const host = super.host(...args);
    return { ...host, getKeyDir: async (...key: Parameters<typeof host.getKeyDir>) => {
      const dir = await host.getKeyDir(...key);
      return { ...dir, openSync: async (name: string) => {
        const open = await dir.openSync(name);
        return { ...open, write: (...write: Parameters<typeof open.write>) => (this.cut ? 4294967292 : open.write(...write)) };
      } };
    } };
  }
}
/** The ways in which stored files can go. The first two are measured in Chrome 159 (#14704), the others were reported (#14726). */
const losses = {
  'files gone, open ones fail': () => { opfs.dropped = 'private'; },
  'files gone, open ones work': () => { opfs.dropped = 'normal'; },
  'state changed': () => {
    opfs.onOpen = opfs.onRead = () => { throw named('InvalidStateError', 'An operation that depends on state cached in an interface object was made but the state had changed since it was read from disk.'); };
  },
  'writes report nonsense': () => { opfs.cut = true; },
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
    getGPUDevice: () => device, getPipeline: () => ({}), isReady: () => true, getScene: () => null, getModelPlacementBounds: () => null, requestRender: () => {},
    getExternalTileLayer: () => layer, setExternalTileLayer: (next: Layer | null) => { if (layer !== next) layer?.destroy(); layer = next; },
    getCamera: () => ({ fitToBounds() {}, getPosition: () => ({ x: 5, y: 5, z: 5 }), getTarget: () => ({ x: 0, y: 0, z: 0 }) }),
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
  opfs = new LossyOpfs();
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
const refuse = () => add(new File(['ISO-10303-21;'], 'added.ifc'));

/** The model has its index, or has ended with an error. */
const ended = () => model()?.metadataLoadState === 'lazy' || model()?.loadState === 'error';
async function finish(): Promise<void> {
  for (let turn = 0; turn < 40 && !ended(); turn++) await quiet();
  await quiet();
}
const draw = async () => { layer?.onCameraFrame?.([5, 5, 5], 1, 800); await quiet(); await quiet(); };

/** What the user has in front of them. "Ready" is the status line of a viewer that is not loading. */
function seen(page: HTMLElement) {
  const card = page.querySelector('[data-viewport-load-error-card]');
  return {
    drawn: layer?.hasTile(1) ?? false, state: model()?.loadState, ready: !state().loading,
    says: card?.querySelector('p + p')?.textContent ?? null,
    retry: [...card?.querySelectorAll('button') ?? []].some((button) => button.textContent?.includes('Retry')),
    toasts: [...document.querySelectorAll('[data-toast-seq]')].map((row) => row.textContent),
  };
}
const LOST = /can no longer read the working files.*Load the file again/;
const RAW = /state cached in an interface|could not be found at the time|getSize failed|opfs-storage|short (run|SST|write)|4294967292/;

/** The model is there, or the message about its lost files is, with a Retry. Never the browser's own words. */
function assertShownOrExplained(t: TestContext, page: HTMLElement): void {
  const now = seen(page);
  const raw = RAW.test(`${now.says} ${now.toasts.join(' ')}`);
  const ok = !raw && (now.drawn && now.state === 'complete' || LOST.test(now.says ?? '') && now.retry);
  if (!ok) t.diagnostic(`SEEN ${JSON.stringify(now)}`);
  assert.ok(ok, `${raw ? 'raw browser message' : 'no message about the lost files'}: ${JSON.stringify(now)}`);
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

const STAGES = ['before opening', 'before the index', 'during the index', 'after the index', 'before the tile is meshed', 'before the tile is saved', 'after the first draw'] as const;

for (const [loss, lose] of Object.entries(losses)) for (const stage of STAGES) {
  it(`LOST ${stage} [${loss}] (#14726)`, async (t) => {
    assertShownOrExplained(t, await run(stage, lose));
  });
  if (stage !== 'before opening') it(`LOST ${stage}, just after a refused add [${loss}] (#14726)`, async (t) => {
    let adding: Promise<unknown> | undefined;
    const shown = await run(stage, () => { adding = refuse(); lose(); });
    await act(async () => { await adding; });
    assertShownOrExplained(t, shown);
  });
  it(`LOST ${stage}, then an add is refused [${loss}] (#14726)`, async (t) => {
    const shown = await run(stage, lose);
    await act(async () => { await refuse(); });
    assertShownOrExplained(t, shown);
  });
}

/** Opens the file once, so that its index and its tile are stored, and closes it. */
async function keepIndex(): Promise<void> {
  await run('never', () => {});
  assert.equal(seen(document.body).drawn, true, 'the first opening shows the model');
  await act(async () => { state().clearAllModels(); });
  cleanup();
  await quiet();
}
for (const [loss, lose] of Object.entries(losses)) for (const stage of ['while it is opened', 'before its first tile is read'] as const) {
  for (const second of ['alone', 'then an add is refused'] as const) it(`LOST STORED INDEX ${stage}, ${second} [${loss}] (#14726)`, async (t) => {
    await keepIndex();
    if (stage === 'while it is opened') {
      const again = () => opfs.onRead?.('manifest.json');
      opfs.onRead = () => { opfs.onRead = undefined; lose(); return again(); };
    }
    const shown = await run('after the index', stage === 'while it is opened' ? () => {} : lose);
    if (second !== 'alone') await act(async () => { await refuse(); });
    assertShownOrExplained(t, shown);
  });
}

for (const stage of STAGES.slice(1)) it(`REFUSED ADD ${stage}, and nothing is lost: the model is shown (#14726)`, async () => {
  let adding: Promise<unknown> | undefined;
  const shown = await run(stage, () => { adding = refuse(); });
  await act(async () => { await adding; });
  const now = seen(shown);
  assert.deepEqual([now.drawn, now.state, now.says], [true, 'complete', UNBOUNDED_FEDERATION_REFUSAL_MESSAGE], JSON.stringify(now));
  assert.equal(await store().findByGlobalIdAsync(GUID), WALL);
});

for (const [what, ask] of [['a search by GlobalId', () => store().findByGlobalIdAsync(GUID)], ['the properties panel', () => store().getPropertiesAsync(WALL)]] as const) {
  it(`LOOKUP ${what} is the first to find the files of an open model gone (#14726)`, async () => {
    const shown = await run('after the first draw', losses['files gone, open ones fail']);
    await act(async () => { await assert.rejects(ask()); });
    await quiet();
    const now = seen(shown);
    assert.ok(LOST.test(now.says ?? '') && now.retry && !RAW.test(now.toasts.join(' ')), JSON.stringify(now));
  });
}

for (const second of [false, true]) it(`RETRY opens the model after its files were lost${second ? ' and an add was refused' : ''} (#14726)`, async () => {
  const shown = await run('during the index', losses['files gone, open ones fail']);
  if (second) await act(async () => { await refuse(); });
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

for (const stage of ['during the index', 'after the first draw'] as const) it(`PAGEHIDE of a page the browser keeps, ${stage}, and back: the model or a message is shown (#14726)`, async () => {
  const shown = await run(stage, () => {
    for (const type of ['pagehide', 'pageshow']) window.dispatchEvent(Object.assign(new Event(type), { persisted: true }));
  });
  const now = seen(shown);
  assert.ok(now.drawn || now.says, JSON.stringify(now));
});
