/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14787: a heading saved in the workspace was restored onto a reopened model at once, when only its
 * instanced shapes were in memory. It is applied after they were read; when that fails, the saved
 * heading stays saved for the next time.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { act } from 'react';
import { getToasts } from '@/components/ui/toast-store';
import { cancelActivity, useActivityJournal } from '@/lib/activity/activity-journal';
import { keepsFlatMeshesStored } from '@/lib/geometry-backing/stored-flat-meshes';
import { placementFrameKey, restoreWorkspacePlacements } from '@/lib/model-placement/persistence';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { emptyPlacementState, placementFor } from '@/lib/model-placement/state';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { cleanup, render } from '@/test/render';
import { holdReads, modelNamed, shapes, turnInstancedShapes } from '@/test/reopened-model-control';
import { firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '@/test/reopened-model-fixture';
import { fixtureModel } from '@/test/store-fixture';
import { useModelPlacementPersistence } from './useModelPlacementPersistence';
import { subscribeModelRotationSync } from './useModelRotationSync';

const QUARTER = { angle: Math.PI / 2, pivot: [4, 0, 0] as [number, number, number] };
const state = () => useViewerStore.getState();
const heading = () => placementFor(state().modelPlacement, MODEL).rotation.angle;
const savedHeading = () => restoreWorkspacePlacements(localStorage, { ...state(), modelPlacement: emptyPlacementState() }).get(MODEL)?.rotation.angle;
function Harness() { useModelPlacementPersistence(); return null; }

let unsubscribe = () => {};
before(() => { installBrowser(); unsubscribe = subscribeModelRotationSync(); });
after(() => { unsubscribe(); restoreBrowser(); });
beforeEach(() => { localStorage.clear(); });
afterEach(() => { cleanup(); localStorage.clear(); });

/** Open the model in a fresh session; its saved placement is looked up once `identify` makes the file known. */
async function open(how: typeof firstOpening | typeof reopen) {
  cleanup();
  state().clearAllModels();
  discardInstancedShards();
  modelRotationBaker.clear();
  useViewerStore.setState({ modelPlacement: emptyPlacementState() });
  await how();
  turnInstancedShapes();
  render(<Harness />);
}
const identify = () => act(() => state().updateModel(MODEL, { sourceContentHash: 'same-source' }));
const settled = (condition: () => boolean) => act(async () => {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(condition());
});
/** Turn the model in a first session, which saves it. Returns the turned shapes. */
async function saveHeading() {
  await open(firstOpening);
  identify();
  await act(async () => { await state().setModelRotation([MODEL], QUARTER); });
  assert.equal(savedHeading(), QUARTER.angle);
  return shapes();
}

it('#14787 a saved heading turns the whole reopened model once its shapes are read', async () => {
  const turned = await saveHeading();
  await open(reopen);
  const read = holdReads(MODEL);
  identify();
  assert.equal(heading(), 0, 'not before the shapes are there');
  assert.equal(savedHeading(), QUARTER.angle);
  assert.ok(useActivityJournal.getState().jobs.some((job) => job.outcome === 'running'), 'the wait is shown');
  read.release();
  await settled(() => heading() === QUARTER.angle);
  assert.equal(read.reads, 1);
  assert.deepEqual(await shapes(), turned);
  assert.equal(savedHeading(), QUARTER.angle);
});

it('#14787 a saved heading that was cancelled is told, not asked for again, and stays saved', async () => {
  const turned = await saveHeading();
  await open(reopen);
  const read = holdReads(MODEL);
  identify();
  const job = useActivityJournal.getState().jobs.find((entry) => entry.outcome === 'running');
  assert.ok(job);
  await act(async () => { cancelActivity(job.id); read.release(); });
  await settled(() => getToasts().some(({ message }) => /saved position.*“house”|“house”.*saved position/i.test(message)));
  act(() => state().addModel({ ...fixtureModel('other'), sourceContentHash: 'other-source' }));
  act(() => { state().openReposition(['other']); state().previewModelTranslation([5, 0, 0]); state().applyModelTranslation(); }); // saves the workspace
  assert.equal(heading(), 0);
  assert.equal(read.reads, 1);
  assert.ok(keepsFlatMeshesStored(modelNamed(MODEL)));
  assert.equal(savedHeading(), QUARTER.angle, 'not overwritten by the place it stands in now');

  await open(reopen);
  identify();
  await settled(() => heading() === QUARTER.angle);
  assert.deepEqual(await shapes(), turned, 'the next opening applies it');
});

it('#14787 a heading the user sets while the saved one waits is the one that stays', async () => {
  await saveHeading();
  await open(reopen);
  const read = holdReads(MODEL);
  identify();
  await act(async () => {
    const turning = state().setModelRotation([MODEL], { ...QUARTER, angle: 1 });
    read.release();
    await turning;
  });
  assert.equal(heading(), 1);
  assert.equal(read.reads, 1);
  assert.equal(savedHeading(), 1);
});

it('#14787 a saved move without a heading needs no read', async () => {
  await open(firstOpening);
  identify();
  act(() => { state().openReposition([MODEL]); state().previewModelTranslation([5, 0, 0]); state().applyModelTranslation(); });
  await open(reopen);
  const read = holdReads(MODEL);
  identify();
  assert.deepEqual(placementFor(state().modelPlacement, MODEL).translation, [5, 0, 0]);
  assert.equal(read.reads, 0);
});

for (const [name, picked] of [['a move', false], ['a move with a point picked on the model', true]] as const) {
  it(`#14787 ${name} begun while the saved heading waits does not wipe that heading`, async () => {
    await saveHeading();
    await open(reopen);
    const read = holdReads(MODEL);
    identify();
    act(() => {
      state().openReposition([MODEL]);
      if (picked) state().setMoveAnchor('source', { modelId: MODEL, point: [1, 0, 0], kind: 'point' });
      state().previewModelTranslation([5, 0, 0]);
    });
    read.release();
    await settled(() => heading() === QUARTER.angle);
    const { preview } = state().modelPlacement;
    if (picked) assert.equal(preview, null, 'the picked point is somewhere else now');
    else assert.deepEqual(preview?.delta, [5, 0, 0], 'the move goes on from the restored place');
    assert.equal(state().repositionOpen, !picked);
    act(() => state().applyModelTranslation());
    assert.equal(heading(), QUARTER.angle);
    assert.deepEqual(placementFor(state().modelPlacement, MODEL).translation, picked ? [0, 0, 0] : [5, 0, 0]);
    assert.equal(savedHeading(), QUARTER.angle, 'still saved');
  });
}

it('#14787 a move begun while a locked saved position waits ends when that is restored, and the lock stays', async () => {
  await saveHeading();
  act(() => state().setModelPositionLocked(MODEL, true));
  await open(reopen);
  const read = holdReads(MODEL);
  identify();
  act(() => { state().openReposition([MODEL]); state().previewModelTranslation([5, 0, 0]); });
  read.release();
  await settled(() => heading() === QUARTER.angle);
  act(() => state().applyModelTranslation());
  const { locked, translation, rotation } = placementFor(state().modelPlacement, MODEL);
  assert.deepEqual([locked, translation, rotation.angle], [true, [0, 0, 0], QUARTER.angle]);
  assert.ok(getToasts().some(({ message }) => /move.*“house”/i.test(message)), 'the user is told why the move ended');
});

const applyMove = () => act(() => { state().openReposition([MODEL]); state().previewModelTranslation([5, 0, 0]); state().applyModelTranslation(); });
const savedPlacement = () => restoreWorkspacePlacements(localStorage, { ...state(), modelPlacement: emptyPlacementState() }).get(MODEL);

it('#14787 a move applied while the saved heading waits is added to it, and undoing the move keeps the heading', async () => {
  await saveHeading();
  act(() => state().setModelPositionLocked(MODEL, true));
  await open(reopen);
  const read = holdReads(MODEL);
  identify();
  applyMove();
  assert.equal(savedHeading(), QUARTER.angle, 'not saved over while it waits');
  read.release();
  await settled(() => heading() === QUARTER.angle);
  const both = placementFor(state().modelPlacement, MODEL);
  assert.deepEqual([both.translation, both.locked], [[5, 0, 0], true]);
  assert.deepEqual([savedPlacement()?.translation, savedHeading(), savedPlacement()?.locked], [[5, 0, 0], QUARTER.angle, true], 'and saved like that');
  act(() => state().undoModelTranslation());
  assert.deepEqual([heading(), placementFor(state().modelPlacement, MODEL).translation], [QUARTER.angle, [0, 0, 0]]);
  act(() => state().redoModelTranslation());
  assert.deepEqual([heading(), placementFor(state().modelPlacement, MODEL).translation], [QUARTER.angle, [5, 0, 0]]);
});

for (const when of ['before', 'after'] as const) {
  it(`#14787 a move applied ${when} the saved heading was cancelled takes its place, and the user is told`, async () => {
    await saveHeading();
    await open(reopen);
    const read = holdReads(MODEL);
    identify();
    const told = () => getToasts().filter(({ message }) => /saved position of “house” was not applied.*new position is saved/i.test(message)).reduce((sum, { count }) => sum + count, 0);
    const before = told();
    if (when === 'before') applyMove();
    const job = useActivityJournal.getState().jobs.find((entry) => entry.outcome === 'running');
    assert.ok(job);
    await act(async () => { cancelActivity(job.id); read.release(); });
    if (when === 'after') { assert.equal(savedHeading(), QUARTER.angle); applyMove(); }
    await settled(() => told() === before + 1);
    assert.deepEqual([savedPlacement()?.translation, savedHeading()], [[5, 0, 0], 0]);
    applyMove();
    assert.equal(told(), before + 1, 'said once');
    assert.deepEqual(savedPlacement()?.translation, [10, 0, 0]);
  });
}

it('#14787 a turn asked for while the saved place waits is about the point it was given on the model, also with a pending move', async () => {
  for (const pending of [0, 2]) {
    localStorage.clear();
    await saveHeading();
    applyMove();
    await open(reopen);
    const read = holdReads(MODEL);
    identify();
    if (pending) act(() => { state().openReposition([MODEL]); state().previewModelTranslation([pending, 0, 0]); });
    await act(async () => {
      const turning = state().setModelRotation([MODEL], { angle: 1, pivot: [4 + pending, 0, 0] });
      read.release();
      await turning;
    });
    const { translation, rotation } = placementFor(state().modelPlacement, MODEL);
    assert.deepEqual([translation, rotation], [[5 + pending, 0, 0], { angle: 1, pivot: [4, 0, 0] }]);
  }
});

for (const [what, patch] of [
  ['its load time is set back, as after a failed replacement', { loadedAt: 5 }],
  ['its source file is named anew', { sourceFile: new File(['same'], 'house.ifc') }],
] as const) {
  it(`#14787 what waits for a reopened model is carried out when meanwhile ${what}`, async () => {
    for (const byUser of [false, true]) {
      localStorage.clear();
      await saveHeading();
      await open(reopen);
      const read = holdReads(MODEL);
      identify();
      const turning = byUser ? state().setModelRotation([MODEL], { ...QUARTER, angle: 1 }) : undefined; // waits behind the saved heading
      act(() => state().updateModel(MODEL, patch));
      await act(async () => { read.release(); await turning; });
      await settled(() => heading() === (byUser ? 1 : QUARTER.angle));
      assert.equal(savedHeading(), heading());
    }
  });
}

const place = () => { const { translation, rotation } = placementFor(state().modelPlacement, MODEL); return [translation, rotation.angle]; };
const saved = () => { const entry = savedPlacement(); return entry && [entry.translation, entry.rotation.angle]; };
const TURNED = [[0, 0, 0], QUARTER.angle], MOVED = [[5, 0, 0], 0];
const runningRead = () => useActivityJournal.getState().jobs.find((entry) => entry.outcome === 'running');

/** Another model whose offset makes the workspace frame a different one, with its own saved places. */
const changeFrame = () => act(() => {
  const before = placementFrameKey(state()), model = { ...fixtureModel('far'), loadedAt: 1 }, box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  state().addModel({ ...model, idOffset: 100, geometryResult: { meshes: [], totalTriangles: 0, totalVertices: 0,
    coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: true, wasmRtcOffset: { x: 2_600_000, y: 1_200_000, z: 0 } } } });
  assert.notEqual(placementFrameKey(state()), before);
});
for (const end of ['read', 'cancelled'] as const) {
  it(`#14787 a move saved for another frame is applied once when that frame comes while the saved heading waits (${end})`, async () => {
    await open(firstOpening);
    changeFrame();
    identify();
    applyMove();
    assert.deepEqual(savedPlacement()?.translation, [5, 0, 0]);
    await saveHeading(); // in the model's own frame
    await open(reopen);
    const read = holdReads(MODEL);
    identify();
    assert.equal(savedHeading(), QUARTER.angle);
    changeFrame();
    const job = useActivityJournal.getState().jobs.find((entry) => entry.outcome === 'running');
    assert.ok(job);
    await act(async () => { if (end === 'cancelled') cancelActivity(job.id); read.release(); });
    await settled(() => useActivityJournal.getState().jobs.every((entry) => entry.outcome !== 'running') && state().modelPlacement.placements.has(MODEL));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.deepEqual(place(), [[5, 0, 0], 0]);
    assert.deepEqual(savedPlacement()?.translation, [5, 0, 0], 'and it is still saved like that');
    applyMove();
    assert.deepEqual([place()[0], savedPlacement()?.translation], [[10, 0, 0], [10, 0, 0]], 'a move of the user is added');
  });
}

/** Saves a move in the model's own frame and a turn in the other one, then reopens it in its own frame. */
async function savedInBothFrames() {
  await open(firstOpening);
  identify();
  applyMove();
  await open(firstOpening);
  changeFrame();
  identify();
  await act(async () => { await state().setModelRotation([MODEL], QUARTER); });
  assert.deepEqual(saved(), TURNED);
  await open(reopen);
  identify();
  assert.deepEqual(place(), MOVED);
}

it('#14787 a place that was only restored gives way to the one saved for the frame that comes, and back again', async () => {
  await savedInBothFrames();
  const read = holdReads(MODEL);
  changeFrame();
  assert.deepEqual(saved(), TURNED, 'not saved over');
  read.release();
  await settled(() => heading() === QUARTER.angle);
  assert.deepEqual([place(), saved()], [TURNED, TURNED]);
  act(() => state().removeModel('far'));
  await settled(() => heading() === 0);
  assert.deepEqual([place(), saved()], [MOVED, MOVED], 'its own frame again');
});

it('#14787 the place saved for the frame that comes stays saved when the read for it is cancelled', async () => {
  await savedInBothFrames();
  const read = holdReads(MODEL);
  changeFrame();
  const job = runningRead();
  assert.ok(job);
  await act(async () => { cancelActivity(job.id); read.release(); });
  await settled(() => !runningRead());
  act(() => state().addModel({ ...fixtureModel('other'), sourceContentHash: 'other-source' }));
  act(() => { state().openReposition(['other']); state().previewModelTranslation([5, 0, 0]); state().applyModelTranslation(); }); // saves the workspace
  assert.deepEqual(saved(), TURNED);
});

it('#14787 a place the user gave the model is carried into the frame that comes and saved there', async () => {
  await savedInBothFrames();
  applyMove();
  changeFrame();
  assert.deepEqual([place(), saved()], [[[10, 0, 0], 0], [[10, 0, 0], 0]]);
});

it('#14787 a move made directly after the frame changed is the one that stays', async () => {
  await savedInBothFrames();
  act(() => {
    changeFrame();
    state().openReposition([MODEL]); state().previewModelTranslation([5, 0, 0]); state().applyModelTranslation();
  });
  assert.deepEqual([place(), saved()], [[[10, 0, 0], 0], [[10, 0, 0], 0]]);
});

it('#14787 a restored place is carried into a frame nothing is saved for, also when its heading waits', async () => {
  await open(firstOpening);
  identify();
  applyMove();
  await open(reopen);
  identify();
  changeFrame();
  assert.deepEqual([place(), saved()], [MOVED, MOVED]);

  localStorage.clear();
  await saveHeading();
  await open(reopen);
  const read = holdReads(MODEL);
  identify();
  changeFrame();
  assert.equal(saved(), undefined);
  read.release();
  await settled(() => heading() === QUARTER.angle);
  assert.deepEqual(saved(), TURNED);
});

it('#14787 what another model has saved for the frame that comes is restored, not overwritten by its unmoved place', async () => {
  const addOther = () => act(() => state().addModel({ ...fixtureModel('other'), idOffset: 200, sourceContentHash: 'other-source' }));
  const moveOther = () => act(() => { state().openReposition(['other']); state().previewModelTranslation([7, 0, 0]); state().applyModelTranslation(); });
  await open(firstOpening);
  addOther();
  changeFrame();
  moveOther();
  await open(firstOpening);
  addOther();
  identify();
  applyMove(); // so that the change of frame has something to save
  changeFrame();
  assert.deepEqual(placementFor(state().modelPlacement, 'other').translation, [7, 0, 0]);
  assert.deepEqual(place(), MOVED);
});

it('#14787 a heading is saved for the frame that comes with its pivot in that frame, before its model is moved onto it', async () => {
  await open(firstOpening);
  identify();
  await act(async () => { await state().setModelRotation([MODEL], QUARTER); });
  assert.deepEqual(savedPlacement()?.rotation.pivot, [4, 0, 0]);
  changeFrame();
  assert.deepEqual(savedPlacement()?.rotation.pivot, [4 - 2_600_000, -1_200_000, 0]);
});
