/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14639: a stored scene waits for a renderer that is still starting, and for nothing else. Loading the file anew
 * cannot draw sooner. A renderer that failed, or a load nobody wants any more, ends the wait at once.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, it, mock, type TestContext } from 'node:test';
import { createLoadTracer, NOOP_LOAD_TRACE, type LoadTrace } from '@ifc-lite/load-trace';
import { encodeSceneSnapshot, Renderer } from '@ifc-lite/renderer/core';
import { Viewport } from '@/components/viewer/Viewport.js';
import { sceneSnapshotKey } from '@/components/viewer/sceneSnapshotOwnership.js';
import { TypeHiddenIndex } from '@/components/viewer/type-hidden-index.js';
import { getGlobalRenderer, setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { whenUnused } from '@/lib/storage/in-use-lock.js';
import { storedModelLock } from '@/services/stored-model-lock.js';
import { useViewerStore } from '@/store/index.js';
import { FolderOpfs } from '@/test/folder-opfs.js';
import { cleanup, render, waitFor } from '@/test/render.js';
import { disk, file, firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '@/test/reopened-model-fixture.js';
import { fixtureModels } from '@/test/store-fixture.js';
import { tryOpfsFastReopen } from './opfsReopen.js';
import { adoptCachedSceneSnapshot, captureSceneSnapshotOfHit } from './sceneSnapshotLoad.js';

const initialState = useViewerStore.getState();
before(installBrowser);
after(restoreBrowser);
afterEach(() => {
  cleanup();
  mock.restoreAll();
  setGlobalRendererRef(null);
  useViewerStore.setState(initialState, true);
});

/** Lets the test move the clock the wait reads, so a slow start takes no real time. */
function clock(t: TestContext): (ms: number) => void {
  const real = performance.now.bind(performance);
  let ahead = 0;
  t.mock.method(performance, 'now', () => real() + ahead);
  return (ms) => { ahead += ms; };
}
const pause = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

/** No renderer yet; resolves once a wait has asked for it several times. */
function notStartedYet(): Promise<void> {
  let asked = 0;
  const ref = { get current() { asked++; return null; } };
  setGlobalRendererRef(ref);
  return waitFor(() => asked > 3, 'the reopen waits for the renderer');
}
/** Registered, and its WebGPU start never answers. */
const startingRenderer = () => ({ getGPUDevice: () => null, getPipeline: () => null, whenReady: () => new Promise<void>(() => {}) }) as unknown as Renderer;

/** `work` in real time, whatever the test's clock says. */
async function timed<T>(work: Promise<T>): Promise<{ result: T; ms: number }> {
  const began = process.hrtime.bigint();
  const result = await work;
  return { result, ms: Number(process.hrtime.bigint() - began) / 1e6 };
}

/** The real OPFS reopen of the fixture's file. Whatever it does to the viewer is in `touched`. */
function openAgain(isStale: () => boolean, trace: LoadTrace = NOOP_LOAD_TRACE) {
  useViewerStore.setState({ ...fixtureModels(), geometryResult: null, ifcDataStore: null });
  const touched: string[] = [];
  const note = (what: string) => () => { touched.push(what); };
  const outcome = tryOpfsFastReopen({
    file, fileSizeMB: file.size / 1024 ** 2, target: { kind: 'primary' }, modelId: MODEL, totalStartTime: 0,
    wasHidden: () => false, isResourceRetryLoad: false, isStale, trace, preflightReplacement: () => true,
    beginLoad: note('begin'), setProgress: note('progress'), setGeometryResult: note('geometry'), updateModel: note('model'),
    finalizeModel: async () => { touched.push('finalize'); }, settleLoadUi: note('settle'), revalidateServedCacheHit: async () => {},
    watchLoadSupersession: () => ({ signal: new AbortController().signal, stop() {} }),
  });
  return { outcome, touched };
}

const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
/** An IndexedDB entry with a stored scene, and a renderer that can draw it. */
async function indexedDbEntry() {
  const sceneSnapshot = await encodeSceneSnapshot({ policy: 'p', pieceCount: 0, paged: new Uint32Array(0), nextSplitId: 0, sharedFrameOrigins: [], activeBuckets: [], batches: [],
    hostData: { fitBounds: bounds, sceneBounds: bounds, shards: null, typeIndex: TypeHiddenIndex.metadataOf([]) } });
  const adopted: unknown[] = [];
  const scene = { sceneSnapshotPolicy: () => 'p', adoptSceneSnapshot: (snapshot: unknown) => { adopted.push(snapshot); return {}; } };
  const renderer = { getGPUDevice: () => ({}), getPipeline: () => ({}), getScene: () => scene, clearCaches() {}, requestRender() {},
    getCamera: () => ({ reset() {}, fitBoundsAdaptive() {}, setSceneBounds() {}, setOrbitAnchorBounds() {} }), getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }) } as unknown as Renderer;
  return { entry: { sceneSnapshot, sceneSnapshotKey: sceneSnapshotKey('p'), buffer: new Blob([new Uint8Array(8)]) } as never, adopted, renderer };
}

it('#14639 the OPFS reopen uses the stored copy when the renderer starts after five seconds', async (t) => {
  await firstOpening();
  const later = clock(t);
  const reopened = reopen(); // registers its renderer at once and asserts that the stored copy was used
  reopened.catch(() => { /* swallow-ok: awaited below */ });
  const renderer = getGlobalRenderer();
  assert.ok(renderer);
  await notStartedYet();
  later(5_000);
  await pause(150);
  setGlobalRendererRef({ current: renderer });
  const scene = await reopened;
  assert.ok(scene.getBatchedMeshes().length > 0, 'the stored scene is drawn');
});

it('#14639 the IndexedDB reopen uses the stored scene when the renderer starts after five seconds', async (t) => {
  const { entry, adopted, renderer } = await indexedDbEntry();
  const later = clock(t);
  const adopting = adoptCachedSceneSnapshot(entry, 'slow-start', undefined, NOOP_LOAD_TRACE);
  await notStartedYet();
  later(5_000);
  await pause(150);
  setGlobalRendererRef({ current: renderer });
  assert.ok(await adopting, 'the stored scene is used');
  assert.equal(adopted.length, 1);
});

it('#14639 a 3D view that cannot start ends the wait at once, keeps the stored copy and says why', async () => {
  await firstOpening();
  setGlobalRendererRef(null);
  let fail!: (error: Error) => void;
  mock.method(Renderer.prototype, 'init', () => new Promise<void>((_, reject) => { fail = reject; }));
  mock.method(console, 'error', () => {});
  const warnings = mock.method(console, 'warn', () => {});
  render(<Viewport geometry={[]} />);
  const stored = Object.keys(disk.entries);
  const trace = createLoadTracer({ enabled: true, sink: null }).startLoad('failed-start');
  const { outcome, touched } = openAgain(() => false, trace);
  await pause(150); // the wait has begun
  fail(new Error('no device for you'));
  const { result, ms } = await timed(outcome);
  assert.equal(result, 'miss', 'the file loads normally');
  assert.ok(ms < 1_000, `it does not sit out a time limit (${Math.round(ms)} ms)`);
  assert.deepEqual(touched, []);
  assert.deepEqual(Object.keys(disk.entries), stored, 'the copy is good and stays');
  assert.ok(warnings.mock.calls.some(({ arguments: [message] }) => /failed to start \(no device for you\)/.test(String(message))), 'the log names the reason');
  const wait = trace.snapshot()?.spans.find(({ name }) => name === 'renderer.wait');
  assert.match(String(wait?.attrs?.outcome), /no device for you/);
});

it('#14639 a speculative 3D view that fails is replaced, so the stored copy waits for its successor', async () => {
  const { entry, adopted, renderer } = await indexedDbEntry();
  let fail!: (error: Error) => void;
  mock.method(Renderer.prototype, 'init', () => new Promise<void>((_, reject) => { fail = reject; }));
  mock.method(console, 'error', () => {});
  const health: string[] = [];
  render(<Viewport geometry={[]} prewarming onRendererHealthChange={(status) => health.push(status)} />);
  const adopting = adoptCachedSceneSnapshot(entry, 'prewarm-failed', undefined, NOOP_LOAD_TRACE);
  fail(new Error('lost while hidden'));
  await waitFor(() => health.length > 0, 'the failure is reported');
  assert.deepEqual(health, ['prewarm-failed']);
  await pause(120);
  setGlobalRendererRef({ current: renderer }); // the container mounts a fresh viewport
  assert.ok(await adopting);
  assert.equal(adopted.length, 1);
});

it('#14639 a stored copy that cannot be read does not hold up the load for a renderer that is still starting', async () => {
  mock.method(console, 'warn', () => {});
  for (const drawFirst of [false, true]) for (const part of ['gpu.bin', 'meta.bin', 'source.bin']) {
    await firstOpening();
    if (drawFirst) for (const entry of Object.values(disk.entries)) entry.worldView = false; // draws before it reads the rest (#14752)
    disk.files.delete(part);
    disk.deleted.length = 0;
    setGlobalRendererRef({ current: startingRenderer() });
    const { outcome, touched } = openAgain(() => false);
    const { result, ms } = await timed(outcome);
    assert.equal(result, 'miss', `the file is read anew without ${part}`);
    assert.ok(ms < 1_000, `it does not wait for the renderer without ${part} (${Math.round(ms)} ms)`);
    assert.deepEqual(touched, drawFirst ? ['begin'] : []);
    assert.equal(disk.deleted.length, 1, `the copy without ${part} is deleted`);
  }
});

for (const missing of ['meta.bin', 'source.bin', null]) for (const drawFirst of [false, true]) {
  it(`#14752 without WebGPU the file loads at once, and the stored copy is ${missing ? `deleted when ${missing} turns out missing` : 'kept when it is whole'} (${drawFirst ? 'draws' : 'is checked'} first)`, async (t) => {
    mock.method(console, 'warn', () => {});
    await firstOpening();
    const [entry] = Object.values(disk.entries);
    if (drawFirst) entry.worldView = false;
    if (missing) disk.files.delete(missing);
    const gpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
    assert.ok(gpu);
    Object.defineProperty(navigator, 'gpu', { configurable: true, value: undefined });
    let answer!: () => void;
    disk.metadata = new Promise<void>((done) => { answer = done; }); // gpu.bin comes first, as from the real worker
    t.after(() => { Object.defineProperty(navigator, 'gpu', gpu); disk.metadata = Promise.resolve(); });
    disk.deleted.length = disk.released = 0;
    const late = setTimeout(answer, 2_000); // so that an opening that waits for the read still ends
    const { result, ms } = await timed(openAgain(() => false).outcome);
    clearTimeout(late);
    assert.equal(result, 'miss');
    assert.ok(ms < 1_000, `the ordinary load does not wait for the read (${Math.round(ms)} ms)`);
    await pause(20);
    assert.deepEqual([disk.deleted, disk.released], [[], 0], 'nothing is known yet, and the copy being read is not let go');
    answer();
    await waitFor(() => disk.released > 0, 'the copy is let go once it has been read');
    assert.deepEqual(disk.deleted, missing ? [entry.dirName] : [], 'only the generation that was read');
    assert.equal(disk.released, 1);
  });
}
for (const drawFirst of [false, true]) it(`#14851 the copies of the file stay locked during the whole wait, and without that lock there is no wait (${drawFirst ? 'draws' : 'is checked'} first)`, async t => {
  mock.method(console, 'warn', () => {});
  const opfs = new FolderOpfs(), page = opfs.env({}), others = Object.getOwnPropertyDescriptor(navigator, 'locks')!;
  t.after(() => { Object.defineProperty(navigator, 'locks', others); });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: page.locks });
  await firstOpening();
  const [entry] = Object.values(disk.entries), name = storedModelLock(entry.key);
  if (drawFirst) entry.worldView = false;
  disk.deleted.length = 0;
  setGlobalRendererRef({ current: startingRenderer() });
  let replaced = false;
  const waiting = openAgain(() => replaced);
  await pause(150);
  assert.equal(await whenUnused(opfs.env({}).locks, [name], async () => 'cleared'), null, 'no tab can clear or evict it');
  replaced = true;
  assert.equal(await waiting.outcome, 'stale');
  await pause(0);
  assert.equal(await whenUnused(opfs.env({}).locks, [name], async () => 'cleared'), 'cleared', 'the lock is free again');

  opfs.onLock = lock => { if (lock === name) throw new Error('refused'); };
  const { result, ms } = await timed(openAgain(() => false).outcome);
  assert.equal(result, 'miss');
  assert.ok(ms < 1_000, `it does not wait for the renderer (${Math.round(ms)} ms)`);
  await pause(20);
  assert.deepEqual(disk.deleted, [], 'the copy is good and stays');
});

it('#14639 another file opened during the wait: the first one ends at once and shows nothing', async () => {
  await firstOpening();
  const renderer = getGlobalRenderer();
  setGlobalRendererRef({ current: startingRenderer() });
  let replaced = false;
  const { outcome, touched } = openAgain(() => replaced);
  const { entry, adopted } = await indexedDbEntry();
  const older = adoptCachedSceneSnapshot(entry, 'replaced', () => replaced, NOOP_LOAD_TRACE);
  await pause(150); // both wait
  replaced = true;
  const { result, ms } = await timed(Promise.all([outcome, older]));
  assert.deepEqual(result, ['stale', null]);
  assert.ok(ms < 1_000, `the wait ends with the load (${Math.round(ms)} ms)`);
  setGlobalRendererRef({ current: renderer }); // the newer file's renderer
  await pause(20);
  assert.deepEqual(touched, []);
  assert.equal(adopted.length, 0);
});

it('#14639 the waits of one load never add up to more than thirty seconds', async (t) => {
  const { entry } = await indexedDbEntry();
  setGlobalRendererRef({ current: startingRenderer() });
  const later = clock(t);
  const trace = createLoadTracer({ enabled: true, sink: null }).startLoad('never-starts', {}, performance.now());
  const adopting = adoptCachedSceneSnapshot(entry, 'never-starts', undefined, trace);
  let settled = false;
  void adopting.then(() => { settled = true; });
  later(29_000);
  await pause(150);
  assert.equal(settled, false, 'it still waits after 29 s');
  later(1_000);
  assert.equal(await adopting, null);
  const hit = { ...(entry as object), createdAt: 1, fullSourceHash: 'h' } as never;
  const { ms } = await timed(captureSceneSnapshotOfHit(hit, 'key', { headerInfo: { sections: [] } } as never, undefined, trace));
  assert.ok(ms < 1_000, `the same load does not wait again (${Math.round(ms)} ms)`);
});
