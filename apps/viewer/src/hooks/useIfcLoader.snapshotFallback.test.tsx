/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An instant reopen that is withdrawn (#12980), and then a load that ends without a model (#14549).
 * The reopen begins the row and draws before it knows whether the stored copy is good. Whatever the load
 * leaves on screen has to own its ids, what was withdrawn must not, and a file that is added meanwhile
 * waits for that.
 *
 * The real loader, reopen, engine and parser. The disk, the GPU and the processing server are stand-ins.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
(globalThis as { __VITE_ENV__?: Record<string, unknown> }).__VITE_ENV__ = { MODE: 'test', VITE_USE_SERVER: 'true' }; // no address: no server until a test names one
import { afterEach, beforeEach, it, mock, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IfcCreator } from '@ifc-lite/create';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { BufferWriter } from '@ifc-lite/cache';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { IfcParser } from '@ifc-lite/parser';
import { encodeSceneSnapshot } from '@ifc-lite/renderer';
import { federationRegistry } from '@ifc-lite/renderer/core';
import { IfcServerClient } from '@ifc-lite/server-client';
import { writeInstancedShards } from '../../../../packages/cache/src/sections/instanced-shards.js';
const harness = await import('@/test/blank-ifc-loader-harness.js');
const { resolveEntityRef, useViewerStore } = await import('@/store');
const { drainInstancedShards, instancedShardSupplyToken } = await import('@/store/instancedShardQueue');
const { StoreGeometryBackingTap } = await import('@/lib/geometry-backing/store-backing-tap');
const { acknowledgeSnapshotTypeIndex, snapshotTypeIndex, subscribeSnapshotTypeIndex } = await import('@/components/viewer/snapshot-type-index');
const { resetProcessedModelRequestsForTests } = await import('@/lib/processed-model');
const { setProcessingServerUrl } = await import('@/lib/processing-server');
const { buildShardBytes } = await import('@/test/instanced-shard-fixture.js');
const { loadDialogs } = await import('@/test/dialog-host.js');
const { click, waitFor } = await import('@/test/render.js');
const { disk, SnapshotWorker, storedSceneRenderer, storeOnDisk } = await import('@/test/stored-snapshot.js');
const { registerOpfsFastReopen } = await import('./opfsReopenBridge.js');
const { tryOpfsFastReopen } = await import('./opfsReopen.js');
const { abandonAdoptedSceneSnapshot, publishAdoptedSceneMeshes } = await import('./sceneSnapshotLoad.js');
const { setGlobalRendererRef } = await import('./useBCF.js');
const { useIfcCache } = await import('./useIfcCache.js');
const { sceneSnapshotKey } = await import('@/components/viewer/sceneSnapshotOwnership');
const { TypeHiddenIndex } = await import('@/components/viewer/type-hidden-index');

type Reopen = Parameters<typeof registerOpfsFastReopen>[0] & {};
type Adopted = Parameters<typeof publishAdoptedSceneMeshes>[0];

const options = { skip: harness.skip, timeout: 60_000 };
const state = () => useViewerStore.getState();
/** An added model's offset behind a first whose highest express id is `max`: one gap id plus the overlay headroom. */
const offsetAfter = (max: number) => max + 1_000_001;
const STORED_ONLY = 90_000; // an id only the stored copy draws

function ifc(name: string, walls: number): { file: File; walls: number[] } {
  const creator = new IfcCreator({ Name: name });
  const level = creator.addIfcBuildingStorey({ Name: 'Level', Elevation: 0 });
  for (let i = 0; i < walls; i++) creator.addIfcWall(level, { Start: [0, i * 5, 0], End: [3 + i, i * 5, 0], Thickness: 0.2, Height: 3 });
  const { content } = creator.toIfc();
  return { file: new File([content + '\n'.repeat(4096)], `${name}.ifc`), walls: [...content.matchAll(/#(\d+)\s*=\s*IFCWALL\(/g)].map((match) => Number(match[1])) };
}

let root: Root, container: HTMLDivElement;
let loadFromCache: ReturnType<typeof useIfcCache>['loadFromCache'];
function CacheProbe() { loadFromCache = useIfcCache().loadFromCache; return null; }
let ranges: { modelId: string; max: number; offset: number }[];
let scene: ReturnType<typeof storedSceneRenderer>, events: string[];

function replace(t: TestContext, target: object, key: PropertyKey, descriptor: PropertyDescriptor): void {
  const before = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  t.after(() => { if (before) Object.defineProperty(target, key, before); else Reflect.deleteProperty(target, key); });
}

beforeEach(async () => {
  if (harness.skip) return;
  for (const level of ['log', 'warn', 'error'] as const) mock.method(console, level, () => undefined);
  events = [];
  scene = storedSceneRenderer(events);
  setGlobalRendererRef({ current: scene.renderer });
  ranges = [];
  const register = federationRegistry.registerModel;
  mock.method(federationRegistry, 'registerModel', (modelId: string, max: number) => {
    const offset = register.call(federationRegistry, modelId, max);
    ranges.push({ modelId, max, offset });
    return offset;
  });
  const { ConfirmDialogHost } = await loadDialogs();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => { root.render(<><ConfirmDialogHost /><CacheProbe /></>); });
});

afterEach(async () => {
  if (harness.skip) return;
  await act(async () => { state().activeLoadCanceller?.(); root.unmount(); });
  container.remove();
  setGlobalRendererRef(null);
  registerOpfsFastReopen(null);
  resetProcessedModelRequestsForTests();
});

/** Runs `reopen` as the loader's reopen, then `withdrawn` before the loader goes on. The engine must not find the disk's `Worker`. */
function onReopen(t: TestContext, reopen: Reopen, withdrawn: () => void | Promise<void>): void {
  replace(t, navigator, 'gpu', { value: {} });
  replace(t, navigator, 'storage', { value: { getDirectory() {} } });
  replace(t, navigator, 'locks', { value: { request: async (_name: string, first: unknown, second?: () => Promise<void>) => ((second ?? first) as () => Promise<void>)() } });
  replace(t, globalThis, 'Worker', { value: SnapshotWorker, writable: true });
  t.after(subscribeSnapshotTypeIndex(() => acknowledgeSnapshotTypeIndex(snapshotTypeIndex())));
  registerOpfsFastReopen(async (params) => {
    const outcome = await reopen(params);
    Reflect.deleteProperty(globalThis, 'Worker');
    assert.equal(outcome, 'miss');
    await withdrawn();
    return outcome;
  });
}

/** The stored copy of `file` draws, with an id of its own, and is then withdrawn: its metadata cannot be read. */
async function drawnAndWithdrawn(t: TestContext, file: File, withdrawn: () => void | Promise<void> = () => {}): Promise<void> {
  await storeOnDisk(file, { worldView: false, shards: [buildShardBytes(STORED_ONLY)], maxExpressId: STORED_ONLY });
  disk.files.set('meta.bin', disk.files.get('meta.bin')!.slice(0, 40));
  onReopen(t, tryOpfsFastReopen, async () => {
    assert.deepEqual(events, ['part', 'drawn', 'cleared'], 'the stored scene was drawn and taken away again');
    await withdrawn();
  });
}

const add = (file: File, from: 'same' | 'other') => (from === 'same' ? harness.hook : harness.secondHook)!.loadFile(file, { kind: 'federated', modelId: 'added' });
const open = (file: File) => harness.hook!.loadFile(file, { kind: 'primary', modelId: 'first' });
const drawn = (modelId: string) => state().models.get(modelId)?.geometryResult?.meshes ?? [];
const ids = (modelId: string) => [...new Set(drawn(modelId).map((mesh) => mesh.expressId))].sort((a, b) => a - b);

/** The data of `name` alone cannot be read, after its geometry is drawn. `failing` runs just before. */
function breakDataOf(name: string, failing: () => void | Promise<void> = () => {}): void {
  const parse = IfcParser.prototype.parseColumnar;
  mock.method(IfcParser.prototype, 'parseColumnar', async function (this: IfcParser, ...args: Parameters<typeof parse>) {
    const bytes = args[0] instanceof Uint8Array ? args[0] : new Uint8Array(args[0] as ArrayBuffer);
    if (!new TextDecoder().decode(bytes.slice()).includes(`'${name}'`)) return parse.apply(this, args);
    await waitFor(() => drawn('first').length > 0, 'the first model is drawn');
    await failing();
    throw new Error('the data model could not be read');
  });
}

/** What a click selects, on every mesh of `modelId`. */
function assertClicksLeadTo(modelId: string, walls: number[]): void {
  assert.ok(drawn(modelId).length > 0, `${modelId} is on screen`);
  const picked = drawn(modelId).map((mesh) => resolveEntityRef(mesh.expressId));
  assert.deepEqual([...new Set(picked.map((ref) => ref.modelId))], [modelId]);
  assert.deepEqual([...new Set(picked.map((ref) => ref.expressId))].sort((a, b) => a - b), walls);
}

/** Nothing of the first load is left, so the added model is the first to own ids. */
function assertOnlyAdded(walls: number[]): void {
  assert.deepEqual([...state().models.keys()], ['added'], 'no row is left of the first load');
  assert.deepEqual(federationRegistry.getModelIds(), ['added'], 'and no range');
  assert.equal(scene.state.direct, false, 'and nothing of its stored scene');
  assert.equal(state().models.get('added')?.idOffset, 0);
  assertClicksLeadTo('added', walls);
}

const PROMPT = 1.26e9;
for (const waiting of [false, true]) it(`a drawn snapshot that is withdrawn, and then declined at the size prompt, leaves nothing${waiting ? ' to a waiting add' : ''}`, options, async (t) => {
  const first = ifc('first', 3), added = ifc('added', 2);
  let size = first.file.size, adding: Promise<void> | undefined;
  await drawnAndWithdrawn(t, first.file, () => { size = PROMPT; if (waiting) adding = add(added.file, 'other'); });
  replace(t, navigator, 'deviceMemory', { value: 8 });
  replace(t, first.file, 'size', { get: () => size });
  let loading: Promise<void> | undefined;
  await act(async () => { loading = open(first.file); });
  await waitFor(() => !!document.querySelector('[role="alertdialog"]'), 'the size prompt');
  if (waiting) await new Promise((done) => setTimeout(done, 100));
  assert.deepEqual(ranges, [], 'no model owns ids while the prompt is open');
  click(document.querySelector('[role="alertdialog"] button')!);
  await act(async () => { await loading; await adding; });
  if (!waiting) {
    assert.deepEqual([[...state().models.keys()], state().geometryResult, state().ifcDataStore, federationRegistry.getModelIds()], [[], null, null, []]);
    await act(async () => { await add(added.file, 'other'); });
  }
  assertOnlyAdded(added.walls);
});

for (const from of ['same', 'other'] as const) {
  it(`a snapshot is withdrawn and the file then loses its data: a waiting add (${from} component) goes behind what the file drew`, options, async (t) => {
    const first = ifc('first', 3), added = ifc('added', 2);
    let adding: Promise<void> | undefined;
    await drawnAndWithdrawn(t, first.file, () => { adding = add(added.file, from); });
    breakDataOf('first', async () => {
      await new Promise((done) => setTimeout(done, 100));
      assert.deepEqual(ranges, [], 'nobody owns ids before the load has ended');
    });
    await act(async () => { await open(first.file); await adding; });
    assert.equal(state().models.get('first')?.loadState, 'error');
    assert.deepEqual(ranges.map(({ modelId, offset }) => [modelId, offset]), [['first', 0], ['added', offsetAfter(Math.max(...first.walls))]], 'the withdrawn scene has no share in it');
    assertClicksLeadTo('first', first.walls);
    assertClicksLeadTo('added', added.walls);
  });

  it(`a snapshot is withdrawn and the file then draws nothing: a waiting add (${from} component) starts at 0`, options, async (t) => {
    const first = ifc('first', 3), added = ifc('added', 2);
    let adding: Promise<void> | undefined;
    await drawnAndWithdrawn(t, first.file, () => { adding = add(added.file, from); });
    const stream = GeometryProcessor.prototype.processAdaptive;
    mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (this: GeometryProcessor, ...args: Parameters<typeof stream>) {
      const bytes = args[0];
      if (new TextDecoder().decode(bytes.slice()).includes("'first'")) throw new Error('the engine stopped');
      yield* stream.apply(this, args);
    });
    await act(async () => { await open(first.file); await adding; });
    assertOnlyAdded(added.walls);
  });
}

/** The browser cache draws its stored scene for the load's model, and its data then turns out unreadable: the entry holds only the scene. */
const drawnFromBrowserCache = (shards: ArrayBuffer[]): Reopen => async ({ beginLoad, file, modelId, isStale }) => {
  beginLoad(true);
  const writer = new BufferWriter();
  writeInstancedShards(writer, shards);
  const buffer = new Blob([writer.build()]);
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, policy = scene.scene.sceneSnapshotPolicy();
  const sceneSnapshot = encodeSceneSnapshot({ policy, pieceCount: 0, paged: new Uint32Array(), nextSplitId: 0, sharedFrameOrigins: [], activeBuckets: [], batches: [],
    hostData: { fitBounds: bounds, sceneBounds: bounds, orbitAnchorBounds: null, shards: { offset: 0, size: buffer.size }, typeIndex: TypeHiddenIndex.metadataOf([]) } });
  let taken = 0;
  mock.method(scene.scene, 'abandonSceneSnapshot', () => { taken++; });
  const { success } = await loadFromCache({ buffer, sceneSnapshot, sceneSnapshotKey: sceneSnapshotKey(policy) }, file.name, modelId, undefined, undefined, isStale);
  assert.deepEqual([success, events, taken], [false, shards.map(() => 'part'), 1], 'the stored scene was drawn and taken away again');
  return 'miss';
};

for (const parts of [1, 0]) it(`#14711 a browser cache scene ${parts ? 'with' : 'without'} repeated parts is withdrawn and the file then draws nothing: no model and no ids are left`, options, async (t) => {
  const first = ifc('first', 3), added = ifc('added', 2);
  onReopen(t, drawnFromBrowserCache(parts ? [buildShardBytes(STORED_ONLY)] : []), () => {});
  const engine = mock.method(GeometryProcessor.prototype, 'processAdaptive', () => { throw new Error('the engine stopped'); });
  await act(async () => { await open(first.file); });
  assert.ok(engine.mock.callCount() > 0, 'the file was read');
  assert.deepEqual([[...state().models.keys()], state().geometryResult, federationRegistry.getModelIds()], [[], null, []]);
  engine.mock.restore();
  await act(async () => { await add(added.file, 'other'); });
  assertOnlyAdded(added.walls);
});

/** A stored scene whose meshes are in the row already when the load gives it up. */
const publishedAndAbandoned = (meshes: MeshData[]): Reopen => async ({ beginLoad, setGeometryResult, modelId, isStale }) => {
  beginLoad(true);
  setGeometryResult(null);
  const adopted = { adoption: {}, shards: [buildShardBytes(STORED_ONLY)], supply: instancedShardSupplyToken(modelId), shardsUploaded: true, fit: null, typeToken: {}, firstVisible: Promise.resolve() } as unknown as Adopted;
  const chunks = { chunks: [0], readChunk: async () => meshes, coordinateInfo: undefined } as unknown as Parameters<typeof publishAdoptedSceneMeshes>[1];
  await publishAdoptedSceneMeshes(adopted, chunks, modelId, {} as never, undefined, isStale, NOOP_LOAD_TRACE, state().appendGeometryBatch);
  assert.deepEqual(ids('first'), meshes.map((mesh) => mesh.expressId));
  abandonAdoptedSceneSnapshot(adopted);
  return 'miss';
};
const mesh = (expressId: number): MeshData => ({ expressId, positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), normals: new Float32Array(9), indices: Uint32Array.of(0, 1, 2), color: [1, 1, 1, 1] });

for (const stays of [true, false]) it(`meshes of an abandoned snapshot that ${stays ? 'stay on screen own their ids' : 'the file replaced own none'}`, options, async (t) => {
  const first = ifc('first', 3), added = ifc('added', 2);
  let adding: Promise<void> | undefined;
  onReopen(t, publishedAndAbandoned([mesh(STORED_ONLY - 1)]), () => {
    adding = add(added.file, 'other');
    if (stays) replace(t, first.file, 'arrayBuffer', { value: async () => { throw new Error('the disk is gone'); } }); // before the engine clears the row
  });
  if (!stays) breakDataOf('first');
  await act(async () => { await open(first.file); await adding; });
  const highest = stays ? STORED_ONLY - 1 : Math.max(...first.walls);
  assert.deepEqual(ranges.map(({ modelId, max, offset }) => [modelId, max, offset]).at(0), ['first', highest, 0]);
  assert.deepEqual(ids('first'), stays ? [highest] : first.walls);
  assert.equal(state().models.get('added')?.idOffset, offsetAfter(highest));
  assertClicksLeadTo('added', added.walls);
});

for (const agreed of [true, false]) it(`a withdrawn snapshot goes to the server, which fails: the ids are claimed once, at the end (${agreed ? 'the file is then read here' : 'and is declined'})`, options, async (t) => {
  const first = ifc('first', 3), added = ifc('added', 2);
  let size = first.file.size, adding: Promise<void>[] = [], asked = 0;
  await drawnAndWithdrawn(t, first.file, () => {
    size = PROMPT;
    setProcessingServerUrl(`/processor-${agreed}`); // an address of its own: the viewer remembers which server is down
    adding = [add(added.file, 'same')];
  });
  replace(t, navigator, 'deviceMemory', { value: 8 });
  replace(t, first.file, 'size', { get: () => size });
  mock.method(IfcServerClient.prototype, 'health', async () => {
    asked++;
    await new Promise((done) => setTimeout(done, 100)); // long enough for the add to finish if nothing holds it back
    assert.deepEqual([ranges, [...state().models.keys()]], [[], ['first']], 'the add waits while the server is asked');
    throw new Error('the server is down');
  });
  breakDataOf('first', () => assert.deepEqual(ranges, [], 'and while the file is read here'));
  let loading: Promise<void> | undefined;
  await act(async () => { loading = open(first.file); });
  await waitFor(() => !!document.querySelector('[role="alertdialog"]'), 'the size prompt');
  assert.deepEqual([asked, ranges], [1, []]);
  size = first.file.slice().size;
  const buttons = [...document.querySelectorAll<HTMLElement>('[role="alertdialog"] button')];
  click(agreed ? buttons.at(-1)! : buttons[0]!);
  await act(async () => { await loading; await Promise.all(adding); });
  if (!agreed) { assertOnlyAdded(added.walls); return; }
  assert.deepEqual(ranges.map(({ modelId, offset }) => [modelId, offset]), [['first', 0], ['added', offsetAfter(Math.max(...first.walls))]]);
  assertClicksLeadTo('first', first.walls);
  assertClicksLeadTo('added', added.walls);
});

for (const copy of ['offline', 'browser cache'] as const) it(`#14711 the ${copy} copy is drawn and withdrawn and the file then loads: its geometry may leave memory`, options, async (t) => {
  const first = ifc('first', 3);
  const tap = await StoreGeometryBackingTap.start(useViewerStore, { database: { name: `fallback-${process.pid}-${copy}`, locks: null } });
  t.after(() => tap.stop());
  if (copy === 'offline') await drawnAndWithdrawn(t, first.file);
  else onReopen(t, drawnFromBrowserCache([buildShardBytes(STORED_ONLY)]), () => {});
  await act(async () => { await open(first.file); });
  assert.equal(state().models.get('first')?.loadState, 'complete');
  drainInstancedShards((shards, settle) => { for (const shard of shards) settle(shard, 'uploaded'); }); // there is no viewport here
  await tap.seal();
  const candidate = tap.releaseCandidate('first');
  assert.ok(candidate, 'nothing of the stored scene holds it back');
  assert.equal(candidate.meshes, state().models.get('first')?.geometryResult?.meshes);
});
