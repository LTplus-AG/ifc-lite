/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14787: a model far from the origin is added beside one reopened from the browser's stored copy. The
 * reopened one has no flat meshes in memory, so moving it onto the shared frame moved nothing and the two
 * stood apart. Drives the real add around a stand-in loader, on the real reopen.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { act } from 'react';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { ifcToViewerAxes } from '@ifc-lite/geometry/world-frame';
import { cleanup, render } from '@/test/render';
import { resolve as t } from '../i18n/registry.js';
import { useModelPlacementPersistence } from '../components/viewer/useModelPlacementPersistence.js';
import { subscribeModelRotationSync } from '../components/viewer/useModelRotationSync.js';
import { getToasts } from '../components/ui/toast-store.js';
import { cancelActivity, useActivityJournal } from '../lib/activity/activity-journal.js';
import { keepsFlatMeshesStored } from '../lib/geometry-backing/stored-flat-meshes.js';
import { spatialReferenceFromIfc } from '../lib/geo/ifc-spatial-reference.js';
import type { PlacementManifest } from '../lib/model-placement/manifest.js';
import { placementFrameKey } from '../lib/model-placement/persistence.js';
import { emptyPlacementState, placementFor } from '../lib/model-placement/state.js';
import { modelRotationBaker } from '../lib/model-placement/rotation-bake.js';
import { setOpfsAnalysisBacking } from '../services/opfs-cache/opfs-analysis-backing.js';
import { useViewerStore, type FederatedModel } from '../store/index.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { noteInstancedShardModel } from '../store/instancedShardModels.js';
import { holdReads, modelNamed, shapes, turnInstancedShapes } from '../test/reopened-model-control.js';
import { disk, firstOpening, installBrowser, MODEL, OCCURRENCES, reopen, restoreBrowser, wall } from '../test/reopened-model-fixture.js';
import { fixtureModel } from '../test/store-fixture.js';
import { useIfcFederation } from './useIfcFederation.js';

const FAR = { x: 2_600_000, y: 1_200_000, z: 0 };
const SHIFT = ifcToViewerAxes(FAR);
const BOX = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
const HOUSE = new Set([MODEL]);
const state = () => useViewerStore.getState();

const farModel = (id: string, loadedAt: number): FederatedModel => ({ ...fixtureModel(id), idOffset: 100, maxExpressId: 9, loadedAt, loadState: 'complete',
  geometryResult: { meshes: [wall(101, 3, [1, 1, 1, 1])], totalTriangles: 12, totalVertices: 8,
    coordinateInfo: { originShift: BOX.min, originalBounds: BOX, shiftedBounds: BOX, hasLargeCoordinates: frame !== null, ...(frame ? { wasmRtcOffset: frame } : {}) } as CoordinateInfo } });

/** Where the next added model stands: far from the origin, or null for beside it. */
let frame: typeof FAR | null = FAR;
let federation: ReturnType<typeof useIfcFederation> | undefined;
/** Registers a model far from the origin, as the loader does at the end of a federated add. */
const loadFile: Parameters<typeof useIfcFederation>[0] = async (_file, target, options) => {
  assert.ok(target?.kind === 'federated');
  state().addModel({ ...farModel(target.modelId, target.loadedAt ?? 2), visible: target.visible ?? true });
  options?.onModelRegistered?.();
};
function Probe() { federation = useIfcFederation(loadFile); return null; }
const add = (options: Parameters<NonNullable<typeof federation>['addModel']>[1] = {}) => {
  assert.ok(federation);
  return federation.addModel(new File(['far'], 'far.ifc'), { modelId: 'far', loadedAt: 2, ...options });
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

let unsubscribe = () => {};
before(() => { installBrowser(); unsubscribe = subscribeModelRotationSync(); });
after(() => { unsubscribe(); restoreBrowser(); });
function clean() {
  state().clearAllModels();
  discardInstancedShards();
  modelRotationBaker.clear();
  useViewerStore.setState({ modelPlacement: emptyPlacementState(), mutationViews: new Map(), removedMeshes: new Map() });
}
beforeEach(() => { clean(); render(<Probe />); });
afterEach(() => { cleanup(); });

async function open(how: 'first' | 'reopened', occurrences = OCCURRENCES, data = '') {
  clean();
  if (how === 'first') await firstOpening(occurrences, data); else await reopen();
  turnInstancedShapes();
  state().updateModel(MODEL, { loadedAt: 1, loadState: 'complete' });
}

/** The house's shapes and frame after the add: reopened, and on a first opening. */
async function afterAdd(occurrences: typeof OCCURRENCES, loadedAt: number, turned: boolean) {
  const results = [];
  for (const how of ['first', 'reopened'] as const) {
    await open(how, occurrences);
    if (turned) await state().setModelRotation([MODEL], { angle: Math.PI / 2, pivot: [4, 0, 0] });
    assert.equal(await add({ loadedAt }), 'far');
    results.unshift([await shapes(HOUSE), modelNamed(MODEL).geometryResult?.coordinateInfo.wasmRtcOffset]);
  }
  return results as [unknown, unknown];
}

it('#14787 a reopened model joins the frame of a model added later, like on a first opening, and the next reopening starts from the stored place again', async () => {
  await open('first', []);
  const plain = await shapes(HOUSE);
  assert.equal(await add(), 'far');
  const expected = await shapes(HOUSE);
  assert.equal(expected[0][1][0] - plain[0][1][0], -SHIFT.x * 1000, 'moved by the whole offset');

  for (const time of ['once', 'again']) {
    await open('reopened');
    assert.deepEqual(await shapes(HOUSE), plain, `${time}: the stored copy holds the old position`);
    assert.equal(await add(), 'far');
    assert.deepEqual(await shapes(HOUSE), expected, `${time}: moved a single time`);
    assert.deepEqual(modelNamed(MODEL).geometryResult?.coordinateInfo.wasmRtcOffset, FAR);
    assert.equal(keepsFlatMeshesStored(modelNamed(MODEL)), false);
  }
});

it('#14787 the order does not matter, and a turned one keeps its heading', async () => {
  for (const [loadedAt, turned] of [[0, false], [2, true]] as const) assert.deepEqual(...await afterAdd([], loadedAt, turned));
});

it('#14787 a turn asked for while the reopened model waits to join the shared frame is about the same point of the model', async () => {
  const turn = () => state().setModelRotation([MODEL], { angle: Math.PI / 2, pivot: [4, 0, 0] });
  await open('first', []);
  await turn();
  await add();
  const expected = await shapes(HOUSE);
  await open('reopened');
  const read = holdReads(MODEL);
  const adding = add();
  await settle();
  const turning = turn();
  read.release();
  await Promise.all([adding, turning]);
  assert.deepEqual(modelNamed(MODEL).geometryResult?.coordinateInfo.wasmRtcOffset, FAR);
  assert.deepEqual(await shapes(HOUSE), expected);
});

it('#14787 closing the added model ends its wait at once: the reopened one is not read for it, but still for a turn', async () => {
  await open('first', []);
  for (const turned of [false, true]) {
    await open('reopened');
    const read = holdReads(MODEL);
    const adding = add();
    await settle();
    const turning = turned ? state().setModelRotation([MODEL], { angle: Math.PI / 2, pivot: [4, 0, 0] }) : undefined;
    turning?.catch(() => {}); // the workspace frame went with the added model
    state().removeModel('far');
    const outcome = await Promise.race([adding, new Promise((resolve) => setTimeout(resolve, 500, 'still waiting'))]);
    const job = useActivityJournal.getState().jobs.find((entry) => entry.outcome === 'running');
    read.release();
    await settle();
    assert.equal(outcome, null);
    assert.equal(useActivityJournal.getState().jobs.find(({ id }) => id === job?.id)?.outcome, turned ? 'completed' : 'cancelled', 'the read goes on only for the turn');
    assert.ok(keepsFlatMeshesStored(modelNamed(MODEL)), 'nothing was brought into memory');
    assert.equal(modelNamed(MODEL).geometryResult?.coordinateInfo.wasmRtcOffset, undefined);
  }
});

it('#14787 two reopened models are read one by one and both joined', async () => {
  await open('first', []);
  await open('reopened');
  const twin = { ...fixtureModel('twin'), ifcDataStore: { ...modelNamed(MODEL).ifcDataStore! }, idOffset: 50, maxExpressId: 9, loadedAt: 1, loadState: 'complete' as const,
    geometryResult: { ...modelNamed(MODEL).geometryResult!, meshes: [], coordinateInfo: structuredClone(modelNamed(MODEL).geometryResult!.coordinateInfo) } };
  setOpfsAnalysisBacking(twin.ifcDataStore, { flatEvidence: [{ expressId: 1 }], readMeshes: async () => [wall(1, 7, [1, 0, 0, 1])] });
  state().addModel(twin);
  assert.equal(await add(), 'far');
  assert.equal(Math.round((await shapes(new Set(['twin'])))[0][1][0] / 1000), Math.round(7 - SHIFT.x));
  assert.equal(modelNamed('twin').geometryResult?.meshes[0].expressId, 51);
  assert.equal(modelNamed(MODEL).geometryResult?.meshes.length, 3);
});

it('#14787 while the reopened model is read the added one is not shown; when it cannot be read, the added one goes again', async () => {
  await open('first', []);
  const plain = await shapes(HOUSE), files = new Map(disk.files);
  await open('reopened');
  const read = holdReads(MODEL);
  const adding = add();
  await settle();
  assert.equal(modelNamed('far').visible, false, 'it would stand in a wrong place');
  read.release();
  assert.equal(await adding, 'far');
  assert.equal(modelNamed('far').visible, true);

  const messages: string[] = [];
  for (const how of ['unreadable', 'cancelled'] as const) {
    if (how === 'unreadable') disk.files.set('cpu.bin', new ArrayBuffer(64));
    await open('reopened');
    const held = holdReads(MODEL);
    const failing = add({ onError: (message) => messages.push(message) });
    await settle();
    if (how === 'cancelled') cancelActivity(useActivityJournal.getState().jobs.find((job) => job.outcome === 'running')!.id);
    held.release();
    assert.equal(await failing, null);
    assert.deepEqual([...state().models.keys()], [MODEL]);
    assert.equal(modelNamed(MODEL).geometryResult?.coordinateInfo.wasmRtcOffset, undefined, 'not moved, and not said to be');
    assert.ok(getToasts().some(({ message }) => message === messages.at(-1)), 'the user is told');
    assert.match(messages.at(-1)!, /“far”.*“house”/);
    if (how === 'cancelled') assert.deepEqual(await shapes(HOUSE), plain);
    disk.files = new Map(files);
  }

  await open('reopened'); // closed during the read: the added model stays, alone
  const held = holdReads(MODEL);
  const alone = add();
  await settle();
  state().removeModel(MODEL);
  held.release();
  assert.equal(await alone, 'far');
  assert.deepEqual([...state().models.values()].map(({ id, visible }) => [id, visible]), [['far', true]]);
});

it('#14787 an added model that was closed and replaced under its id during the read: the new one is not touched', async () => {
  await open('first', []);
  for (const how of ['read', 'cancelled'] as const) {
    await open('reopened');
    const held = holdReads(MODEL), messages: string[] = [];
    const adding = add({ onError: (message) => messages.push(message) });
    await settle();
    assert.equal(modelNamed('far').visible, false);
    state().removeModel('far');
    const replacement = { ...farModel('far', 3), name: 'replacement', visible: false }; // the user's own choice
    state().addModel(replacement);
    if (how === 'cancelled') cancelActivity(useActivityJournal.getState().jobs.find((job) => job.outcome === 'running')!.id);
    held.release();
    assert.equal(await adding, null, `${how}: the model it added is gone`);
    assert.equal(modelNamed('far').name, 'replacement', how);
    assert.equal(modelNamed('far').visible, false, `${how}: still hidden, as it was opened`);
    assert.deepEqual(messages, []);
  }
});

it('#14787 a second add under the same id takes over: the first one neither shows the model nor counts it as its own', async () => {
  await open('first', []);
  await open('reopened');
  const held = holdReads(MODEL);
  const first = add();
  await settle();
  const second = add({ visible: false });
  await settle();
  held.release();
  assert.deepEqual([await first, await second], [null, 'far']);
  assert.equal(modelNamed('far').visible, false, 'as the second one asked');
  assert.deepEqual(modelNamed(MODEL).geometryResult?.coordinateInfo.wasmRtcOffset, FAR);
});

const mapped = (eastings: number) => spatialReferenceFromIfc({ lengthUnitScale: 1,
  mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings, northings: 0, orthogonalHeight: 0, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 } as MapConversion,
  projectedCRS: { id: 4, name: 'EPSG:2056', verticalDatum: 'EPSG:5729', mapUnitScale: 1 } as ProjectedCRS });
it('#14787 a re-align reads the reopened model first; when it cannot be read, nothing is re-aligned', async () => {
  frame = null;
  try {
    const results = [];
    for (const how of ['first', 'reopened'] as const) {
      await open(how, []);
      assert.equal(await add(), 'far');
      assert.equal(keepsFlatMeshesStored(modelNamed(MODEL)), how === 'reopened', 'the add alone needs no read');
      state().updateModel(MODEL, { spatialReference: mapped(30) });
      state().updateModel('far', { spatialReference: mapped(10) });
      useViewerStore.setState({ anchorModelIdOverride: 'far' });
      if (how === 'reopened') {
        const read = holdReads(MODEL), version = state().geometryContentVersion;
        const failing = federation?.realignFederation();
        cancelActivity(useActivityJournal.getState().jobs.find((job) => job.outcome === 'running')!.id);
        read.release();
        await failing;
        assert.ok(keepsFlatMeshesStored(modelNamed(MODEL)));
        assert.equal(state().geometryContentVersion, version);
        assert.ok(getToasts().some(({ message }) => message === t('modelLoad.storedCancelled', { model: 'house' })), 'the user is told');
      }
      await federation?.realignFederation();
      results.push([await shapes(HOUSE), modelNamed(MODEL).federationAlignmentStatus, modelNamed(MODEL).geometryResult?.meshes.length]);
    }
    assert.deepEqual(results[1], results[0]);
    assert.deepEqual((results[0][0] as Awaited<ReturnType<typeof shapes>>)[0][1].slice(0, 3), [20_000, 0, 0], 'moved by the 20 m between the two');
  } finally {
    frame = FAR;
    useViewerStore.setState({ anchorModelIdOverride: null });
  }
});

const GEOREFERENCE = `#10=IFCPROJECT('0000000000000000000010',$,'P',$,$,$,$,(#11),#12);
#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,$,$);
#12=IFCUNITASSIGNMENT((#13));
#13=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#14=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#13);
#15=IFCMAPCONVERSION(#11,#14,2600000.,1200000.,0.,1.,0.);`;
function Persisted() { useModelPlacementPersistence(); return null; }
const identify = () => act(() => state().updateModel(MODEL, { sourceContentHash: 'house' }));
const turnHouse = (pivot: [number, number, number]) => act(async () => { await state().setModelRotation([MODEL], { angle: Math.PI / 2, pivot }); });
/** Add as the browser runs it: React's effects follow each store change at once, so the saved place is looked up before the house is moved. */
const addLive = async () => {
  const react = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }, kept = react.IS_REACT_ACT_ENVIRONMENT;
  react.IS_REACT_ACT_ENVIRONMENT = false;
  try { assert.equal(await add(), 'far'); await settle(); } finally { react.IS_REACT_ACT_ENVIRONMENT = kept; }
};
const pause = () => act(async () => { await settle(); });
const turned = async () => {
  for (let i = 0; i < 100 && placementFor(state().modelPlacement, MODEL).rotation.angle === 0; i++) await pause();
  assert.equal(placementFor(state().modelPlacement, MODEL).rotation.angle, Math.PI / 2);
};

it('#14787 a saved heading asked for while its model waits to join another frame turns it about the same point, also when nothing is saved for that frame', async () => {
  localStorage.clear();
  render(<Persisted />);
  // The house has the map reference and the far model none, so the workspace is the house's own frame until it is moved.
  await open('first', [], GEOREFERENCE);
  identify();
  const own = placementFrameKey(state());
  await turnHouse([4, 0, 0]);
  const saved = JSON.stringify(localStorage);
  await act(async () => { await add(); });
  const expected = await shapes(HOUSE), frameWithFar = placementFrameKey(state());
  assert.notEqual(frameWithFar, own);
  const pivot = placementFor(state().modelPlacement, MODEL).rotation.pivot;

  localStorage.clear();
  for (const [key, value] of Object.entries(JSON.parse(saved) as Record<string, string>)) localStorage.setItem(key, value);
  await act(async () => { await open('reopened'); });
  const read = holdReads(MODEL);
  let adding: unknown;
  await act(async () => { adding = add(); await settle(); });
  assert.equal(placementFrameKey(state()), own, 'it waits, and is still in its own frame');
  identify(); // its saved heading is found only now, behind the move onto the other frame
  await act(async () => { read.release(); await adding; });
  await turned();
  assert.equal(placementFrameKey(state()), frameWithFar);
  assert.deepEqual(await shapes(HOUSE), expected);
  assert.deepEqual(placementFor(state().modelPlacement, MODEL).rotation.pivot, pivot);
  localStorage.clear();
});

for (const how of ['first', 'reopened'] as const) {
  it(`#14787 a heading saved for the frame of an added model is about the same point although its model is moved onto that frame later (${how} opening)`, async () => {
    localStorage.clear();
    render(<Persisted />);
    await act(async () => { await open('first', []); });
    identify();
    await act(async () => { await add(); });
    await turnHouse([4 - FAR.x, -FAR.y, 0]);
    const expected = await shapes(HOUSE), { pivot } = placementFor(state().modelPlacement, MODEL).rotation;

    await act(async () => { await open(how, []); });
    identify();
    assert.equal(placementFor(state().modelPlacement, MODEL).rotation.angle, 0, 'nothing is saved for its own frame');
    await addLive();
    await turned();
    assert.deepEqual(modelNamed(MODEL).geometryResult?.coordinateInfo.wasmRtcOffset, FAR);
    assert.deepEqual(await shapes(HOUSE), expected);
    assert.deepEqual(placementFor(state().modelPlacement, MODEL).rotation.pivot, pivot);
    localStorage.clear();
  });
}

/** The house's place as it is saved for the workspace as it is now. */
const savedPlace = () => {
  const { models } = JSON.parse(localStorage.getItem(`ifc-lite:placements:v1:${placementFrameKey(state())}`) ?? '{"models":[]}') as PlacementManifest;
  return models.find(({ sourceContentHash }) => sourceContentHash === 'house');
};
for (const how of ['first', 'reopened'] as const) for (const [georeferenced, data] of [[false, ''], [true, GEOREFERENCE]] as const) {
  it(`#14787 saved, closed, opened and saved again, a heading keeps its point round after round (${how} opening, ${georeferenced ? 'with' : 'without'} a map reference)`, async () => {
    frame = { x: 2_600_000.123, y: 1_200_000.456, z: 431.7 };
    try {
      localStorage.clear();
      render(<Persisted />);
      await act(async () => { await open('first', [], data); });
      identify();
      await addLive();
      await turnHouse([4.1 - frame.x, 0.3 - frame.y, 0.2 - frame.z]);
      const expected = [await shapes(HOUSE), savedPlace()], storage = JSON.stringify({ ...localStorage });
      assert.equal(savedPlace()?.rotation?.angle, Math.PI / 2);
      for (let round = 1; round <= 4; round++) {
        await act(async () => { await open(how, [], data); });
        identify();
        await addLive();
        await turned();
        // Another model's move saves the whole workspace again.
        act(() => { state().openReposition(['far']); state().previewModelTranslation([round, 0, 0]); state().applyModelTranslation(); });
        assert.deepEqual([await shapes(HOUSE), savedPlace()], expected, `round ${round}`);
        assert.deepEqual(placementFor(state().modelPlacement, MODEL).rotation, savedPlace()?.rotation);
      }
      assert.deepEqual(Object.keys(localStorage), Object.keys(JSON.parse(storage) as object), 'nothing is saved for any other frame');
    } finally { frame = FAR; localStorage.clear(); }
  });
}

for (const how of ['first', 'reopened'] as const) {
  it(`#14787 a heading an earlier viewer saved about a wrong point is not moved any further, and can be taken back (${how} opening)`, async () => {
    localStorage.clear();
    render(<Persisted />);
    await act(async () => { await open('first', []); });
    identify();
    await addLive();
    const plain = await shapes(HOUSE);
    await turnHouse([4 - FAR.x, -FAR.y, 0]);
    // What the earlier viewer wrote when it opened these two again: the offset is in the point twice.
    const key = `ifc-lite:placements:v1:${placementFrameKey(state())}`, manifest = JSON.parse(localStorage.getItem(key) ?? '') as PlacementManifest;
    const wrong: [number, number, number] = [4 - 2 * FAR.x, -2 * FAR.y, 0];
    localStorage.setItem(key, JSON.stringify({ ...manifest, models: manifest.models.map((one) => ({ ...one, rotation: { angle: Math.PI / 2, pivot: wrong } })) }));
    let first: unknown;
    for (let round = 1; round <= 3; round++) {
      await act(async () => { await open(how, []); });
      identify();
      await addLive();
      await turned();
      assert.deepEqual(savedPlace()?.rotation?.pivot, wrong, `round ${round}`);
      first ??= await shapes(HOUSE);
      assert.deepEqual(await shapes(HOUSE), first, `round ${round}`);
    }
    await act(async () => { await state().setModelRotation([MODEL], { angle: 0, pivot: wrong }); });
    assert.deepEqual(await shapes(HOUSE), plain);
    localStorage.clear();
  });
}

// Last: a model id that ever had instanced shapes counts as having them for good.
it('#14787 a model with instanced shapes gets what a first opening gives it', async () => {
  noteInstancedShardModel(MODEL); // the loader's part on a first opening
  assert.deepEqual(...await afterAdd(OCCURRENCES, 2, false));
});

it('#14787 a model that cannot be moved onto the shared frame keeps its saved heading about the point it was turned about', async () => {
  localStorage.clear();
  render(<Persisted />);
  noteInstancedShardModel(MODEL); // its instanced shapes cannot be moved, so it stays in its own frame
  await act(async () => { await open('first'); });
  identify();
  await addLive();
  assert.equal(modelNamed(MODEL).geometryResult?.coordinateInfo.wasmRtcOffset, undefined);
  await turnHouse([4, 0, 0]);
  const expected = [await shapes(HOUSE), savedPlace()];
  assert.deepEqual(savedPlace()?.rotation?.pivot, [4, 0, 0]);
  for (const how of ['first', 'reopened'] as const) {
    await act(async () => { await open(how); });
    identify();
    await addLive();
    await turned();
    assert.deepEqual([await shapes(HOUSE), savedPlace()], expected, how);
  }
  localStorage.clear();
});
