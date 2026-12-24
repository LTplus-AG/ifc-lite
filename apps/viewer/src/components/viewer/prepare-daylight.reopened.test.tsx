/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14932: a model reopened from the browser's stored copy keeps its ordinary shapes there. The daylight and Trace
 * have to work from the same shapes, in the same place, as on the first opening (`test/reopened-model-fixture.ts`),
 * or say that they cannot.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it, mock } from 'node:test';
import { act } from 'react';
import { getGlobalRenderer } from '../../lib/renderer-ref.js';
import { createRoot } from 'react-dom/client';
import type { MeshData } from '@ifc-lite/geometry';
import type { RenderOptions, Renderer } from '@ifc-lite/renderer';
import type { Scene } from '../../../../../packages/renderer/src/scene.js';
import { dismiss, getToasts } from '../ui/toast-store.js';
import { storedSceneDrawn } from '../../lib/geometry-backing/stored-scene-read.js';
import { modelRotationBaker } from '../../lib/model-placement/rotation-bake.js';
import { emptyPlacementState, importPlacements } from '../../lib/model-placement/state.js';
import type { PhotorealSceneData } from '../../lib/photoreal/photoreal-scene.js';
import { drawnModelsRead } from '../../lib/photoreal/photoreal-stored-shapes.js';
import { PhotorealSceneSync } from '../../lib/photoreal/photoreal-scene-sync.js';
import { initialPhotorealStats } from '../../lib/photoreal/photoreal-types.js';
import { getOpfsAnalysisBacking } from '../../services/opfs-cache/opfs-analysis-backing.js';
import { useViewerStore } from '../../store/index.js';
import { discardInstancedShards } from '../../store/instancedShardQueue.js';
import {
  addStoredModel, disk, editable, firstOpening, installBrowser, MODEL, OCCURRENCES, reopen, restoreBrowser, roomAndOpening, wall,
} from '../../test/reopened-model-fixture.js';
import { prepareDaylight } from './prepare-daylight.js';
import { useDaylight } from './useDaylight.js';

/** What the daylight's worker got, and a fast answer for the worker that looks for authored optics. */
let baked: PhotorealSceneData[] = [];
before(() => {
  installBrowser();
  const Disk = globalThis.Worker;
  const answering = function (url: string | URL) {
    if (/opfs/.test(String(url))) return new Disk(url);
    const worker = { onmessage: undefined as ((event: { data: unknown }) => void) | undefined, terminate() {}, postMessage(data: PhotorealSceneData) {
      if (/daylight/.test(String(url))) { baked.push(data); queueMicrotask(() => worker.onmessage?.({ data: { light: new Float32Array(4) } })); }
      else queueMicrotask(() => worker.onmessage?.({ data: { values: new Float64Array() } }));
    } };
    return worker;
  };
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: answering });
});
after(restoreBrowser);
beforeEach(() => {
  discardInstancedShards();
  modelRotationBaker.clear();
  baked = [];
  useViewerStore.setState({ mutationViews: new Map(), modelPlacement: emptyPlacementState() });
});
afterEach(() => { mock.restoreAll(); for (const { id } of getToasts()) dismiss(id); });

const state = () => useViewerStore.getState();
const model = (id = MODEL) => { const found = state().models.get(id); assert.ok(found?.ifcDataStore && found.geometryResult); return { ...found, ifcDataStore: found.ifcDataStore, geometryResult: found.geometryResult }; };
/** Wait for `done`, and leave with whatever is the case after five seconds: the assertion after it says what is missing. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 5); });
}
const messages = () => getToasts().map(({ message }) => message);
/** Count how often the stored copy of a model is read. */
function reads(id = MODEL): { count: number } {
  const backing = getOpfsAnalysisBacking(model(id).ifcDataStore), counted = { count: 0 };
  assert.ok(backing);
  const { readMeshes } = backing;
  backing.readMeshes = () => { counted.count++; return readMeshes.call(backing); };
  return counted;
}
const setVisible = (id: string, visible: boolean) => useViewerStore.setState(({ models }) => ({ models: new Map([...models].map(([key, entry]) => [key, key === id ? { ...entry, visible } : entry])) }));
/** Move and turn the model, as the store, the scene and `useModelRotationSync` do together. */
function place(scene: Scene, x: number, angle = 0): void {
  scene.setModelTranslation(0, [x, 0, 0]);
  scene.setModelRotation(0, angle, [0, 0, 0]);
  useViewerStore.setState({ modelPlacement: importPlacements(emptyPlacementState(), new Map([[MODEL, { translation: [x, 0, 0], rotation: { angle, pivot: [0, 0, 0] }, locked: false }]])) });
  modelRotationBaker.reconcile(new Map([[MODEL, { geometry: model().geometryResult, rotation: { angle, pivot: [0, 0, 0] } }]]));
}

/** Every triangle of a collected scene with its colour, in the world, in an order of its own. */
function triangles({ groups, anchor }: PhotorealSceneData): string[] {
  return groups.flatMap((group) => {
    assert.ok('positions' in group);
    return Array.from({ length: group.indices.length / 3 }, (_, i) => JSON.stringify([group.material.color.map((c) => Math.round(c * 100)),
      ...[0, 1, 2].map((corner) => { const at = group.indices[i * 3 + corner] * 3; return [0, 1, 2].map((axis) => Math.round((group.positions[at + axis] + anchor[axis]) * 100) / 100 + 0); })]));
  }).sort();
}
/** Where each box of a scene begins on x, one entry per box: 8 of its 12 triangles reach from its left side to its right one. */
function boxes(scene: PhotorealSceneData | undefined): number[] | undefined {
  const across = scene && triangles(scene).map((t) => (JSON.parse(t) as number[][]).slice(1).map(([x]) => x))
    .filter((xs) => Math.min(...xs) !== Math.max(...xs)).map((xs) => Math.min(...xs)).sort((a, b) => a - b);
  assert.equal((across?.length ?? 0) % 8, 0, 'whole boxes');
  return across?.filter((_, i) => i % 8 === 0);
}

const visibility = { hiddenIds: new Set<number>(), isolatedIds: null };
/** Work out the daylight: the shapes its worker got, or nothing. */
async function daylight(scene: Scene, told?: Set<string>): Promise<PhotorealSceneData | undefined> {
  baked = [];
  await prepareDaylight({ scene: scene as unknown as ReturnType<Renderer['getScene']>, ...visibility, told }, new AbortController().signal, () => {});
  assert.ok(baked.length <= 1);
  return baked[0];
}

/** Trace's side of the scene without a session: `frame` is what the viewer shows. */
function trace(scene: Scene) {
  const frame: RenderOptions = { hiddenIds: new Set(), isolatedIds: null };
  const failed: Error[] = [], sent: PhotorealSceneData[] = [];
  let hides = 0;
  const stats = initialPhotorealStats();
  const sync = new PhotorealSceneSync({
    options: { renderer: { getScene: () => scene, getPickGeometryRevision: () => 0 } as unknown as Renderer, renderOptions: () => frame,
      settings: () => { throw new Error('unexpected settings read'); }, hdri: () => null },
    signal: new AbortController().signal, stats, disposed: () => false,
    worker: () => ({ setScene: (data: PhotorealSceneData) => { sent.push(data); } }) as never,
    blocker: () => null, hide: () => { hides++; }, checkInvalidated: () => false,
    invalidate: (reason) => assert.fail(reason), fail: (error) => { failed.push(error); }, emit: () => undefined,
  });
  sync.subscribe();
  return {
    frame, failed, sent, sync, stats, hides: () => hides,
    start: async () => { const first = await sync.collectInitial(); assert.ok(first); sync.set({ setScene() {} } as never, first, 0); return first; },
    /** The next frame: the scene has announced its change by then, the watch looks once, and the rebuild it starts runs. */
    settle: async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); sync.check(frame); await until(() => !sync.rebuilding); assert.equal(sync.rebuilding, false, 'the rebuild is over'); },
  };
}
const collected = async (scene: Scene) => { const session = trace(scene); try { return await session.sync.collectInitial() ?? undefined; } finally { session.sync.dispose(); } };

for (const [kind, occurrences] of [['ordinary and repeated', OCCURRENCES], ['only ordinary', []]] as const) {
  for (const [light, collect] of [['the daylight', daylight], ['Trace', collected]] as const) {
    it(`#14932 ${light} gets the same shapes when a file with ${kind} ones is opened again`, async () => {
      const first = await collect(await firstOpening([...occurrences], roomAndOpening()));
      assert.ok(first);
      const expected = triangles(first);
      assert.equal(expected.length, 12 * (3 + occurrences.length), 'the room and the opening are not lit');
      const again = await collect(await reopen());
      assert.ok(again);
      assert.deepEqual(triangles(again), expected);
      assert.deepEqual([again.bounds, again.anchor].map((v) => JSON.stringify(v)), [first.bounds, first.anchor].map((v) => JSON.stringify(v)));
      assert.deepEqual(messages(), []);
    });
  }
}

it('#14932 a stored copy that cannot be read gives no daylight, and the user reads why, once', async () => {
  const warn = mock.method(console, 'warn', () => {});
  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  const scene = await reopen(), told = new Set<string>();
  assert.equal(await daylight(scene, told), undefined);
  assert.equal(messages().length, 1);
  assert.match(messages()[0], /daylight.*“house” could not be read.*open the file again/i);
  const logged = warn.mock.calls.map(({ arguments: args }) => args.map(String).join(' ')).filter((line) => line.startsWith('[Daylight]'));
  assert.equal(logged.length, 1);
  assert.doesNotMatch(logged[0], /house/, 'the log leaves the name out');

  for (const { id } of getToasts()) dismiss(id);
  assert.equal(await daylight(scene, told), undefined);
  assert.deepEqual(messages(), [], 'the next edit does not repeat it');
});

it('#14932 no daylight either when only the repeated shapes of a reopened model are gone', async () => {
  mock.method(console, 'warn', () => {});
  await firstOpening();
  const scene = await reopen();
  scene.removeInstancedTemplatesForModel(0);
  assert.equal(await daylight(scene), undefined);
  assert.match(messages()[0], /“house” could not be read/);
});

it('#14932 nothing is read while the lighting is off', async (t) => {
  await firstOpening();
  const scene = await reopen(), read = reads();
  const renderer = { current: { getScene: () => scene } as unknown as Renderer };
  let volume: ReturnType<typeof useDaylight>;
  function Lighting({ on }: { on: boolean }) { volume = useDaylight(renderer, on, visibility.hiddenIds, null); return null; }
  const root = createRoot(document.createElement('div'));
  t.after(() => act(async () => root.unmount()));
  await act(async () => root.render(<Lighting on={false} />));
  scene.bumpPickGeometryRevision();
  await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 400); }));
  assert.equal(read.count, 0);
  assert.equal(volume, undefined);
  await act(async () => root.render(<Lighting on />));
  await act(() => until(() => volume !== undefined));
  assert.ok(volume, 'switched on, there is daylight');
  assert.equal(read.count, 1);
});

it('#14932 a moved model is lit where it is shown, its ordinary and its repeated shapes alike', async () => {
  const first = await firstOpening();
  place(first, 50);
  const expected = [await daylight(first), await collected(first)];
  assert.deepEqual(boxes(expected[0]), [49.5, 50, 50, 50.5, 56, 70]);
  const scene = await reopen();
  place(scene, 50);
  for (const [i, again] of [await daylight(scene), await collected(scene)].entries()) {
    const then = expected[i];
    assert.ok(again && then);
    assert.deepEqual(triangles(again), triangles(then));
  }
});

it('#14932 a reopened model that was turned gives no daylight and no picture, and its copy is not read for it', async () => {
  mock.method(console, 'warn', () => {});
  await firstOpening();
  const scene = await reopen(), read = reads();
  place(scene, 0, Math.PI / 2);
  assert.equal(await daylight(scene), undefined);
  assert.match(messages()[0], /daylight.*“house” was turned/);
  await assert.rejects(collected(scene), /“house” was turned/);
  assert.equal(read.count, 0);
});

it('#14932 each of several models is lit in its own place', async () => {
  await firstOpening();
  const scene = await reopen();
  addStoredModel('annex', [wall(1, 0, [1, 0, 0, 1]), wall(2, 5, [0, 0, 1, 1])]);
  addStoredModel('garage', [wall(1, 0, [1, 0, 0, 1])]);
  scene.setModelTranslation(0, [10, 0, 0]);
  scene.setModelTranslation(1, [100, 0, 0]);
  scene.setModelTranslation(2, [200, 0, 0]);
  for (const shapes of [await daylight(scene), await collected(scene)]) {
    assert.deepEqual(boxes(shapes), [9.5, 10, 10, 10.5, 16, 30, 100, 105, 200]);
  }
});

it('#14932 a hidden model gives no light, neither its ordinary nor its repeated shapes, and is not read', async () => {
  await firstOpening();
  const scene = await reopen(), house = reads();
  addStoredModel('annex', [wall(1, 100, [1, 0, 0, 1])]);
  const annex = reads('annex');
  setVisible('annex', false);
  for (const shapes of [await daylight(scene), await collected(scene)]) assert.deepEqual(boxes(shapes), [-0.5, 0, 0, 0.5, 6, 20]);
  assert.deepEqual([house.count, annex.count], [2, 0]);

  setVisible('annex', true);
  setVisible(MODEL, false);
  assert.deepEqual(boxes(await collected(scene)), [100]);
  // The scene counts only the house. A scene that cannot say is asked for the annex alone.
  mock.method(scene, 'getTriangleCounts', () => null);
  assert.deepEqual(boxes(await daylight(scene)), [100]);
  assert.deepEqual([house.count, annex.count], [2, 2]);
});

it('#14932 the size limit counts the stored shapes before any of them is read', async () => {
  await firstOpening();
  const scene = await reopen(), read = reads();
  assert.ok(await daylight(scene));
  assert.equal(read.count, 1);
  const counts = new Map(scene.getTriangleCounts());
  assert.ok(counts.has(1), 'an ordinary wall is counted');
  const asked = mock.method(scene, 'getTriangleCounts', () => new Map(counts).set(1, 750_000));
  assert.equal(await daylight(scene), undefined);
  asked.mock.mockImplementation(() => new Map([...counts, ...Array.from({ length: 40_000 }, (_, i) => [1000 + i, 0] as const)]));
  assert.equal(await daylight(scene), undefined);
  // A scene that cannot say whose triangles a stored batch holds: the model's own total decides.
  asked.mock.mockImplementation(() => null as never);
  assert.ok(await daylight(scene));
  assert.equal(read.count, 2);
  model().geometryResult.totalTriangles = 750_001;
  assert.equal(await daylight(scene), undefined);
  assert.equal(read.count, 2);
  assert.deepEqual(messages(), [], 'too large is no fault of the copy');
});

it('#14932 a hidden reopened model does not count towards the size limit', async () => {
  await firstOpening();
  const scene = await reopen();
  addStoredModel('annex', [wall(1, 100, [1, 0, 0, 1])]);
  const annexWall = state().toGlobalId('annex', 1);
  mock.method(scene, 'getTriangleCounts', () => new Map([[1, 750_000], [annexWall, 12]]));
  assert.equal(await daylight(scene), undefined, 'together they are too large');
  setVisible(MODEL, false);
  assert.deepEqual(boxes(await daylight(scene)), [100]);
});

it('#14932 a deleted element is not lit, and one that was meshed again only once', async () => {
  await firstOpening();
  const scene = await reopen();
  assert.ok(editable().deleteEntity(2));
  const moved: MeshData = wall(1, 30, [1, 0, 0, 1]);
  model().geometryResult.meshes.push(moved);
  scene.addMeshData(moved);
  for (const shapes of [await daylight(scene), await collected(scene)]) {
    assert.ok(shapes);
    assert.deepEqual(boxes(shapes), [-0.5, 0, 6, 20, 30], '0 is the repeated wall 3');
    assert.equal(shapes.triangles, 60);
  }
});

it('#14932 Trace refuses a reopened model it cannot read instead of showing a part of it', async () => {
  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await assert.rejects(collected(await reopen()), /“house” could not be read.*open the file again/);
});

it('#14932 Trace reads the stored copy again only when what it shows may have changed', async () => {
  await firstOpening();
  const scene = await reopen(), read = reads(), view = editable(), session = trace(scene);
  await session.start();
  assert.equal(read.count, 1);
  scene.bumpPickGeometryRevision();
  await session.settle();
  assert.equal(session.stats.completedScans, 1, 'the event was looked into');
  view.setProperty(1, 'Pset_WallCommon', 'FireRating', 'EI60');
  await session.settle();
  assert.equal(session.stats.completedScans, 2, 'the property too');
  assert.deepEqual([read.count, session.sent.length], [1, 0], 'a geometry event without a change, and a property');

  const before = session.hides();
  session.frame.hiddenIds = new Set([1]);
  session.sync.check(session.frame);
  assert.equal(session.hides(), before + 1, 'the picture with the hidden wall goes at once');
  await session.settle();
  assert.deepEqual([read.count, session.sent.length, session.sent[0]?.triangles], [2, 1, 60]);
  scene.setModelTranslation(0, [50, 0, 0]);
  await session.settle();
  assert.deepEqual([read.count, session.sent.length], [3, 2]);
  assert.ok(view.deleteEntity(2));
  await session.settle();
  assert.deepEqual([read.count, session.sent[2]?.triangles], [4, 48]);
  assert.deepEqual(session.failed, []);
  session.sync.dispose();
});

it('#14932 after a material edit, Trace does not read the stored copy again for a property edit', async () => {
  await firstOpening();
  const scene = await reopen(), read = reads(), view = editable(), session = trace(scene);
  await session.start();
  view.setExpressIdWatermark(1000); // new records get ids of their own
  const material = view.createEntity('IFCMATERIAL', ['Oak', null, null]).expressId;
  await session.settle();
  assert.equal(read.count, 2, 'a new material may change what is shown');
  for (const rating of ['EI60', 'EI90']) {
    view.setProperty(1, 'Pset_WallCommon', 'FireRating', rating);
    await session.settle();
  }
  assert.deepEqual([session.stats.completedScans, read.count], [3, 2], 'each property was looked into, and nothing was read');
  view.setAttribute(material, 'Name', 'Glass');
  await session.settle();
  assert.deepEqual([read.count, session.sent.length, session.failed.length], [3, 0, 0], 'the next material edit is read for');
  session.sync.dispose();
});

it('#14932 Trace follows a move of a reopened model that has only ordinary shapes', async () => {
  await firstOpening([]);
  const scene = await reopen(), session = trace(scene);
  assert.deepEqual(boxes(await session.start()), [0, 0.5, 20]);
  scene.setModelTranslation(0, [50, 0, 0]);
  await session.settle();
  assert.deepEqual(session.sent.map(boxes), [[50, 50.5, 70]]);
  session.sync.dispose();
});

it('#14932 a running Trace ends with the reason when the copy can no longer be read', async () => {
  await firstOpening();
  const scene = await reopen(), session = trace(scene);
  await session.start();
  const backing = getOpfsAnalysisBacking(model().ifcDataStore);
  assert.ok(backing);
  backing.readMeshes = async () => { throw new Error('gone'); };
  session.frame.hiddenIds = new Set([1]);
  await session.settle();
  assert.match(session.failed[0]?.message ?? '', /“house” could not be read/);
  assert.equal(session.sent.length, 0);
  session.sync.dispose();
});

for (const [light, collect] of [['the daylight', daylight], ['Trace', collected]] as const) {
  it(`#14932 ${light} started while a reopened model is drawn but not read yet waits for all of its shapes`, async () => {
    const first = await collect(await firstOpening());
    assert.ok(first);
    let early: Promise<PhotorealSceneData | undefined> | undefined;
    await reopen({ inGap: async () => {
      const scene = getGlobalRenderer()?.getScene();
      assert.ok(scene);
      early = collect(scene as unknown as Scene);
      // Time enough to finish with what is drawn: it must not.
      await Promise.race([early, new Promise((resolve) => { setTimeout(resolve, 300); })]);
    } });
    const again = await early;
    assert.ok(again);
    assert.deepEqual(triangles(again), triangles(first));
  });
}

it('#14932 the wait for a drawn model ends when its drawing is withdrawn, and with the reason of the caller that is cancelled', async () => {
  const withdrawn = storedSceneDrawn({ id: 'other', name: 'other' });
  const caller = new AbortController(), cancelled = drawnModelsRead(caller.signal), waiting = drawnModelsRead(new AbortController().signal);
  caller.abort(new Error('cancelled'));
  await assert.rejects(cancelled, /cancelled/);
  withdrawn(false);
  await waiting;
});
