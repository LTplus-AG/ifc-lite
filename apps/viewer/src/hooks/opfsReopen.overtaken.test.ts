/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14787: a reopened model is turned once its shapes are read from the stored copy, and much can happen until then.
 * What the user does last wins, memory that runs out harms nothing, and a file made meanwhile shows the turned model.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, it } from 'node:test';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { initSync } from '@ifc-lite/wasm';
import { subscribeModelRotationSync } from '../components/viewer/useModelRotationSync.js';
import { cancelActivity, useActivityJournal } from '../lib/activity/activity-journal.js';
import { produceNativeGlb } from '../lib/export/native-glb.js';
import { withIfcxModelGeometry } from '../lib/export/model-ifcx-export.js';
import { buildKmzForResolvedGeoref } from '../lib/geo/kmz-export.js';
import { keepsFlatMeshesStored } from '../lib/geometry-backing/stored-flat-meshes.js';
import { StoredModelChangeRefused } from '../lib/geometry-backing/stored-model-residency.js';
import { makePlacementManifest } from '../lib/model-placement/manifest.js';
import { placementFrameKey } from '../lib/model-placement/persistence.js';
import { emptyPlacementState, placementFor, type ModelPlacement } from '../lib/model-placement/state.js';
import { modelRotationBaker } from '../lib/model-placement/rotation-bake.js';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '../services/opfs-cache/opfs-analysis-backing.js';
import { useViewerStore } from '../store/index.js';
import { ensureMutationAuthoringRuntime } from '../store/slices/mutationSlice.lazy.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { resolve as t } from '../i18n/registry.js';
import { holdReads, modelNamed, shapes, turnInstancedShapes } from '../test/reopened-model-control.js';
import { disk, firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '../test/reopened-model-fixture.js';
import { fixtureModel } from '../test/store-fixture.js';

const QUARTER = { angle: Math.PI / 2, pivot: [4, 0, 0] as [number, number, number] };
const state = () => useViewerStore.getState();
const turn = (angle = QUARTER.angle) => Promise.resolve(state().setModelRotation([MODEL], { ...QUARTER, angle }));
const at = (id = MODEL) => { const { translation, rotation, locked } = placementFor(state().modelPlacement, id); return [translation[0], rotation.angle, locked]; };
const move = (x: number, id = MODEL) => { state().openReposition([id]); state().previewModelTranslation([x, 0, 0]); state().applyModelTranslation(); };
const isStored = () => keepsFlatMeshesStored(modelNamed(MODEL));
const refusedAs = (reason: StoredModelChangeRefused['reason'], message?: string) => (error: unknown) => {
  assert.ok(error instanceof StoredModelChangeRefused, String(error));
  assert.equal(error.reason, reason);
  if (message !== undefined) assert.equal(error.message, message);
  return true;
};
const pause = () => new Promise((resolve) => setTimeout(resolve, 20));

let unsubscribe = () => {};
before(async () => {
  await ensureMutationAuthoringRuntime();
  initSync({ module: readFileSync(new URL('../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url)) }); // assembles the GLB
  installBrowser();
  unsubscribe = subscribeModelRotationSync();
});
after(() => { unsubscribe(); restoreBrowser(); });
beforeEach(async () => {
  discardInstancedShards();
  modelRotationBaker.clear();
  useViewerStore.setState({ modelPlacement: emptyPlacementState(), mutationViews: new Map(), removedMeshes: new Map() });
  disk.deleted.length = 0;
  await firstOpening();
  await reopen();
  turnInstancedShapes();
  state().addModel({ ...fixtureModel('other'), idOffset: 100 });
});

const tooLarge = () => t('modelLoad.storedTooLarge', { model: 'house' });

it('#14787 a model whose shapes will not fit into memory is not read, and the user is told why it stays', async () => {
  const { geometryResult } = modelNamed(MODEL);
  assert.ok(geometryResult);
  const read = holdReads(MODEL);
  read.release();
  state().updateModel(MODEL, { geometryResult: { ...geometryResult, totalTriangles: 400_000_000, totalVertices: 200_000_000 } });
  await assert.rejects(turn(), refusedAs('memory', tooLarge()));
  assert.deepEqual([read.reads, at(), isStored(), disk.deleted], [0, [0, 0, false], true, []]);
  state().updateModel(MODEL, { geometryResult: { ...geometryResult, totalTriangles: 4_000_000, totalVertices: 2_000_000 } });
  await turn();
  assert.deepEqual([read.reads, at()], [1, [0, QUARTER.angle, false]], 'one that fits is');
});

it('#14787 memory that runs out while the shapes are decoded does not cost the stored copy', async () => {
  // The stand-in disk hands out copies of its files; this one cannot be had any more.
  const file = disk.files.get('cpu.bin');
  assert.ok(file);
  Object.defineProperty(file, 'slice', { configurable: true, value: () => { throw new RangeError('Array buffer allocation failed'); } });
  try { await assert.rejects(turn(), refusedAs('memory', tooLarge())); }
  finally { Reflect.deleteProperty(file, 'slice'); }
  assert.deepEqual([at(), isStored(), disk.deleted], [[0, 0, false], true, []]);
  await turn();
  assert.deepEqual(at(), [0, QUARTER.angle, false], 'with memory again, the same copy is read');
});

it('#14787 a damaged stored copy is still deleted, although decoding it gives a RangeError as well', async () => {
  const file = disk.files.get('cpu.bin');
  assert.ok(file);
  Object.defineProperty(file, 'slice', { configurable: true, value: () => { throw new RangeError('Offset is outside the bounds of the DataView'); } });
  await assert.rejects(turn(), refusedAs('unreadable'));
  assert.equal(disk.deleted.length, 1);
});

it('#14787 memory that runs out while the read shapes are merged in is told the same way, and nothing has changed', async () => {
  const store = modelNamed(MODEL).ifcDataStore, backing = store && getOpfsAnalysisBacking(store);
  assert.ok(store && backing);
  const before = modelNamed(MODEL);
  setOpfsAnalysisBacking(store, { ...backing, flatEvidence: { [Symbol.iterator]: () => { throw new RangeError('Array buffer allocation failed'); } } });
  await assert.rejects(turn(), refusedAs('memory', tooLarge()));
  setOpfsAnalysisBacking(store, backing);
  assert.deepEqual([at(), modelNamed(MODEL) === before, disk.deleted], [[0, 0, false], true, []]);
  await turn();
  assert.deepEqual(at(), [0, QUARTER.angle, false]);
});

/** What an import or a reset sets for the models named. */
const importing = (places: Record<string, Partial<ModelPlacement>>) => {
  const placements = new Map(Object.entries(places).map(([id, place]) => [id, { translation: [0, 0, 0], rotation: { angle: 0, pivot: [0, 0, 0] }, locked: false, ...place } as ModelPlacement]));
  const manifest = makePlacementManifest(new Map([...state().models].filter(([id]) => placements.has(id))), placements, placementFrameKey(state()));
  return Promise.resolve(state().importModelPlacements(manifest, new Map(manifest.models.map(({ instanceId }) => [instanceId, instanceId]))));
};

it('#14787 a turn asked for after a cancelled read is carried out, also while a change to the same model still waits', async () => {
  const house = modelNamed(MODEL);
  // A second reopened model, so that a change to both goes on waiting when the read of the first ends.
  const store = Object.create(house.ifcDataStore ?? null) as NonNullable<typeof house.ifcDataStore>, backing = house.ifcDataStore && getOpfsAnalysisBacking(house.ifcDataStore);
  assert.ok(backing);
  setOpfsAnalysisBacking(store, backing);
  state().addModel({ ...house, id: 'annex', name: 'annex', ifcDataStore: store, idOffset: 100, loadedAt: 5 });
  const first = holdReads(MODEL), annex = holdReads('annex');
  const cancelled = assert.rejects(turn(), refusedAs('cancelled'));
  const both = importing({ [MODEL]: { translation: [5, 0, 0] }, annex: { rotation: QUARTER } }).then(() => 'done', () => 'refused');
  const job = useActivityJournal.getState().jobs.find((entry) => entry.outcome === 'running');
  assert.ok(job);
  cancelActivity(job.id);
  first.release();
  await cancelled;
  const again = turn(1);
  annex.release();
  await both;
  await again;
  assert.equal(at()[1], 1);
});

const waitingTurn = () => assert.rejects(turn(), refusedAs('moved', t('modelLoad.placementChanged')));
for (const direction of ['undo', 'redo'] as const) {
  it(`#14787 ${direction} while a turn waits: the turn does not come on top of it`, async () => {
    move(5);
    if (direction === 'redo') state().undoModelTranslation();
    const read = holdReads(MODEL), turning = waitingTurn();
    state()[`${direction}ModelTranslation`]();
    const after = at();
    assert.equal(after[0], direction === 'undo' ? 0 : 5);
    read.release();
    await turning;
    await pause();
    assert.deepEqual([at(), isStored()], [after, true]);
    state()[direction === 'undo' ? 'redoModelTranslation' : 'undoModelTranslation']();
    assert.equal(at()[0], direction === 'undo' ? 5 : 0, 'and the way back is open');
  });
}

for (const [command, expected, act] of [
  ['undo', 5, () => state().undoModelTranslation()],
  ['redo', 10, () => { state().redoModelTranslation(); }],
  ['a move', 15, () => move(5, 'other')],
  ['a lock', 10, () => state().setModelPositionLocked('other', true)],
] as const) {
  it(`#14787 ${command} refuses every waiting command it overtakes, also one that only waits behind another`, async () => {
    move(5, 'other');
    move(5, 'other');
    if (command === 'redo') state().undoModelTranslation();
    const read = holdReads(MODEL), refusal = refusedAs('moved', t('modelLoad.placementChanged'));
    // Both set whole places, so a move or a lock overtakes them like undo and redo do.
    const first = assert.rejects(importing({ [MODEL]: { rotation: QUARTER }, other: { translation: [1, 0, 0] } }), refusal);
    const second = assert.rejects(importing({ other: { translation: [2, 0, 0] } }), refusal);
    act();
    read.release();
    await Promise.all([first, second]);
    await pause();
    assert.deepEqual([at('other')[0], at()[1], isStored()], [expected, 0, true]);
    if (command !== 'redo') return;
    state().undoModelTranslation();
    assert.equal(at('other')[0], 5, 'and the way back is open');
  });
}

/** An edit of another model and a drawing reference, each with what takes it back or does it again. */
const HISTORIES = {
  'an edit of another model': {
    make() {
      useViewerStore.setState({ editEnabled: true, mutationViews: new Map([['other', new MutablePropertyView(null, 'other')]]) });
      state().setProperty('other', 1, 'Pset_WallCommon', 'FireRating', 'EI60');
    },
    replay: (direction: 'undo' | 'redo') => state()[direction]('other'),
    left: (direction: 'undo' | 'redo') => (direction === 'undo' ? state().undoStacks : state().redoStacks).get('other')?.length ?? 0,
  },
  'a drawing reference': {
    make() { useViewerStore.setState({ referenceUndo: [{ id: 'reference', timestamp: 1, before: new Map(), after: new Map() }] }); },
    replay: (direction: 'undo' | 'redo') => state().replayAppearanceReference(direction),
    left: (direction: 'undo' | 'redo') => (direction === 'undo' ? state().referenceUndo : state().referenceRedo).length,
  },
};
for (const [what, { make, replay, left }] of Object.entries(HISTORIES)) for (const direction of ['undo', 'redo'] as const) {
  it(`#14787 ${direction} of ${what} while turns wait refuses them, and can itself be taken back`, async () => {
    const refusal = refusedAs('moved', t('modelLoad.replayedMeanwhile'));
    try {
      make();
      assert.equal(left('undo'), 1);
      if (direction === 'redo') replay('undo');
      const read = holdReads(MODEL);
      const first = assert.rejects(importing({ [MODEL]: { rotation: QUARTER }, other: {} }), refusal);
      const second = assert.rejects(importing({ other: { translation: [2, 0, 0] } }), refusal); // waits only behind the first
      replay(direction);
      read.release();
      await Promise.all([first, second]);
      await pause();
      assert.deepEqual([at(), at('other'), isStored()], [[0, 0, false], [0, 0, false], true]);
      const back = direction === 'undo' ? 'redo' : 'undo';
      assert.equal(left(back), 1, 'still there');
      replay(back);
      assert.equal(left(direction), 1);
      const again = turn();
      await again;
      assert.equal(at()[1], QUARTER.angle, 'a turn asked for after it is carried out');
    } finally { useViewerStore.setState({ editEnabled: false, undoStacks: new Map(), redoStacks: new Map(), referenceUndo: [], referenceRedo: [] }); }
  });
}

it('#14787 an edit made while a turn waits does not refuse it', async () => {
  try {
    const read = holdReads(MODEL), turning = turn();
    HISTORIES['an edit of another model'].make();
    read.release();
    await turning;
    assert.equal(at()[1], QUARTER.angle);
  } finally { useViewerStore.setState({ editEnabled: false, undoStacks: new Map(), redoStacks: new Map() }); }
});

for (const [when, before] of [['while a turn waits', false], ['that was there before the turn was asked for', true]] as const) {
  it(`#14787 the end of a preview ${when} does not refuse the turn`, async () => {
    const edit = HISTORIES['an edit of another model'];
    try {
      edit.make();
      state().undo('other');
      const redoable = state().redoStacks, read = holdReads(MODEL);
      if (before) edit.make();
      const turning = turn();
      if (!before) edit.make();
      assert.equal(edit.left('redo'), 0, 'hidden by the preview');
      state().undo('other');
      useViewerStore.setState({ redoStacks: redoable }); // as `revertStoreyPreview` and a failed transaction do it
      read.release();
      await turning;
      assert.equal(at()[1], QUARTER.angle);
    } finally { useViewerStore.setState({ editEnabled: false, undoStacks: new Map(), redoStacks: new Map() }); }
  });
}

it('#14787 an edit made and taken back with Undo while a turn waits refuses it', async () => {
  try {
    const read = holdReads(MODEL), refused = assert.rejects(turn(), refusedAs('moved', t('modelLoad.replayedMeanwhile')));
    HISTORIES['an edit of another model'].make();
    state().undo('other');
    read.release();
    await refused;
    assert.deepEqual([at()[1], state().redoStacks.get('other')?.length], [0, 1]);
  } finally { useViewerStore.setState({ editEnabled: false, undoStacks: new Map(), redoStacks: new Map() }); }
});

it('#14787 undo with nothing to undo leaves the waiting turn alone', async () => {
  const read = holdReads(MODEL), turning = turn();
  state().undoModelTranslation();
  read.release();
  await turning;
  assert.equal(at()[1], QUARTER.angle);
});

for (const [name, ask] of [
  ['an import', () => importing({ [MODEL]: { rotation: QUARTER } })],
  ['a reset', () => { void turn().catch(() => {}); return Promise.resolve(state().resetModelTranslations([MODEL])); }],
] as const) {
  for (const [later, act, expected] of [['moved', () => move(5), 5], ['locked', () => state().setModelPositionLocked(MODEL, true), true]] as const) {
    it(`#14787 a model ${later} while ${name} waits stays ${later}`, async () => {
      const read = holdReads(MODEL), pending = assert.rejects(ask(), refusedAs('moved'));
      act();
      read.release();
      await pending;
      await pause();
      assert.ok(at().includes(expected), JSON.stringify(at()));
    });
  }
  it(`#14787 ${name} that waits is carried out when another model is moved`, async () => {
    const read = holdReads(MODEL), pending = ask();
    move(5, 'other');
    read.release();
    await pending;
    assert.equal(at('other')[0], 5);
    assert.equal(isStored(), false);
  });
}

type Point = [number, number, number];
/** The written shapes as [element, box] in millimetres, so that two files can be compared. */
const boxes = (meshes: ArrayLike<{ expressId: number; positions: ArrayLike<number>; origin?: ArrayLike<number> }>) => Array.from(meshes, ({ expressId, positions, origin }) => {
  const box: [Point, Point] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  for (let i = 0; i < positions.length; i++) { const value = positions[i] + (origin?.[i % 3] ?? 0); box[0][i % 3] = Math.min(box[0][i % 3], value); box[1][i % 3] = Math.max(box[1][i % 3], value); }
  return [expressId, ...box.flat().map((value) => Math.round(value * 1000) || 0)];
}).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const asked = () => { const { geometryResult, ifcDataStore, idOffset, maxExpressId } = modelNamed(MODEL); assert.ok(geometryResult && ifcDataStore); return { geometryResult, ifcDataStore, idOffset, maxExpressId }; };
const EXPORTS: Record<string, () => Promise<unknown>> = {
  GLB: async () => Buffer.from(await (await produceNativeGlb(MODEL, asked(), { visibleOnly: true, includeMetadata: true, lit: true, colorSource: 'shading' })).blob.arrayBuffer()).toString('base64'),
  KMZ: async () => {
    const { geometryResult, idOffset, maxExpressId } = asked();
    let written: unknown;
    await buildKmzForResolvedGeoref({ geometryResult, instancedModelRange: { modelId: MODEL, idOffset, maxExpressId }, name: MODEL, lengthUnitScale: 1, coordinateInfo: geometryResult.coordinateInfo,
      conversion: { id: 1, sourceCRS: 0, targetCRS: 0, eastings: 500_000, northings: 5_500_000, orthogonalHeight: 0 }, crs: { id: 2, name: 'EPSG:32632' } },
    () => ({ async init() {}, dispose() {}, exportKmzFromMeshes: (meshes) => { written = boxes(meshes as never); return new Uint8Array(1); } }));
    return written;
  },
  IFCX: () => { const { geometryResult, idOffset, maxExpressId } = asked(); return withIfcxModelGeometry({ modelId: MODEL, geometryResult, idOffset, maxExpressId, models: state().models }, (geometry) => boxes(geometry?.meshes ?? [])); },
};
for (const [name, write] of Object.entries(EXPORTS)) {
  it(`#14787 a ${name} asked for while a turn waits holds the whole turned model`, async () => {
    const unturned = await write();
    const read = holdReads(MODEL), turning = turn(), file = write();
    await pause();
    assert.equal(at()[1], 0, 'both wait');
    read.release();
    await turning;
    const written = await file;
    assert.notDeepEqual(written, unturned);
    assert.deepEqual(written, await write(), 'the same as asked for afterwards');
    assert.equal((await shapes(new Set([MODEL]))).length, 6);
  });
}
