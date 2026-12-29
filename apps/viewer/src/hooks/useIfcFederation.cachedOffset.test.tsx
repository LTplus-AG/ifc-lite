/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where an added model that comes from the local cache ends up. Each file has one wall at a known world
 * position. The kernel is replaced by the frame rule every mesh path shares (`resolveRtcFrame`), so
 * a test can hold the primary before its frame is known; the loader, the federation and the store
 * are real. Two models are placed right when their distance on screen is their distance in the world.
 */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { Blob as NativeBlob, File as NativeFile } from 'node:buffer';
import { after, afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { computeSourceFingerprint } from '@ifc-lite/cache';
import { createViewerOpenModel } from '@/lib/flow/open-model';
import { IfcCreator } from '@ifc-lite/create';
import { decodeInstancedShard, encodeInstancedShard, GeometryProcessor, type CoordinateInfo, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { ifcToViewerAxes } from '@ifc-lite/geometry/world-frame';
import { useViewerStore } from '@/store';
import { discardInstancedShards, drainInstancedShards, subscribeInstancedShards } from '@/store/instancedShardQueue';
import { deferred, type Deferred } from '@/test/race.js';
import { installRealCacheCompressionTransport } from '@/test/cache-compression-transport.js';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { CACHE_SIZE_THRESHOLD } from '@/utils/ifcConfig.js';
import { resolveRtcFrame } from '../../../../packages/geometry/src/rtc-frame.js';
import { useIfcFederation } from './useIfcFederation.js';
import { useIfcLoader } from './useIfcLoader.js';

type Point = readonly [number, number, number]; // IFC metres, Z-up
type Kind = 'flat' | 'instanced';
const SITE: Point = [2_600_000, 1_200_000, 400];
const NEIGHBOUR: Point = [2_600_500, 1_199_700, 410]; // the same site: 500 m east, 300 m south, 10 m up
const LOCAL: Point = [20, 30, 0];

interface Scene { at: Point; kind: Kind; /** Meshed against this offset, whatever the loader asks for. */ foreign?: Point; /** Metres east of the wall to a second one, in the same shard. */ long?: number; /** Adds a shard that cannot be decoded. */ unreadable?: boolean; /** Before the kernel knows the frame. */ frame?: Deferred<void>; /** Before the last event. */ end?: Deferred<void>; opened: Deferred<void>; meshed: Deferred<void> }
const scenes = new Map<string, Scene>();
const state = () => useViewerStore.getState();

function scene(name: string, at: Point, kind: Kind, gates: Pick<Scene, 'frame' | 'end'> = {}): Scene {
  const entry = { at, kind, ...gates, opened: deferred(), meshed: deferred() };
  scenes.set(name, entry);
  return entry;
}

function ifc(name: string): File {
  const creator = new IfcCreator({ Name: name });
  creator.addIfcBuildingStorey({ Name: 'Level 1', Elevation: 0 });
  return new File([creator.toIfc().content], `${name}.ifc`);
}

/** What the kernel does with one wall at `scene.at`: subtract the shared offset, or its own past the large-coordinate threshold. */
async function* kernel(this: GeometryProcessor, bytes: Uint8Array, options?: { sharedRtcOffset?: { x: number; y: number; z: number } }): AsyncGenerator<StreamingGeometryEvent> {
  const text = new TextDecoder().decode(new Uint8Array(bytes));
  const model = [...scenes].find(([name]) => text.includes(`'${name}'`))![1];
  model.opened.resolve();
  yield { type: 'start', totalEstimate: 1 };
  await model.frame?.promise;
  const [x, y, z] = model.at;
  const rtc = resolveRtcFrame({ rtcOffset: model.at, needsShift: Math.abs(x) > 10_000 },
    model.foreign ? { x: model.foreign[0], y: model.foreign[1], z: model.foreign[2] } : options?.sharedRtcOffset);
  const used = rtc.needsShift ? rtc : { x: 0, y: 0, z: 0 };
  const local = [x - used.x, y - used.y, z - used.z] as const;
  yield { type: 'rtcOffset', rtcOffset: { x: used.x, y: used.y, z: used.z }, hasRtc: rtc.needsShift };
  const p = ifcToViewerAxes({ x: local[0], y: local[1], z: local[2] });
  const box = { min: p, max: { x: p.x + 1, y: p.y + 1, z: p.z } };
  const coordinateInfo: CoordinateInfo = {
    originShift: { x: 0, y: 0, z: 0 }, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false,
    wasmRtcFrame: { ...used, needsShift: rtc.needsShift },
    ...(rtc.needsShift ? { wasmRtcOffset: { x: used.x, y: used.y, z: used.z } } : {}),
  };
  const triangle = { positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), indices: Uint32Array.of(0, 1, 2) };
  if (model.kind === 'flat') {
    yield { type: 'batch', meshes: [{ expressId: 1, ...triangle, origin: [p.x, p.y, p.z], color: [1, 1, 1, 1] }], coordinateInfo, totalSoFar: 1 };
  } else {
    const shard = encodeInstancedShard([{ ...triangle, origin: [0, 0, 0] }],
      [{ templateIndex: 0, entityId: 1, color: [1, 1, 1, 1], transform: [1, 0, 0, local[0], 0, 1, 0, local[1], 0, 0, 1, local[2], 0, 0, 0, 1] },
        ...(model.long ? [{ templateIndex: 0, entityId: 3, color: [1, 1, 1, 1] as [number, number, number, number], transform: [1, 0, 0, local[0] + model.long, 0, 1, 0, local[1], 0, 0, 1, local[2], 0, 0, 0, 1] }] : [])]);
    // A model without any flat mesh is never stored, so it has one as well.
    yield { type: 'batch', meshes: [{ expressId: 2, ...triangle, origin: [p.x, p.y, p.z], color: [1, 1, 1, 1] }], instancedShards: model.unreadable ? [shard, new ArrayBuffer(12)] : [shard], coordinateInfo, totalSoFar: 2 };
  }
  model.meshed.resolve();
  await model.end?.promise;
  yield { type: 'complete', totalMeshes: 1, coordinateInfo };
}

type Loader = ReturnType<typeof useIfcLoader>;
let toolbar: Loader, panel: Loader, federation: ReturnType<typeof useIfcFederation>, root: Root;
/** New in every test: the viewer remembers which ids ever had instanced geometry, and never reuses one. */
let PRIMARY: string, ADDED: string, test = 0;
let cancelPrimary: () => void;
let shardAt: Map<string, Point>, stopShards: () => void;
function Toolbar(): null { toolbar = useIfcLoader(); return null; }
function Panel(): null { panel = useIfcLoader(); federation = useIfcFederation(panel.loadFile, panel.loadProcessedModel); return null; }

beforeEach(async () => {
  state().resetViewerState(); state().clearAllModels();
  test += 1; PRIMARY = `primary-${test}`; ADDED = `added-${test}`;
  scenes.clear(); shardAt = new Map();
  for (const level of ['log', 'info', 'warn', 'error'] as const) mock.method(console, level, () => undefined);
  mock.method(GeometryProcessor.prototype, 'init', async () => undefined);
  mock.method(GeometryProcessor.prototype, 'processAdaptive', kernel);
  stopShards = subscribeInstancedShards((event) => {
    if (event.kind !== 'enqueued') return;
    for (const { modelId, bytes } of event.shards ?? []) {
      if (bytes.byteLength === 12) continue; // the unreadable one
      const t = decodeInstancedShard(bytes).instances[0].transform;
      shardAt.set(modelId, [t[3], t[7], t[11]]);
    }
  });
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<><Toolbar /><Panel /></>); });
});

afterEach(async () => {
  state().activeLoadCanceller?.();
  for (const { frame, end } of scenes.values()) { frame?.resolve(); end?.resolve(); }
  await act(async () => { root.unmount(); });
  stopShards(); discardInstancedShards();
  state().resetViewerState(); state().clearAllModels();
  mock.restoreAll();
});

/** The wall's place on screen, Y-up. */
function rendered(modelId: string): number[] {
  const shard = shardAt.get(modelId);
  if (shard) { const p = ifcToViewerAxes({ x: shard[0], y: shard[1], z: shard[2] }); return [p.x, p.y, p.z]; }
  const mesh = state().models.get(modelId)!.geometryResult!.meshes[0];
  return [0, 1, 2].map((axis) => (mesh.origin?.[axis] ?? 0) + mesh.positions[axis]);
}

function assertPlaced(first: Point, second: Point): void {
  assert.deepEqual([...state().models.keys()].sort(), [ADDED, PRIMARY].sort());
  const a = rendered(PRIMARY), b = rendered(ADDED);
  const world = ifcToViewerAxes({ x: second[0] - first[0], y: second[1] - first[1], z: second[2] - first[2] });
  const apart = b.map((v, axis) => v - a[axis]);
  assert.ok([world.x, world.y, world.z].every((v, axis) => Math.abs(apart[axis] - v) < 0.001), `${apart} m from the primary to the added model, not ${[world.x, world.y, world.z]}`);
}

/** Fails, rather than hanging the file, when a load never ends. */
async function ends<T>(load: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hung = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error('a load never ended')), 8000); });
  try { return await Promise.race([load, hung]); } finally { clearTimeout(timer); }
}
/** Long enough for a load that nothing holds back to get to its next step. */
const giveTime = async () => { for (let turn = 0; turn < 40; turn++) await new Promise((done) => setTimeout(done, 5)); };

const openPrimary = () => toolbar.loadFile(ifc('primary'), { kind: 'primary', modelId: PRIMARY });

const priorBlob = globalThis.Blob, priorFile = globalThis.File;
Reflect.set(globalThis, 'File', NativeFile); // happy-dom substitutes Date.now() for an explicit zero.
Reflect.set(globalThis, 'Blob', NativeBlob); // fake-indexeddb clones Node's
after(() => { Reflect.set(globalThis, 'Blob', priorBlob); Reflect.set(globalThis, 'File', priorFile); });

/** The smallest file the cache stores: the same model behind a run of spaces. */
async function cacheable(name: string): Promise<File> {
  const small = new Uint8Array(await ifc(name).arrayBuffer());
  const bytes = new Uint8Array(CACHE_SIZE_THRESHOLD + small.length).fill(0x20);
  const header = 'ISO-10303-21;'.length;
  bytes.set(small.subarray(0, header)); bytes.set(small.subarray(header), bytes.length - (small.length - header));
  return new File([bytes], `${name}.ifc`, { lastModified: 4321 });
}

let transport: ReturnType<typeof installRealCacheCompressionTransport>;
beforeEach(() => {
  transport = installRealCacheCompressionTransport();
  // A settled scene, so the cache write starts straight after the load.
  const answers = (own: Record<string, unknown>) => new Proxy(own, { get: (target, key) => (key === 'then' ? undefined : typeof key === 'string' && key in target ? target[key] : () => undefined) });
  const scene = answers({ hasQueuedMeshes: () => false, hasStreamingFragments: () => false, isFinalizeInProgress: () => false, drainColdTier: async () => {}, getInstancedModelIndices: () => [] });
  setGlobalRendererRef({ current: answers({ getScene: () => scene, getGPUDevice: () => ({}) }) } as never);
});
afterEach(async () => { await transport.dispose(); setGlobalRendererRef({ current: null } as never); });

/** The viewport's part: a model is only stored once its shards are drawn. */
const upload = () => drainInstancedShards((shards, settle) => { for (const shard of shards) settle(shard, 'uploaded'); });

/** Opened alone once, which stores it. */
const store = async (file: File) => {
  await act(async () => { await ends(toolbar.loadFile(file, { kind: 'primary', modelId: `alone-${test}` })); upload(); await ends(saved()); });
};
const add = (file: File) => federation.addModel(file, { modelId: ADDED });

/** Change this test's stored entries in place (an earlier test's background write may still land), as an older version of the viewer would have left it. */
async function rewriteEntries(change: (entry: Record<string, unknown>) => void): Promise<number> {
  const db = await new Promise<IDBDatabase>((done, fail) => { const open = indexedDB.open('ifc-lite-cache'); open.onsuccess = () => done(open.result); open.onerror = () => fail(open.error); });
  try {
    return await new Promise((done, fail) => {
      let count = 0;
      const tx = db.transaction('models', 'readwrite'), cursor = tx.objectStore('models').openCursor();
      cursor.onsuccess = () => { if (!cursor.result) return; const entry = cursor.result.value; if (entry.fileName === `added-${test}.ifc`) { change(entry); cursor.result.update(entry); count++; } cursor.result.continue(); };
      tx.oncomplete = () => done(count); tx.onerror = () => fail(tx.error);
    });
  } finally { db.close(); }
}
const entries = () => rewriteEntries(() => undefined);
/** Turns the stored entry into one from before the fix, which does not say whose offset it has. */
const asOldEntry = () => rewriteEntries((entry) => { delete entry.ownFrame; entry.old = true; });
/** The background write of this test's file has landed; `asOldEntry` entries do not count. Must not wait for anything only the fix writes. */
async function saved(): Promise<void> {
  for (let landed = false; !landed;) {
    await new Promise((done) => setTimeout(done, 10));
    await rewriteEntries((entry) => { landed = !entry.old; });
  }
}

it('#15259 the same Flow download can reopen as a federated model without meshing again', async () => {
  scene('primary', SITE, 'flat');
  const name = `added-${test}`, model = scene(name, NEIGHBOUR, 'flat'), file = await cacheable(name);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const open = createViewerOpenModel(async downloaded => {
    await store(downloaded);
    return `alone-${test}`;
  });
  await open(bytes, file.name);
  let storedDate: unknown;
  await rewriteEntries(entry => { storedDate = entry.lastModified; });
  assert.equal(storedDate, 0);
  model.opened = deferred();
  await act(async () => {
    await ends(openPrimary());
    await ends(createViewerOpenModel(add)(bytes, file.name));
  });
  assert.equal(state().models.get(ADDED)?.loadPath, 'cache');
  assert.equal(model.opened.settled(), false);
  assertPlaced(SITE, NEIGHBOUR);
});

for (const change of ['sample', 'gap', 'no digest', 'missing stored hash', 'local after download', 'storage denied'] as const) {
  it(`#15259 a download cannot publish an unverified stored scene (${change})`, async () => {
    const name = `added-${test}`, model = scene(name, SITE, 'flat'), file = await cacheable(name);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const undated = () => new File([bytes], file.name, { lastModified: 0 });
    await store(change === 'local after download' ? undated() : file);
    model.opened = deferred();
    const before = computeSourceFingerprint(bytes).hex;
    if (change === 'no digest') mock.method(crypto.subtle, 'digest', async () => { throw new Error('digest unavailable'); });
    else if (change === 'storage denied') mock.method(IDBDatabase.prototype, 'transaction', () => { throw new DOMException('private mode', 'SecurityError'); });
    else if (change === 'missing stored hash') await rewriteEntries(entry => { delete entry.fullSourceHash; });
    else bytes[change === 'sample' ? 4096 : 128 * 1024] = 9; // space to tab, same valid STEP
    assert.equal(computeSourceFingerprint(bytes).hex === before, change !== 'sample');
    const fresh = change === 'local after download' ? new File([bytes], file.name, { lastModified: 4321 }) : undated();
    let served = false;
    const stop = useViewerStore.subscribe(s => { served ||= s.models.get(PRIMARY)?.loadPath === 'cache'; });
    try {
      await act(async () => { await ends(toolbar.loadFile(fresh, { kind: 'primary', modelId: PRIMARY })); });
      assert.equal(served, false, 'even a transient cache hit would expose the old scene');
      assert.equal(state().models.get(PRIMARY)?.loadPath, 'wasm');
      assert.equal(model.opened.settled(), true);
    } finally { stop(); }
  });
}

/** Two sessions: the file is loaded once and stored; then, from the cache, it joins the primary. */
for (const kind of ['flat', 'instanced'] as const) for (const [size, at] of [['the same site', NEIGHBOUR], ['small coordinates', LOCAL]] as const) {
  for (const cached of [false, true]) {
    // 2600 km from the scene's offset the stored 32-bit transforms are too coarse: that one is meshed again.
    const served = cached && !(kind === 'instanced' && at === LOCAL);
    it(`${kind}, ${size}: added ${cached ? 'with a cached copy, first opened alone' : 'without a cached copy'}`, async () => {
      scene('primary', SITE, kind);
      const name = `added-${test}`, added = scene(name, at, kind), file = await cacheable(name);
      if (cached) { await store(file); added.opened = deferred(); }
      await act(async () => { await ends(openPrimary()); await ends(add(file)); });
      assert.equal(state().models.get(ADDED)?.loadPath, served ? 'cache' : 'wasm');
      assert.equal(added.opened.settled(), !served, 'meshed again only when no cached copy can serve');
      assertPlaced(SITE, at);
      if (cached) assert.equal(await entries(), 1, 'the copy stays for the next time it is opened alone');
    });
  }
}

it('an instanced model meshed far from another model\'s offset is not stored', async () => {
  scene('primary', SITE, 'instanced');
  const name = `added-${test}`, added = scene(name, LOCAL, 'instanced'), file = await cacheable(name);
  await act(async () => { await ends(openPrimary()); await ends(add(file)); upload(); await giveTime(); });
  assert.equal(await entries(), 0);
  added.opened = deferred();
  await act(async () => { await ends(toolbar.loadFile(file, { kind: 'primary', modelId: `alone-${test}` })); });
  assert.equal(added.opened.settled(), true);
  assert.deepEqual(rendered(`alone-${test}`), [20, 0, -30]);
});

it('an added model with a part that cannot be read still registers, and is not stored', async () => {
  scene('primary', SITE, 'instanced');
  const name = `added-${test}`, added = scene(name, NEIGHBOUR, 'instanced'), file = await cacheable(name);
  added.unreadable = true;
  let refusals = 0;
  mock.method(console, 'error', (message: unknown) => { if (String(message).startsWith('[instancedShardsReadable]')) refusals++; });
  await act(async () => { await ends(openPrimary()); assert.equal(await ends(add(file)), ADDED); upload(); await giveTime(); });
  assert.equal(state().models.get(ADDED)?.loadPath, 'wasm');
  assertPlaced(SITE, NEIGHBOUR);
  assert.equal(refusals, 1, 'the write was refused for that part');
  assert.equal(await entries(), 0);
});

/** An entry from before the fix: stored at the primary's offset, which it does not say. */
async function oldEntry(at: Point): Promise<{ added: Scene; file: File }> {
  const name = `added-${test}`, added = scene(name, at, 'instanced'), file = await cacheable(name);
  added.foreign = SITE;
  await store(file);
  assert.equal(await asOldEntry(), 1);
  added.foreign = undefined; added.opened = deferred();
  return { added, file };
}

it('an old entry at a distant model\'s offset, opened alone, is meshed again and replaced', async () => {
  const { added, file } = await oldEntry(LOCAL);
  await act(async () => { await ends(toolbar.loadFile(file, { kind: 'primary', modelId: `again-${test}` })); });
  assert.equal(added.opened.settled(), true, 'meshed again');
  await act(async () => { upload(); await ends(saved()); });
  assert.deepEqual(rendered(`again-${test}`), [20, 0, -30]);
  added.opened = deferred();
  await act(async () => { await ends(toolbar.loadFile(file, { kind: 'primary', modelId: `third-${test}` })); });
  assert.equal(state().models.get(`third-${test}`)?.loadPath, 'cache', 'and only once');
  assert.deepEqual(rendered(`third-${test}`), [20, 0, -30]);
});

it('an old entry at a distant model\'s offset, added to another scene, is meshed again', async () => {
  const { added, file } = await oldEntry(LOCAL);
  scene('primary', [30, 40, 0], 'instanced');
  await act(async () => { await ends(openPrimary()); await ends(add(file)); });
  assert.equal(added.opened.settled(), true, 'meshed again');
  assertPlaced([30, 40, 0], LOCAL);
});

it('an old entry at the offset of a model on the same site still serves', async () => {
  const { added, file } = await oldEntry(NEIGHBOUR);
  await act(async () => { await ends(toolbar.loadFile(file, { kind: 'primary', modelId: `again-${test}` })); });
  assert.equal(added.opened.settled(), false);
  assert.equal(state().models.get(`again-${test}`)?.loadPath, 'cache');
});

it('a cached model added while the primary has no frame yet waits for the frame, and lands right', async () => {
  const name = `added-${test}`; scene(name, NEIGHBOUR, 'instanced');
  const file = await cacheable(name);
  await store(file);
  const frame = deferred(), primary = scene('primary', SITE, 'instanced', { frame });
  await act(async () => {
    const first = openPrimary(); await ends(primary.opened.promise);
    const second = add(file); await giveTime();
    assert.equal(state().models.has(ADDED), false);
    frame.resolve();
    await ends(first); await ends(second);
  });
  assert.equal(state().models.get(ADDED)?.loadPath, 'cache');
  assertPlaced(SITE, NEIGHBOUR);
});

it('a cached model too far from the primary is meshed beside it once the frame is known, not after it', async () => {
  const name = `added-${test}`, added = scene(name, LOCAL, 'instanced'), file = await cacheable(name);
  await store(file);
  added.opened = deferred(); added.meshed = deferred();
  const frame = deferred(), end = deferred(), primary = scene('primary', SITE, 'instanced', { frame, end });
  await act(async () => {
    const first = openPrimary(); await ends(primary.opened.promise);
    const second = add(file); await giveTime();
    assert.equal(added.opened.settled(), false, 'waits for the frame');
    frame.resolve();
    await ends(added.meshed.promise); // the primary has not ended
    end.resolve();
    await ends(first); await ends(second);
  });
  assertPlaced(SITE, LOCAL);
});

it('a cached model waiting for the frame loads at its own offset when the primary fails', async () => {
  const name = `added-${test}`; scene(name, NEIGHBOUR, 'instanced');
  const file = await cacheable(name);
  await store(file);
  const frame = deferred(), primary = scene('primary', SITE, 'instanced', { frame });
  await act(async () => {
    const first = openPrimary(); await ends(primary.opened.promise);
    const second = add(file); await giveTime();
    frame.reject(new Error('the kernel failed'));
    await ends(first); await ends(second);
  });
  assert.equal(state().models.get(ADDED)?.loadPath, 'cache');
  assert.deepEqual(rendered(ADDED).map((v) => v + 0), [0, 0, 0]);
});

for (const [what, stop, left] of [
  ['cancelling the primary', () => cancelPrimary(), () => []],
  ['cancelling the added model', () => state().activeLoadCanceller!(), () => [PRIMARY]],
] as const) {
  it(`${what} ends a cached model that waits for the frame`, async () => {
    const name = `added-${test}`; scene(name, NEIGHBOUR, 'instanced');
    const file = await cacheable(name);
    await store(file);
    const frame = deferred(), primary = scene('primary', SITE, 'instanced', { frame });
    await act(async () => {
      const first = openPrimary(); await ends(primary.opened.promise);
      cancelPrimary = state().activeLoadCanceller!;
      const second = add(file); await giveTime();
      stop();
      assert.equal(await ends(second), null);
      frame.resolve(); await ends(first);
    });
    assert.deepEqual([...state().models.keys()], left());
    assert.equal(state().loading, false);
  });
}

/** East of the primary, just inside and just outside the 10 km the stored positions stay fine enough for. */
const INSIDE: Point = [SITE[0] + 9_990.1234, SITE[1] - 300.4567, 410.789];
const OUTSIDE: Point = [SITE[0] + 10_010.1234, SITE[1] - 300.4567, 410.789];

it('stored while added just inside the limit, the model opens alone from the cache within 1 mm', async () => {
  scene('primary', SITE, 'instanced');
  const name = `added-${test}`, added = scene(name, INSIDE, 'instanced'), file = await cacheable(name);
  await act(async () => { await ends(openPrimary()); await ends(add(file)); upload(); await ends(saved()); });
  added.opened = deferred();
  await act(async () => { await ends(toolbar.loadFile(file, { kind: 'primary', modelId: `alone-${test}` })); });
  assert.equal(added.opened.settled(), false);
  assert.equal(state().models.get(`alone-${test}`)?.loadPath, 'cache');
  const offset = state().models.get(`alone-${test}`)!.geometryResult!.coordinateInfo.wasmRtcOffset!;
  const at = rendered(`alone-${test}`), wanted = ifcToViewerAxes({ x: INSIDE[0] - offset.x, y: INSIDE[1] - offset.y, z: INSIDE[2] - offset.z });
  const off = Math.max(Math.abs(at[0] - wanted.x), Math.abs(at[1] - wanted.y), Math.abs(at[2] - wanted.z));
  assert.ok(off < 0.001, `${off} m off`);
  let own: unknown;
  await rewriteEntries((entry) => { own = entry.ownFrame; });
  assert.equal(own, false, 'stored at the primary\'s offset, and says so');
});

it('added just outside the limit, the model is not stored', async () => {
  scene('primary', SITE, 'instanced');
  const name = `added-${test}`; scene(name, OUTSIDE, 'instanced');
  const file = await cacheable(name);
  await act(async () => { await ends(openPrimary()); await ends(add(file)); upload(); await giveTime(); });
  assert.equal(await entries(), 0);
});

for (const [where, at, served] of [['inside', INSIDE, true], ['outside', OUTSIDE, false]] as const) {
  it(`a cached model that ends up just ${where} the limit is ${served ? 'moved' : 'meshed again'}, and its copy stays as it was`, async () => {
    const name = `added-${test}`, added = scene(name, at, 'instanced'), file = await cacheable(name);
    await store(file);
    let before: unknown, after: unknown;
    await rewriteEntries((entry) => { before = [entry.createdAt, entry.ownFrame]; });
    added.opened = deferred();
    scene('primary', SITE, 'instanced');
    await act(async () => { await ends(openPrimary()); await ends(add(file)); upload(); await giveTime(); });
    assert.equal(state().models.get(ADDED)?.loadPath, served ? 'cache' : 'wasm');
    assert.equal(added.opened.settled(), !served);
    assertPlaced(SITE, at);
    await rewriteEntries((entry) => { after = [entry.createdAt, entry.ownFrame]; });
    assert.deepEqual(after, before, 'never written back');
  });
}

for (const old of [false, true]) {
  it(`a model longer than the limit, stored at its own offset${old ? ' by an older version, is meshed again once and then' : ','} opens from the cache`, async () => {
    const name = `added-${test}`, added = scene(name, SITE, 'instanced'), file = await cacheable(name);
    added.long = 15_000;
    await store(file);
    if (old) {
      await asOldEntry();
      added.opened = deferred();
      await act(async () => { await ends(toolbar.loadFile(file, { kind: 'primary', modelId: `again-${test}` })); });
      assert.equal(added.opened.settled(), true);
      await act(async () => { upload(); await ends(saved()); });
    }
    for (const time of ['second', 'third']) {
      added.opened = deferred();
      await act(async () => { await ends(toolbar.loadFile(file, { kind: 'primary', modelId: `${time}-${test}` })); });
      assert.equal(state().models.get(`${time}-${test}`)?.loadPath, 'cache');
      assert.equal(added.opened.settled(), false);
    }
  });
}

it('a cached model added first shares its offset with one added while it still registers (#14647)', async () => {
  const name = `added-${test}`; scene(name, NEIGHBOUR, 'instanced');
  const file = await cacheable(name);
  await store(file);
  scene('primary', LOCAL, 'flat');
  const other: Point = [SITE[0] + 900, SITE[1] - 100, 405], second = `second-${test}`;
  scene(second, other, 'instanced');
  await act(async () => {
    await ends(openPrimary());
    const cached = add(file), fresh = federation.addModel(ifc(second), { modelId: second });
    await ends(Promise.all([cached, fresh]));
  });
  assert.equal(state().models.get(ADDED)?.loadPath, 'cache');
  const a = rendered(ADDED), b = rendered(second);
  assert.deepEqual(b.map((v, axis) => Math.round((v - a[axis]) * 1000) / 1000), [400, -5, -200]);
});
