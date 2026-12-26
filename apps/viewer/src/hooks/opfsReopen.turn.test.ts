/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14787: a model reopened from the browser's stored copy has only its instanced shapes in memory, so a
 * heading turned those alone and split the model. Drives the real reopen into a real renderer Scene and
 * compares every shape with the same command after a first opening.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, it } from 'node:test';
import { Scene } from '../../../../packages/renderer/src/scene.js';
import { subscribeModelRotationSync } from '../components/viewer/useModelRotationSync.js';
import { geometryWithAppearance } from '../lib/appearance/command-geometry.js';
import { cancelActivity, useActivityJournal } from '../lib/activity/activity-journal.js';
import { buildClashCatalog } from '../lib/clash/clash-catalog.js';
import { gatherClashElements } from '../lib/clash/gather-elements.js';
import { keepsFlatMeshesStored } from '../lib/geometry-backing/stored-flat-meshes.js';
import { StoredModelChangeRefused } from '../lib/geometry-backing/stored-model-residency.js';
import { makePlacementManifest, type PlacementManifest } from '../lib/model-placement/manifest.js';
import { placementFrameKey } from '../lib/model-placement/persistence.js';
import { emptyPlacementState, placementFor } from '../lib/model-placement/state.js';
import type { ModelRotation } from '../lib/model-placement/rotation.js';
import type { TwoPointAlignment } from '../lib/model-placement/two-point-align.js';
import { modelRotationBaker } from '../lib/model-placement/rotation-bake.js';
import { getGlobalRenderer } from '../lib/renderer-ref.js';
import { collectSources } from '../lib/solar-analysis/geometry.js';
import { useViewerStore, type FederatedModel } from '../store/index.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { ensureMutationAuthoringRuntime } from '../store/slices/mutationSlice.lazy.js';
import { holdReads, modelNamed, rebuildScene, shapes, turnInstancedShapes } from '../test/reopened-model-control.js';
import { disk, firstOpening, installBrowser, MODEL, OCCURRENCES, reopen, restoreBrowser, wall } from '../test/reopened-model-fixture.js';
import { fixtureModel } from '../test/store-fixture.js';

const QUARTER: ModelRotation = { angle: Math.PI / 2, pivot: [4, 0, 0] };
const EIGHTH: ModelRotation = { angle: Math.PI / 4, pivot: [4, 0, 0] };
const state = () => useViewerStore.getState();
const turn = (rotation: ModelRotation) => state().setModelRotation([MODEL], rotation);
const heading = () => placementFor(state().modelPlacement, MODEL).rotation.angle;
/** Fails instead of waiting for a read that is held back. */
const soon = <T>(work: Promise<T>) => Promise.race([work, new Promise<never>((_, reject) => { setTimeout(() => reject(new Error('still waiting')), 500).unref(); })]);
const isStored = () => keepsFlatMeshesStored(modelNamed(MODEL));

let unsubscribe = () => {};
before(async () => { await ensureMutationAuthoringRuntime(); installBrowser(); unsubscribe = subscribeModelRotationSync(); });
after(() => { unsubscribe(); restoreBrowser(); });
function fresh() {
  discardInstancedShards();
  modelRotationBaker.clear();
  useViewerStore.setState({ modelPlacement: emptyPlacementState(), mutationViews: new Map(), storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(), removedMeshes: new Map() });
}
beforeEach(fresh);

/** The shapes after `act` on a first opening: what a reopened model has to look like after it too. */
async function onFirstOpening(act: () => void | Promise<void>, occurrences = OCCURRENCES) {
  fresh();
  await firstOpening(occurrences);
  turnInstancedShapes();
  await act();
  const expected = await shapes();
  fresh();
  return expected;
}
async function reopened() {
  const scene = await reopen();
  turnInstancedShapes();
  assert.ok(isStored(), 'only the stored copy has the flat shapes');
  return scene;
}
const colours = (id: number) => modelNamed(MODEL).geometryResult?.meshes.filter((mesh) => mesh.expressId === id).map((mesh) => mesh.color);
const refusedAs = (reason: StoredModelChangeRefused['reason'], message: RegExp) => (error: unknown) => {
  assert.ok(error instanceof StoredModelChangeRefused, String(error));
  assert.equal(error.reason, reason);
  assert.match(error.message, message);
  return true;
};

for (const [name, occurrences] of [['flat shapes only', []], ['flat and instanced shapes', OCCURRENCES]] as const) {
  it(`#14787 a reopened model with ${name} turns like on a first opening, also with undo and redo`, async () => {
    const plain = await onFirstOpening(() => {}, [...occurrences]);
    const expected = await onFirstOpening(() => turn(QUARTER), [...occurrences]);
    assert.notDeepEqual(expected, plain);
    assert.equal(expected.length, occurrences.length ? 6 : 3);

    const scene = await reopened();
    await turn(QUARTER);
    assert.deepEqual(await shapes(), expected);
    assert.equal(isStored(), false, 'it is an ordinary model now');
    assert.deepEqual(rebuildScene(), occurrences.length ? [[1, 12], [2, 12], [3, 12], [4, 12], [5, 24]] : [[1, 12], [2, 12], [5, 12]], 'drawn once each');
    assert.equal(scene.hasDirectSnapshot(), false, 'the unturned picture is gone');
    state().undoModelTranslation();
    assert.deepEqual(await shapes(), plain, 'undone');
    state().redoModelTranslation();
    assert.deepEqual(await shapes(), expected, 'done again');
  });
}

it('#14787 until the shapes are read, nothing changes; a clash run started meanwhile gets the turned model', async () => {
  const expected = await onFirstOpening(() => turn(QUARTER));
  const scene = await reopened();
  const before = modelNamed(MODEL), placements = state().modelPlacement;
  const read = holdReads(MODEL);
  const turning = turn(QUARTER);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(modelNamed(MODEL), before);
  assert.equal(state().modelPlacement, placements);
  rebuildScene();
  assert.equal(scene.hasDirectSnapshot(), true, 'the picture is not given up yet');
  const running = shapes(), catalog = buildClashCatalog();
  read.release();
  await turning;
  assert.deepEqual(await running, expected);
  assert.equal((await catalog).count, 6);
});

it('#14787 a cancelled, a failed and an overtaken read each leave the model whole where it was', async () => {
  const plain = await onFirstOpening(() => {});
  const files = new Map(disk.files);

  await reopened();
  let read = holdReads(MODEL);
  let turning = turn(QUARTER);
  const job = useActivityJournal.getState().jobs.find((entry) => entry.outcome === 'running');
  assert.ok(job, 'the read is shown as a running job');
  cancelActivity(job.id);
  read.release();
  await assert.rejects(Promise.resolve(turning), refusedAs('cancelled', /“house”/));
  assert.equal(heading(), 0);
  assert.ok(isStored());
  assert.deepEqual(await shapes(), plain, 'cancelled: whole, and the stored copy can still be read');
  await turn(QUARTER);
  assert.equal(heading(), QUARTER.angle, 'asked again, it turns');

  useViewerStore.setState({ modelPlacement: emptyPlacementState() });
  discardInstancedShards();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopened();
  await assert.rejects(Promise.resolve(turn(QUARTER)), refusedAs('unreadable', /“house”/));
  assert.equal(heading(), 0);
  assert.ok(isStored());

  disk.files = files;
  discardInstancedShards();
  await firstOpening();
  await reopened();
  read = holdReads(MODEL);
  turning = turn(QUARTER);
  state().removeModel(MODEL);
  await assert.rejects(Promise.resolve(turning), refusedAs('closed', /“house”/));
  read.release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(state().models.size, 0, 'the closed model does not come back');
});

it('#14787 two turns at once share one read, and the last wanted heading stays', async () => {
  const expected = await onFirstOpening(() => turn(EIGHTH));
  await reopened();
  const read = holdReads(MODEL);
  const both = [turn(QUARTER), turn(EIGHTH)];
  read.release();
  await Promise.all(both);
  assert.equal(read.reads, 1);
  assert.equal(heading(), EIGHTH.angle);
  assert.deepEqual(await shapes(), expected);
  assert.equal(modelNamed(MODEL).geometryResult?.meshes.length, 3, 'each stored mesh came in once');
});

const EDITS: Record<string, () => void> = {
  'meshed again': () => state().replaceEntityMeshes(MODEL, new Map([[1, [wall(1, 40, [1, 0, 0, 1])]]])),
  copied: () => state().appendGeometryBatch(MODEL, [wall(77, 50, [1, 0, 0, 1])]),
  deleted: () => {
    useViewerStore.setState({ editEnabled: true });
    assert.ok(state().removeEntity(MODEL, 1));
    useViewerStore.setState({ editEnabled: false });
  },
  'given a new colour': () => { // what applying an appearance command does: the replacement joins the meshes in memory
    const renderer = getGlobalRenderer(), replacement = wall(3, 0, [0, 0, 1, 1]);
    assert.ok(renderer);
    const group = { globalId: 3, modelIndex: 0, parts: [replacement], materializedOriginals: [wall(3, 0, [0, 1, 0, 1])], instanced: false };
    const geometryResult = geometryWithAppearance(MODEL, [group], renderer);
    useViewerStore.setState(({ models }) => ({ models: new Map(models).set(MODEL, { ...modelNamed(MODEL), geometryResult }) }));
    const scene = renderer.getScene();
    assert.ok(scene instanceof Scene);
    scene.retainInstancedOccurrence(3, 0).setSuppressed(true);
  },
  hidden: () => state().hideEntity(1),
};
for (const [name, edit] of Object.entries(EDITS)) {
  it(`#14787 an element ${name} before or during the read stays as edited`, async () => {
    const whole = await onFirstOpening(() => turn(QUARTER));
    const expected = await onFirstOpening(() => { edit(); return turn(QUARTER); });
    if (name !== 'hidden') assert.notDeepEqual(expected, whole);
    for (const when of ['before', 'during'] as const) {
      fresh();
      await reopened();
      const read = holdReads(MODEL);
      if (when === 'before') edit();
      const turning = turn(QUARTER);
      if (when === 'during') edit();
      read.release();
      await turning;
      assert.deepEqual(await shapes(), expected, when);
      if (name === 'hidden') assert.ok(state().hiddenEntities.has(1), 'still hidden');
      if (name === 'given a new colour') assert.deepEqual(colours(3), [[0, 0, 1, 1]], 'drawn in the new colour alone');
      if (name !== 'deleted') continue;
      useViewerStore.setState({ editEnabled: true });
      state().undo(MODEL);
      useViewerStore.setState({ editEnabled: false });
      assert.deepEqual(await shapes(), whole, 'the deletion undone, its own shape comes back turned');
    }
    useViewerStore.setState({ hiddenEntities: new Set() });
  });
}

it('#14787 an open appearance preview refuses the turn; applied or cancelled, it turns', async () => {
  const expected = await onFirstOpening(() => turn(QUARTER));
  const scene = await reopened();
  const preview = scene.retainInstancedOccurrence(3, 0);
  preview.setSuppressed(true);
  await assert.rejects(Promise.resolve(turn(QUARTER)), refusedAs('unreadable', /“house”.*preview/));
  assert.equal(heading(), 0);
  assert.ok(isStored());
  preview.setSuppressed(false);
  await turn(QUARTER);
  assert.deepEqual(await shapes(), expected);
});

const ALIGNMENT: TwoPointAlignment = { heading: Math.PI / 2, pivot: [4, 0, 0], delta: [3, 0, 0], movingPlanLength: 10, check: { distance: 0, planRatio: 1, deltaZ: 0 } };
it('#14787 two-point align and an imported placement turn a reopened model like on a first opening', async () => {
  const align = () => state().alignModels([MODEL], ALIGNMENT);
  let manifest: PlacementManifest | undefined;
  const expected = await onFirstOpening(async () => { await align(); manifest = makePlacementManifest(state().models, state().modelPlacement.placements, placementFrameKey(state())); });
  assert.ok(manifest);
  const imported = manifest;
  const importing = () => state().importModelPlacements(imported, new Map([[imported.models[0].instanceId, MODEL]]));
  for (const command of [align, importing]) {
    fresh();
    await reopened();
    const read = holdReads(MODEL);
    const pending = command();
    assert.equal(heading(), 0);
    read.release();
    await pending;
    assert.deepEqual(await shapes(), expected);
  }
});

it('#14787 an align whose model was moved during the read is refused: the picked points are no longer on it', async () => {
  await firstOpening();
  await reopened();
  const read = holdReads(MODEL);
  const pending = state().alignModels([MODEL], ALIGNMENT);
  state().openReposition([MODEL]);
  state().previewModelTranslation([5, 0, 0]);
  state().applyModelTranslation();
  read.release();
  await assert.rejects(Promise.resolve(pending), refusedAs('moved', /./));
  assert.equal(heading(), 0);
  assert.deepEqual(placementFor(state().modelPlacement, MODEL).translation, [5, 0, 0]);
  assert.ok(isStored());
});

const alignment = () => state().alignModels([MODEL], ALIGNMENT);
const beginMove = (id: string, apply = false) => { state().openReposition([id]); state().previewModelTranslation([5, 0, 0]); if (apply) state().applyModelTranslation(); };
for (const [name, command, meanwhile] of [
  ['an align whose moving model is being moved', alignment, () => beginMove(MODEL)],
  ['an align whose reference model was moved', alignment, () => beginMove('other', true)],
  ['a heading while a move of another model is begun', () => turn(QUARTER), () => beginMove('other')],
  ['an import while a move of another model is begun', () => {
    const manifest = makePlacementManifest(state().models, new Map([[MODEL, { translation: [0, 0, 0], rotation: QUARTER, locked: false }]]), placementFrameKey(state()));
    return state().importModelPlacements(manifest, new Map(manifest.models.map(({ instanceId }) => [instanceId, instanceId])));
  }, () => beginMove('other')],
  ['a reset while a move of another model is begun', () => { turn(QUARTER)?.catch(() => {}); return state().resetModelTranslations([MODEL]); }, () => beginMove('other')],
] as const) {
  it(`#14787 ${name} is refused, and that move is left as it is`, async () => {
    await firstOpening();
    await reopened();
    state().addModel({ ...fixtureModel('other'), idOffset: 100 });
    const read = holdReads(MODEL);
    const pending = command();
    meanwhile();
    const { placements, preview } = state().modelPlacement;
    read.release();
    await assert.rejects(Promise.resolve(pending), refusedAs('moved', /./));
    assert.equal(state().modelPlacement.placements, placements);
    assert.equal(state().modelPlacement.preview, preview);
    assert.ok(isStored());
  });
}

it('#14787 a cancelled analysis stops waiting at once and leaves the turn alone; one of another model does not wait', async () => {
  const expected = await onFirstOpening(() => turn(QUARTER));
  await reopened();
  state().addModel({ ...fixtureModel('other'), idOffset: 100 });
  const read = holdReads(MODEL);
  const turning = turn(QUARTER);
  const others = new Set(['other']);
  await soon(Promise.all([buildClashCatalog(undefined, others), shapes(others), collectSources([], new AbortController().signal, ['other'])]));
  const cancel = new AbortController();
  const running: Array<Promise<unknown>> = [buildClashCatalog(cancel.signal), collectSources([], cancel.signal), gatherClashElements(undefined, undefined, undefined, cancel.signal)];
  const ends = Promise.all(running.map((run) => assert.rejects(soon(run), { name: 'AbortError' })));
  cancel.abort();
  await ends;
  assert.equal(heading(), 0, 'the turn still waits');
  read.release();
  await turning;
  assert.equal(read.reads, 1, 'its read was not ended');
  assert.deepEqual(await shapes(new Set([MODEL])), expected);
});

it('#14787 a turn that waited while its model was moved is about the point it was asked for on the model', async () => {
  const move = () => beginMove(MODEL, true);
  const expected = await onFirstOpening(async () => { await turn(QUARTER); move(); });
  await reopened();
  const read = holdReads(MODEL);
  const turning = turn(QUARTER);
  move();
  read.release();
  await turning;
  assert.deepEqual(await shapes(), expected);
});

it('#14787 a turn of two models about one point is refused when only one of them was moved during the read', async () => {
  await firstOpening();
  await reopened();
  state().addModel({ ...fixtureModel('other'), idOffset: 100 });
  const read = holdReads(MODEL);
  const turning = state().setModelRotation([MODEL, 'other'], QUARTER);
  beginMove('other', true);
  read.release();
  await assert.rejects(Promise.resolve(turning), refusedAs('moved', /./));
  assert.equal(heading(), 0);
  assert.ok(isStored());
});

it('#14787 after one of two waiting turns was withdrawn, the other still ends as soon as its model is closed', async () => {
  await firstOpening();
  await reopened();
  const read = holdReads(MODEL), withdrawn = new AbortController();
  const first = assert.rejects(Promise.resolve(state().setModelRotation([MODEL], EIGHTH, { signal: withdrawn.signal })), { name: 'AbortError' });
  const second = turn(QUARTER);
  withdrawn.abort();
  await first;
  state().removeModel(MODEL);
  await assert.rejects(soon(Promise.resolve(second)), refusedAs('closed', /“house”/));
  read.release();
});

it('#14787 a turn together with a server model whose properties arrive during the read is carried out', async () => {
  await firstOpening();
  await reopened();
  state().addModel({ ...fixtureModel('other'), idOffset: 100, ifcDataStore: null });
  const read = holdReads(MODEL);
  const turning = state().setModelRotation([MODEL, 'other'], QUARTER);
  state().updateModel('other', { ifcDataStore: fixtureModel('other').ifcDataStore });
  read.release();
  await turning;
  assert.deepEqual([heading(), placementFor(state().modelPlacement, 'other').rotation.angle], [QUARTER.angle, QUARTER.angle]);
});

for (const [how, replace] of [
  ['the same file is opened again', (other: FederatedModel) => { state().removeModel('other'); state().addModel(other); }],
  ['it is refreshed', (other: FederatedModel) => state().upsertModel({ ...other, ifcDataStore: fixtureModel('other').ifcDataStore, sourceFile: new File(['anew'], 'other.ifc') })],
] as const) {
  it(`#14787 waiting turns are refused as closed when ${how} under the id of one of their models`, async () => {
    await firstOpening();
    await reopened();
    const other = { ...fixtureModel('other'), idOffset: 100 };
    state().addModel(other);
    const read = holdReads(MODEL);
    const first = turn(EIGHTH);
    const both = [1, 2].map(() => assert.rejects(soon(Promise.resolve(state().setModelRotation([MODEL, 'other'], QUARTER))), refusedAs('closed', /“other”/)));
    replace(other);
    await Promise.all(both); // also behind the first turn, which still waits
    read.release();
    await first;
    assert.deepEqual([heading(), placementFor(state().modelPlacement, 'other').rotation.angle], [EIGHTH.angle, 0]);
  });
}

it('#14787 cancelling the real read stops it and leaves the stored copy on disk', async () => {
  await firstOpening();
  await reopened();
  disk.deleted.length = 0;
  const turning = turn(QUARTER);
  state().removeModel(MODEL);
  await assert.rejects(Promise.resolve(turning), refusedAs('closed', /“house”/));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(disk.deleted, []);

  await reopened();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await assert.rejects(Promise.resolve(turn(QUARTER)), refusedAs('unreadable', /“house”/));
  assert.equal(disk.deleted.length, 1, 'a broken copy does go');
});

it('#14787 Undo and Redo of a turn leave the model as it is when memory runs out on the way', async ({ mock }) => {
  await firstOpening();
  turnInstancedShapes();
  await state().setModelRotation([MODEL], { angle: 1, pivot: [0, 0, 0] });
  for (const replay of [state().undoModelTranslation, state().redoModelTranslation]) {
    const { modelPlacement } = state(), before = await shapes(), clone = globalThis.structuredClone;
    const failing = mock.method(globalThis, 'structuredClone', (value: unknown) => {
      if (state().modelPlacement !== modelPlacement) throw new RangeError('Array buffer allocation failed');
      return clone(value);
    });
    try { assert.throws(replay, RangeError); } finally { failing.mock.restore(); }
    assert.equal(state().modelPlacement, modelPlacement);
    assert.deepEqual(await shapes(), before);
    replay();
    assert.notDeepEqual(await shapes(), before);
  }
});
