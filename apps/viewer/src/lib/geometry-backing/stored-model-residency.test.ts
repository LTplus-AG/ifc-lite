/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14787: bringing a reopened model's shapes into memory for a change, asked for directly and not through a command.
 * Drives the real reopen: the model is whole and changed afterwards, or as it was, never anything in between.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, it } from 'node:test';
import { initSync } from '@ifc-lite/wasm';
import type { GeometryResult } from '@ifc-lite/geometry';
import { subscribeModelRotationSync } from '@/components/viewer/useModelRotationSync.js';
import { resolve as t } from '@/i18n/registry.js';
import { cancelActivity, useActivityJournal } from '@/lib/activity/activity-journal.js';
import { buildClashCatalog } from '@/lib/clash/clash-catalog.js';
import { withIfcxModelGeometry } from '@/lib/export/model-ifcx-export.js';
import { produceNativeGlb } from '@/lib/export/native-glb.js';
import { buildKmzForResolvedGeoref } from '@/lib/geo/kmz-export.js';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake.js';
import { emptyPlacementState, placementFor } from '@/lib/model-placement/state.js';
import { resolveStoredRoomMeshes } from '@/lib/rooms/stored-room-meshes.js';
import { collectSources } from '@/lib/solar-analysis/geometry.js';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing.js';
import { useViewerStore } from '@/store/index.js';
import { discardInstancedShards, markInstancedPartMissing } from '@/store/instancedShardQueue.js';
import { holdReads, modelNamed, rebuildScene, shapes, turnInstancedShapes } from '@/test/reopened-model-control.js';
import { addStoredModel, disk, firstOpening, installBrowser, MODEL, reopen, restoreBrowser, wall } from '@/test/reopened-model-fixture.js';
import { fixtureModel } from '@/test/store-fixture.js';
import { hydrateStoredModelMeshes } from './hydrate-stored-model.js';
import { keepsFlatMeshesStored, ModelShapesChangedError } from './stored-flat-meshes.js';
import { StoredModelChangeRefused, storedModelChangesSettled, withStoredModelsInMemory, type CommitGuard } from './stored-model-residency.js';

const state = () => useViewerStore.getState();
const isStored = () => keepsFlatMeshesStored(modelNamed(MODEL));
const heading = () => placementFor(state().modelPlacement, MODEL).rotation.angle;
const quarterTurn = () => { void state().setModelRotation([MODEL], { angle: Math.PI / 2, pivot: [4, 0, 0] }); };
/** Ask for `commit` on the reopened model, with its shapes in memory. */
const change = (commit: () => void = quarterTurn, guard?: CommitGuard) =>
  withStoredModelsInMemory(useViewerStore, { modelIds: [MODEL], rewrites: [MODEL], commit, guard });
const asked = (...args: Parameters<typeof change>) => Promise.resolve(change(...args));
const refusedAs = (reason: StoredModelChangeRefused['reason'], message?: string) => (error: unknown) => {
  assert.ok(error instanceof StoredModelChangeRefused, String(error));
  assert.equal(error.reason, reason);
  if (message !== undefined) assert.equal(error.message, message);
  return true;
};
const tooLargeText = t('modelLoad.storedTooLarge', { model: 'house' });
const pause = () => new Promise((resolve) => setTimeout(resolve, 20));

let unsubscribe = () => {};
before(() => {
  initSync({ module: readFileSync(new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url)) }); // assembles the GLB
  installBrowser();
  unsubscribe = subscribeModelRotationSync();
});
after(() => { unsubscribe(); restoreBrowser(); });
function fresh() {
  discardInstancedShards();
  modelRotationBaker.clear();
  useViewerStore.setState({ modelPlacement: emptyPlacementState(), mutationViews: new Map(), removedMeshes: new Map() });
  disk.deleted.length = 0;
}
let plain: Awaited<ReturnType<typeof shapes>>, turned: typeof plain;
let firstGeometry: GeometryResult | null | undefined;
beforeEach(async () => {
  fresh();
  await firstOpening();
  turnInstancedShapes();
  plain = await shapes();
  firstGeometry = modelNamed(MODEL).geometryResult;
  assert.equal(change(), undefined, 'the shapes of a first opening are in memory, so nothing waits');
  turned = await shapes();
  assert.notDeepEqual(turned, plain);
  fresh();
  await reopen();
  turnInstancedShapes();
  assert.ok(isStored(), 'only the stored copy has the flat shapes');
});
/** The model is the whole one in its old place, and still the reopened one. */
async function assertUntouched() {
  assert.deepEqual([heading(), isStored()], [0, true]);
  assert.deepEqual(await shapes(), plain);
}

it('the shapes and the change appear together, and the model is then like on a first opening', async () => {
  const read = holdReads(MODEL), house = modelNamed(MODEL);
  const seen: unknown[] = [];
  const work = asked(() => { seen.push(isStored(), modelNamed(MODEL).geometryResult?.meshes.length); quarterTurn(); });
  await pause();
  assert.deepEqual([modelNamed(MODEL) === house, seen], [true, []], 'nothing changes until the shapes are read');
  read.release();
  await work;
  assert.deepEqual(seen, [false, 3], 'the shapes are there when the change is made');
  assert.deepEqual(await shapes(), turned);
  assert.deepEqual(rebuildScene(), [[1, 12], [2, 12], [3, 12], [4, 12], [5, 24]], 'drawn once each');
});

it('#15335 an Undo refused for memory leaves an unrelated turn waiting for its shapes', async ({ mock }) => {
  assert.ok(firstGeometry?.meshes[0]);
  const resident = { ...fixtureModel('resident'), geometryResult: firstGeometry, idOffset: 100 };
  state().addModel(resident);
  state().setModelRotation([resident.id], { angle: Math.PI / 4, pivot: [0, 0, 0] });
  const before = state().modelPlacement;
  const read = holdReads(MODEL);
  const queued = state().setModelRotation([MODEL], { angle: Math.PI / 2, pivot: [4, 0, 0] });
  assert.ok(queued);
  const completed = queued.then(() => true, () => false);
  const positions = firstGeometry.meshes[0].positions;
  const fail = mock.method(globalThis, 'structuredClone', () => { throw new RangeError('Array buffer allocation failed'); });
  try {
    assert.throws(() => state().undoModelTranslation(), /Array buffer allocation failed/);
    assert.equal(state().modelPlacement, before);
    assert.equal(firstGeometry.meshes[0].positions, positions);
    assert.ok(storedModelChangesSettled(new Set([MODEL])), 'the queued turn is still waiting');
  } finally {
    fail.mock.restore();
    read.release();
    assert.equal(await completed, true, 'the queued turn still finishes');
  }
  assert.equal(heading(), Math.PI / 2);
});

it('a read that is cancelled, that fails or whose model is closed changes nothing', async () => {
  let read = holdReads(MODEL);
  const never = () => { assert.fail('the change was made'); };
  let work = asked(never);
  const job = useActivityJournal.getState().jobs.find((entry) => entry.outcome === 'running');
  assert.ok(job, 'the read is shown as a running job');
  cancelActivity(job.id);
  read.release();
  await assert.rejects(work, refusedAs('cancelled', t('modelLoad.storedCancelled', { model: 'house' })));
  assert.deepEqual(disk.deleted, [], 'the stored copy stays');
  await assertUntouched();
  await reopen();
  await assertUntouched();

  read = holdReads(MODEL);
  work = asked(never);
  state().removeModel(MODEL);
  await assert.rejects(work, refusedAs('closed'));
  read.release();

  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopen();
  await assert.rejects(asked(never), refusedAs('unreadable'));
  assert.deepEqual([heading(), isStored(), disk.deleted.length], [0, true, 1]);
});

it('changes share one read and are made in the order they were asked for; a withdrawn one is left out', async () => {
  const read = holdReads(MODEL), made: string[] = [], withdrawn = new AbortController();
  const first = asked(() => made.push('first'));
  const second = assert.rejects(asked(() => made.push('second'), { signal: withdrawn.signal }), { name: 'AbortError' });
  const third = asked(() => made.push('third'));
  withdrawn.abort();
  await second;
  read.release();
  await Promise.all([first, third]);
  assert.deepEqual([made, read.reads], [['first', 'third'], 1]);
});

it('a command that says no at the last moment leaves the model as it was', async () => {
  const no = new Error('not wanted any more');
  await assert.rejects(asked(quarterTurn, { commit() { throw no; } }), no);
  await assertUntouched();
});

it('readers that start during the wait get the changed model, also when they are of another kind', async () => {
  const read = holdReads(MODEL), work = asked();
  const clash = shapes(), catalog = buildClashCatalog(), solar = collectSources([], new AbortController().signal);
  await pause();
  assert.equal(heading(), 0);
  read.release();
  await work;
  assert.deepEqual(await clash, turned);
  assert.deepEqual((await catalog).aabbs, (await buildClashCatalog()).aabbs);
  assert.deepEqual(await solar, await collectSources([], new AbortController().signal));
});

it('the Room tool still finds the repeated walls once the ordinary ones are in memory', async () => {
  await asked(() => {});
  const found = resolveStoredRoomMeshes(state(), MODEL);
  assert.equal(found.status, 'ready');
  // Wall 5 has both kinds, and each counts: its mesh at 20 m and its occurrence at -0.5 m.
  const left = (meshes: typeof found.meshes) => meshes.map(({ expressId, positions, origin }) => [expressId, Math.min(...Array.from(positions).filter((_, i) => i % 3 === 0)) + (origin?.[0] ?? 0)])
    .sort(([a, x], [b, y]) => a - b || x - y);
  assert.deepEqual(left(found.meshes), [[1, 0], [2, 0.5], [3, 0], [4, 6], [5, -0.5], [5, 20]]);

  // Until the view is drawn again, an element that was just meshed anew still has its old occurrence there. One without a mesh, like wall 3, is not such an element.
  useViewerStore.setState({ pendingMeshEdits: { ids: new Set([3, 5]), since: 0, tick: 1 } });
  const edited = resolveStoredRoomMeshes(state(), MODEL);
  useViewerStore.setState({ pendingMeshEdits: null });
  assert.equal(edited.status, 'ready');
  assert.deepEqual(left(edited.meshes), [[1, 0], [2, 0.5], [3, 0], [4, 6], [5, 20]]);
});

it('the Room tool refuses a model whose repeated walls are lost, also with the ordinary ones in memory', async () => {
  await asked(() => {});
  markInstancedPartMissing(MODEL);
  const found = resolveStoredRoomMeshes(state(), MODEL);
  assert.equal(found.status, 'unavailable');
});

it('a reader that is cancelled stops waiting at once, and one of another model does not wait', async () => {
  const read = holdReads(MODEL), work = asked(), stop = new AbortController();
  assert.equal(storedModelChangesSettled(new Set(['other'])), undefined);
  const waiting = storedModelChangesSettled(new Set([MODEL]), stop.signal);
  assert.ok(waiting);
  stop.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  read.release();
  await work;
  assert.equal(storedModelChangesSettled(), undefined);
});

it('memory that will not do, or runs out, refuses the change and does not cost the stored copy', async () => {
  const tooLarge = refusedAs('memory', t('modelLoad.storedTooLarge', { model: 'house' }));
  const { geometryResult, ifcDataStore: store } = modelNamed(MODEL);
  assert.ok(geometryResult && store);
  state().updateModel(MODEL, { geometryResult: { ...geometryResult, totalTriangles: 400_000_000, totalVertices: 200_000_000 } });
  await assert.rejects(asked(), tooLarge); // asked beforehand
  state().updateModel(MODEL, { geometryResult });

  const file = disk.files.get('cpu.bin');
  assert.ok(file);
  Object.defineProperty(file, 'slice', { configurable: true, value: () => { throw new RangeError('Array buffer allocation failed'); } });
  try { await assert.rejects(asked(), tooLarge); } finally { Reflect.deleteProperty(file, 'slice'); } // while decoding

  const backing = getOpfsAnalysisBacking(store);
  assert.ok(backing);
  setOpfsAnalysisBacking(store, { ...backing, flatEvidence: { [Symbol.iterator]: () => { throw new RangeError('Array buffer allocation failed'); } } });
  await assert.rejects(asked(), tooLarge); // while they become the model's own
  setOpfsAnalysisBacking(store, backing);
  assert.deepEqual(disk.deleted, []);
  await assertUntouched();
  await asked();
  assert.deepEqual(await shapes(), turned, 'with memory again, the same copy is read');
});

it('memory that runs out while the shapes are turned leaves the model in its old place, and it can be turned again', async ({ mock }) => {
  const clone = globalThis.structuredClone;
  let failed = 0;
  const failing = mock.method(globalThis, 'structuredClone', (value: unknown) => {
    if (!isStored() && heading() !== 0 && !failed) { failed++; throw new RangeError('Array buffer allocation failed'); } // the copy of the unturned shapes
    return clone(value);
  });
  await assert.rejects(asked(), refusedAs('memory', tooLargeText));
  assert.equal(failed, 1, 'after the shapes and the new place were in the store');
  assert.deepEqual([heading(), isStored(), disk.deleted], [0, false, []]);
  assert.deepEqual(await shapes(), plain);
  assert.equal(change(), undefined);
  assert.deepEqual(await shapes(), turned);
  failing.mock.restore();
});

it('memory that stays out while a second model is turned leaves the first in its old heading, in its own arrays', async ({ mock }) => {
  await asked(); // the first one is in memory and turned
  addStoredModel('annex', [wall(1, 0, [1, 0, 0, 1])]);
  const before = await shapes(), placement = state().modelPlacement, meshes = modelNamed(MODEL).geometryResult?.meshes ?? [], arrays = meshes.map((mesh) => mesh.positions);
  const both = () => withStoredModelsInMemory(useViewerStore, { modelIds: [MODEL, 'annex'], rewrites: [MODEL, 'annex'],
    commit: () => state().setModelRotation([MODEL, 'annex'], { angle: 1, pivot: [0, 0, 0] }) });
  const clone = globalThis.structuredClone;
  let calls = 0;
  const failing = mock.method(globalThis, 'structuredClone', (value: unknown) => {
    if (heading() === 1) calls++;
    if (calls > 1) throw new RangeError('Array buffer allocation failed'); // the first model gets its new heading, then nothing is left
    return clone(value);
  });
  const asBefore = () => {
    assert.equal(calls, 2, 'turning back needs no memory');
    assert.equal(heading(), Math.PI / 2);
    assert.equal(state().modelPlacement, placement, 'also what can be undone');
    assert.ok(meshes.length > 0 && meshes.every((mesh, i) => mesh.positions === arrays[i]));
  };
  try {
    const queued = both();
    assert.ok(queued);
    await assert.rejects(queued, refusedAs('memory'));
    asBefore();
    // Now both are in memory, so the next attempt does not wait.
    assert.deepEqual([isStored(), keepsFlatMeshesStored(modelNamed('annex'))], [false, false]);
    calls = 0;
    assert.throws(both, RangeError);
    asBefore();
  } finally { failing.mock.restore(); }
  assert.deepEqual(await shapes(), before);
  assert.equal(both(), undefined);
  assert.equal(heading(), 1);
});

it('an edit that is cancelled ends at once and publishes nothing, also when a turn shares its read', async () => {
  const read = holdReads(MODEL), stopEdit = new AbortController(), stopTurn = new AbortController();
  const work = assert.rejects(asked(() => assert.fail('the change was made'), { signal: stopTurn.signal }), { name: 'AbortError' });
  const edit = assert.rejects(hydrateStoredModelMeshes(MODEL, stopEdit.signal), { name: 'AbortError' });
  await pause();
  stopEdit.abort();
  await edit; // the read is still held
  assert.equal(read.reads, 1);
  stopTurn.abort();
  await work;
  read.release();
  await pause();
  await assertUntouched();
});

it('shapes that a turn holds while it waits for another model are not read again for an edit', async () => {
  addStoredModel('annex', [wall(1, 0, [1, 0, 0, 1])]);
  const house = holdReads(MODEL), annex = holdReads('annex');
  const work = withStoredModelsInMemory(useViewerStore, { modelIds: [MODEL, 'annex'], rewrites: [MODEL, 'annex'], commit: () => {} });
  house.release();
  await pause();
  assert.deepEqual([house.reads, annex.reads, isStored()], [1, 1, true], 'one is read and waits for the other');
  assert.equal(await hydrateStoredModelMeshes(MODEL), true);
  assert.deepEqual([house.reads, isStored()], [1, false]);
  annex.release();
  await work;
  assert.deepEqual([house.reads, annex.reads, keepsFlatMeshesStored(modelNamed('annex'))], [1, 1, false]);
});

it('a reader does not take a model that is replaced between the end of the wait and its own next step', async () => {
  const READERS: Record<string, () => Promise<unknown>> = {
    catalog: () => buildClashCatalog(), clash: () => shapes(), solar: () => collectSources([1], new AbortController().signal, [MODEL]),
  };
  for (const [name, start] of Object.entries(READERS)) {
    const read = holdReads(MODEL), stop = new AbortController();
    const work = assert.rejects(asked(undefined, { signal: stop.signal }), { name: 'AbortError' });
    const reader = assert.rejects(start(), ModelShapesChangedError, name);
    await pause();
    stop.abort(); // ends the wait
    const { ifcDataStore } = modelNamed(MODEL);
    assert.ok(ifcDataStore);
    state().removeModel(MODEL);
    state().addModel({ ...fixtureModel(MODEL), ifcDataStore: { ...ifcDataStore } });
    read.release();
    await Promise.all([work, reader]);
    await reopen();
  }
});

it('an edit and a turn at the same time read the shapes once, and either can be cancelled alone', async () => {
  const read = holdReads(MODEL), stop = new AbortController();
  const edit = hydrateStoredModelMeshes(MODEL);
  const cancelled = assert.rejects(asked(() => assert.fail('the change was made'), { signal: stop.signal }), { name: 'AbortError' });
  await pause();
  assert.equal(read.reads, 1);
  stop.abort();
  await cancelled;
  const made: string[] = [], work = asked(() => made.push('turn'));
  await pause();
  assert.equal(read.reads, 1);
  read.release();
  assert.equal(await edit, true, 'the edit goes on');
  await work;
  assert.deepEqual([made, isStored(), read.reads], [['turn'], false, 1]);
  assert.deepEqual(await shapes(), plain);
});

it('a reader that waits for a model does not go on with another one that has its id by then', async () => {
  const READERS: Record<string, () => Promise<unknown>> = {
    clash: () => buildClashCatalog(undefined, new Set([MODEL])), solar: () => collectSources([1], new AbortController().signal, [MODEL]),
    'clash of everything': () => buildClashCatalog(),
  };
  for (const [name, start] of Object.entries(READERS)) {
    const read = holdReads(MODEL), work = assert.rejects(asked(), refusedAs('closed'));
    const reader = assert.rejects(start(), ModelShapesChangedError, name);
    await pause();
    await reopen(); // the same id, another opening
    read.release();
    await Promise.all([work, reader]);
  }
});

/** The boxes of a file's shapes, in millimetres. */
const boxes = (meshes: readonly { positions: Float32Array | number[]; origin?: readonly number[] }[]) => meshes.map(({ positions, origin = [0, 0, 0] }) => {
  const axis = (a: number) => Array.from(positions).filter((_, i) => i % 3 === a).map((v) => Math.round((v + origin[a]) * 1000) || 0);
  return [0, 1, 2].flatMap((a) => [Math.min(...axis(a)), Math.max(...axis(a))]).join();
}).sort();
const opened = () => { const { geometryResult, idOffset, maxExpressId } = modelNamed(MODEL); assert.ok(geometryResult); return { geometryResult, idOffset, maxExpressId }; };
const EXPORTS: Record<string, () => Promise<unknown>> = {
  GLB: async () => Buffer.from(await (await produceNativeGlb(MODEL, opened(), { visibleOnly: true, includeMetadata: true, lit: true, colorSource: 'shading' })).blob.arrayBuffer()).toString('base64'),
  KMZ: async () => {
    const { geometryResult, idOffset, maxExpressId } = opened();
    let written: unknown;
    await buildKmzForResolvedGeoref({ geometryResult, instancedModelRange: { modelId: MODEL, idOffset, maxExpressId }, name: MODEL, lengthUnitScale: 1, coordinateInfo: geometryResult.coordinateInfo,
      conversion: { id: 1, sourceCRS: 0, targetCRS: 0, eastings: 500_000, northings: 5_500_000, orthogonalHeight: 0 }, crs: { id: 2, name: 'EPSG:32632' } },
    () => ({ async init() {}, dispose() {}, exportKmzFromMeshes: (meshes) => { written = boxes(meshes as never); return new Uint8Array(1); } }));
    return written;
  },
  IFCX: () => {
    const { geometryResult, idOffset, maxExpressId } = opened();
    return withIfcxModelGeometry({ modelId: MODEL, geometryResult, idOffset, maxExpressId, models: state().models }, (geometry) => boxes(geometry?.meshes ?? []));
  },
};
for (const [name, write] of Object.entries(EXPORTS)) {
  it(`a ${name} asked for during the wait holds the whole changed model`, async () => {
    state().addModel({ ...fixtureModel('other'), idOffset: 100 });
    const before = await write();
    const read = holdReads(MODEL), work = asked(), file = write();
    await pause();
    read.release();
    await work;
    const written = await file;
    assert.notDeepEqual(written, before);
    assert.deepEqual(written, await write(), 'the same as asked for afterwards');
  });
}
