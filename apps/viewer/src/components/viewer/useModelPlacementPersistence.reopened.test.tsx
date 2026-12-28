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
import { after, afterEach, before, beforeEach, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { getToasts } from '@/components/ui/toast-store';
import { cancelActivity, useActivityJournal } from '@/lib/activity/activity-journal';
import { keepsFlatMeshesStored } from '@/lib/geometry-backing/stored-flat-meshes';
import { placementFrameKey, restoreWorkspacePlacements } from '@/lib/model-placement/persistence';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { emptyPlacementState, placementFor } from '@/lib/model-placement/state';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { resolve as t } from '@/i18n/registry';
import { cleanup, render } from '@/test/render';
import { bringIntoMemory, holdReads, modelNamed, shapes, turnInstancedShapes } from '@/test/reopened-model-control';
import { firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '@/test/reopened-model-fixture';
import { fixtureModel } from '@/test/store-fixture';
import { useModelAssetsSync } from './useModelAssetsSync';
import { useModelPlacementPersistence } from './useModelPlacementPersistence';
import { subscribeModelRotationSync } from './useModelRotationSync';

const QUARTER = { angle: Math.PI / 2, pivot: [4, 0, 0] as [number, number, number] };
const state = () => useViewerStore.getState();
const heading = () => placementFor(state().modelPlacement, MODEL).rotation.angle;
const savedHeading = () => restoreWorkspacePlacements(localStorage, { ...state(), modelPlacement: emptyPlacementState() }).get(MODEL)?.rotation.angle;
function Harness() { useModelPlacementPersistence(); return null; }
let harness: () => null = Harness;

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
  render(createElement(harness));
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
  await settled(() => getToasts().some(({ message }) => message === t('modelLoad.storedCancelled', { model: 'house' })));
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

const NOTE = 'ifc-lite:placements:turning:same-source';

/** Runs `run` while no copy of the shapes can be had once a heading is set, as when memory runs out in the middle of the turn. */
async function withoutMemoryToTurn(run: () => Promise<void>): Promise<void> {
  const copy = globalThis.structuredClone;
  const failing = mock.method(globalThis, 'structuredClone', (value: unknown) => {
    if (heading() !== 0) throw new RangeError('Array buffer allocation failed');
    return copy(value);
  });
  try { await run(); } finally { failing.mock.restore(); }
  assert.ok(failing.mock.calls.some(({ error }) => error instanceof RangeError), 'the turn was tried');
}
for (const [how, opening] of [['reopened', reopen], ['first opened', firstOpening]] as const) {
  it(`#14787 when memory runs out while the saved heading of a ${how} model is applied, neither the model nor its place is turned`, async () => {
    const turned = await saveHeading();
    await open(opening);
    const before = getToasts().length;
    await withoutMemoryToTurn(async () => {
      identify();
      await settled(() => getToasts().length > before || placementFor(state().modelPlacement, MODEL).unread === 'failed');
    });
    assert.equal(heading(), 0, 'the place says what is drawn');
    assert.notDeepEqual(await shapes(), turned);
    assert.deepEqual([savedHeading(), localStorage.getItem(NOTE)], [QUARTER.angle, null], 'still saved for the next opening');
    act(() => { state().openReposition([MODEL]); state().previewModelTranslation([5, 0, 0]); state().applyModelTranslation(); });
    assert.deepEqual(placementFor(state().modelPlacement, MODEL).translation, [5, 0, 0], 'it can be moved');
    assert.equal(savedHeading(), QUARTER.angle);
    await open(opening);
    identify();
    await settled(() => heading() === QUARTER.angle);
    assert.deepEqual(await shapes(), turned, 'the next opening applies it');
  });
}

for (const end of ['complete', 'error'] as const) for (const [how, opening] of [['reopened', reopen], ['first opened', firstOpening]] as const) {
  it(`#14787 a saved heading that memory did not suffice for while a ${how} model was loading is still saved after a move (load ends: ${end})`, async () => {
    const turned = await saveHeading();
    await open(opening);
    act(() => state().updateModel(MODEL, { loadState: 'streaming-geometry' }));
    const unread = () => placementFor(state().modelPlacement, MODEL).unread;
    await withoutMemoryToTurn(async () => { identify(); await settled(() => unread() === 'failed'); });
    assert.deepEqual([heading(), unread()], [0, 'failed']);
    act(() => state().updateModel(MODEL, { loadState: end }));
    assert.deepEqual([heading(), unread()], [0, 'failed'], 'the end of the load does not make it an ordinary place');
    act(() => { state().openReposition([MODEL]); state().previewModelTranslation([5, 0, 0]); state().applyModelTranslation(); });
    assert.deepEqual(placementFor(state().modelPlacement, MODEL).translation, [5, 0, 0]);
    assert.equal(savedHeading(), QUARTER.angle);
    await open(firstOpening);
    identify();
    await settled(() => heading() === QUARTER.angle);
    assert.deepEqual(await shapes(), turned, 'the next opening applies it');
  });
}

/** Everything the app hangs onto the models, in its order; the tests above turn and save in an order of their own. */
function AppHarness() {
  useModelAssetsSync({ rendererRef: { current: null }, isInitialized: false, gpuRecoveryEpoch: 0, pointClouds: null, hasMeshes: true, geometry: null });
  return null;
}
async function inTheApp(run: () => Promise<void>): Promise<void> {
  unsubscribe();
  harness = AppHarness;
  try { await run(); } finally { cleanup(); harness = Harness; unsubscribe = subscribeModelRotationSync(); }
}
const applyTurn = async (rotation = QUARTER) => { await act(async () => { await state().setModelRotation([MODEL], rotation); }); };

for (const queued of [false, true]) it(`#14787 a turn that memory does not suffice for is not saved, and is not there at the next opening${queued ? ', also with a moved element that is not drawn yet' : ''}`, () => inTheApp(async () => {
  await open(firstOpening);
  identify();
  const unturned = await shapes();
  if (queued) {
    const mesh = modelNamed(MODEL).geometryResult?.meshes[0];
    assert.ok(mesh);
    act(() => state().setPendingMeshTranslations(new Map([[mesh.expressId, [0, 0, 1]]]), { modelId: MODEL, move: [0, 0, 1] })); // the turn writes it to the store first
  }
  await withoutMemoryToTurn(() => assert.rejects(applyTurn(), RangeError));
  assert.deepEqual([heading(), savedHeading()], [0, undefined]);
  await open(firstOpening);
  identify();
  assert.equal(heading(), 0);
  if (!queued) assert.deepEqual(await shapes(), unturned);
  await applyTurn();
  assert.equal(savedHeading(), QUARTER.angle, 'one that is carried out is saved');
}));

it('#14787 a turn that memory does not suffice for leaves the saved heading saved', () => inTheApp(async () => {
  await saveHeading();
  await open(firstOpening);
  await withoutMemoryToTurn(async () => { identify(); await assert.rejects(applyTurn({ ...QUARTER, angle: 1 }), RangeError); });
  assert.deepEqual([heading(), savedHeading()], [0, QUARTER.angle]);
}));

it('#14787 a restored heading that the user gives another centre is saved with it', () => inTheApp(async () => {
  await saveHeading();
  await open(firstOpening);
  identify();
  assert.equal(heading(), QUARTER.angle);
  await applyTurn({ ...QUARTER, pivot: [1, 0, 0] });
  assert.deepEqual(restoreWorkspacePlacements(localStorage, { ...state(), modelPlacement: emptyPlacementState() }).get(MODEL)?.rotation, { ...QUARTER, pivot: [1, 0, 0] });
}));
const heldBack = () => getToasts().find(({ message }) => message === t('modelLoad.savedPositionHeldBack', { model: 'house' }));
/** What is left in the browser when the tab is lost while the saved heading is applied. */
async function loseTab(): Promise<string> {
  await open(reopen);
  const read = holdReads(MODEL);
  identify();
  const note = localStorage.getItem(NOTE);
  assert.ok(note);
  window.dispatchEvent(new window.Event('pagehide'));
  assert.equal(localStorage.getItem(NOTE), null, 'a tab the user closes leaves no note');
  await act(async () => { state().removeModel(MODEL); read.release(); });
  localStorage.setItem(NOTE, note);
  return note;
}

it('#14787 a held-back heading whose shapes came into memory meanwhile, and that memory does not suffice for, stays saved', async () => {
  const turned = await saveHeading();
  await loseTab();
  await open(reopen);
  identify();
  const action = heldBack()?.action;
  assert.ok(action && !Array.isArray(action));
  await act(async () => { await bringIntoMemory(MODEL); }); // as re-meshing or an appearance edit does
  await withoutMemoryToTurn(async () => {
    act(() => action.onClick());
    await settled(() => placementFor(state().modelPlacement, MODEL).unread === 'failed');
  });
  assert.deepEqual([heading(), savedHeading(), localStorage.getItem(NOTE)], [0, QUARTER.angle, null]);
  await open(reopen);
  identify();
  await settled(() => heading() === QUARTER.angle);
  assert.deepEqual(await shapes(), turned, 'the next opening applies it');
});

it('#14787 the end of one tab’s attempt leaves the note of another tab', async () => {
  await saveHeading();
  await open(reopen);
  const read = holdReads(MODEL);
  identify();
  const own = localStorage.getItem(NOTE);
  assert.ok(own);
  const other = `${own}-other-tab`;
  localStorage.setItem(NOTE, other);
  window.dispatchEvent(new window.Event('pagehide'));
  assert.equal(localStorage.getItem(NOTE), other);
  await act(async () => { state().removeModel(MODEL); read.release(); });
});

it('#14787 when the tab was lost while a saved heading was applied, the model opens without it, and the user can still apply it', async () => {
  const turned = await saveHeading();
  await loseTab();
  for (const time of ['first', 'second']) { // closed without an answer, it is asked again
    await open(reopen);
    const read = holdReads(MODEL);
    identify();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.deepEqual([read.reads, heading(), savedHeading()], [0, 0, QUARTER.angle], time);
    assert.ok(heldBack(), 'the user is told');
    read.release();
  }
  const action = heldBack()?.action;
  assert.ok(action && !Array.isArray(action));
  act(() => action.onClick());
  await settled(() => heading() === QUARTER.angle);
  assert.deepEqual(await shapes(), turned);
  assert.equal(savedHeading(), QUARTER.angle);
  act(() => { window.dispatchEvent(new window.Event('pagehide')); });
  assert.equal(localStorage.getItem(NOTE), null);
  await open(reopen);
  identify();
  await settled(() => heading() === QUARTER.angle); // by itself again
});

it('#14787 a position the user gave the model since is not replaced by the one held back, and another saved heading is applied by itself', async () => {
  await saveHeading();
  const note = await loseTab();
  await open(reopen);
  identify();
  const action = heldBack()?.action;
  assert.ok(action && !Array.isArray(action));
  applyMove();
  await act(async () => { action.onClick(); await new Promise((resolve) => setTimeout(resolve, 20)); });
  assert.deepEqual(place(), MOVED);

  await open(firstOpening);
  localStorage.clear();
  identify();
  await act(async () => { await state().setModelRotation([MODEL], { ...QUARTER, angle: 1 }); });
  localStorage.setItem(NOTE, note);
  await open(reopen);
  identify();
  await settled(() => heading() === 1);
});

const applyMove = () => act(() => { state().openReposition([MODEL]); state().previewModelTranslation([5, 0, 0]); state().applyModelTranslation(); });
const savedPlacement = () => restoreWorkspacePlacements(localStorage, { ...state(), modelPlacement: emptyPlacementState() }).get(MODEL);

const place = () => { const { translation, rotation } = placementFor(state().modelPlacement, MODEL); return [translation, rotation.angle]; };
const saved = () => { const entry = savedPlacement(); return entry && [entry.translation, entry.rotation.angle]; };
const TURNED = [[0, 0, 0], QUARTER.angle], MOVED = [[5, 0, 0], 0];
const runningRead = () => useActivityJournal.getState().jobs.find((entry) => entry.outcome === 'running');

it('#14787 a model whose saved heading waits cannot be moved, and what is saved for it stays, with its lock', async () => {
  await saveHeading();
  act(() => state().setModelPositionLocked(MODEL, true));
  await open(reopen);
  const read = holdReads(MODEL);
  identify();
  assert.throws(applyMove, /still loading/i);
  assert.throws(() => act(() => state().setModelPositionLocked(MODEL, false)), /still loading/i);
  assert.throws(() => state().setModelRotation([MODEL], { ...QUARTER, angle: 1 }), /still loading/i);
  act(() => state().closeReposition());
  assert.deepEqual([heading(), savedHeading(), savedPlacement()?.locked], [0, QUARTER.angle, true]);
  read.release();
  await settled(() => heading() === QUARTER.angle);
  assert.equal(placementFor(state().modelPlacement, MODEL).locked, true);
  act(() => state().setModelPositionLocked(MODEL, false));
  applyMove();
  assert.deepEqual([place(), saved()], [[[5, 0, 0], QUARTER.angle], [[5, 0, 0], QUARTER.angle]]);
});

it('#14787 a move made after the saved heading was cancelled holds for this session, and the heading stays saved', async () => {
  await saveHeading();
  await open(reopen);
  const read = holdReads(MODEL);
  identify();
  const job = runningRead();
  assert.ok(job);
  await act(async () => { cancelActivity(job.id); read.release(); });
  await settled(() => !runningRead());
  applyMove();
  assert.deepEqual([place(), saved()], [MOVED, TURNED]);
});

for (const [what, patch] of [
  ['its load time is set back, as after a failed replacement', { loadedAt: 5 }],
  ['its source file is named anew', { sourceFile: new File(['same'], 'house.ifc') }],
] as const) {
  it(`#14787 a saved heading that waits is applied when meanwhile ${what}`, async () => {
    await saveHeading();
    await open(reopen);
    const read = holdReads(MODEL);
    identify();
    act(() => state().updateModel(MODEL, patch));
    read.release();
    await settled(() => heading() === QUARTER.angle);
    assert.equal(savedHeading(), QUARTER.angle);
  });
}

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
