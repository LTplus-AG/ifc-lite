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
import { restoreWorkspacePlacements } from '@/lib/model-placement/persistence';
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
