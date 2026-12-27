/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14889: a house near the origin was turned beside a model far from it. Opened again, and the far model after it, the
 * house was turned about a point thousands of kilometres away, and further away every time. Drives the real add and the
 * real saving around a stand-in loader.
 */

import '@/test/setup-dom.js';
import '@/test/placement-locks.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useModelPlacementPersistence } from '@/components/viewer/useModelPlacementPersistence';
import { useModelRotationSync } from '@/components/viewer/useModelRotationSync';
import { PlacementFiles } from '@/components/viewer/reposition/PlacementFiles';
import { makePlacementManifest, parsePlacementManifest, type PlacementManifest, type PlacementManifestEntry } from '@/lib/model-placement/manifest';
import { placementFrameKey } from '@/lib/model-placement/persistence';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import type { ModelRotation } from '@/lib/model-placement/rotation';
import { beginPlacement, emptyPlacementState, placementFor } from '@/lib/model-placement/state';
import type { TwoPointAlignment } from '@/lib/model-placement/two-point-align';
import { placementExportRefusal } from '@/lib/model-placement/loading-refusal';
import { replayWorkspaceHistory } from '@/lib/model-placement/history';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { resolve as translate } from '@/i18n/registry';
import { useViewerStore, type FederatedModel } from '@/store';
import { noteInstancedShardModel } from '@/store/instancedShardModels';
import { cleanup, click, render } from '@/test/render';
import '@/test/download-capture';
import { fixtureModel } from '@/test/store-fixture';
import { markModelLoadEnded } from './modelLoadEnd';
import { useIfcFederation } from './useIfcFederation';

const FAR = { x: 2_600_000.123, y: 1_200_000.456, z: 431.7 }, ZERO = { x: 0, y: 0, z: 0 };
/** The point the house is turned about, in the frame of the far model. */
const PIVOT: [number, number, number] = [4.1 - FAR.x, 0.3 - FAR.y, 0.2 - FAR.z];
const QUARTER = Math.PI / 2;
const STILL_LOADING = translate('notices.placement.stillLoading');
const state = () => useViewerStore.getState();
const wait = (ms = 30) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The far model's data when it has a map reference, which then names the workspace's frame. */
let mapped: IfcDataStore | undefined;
const MAPPED = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10),#20);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,$,$);
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#21);
#31=IFCMAPCONVERSION(#10,#30,2600000.,1200000.,400.,1.,0.);
ENDSEC;
END-ISO-10303-21;
`;

/** The house as a LandXML file that has lines and no surface: it takes over the shared frame, and nothing of it is moved. */
let meshless = false;
/** A shift the house was given of its own when it was read, along x. */
let shift = 0;

/** A model with one triangle at its own origin. The house is drawn in the frame it is given, the far model always in its own. */
function model(id: string, loadedAt: number, frame: typeof FAR | null): FederatedModel {
  const { x, y, z } = id === 'far' || !frame ? ZERO : { x: -frame.x, y: -frame.z, z: frame.y };
  const bounds = { min: { x, y, z: z - 1 }, max: { x: x + 3, y: y + 2, z } };
  const lines = id === 'house' && meshless;
  return { ...fixtureModel(id), ...(id === 'far' && mapped ? { ifcDataStore: mapped } : {}), ...(lines ? { sourceSchema: 'LandXML-1.2' as const } : {}), idOffset: loadedAt * 100, maxExpressId: 9, loadedAt, loadState: 'complete', sourceContentHash: id, geometryResult: {
    totalTriangles: 1, totalVertices: 3,
    meshes: lines ? [] : [{ expressId: loadedAt * 100 + 1, positions: new Float32Array([0, 0, 0, 3, 0, 0, 3, 2, -1]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1], origin: [x, y, z] } as MeshData],
    coordinateInfo: { originShift: id === 'house' && !frame ? { ...ZERO, x: shift } : ZERO, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: !!frame, ...(frame ? { wasmRtcOffset: { ...frame } } : {}) } as CoordinateInfo } };
}

let federation: ReturnType<typeof useIfcFederation>;
/** Runs between a model's registration and the end of its load, as the loader's last steps do. */
let beforeConverged: (() => Promise<void>) | undefined;
/** Registers a model as the loader does at the end of a federated add: in the shared frame when there is one. */
const loadFile: Parameters<typeof useIfcFederation>[0] = async (_file, target, options) => {
  assert.ok(target?.kind === 'federated');
  const shared = [...state().models.values()].some((one) => one.geometryResult?.coordinateInfo.wasmRtcOffset);
  state().addModel(model(target.modelId, target.loadedAt ?? 2, target.modelId === 'far' || shared ? FAR : null));
  options?.onModelRegistered?.();
  await beforeConverged?.();
};
/** The hooks in the order the app has them (`useModelAssetsSync`): saving hears of a change before turning does. */
function Probe() { useModelPlacementPersistence(); useModelRotationSync(); federation = useIfcFederation(loadFile); return null; }

const react = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }, kept = react.IS_REACT_ACT_ENVIRONMENT;
beforeEach(() => { localStorage.clear(); beforeConverged = undefined; mapped = undefined; meshless = false; shift = 0; });
afterEach(() => { react.IS_REACT_ACT_ENVIRONMENT = kept; cleanup(); localStorage.clear(); for (const { id } of getToasts()) dismiss(id); });

/** Open one model in a fresh session, and add the other. React runs as in the browser: its effects follow each store change at once. */
async function open(...ids: string[]) {
  react.IS_REACT_ACT_ENVIRONMENT = kept;
  cleanup();
  state().clearAllModels();
  modelRotationBaker.clear();
  useViewerStore.setState({ modelPlacement: emptyPlacementState() });
  render(<Probe />);
  react.IS_REACT_ACT_ENVIRONMENT = false;
  if (ids.length === 0) return;
  state().addModel(model(ids[0], 1, ids[0] === 'far' ? FAR : null));
  await wait();
  for (const [index, id] of ids.slice(1).entries()) await add(id, index + 2);
}
async function add(id: string, loadedAt = 2) {
  assert.equal(await federation.addModel(new File([id], `${id}.ifc`), { modelId: id, loadedAt }), id);
  await wait();
}
/** A model's corners in the metres of its own file, whatever frame it is drawn in, to the millimetre. */
function corners(id = 'house') {
  const { meshes: [{ positions, origin = [0, 0, 0] }], coordinateInfo } = state().models.get(id)!.geometryResult!;
  const { x, y } = coordinateInfo.wasmRtcOffset ?? ZERO;
  return [0, 3, 6].map((i) => [positions[i] + origin[0] + x, y - positions[i + 2] - origin[2]].map((value) => Math.round(value * 1000) / 1000 || 0));
}
const heading = (id = 'house') => placementFor(state().modelPlacement, id).rotation;
const key = () => `ifc-lite:placements:v1:${placementFrameKey(state())}`;
const saved = (id: string) => (JSON.parse(localStorage.getItem(key()) ?? '{"models":[]}') as PlacementManifest).models.find((one) => one.sourceContentHash === id);
const savedHouse = () => saved('house');
const turn = async (angle: number, pivot: ModelRotation['pivot'] = PIVOT) => { state().setModelRotation(['house'], { angle, pivot }); await wait(); };
const PLAIN = [[0, 0], [3, 0], [3, 1]];
/** Turn the house beside the far model, which saves it. Returns its corners then. */
async function saveHeading() {
  await open('house', 'far');
  assert.deepEqual(corners(), PLAIN);
  await turn(QUARTER);
  return corners();
}
/** The same for a house that has lines only, whose corners cannot be read. */
async function saveLines() {
  await open('house', 'far');
  await turn(QUARTER);
  assert.deepEqual(savedHouse()?.rotation, { angle: QUARTER, pivot: PIVOT });
}
/** Change what is saved for the house. An earlier viewer did not save which frame a point was measured from. */
function rewrite(change: Partial<PlacementManifestEntry>) {
  const manifest = JSON.parse(localStorage.getItem(key()) ?? '') as PlacementManifest;
  localStorage.setItem(key(), JSON.stringify({ ...manifest, models: manifest.models.map((one) => one.sourceContentHash === 'house' ? { ...one, ...change } : one) }));
}

for (const reference of [false, true]) for (const pause of [false, true]) for (const [name, rounds] of [
  ['the house first', ['house', 'house', 'house']], ['the far model first', ['far', 'far', 'far']], ['in changing order', ['house', 'far', 'house']],
] as const) {
  it(`#14889 a turned house stands where it was turned every time it is opened again, ${name}${reference ? ', the far model with a map reference' : ''}${pause ? ', with a pause before it is moved' : ''}`, async () => {
    if (reference) mapped = await new IfcParser().parseColumnar(new TextEncoder().encode(MAPPED).buffer as ArrayBuffer, { disableWorkerScan: true });
    if (pause) beforeConverged = () => wait(10);
    const turned = await saveHeading();
    assert.equal(key().includes('EPSG:2056'), reference, 'the map reference names the frame');
    assert.deepEqual(turned, [[4.4, -3.8], [4.4, -0.8], [3.4, -0.8]]);
    for (const [round, first] of rounds.entries()) {
      await open(first, first === 'house' ? 'far' : 'house');
      const text = `opened again ${round + 1} times`;
      assert.deepEqual(corners(), turned, text);
      assert.deepEqual(heading(), { angle: QUARTER, pivot: PIVOT }, text);
      await turn(1);
      assert.deepEqual(savedHouse()?.rotation, { angle: 1, pivot: PIVOT }, text);
      await turn(QUARTER); // saved once more
      assert.deepEqual(corners(), turned, text);
      assert.deepEqual(savedHouse()?.rotation, { angle: QUARTER, pivot: PIVOT }, text);
    }
  });
}

it('#14889 a heading is saved with the frame its point was measured from, before and after the house is moved', async () => {
  await open('house');
  await turn(QUARTER, [4.1, 0.3, 0.2]);
  let early: PlacementManifestEntry | undefined;
  beforeConverged = async () => { await wait(); early = savedHouse(); assert.equal(state().models.get('house')?.geometryResult?.coordinateInfo.wasmRtcOffset, undefined); };
  await add('far');
  assert.deepEqual([early?.rotation, early?.pivotOffset], [{ angle: QUARTER, pivot: [4.1, 0.3, 0.2] }, [0, 0, 0]]);
  assert.deepEqual([savedHouse()?.rotation, savedHouse()?.pivotOffset], [{ angle: QUARTER, pivot: PIVOT }, [FAR.x, FAR.y, FAR.z]]);
  assert.deepEqual(corners(), [[4.4, -3.8], [4.4, -0.8], [3.4, -0.8]]);
});

for (const first of ['house', 'far']) {
  const other = first === 'house' ? 'far' : 'house';
  it(`#14889 a heading an earlier viewer saved is read about the point it was turned about (${first} opened first)`, async () => {
    const turned = await saveHeading();
    for (let round = 0; round < 3; round++) {
      rewrite({ pivotOffset: undefined });
      await open(first, other);
      assert.deepEqual(corners(), turned);
      assert.deepEqual(heading(), { angle: QUARTER, pivot: PIVOT });
      await turn(1); await turn(QUARTER);
    }
  });

  it(`#14889 a heading an earlier viewer saved about a wrong point stays the same, and clearing it brings the house back (${first} opened first)`, async () => {
    const turned = await saveHeading();
    const wrong = { angle: QUARTER, pivot: [PIVOT[0] - FAR.x, PIVOT[1] - FAR.y, PIVOT[2] - FAR.z] as const };
    rewrite({ rotation: wrong, pivotOffset: undefined });
    for (let round = 0; round < 3; round++) {
      await open(first, other);
      assert.deepEqual(heading(), wrong, 'not further away than before');
      await turn(1, wrong.pivot); await turn(QUARTER, wrong.pivot);
    }
    await turn(0);
    assert.deepEqual(corners(), PLAIN);
    await turn(QUARTER);
    await open(first, other);
    assert.deepEqual(corners(), turned);
  });
}

it('#14889 a far model that was turned together with the house, about the house, stays where it was turned', async () => {
  const ids = ['house', 'far', 'third'];
  await open(...ids);
  state().setModelRotation(ids, { angle: QUARTER, pivot: PIVOT });
  await wait();
  const turned = ids.map(corners);
  assert.ok(Math.hypot(...turned[1][0]) > 1_000_000, 'the far model stands far from where it was, as it was asked to');
  for (const order of [ids, ['far', 'house', 'third'], ['third', 'far', 'house'], ['house', 'third', 'far']]) {
    await open(...order);
    assert.deepEqual(ids.map(corners), turned, order.join(', '));
    for (const id of ids) assert.deepEqual(heading(id), { angle: QUARTER, pivot: PIVOT }, `${id} of ${order.join(', ')}`);
    state().setModelPositionLocked('third', true); // saves the workspace
    state().setModelPositionLocked('third', false);
  }
});

it('#14889 the heading saved for a model is still there when it is added to a house that has a place of its own', async () => {
  await open('house');
  await turn(1, [4.1, 0.3, 0.2]);
  await open('house', 'far');
  state().setModelRotation(['far'], { angle: QUARTER, pivot: [2, 0, 0] });
  await wait();
  const turned = corners('far');
  for (const pause of [false, true]) {
    if (pause) beforeConverged = () => wait(10);
    await open('house', 'far');
    assert.notEqual(heading().angle, 0, 'the house had its own place before the far model came');
    assert.deepEqual(heading('far'), { angle: QUARTER, pivot: [2, 0, 0] });
    assert.deepEqual(saved('far')?.rotation, heading('far'));
    assert.deepEqual(corners('far'), turned);
  }
});

it('#14889 undoing or resetting the only change of a model is saved too', async () => {
  for (const undo of [() => state().undoModelTranslation(), () => state().resetModelTranslations(['house'])]) {
    await saveHeading();
    undo();
    await wait();
    await open('house', 'far');
    assert.deepEqual([corners(), heading().angle], [PLAIN, 0]);
  }
});

for (const first of ['house', 'far']) {
  it(`#14889 a turned LandXML file that has no surface keeps the point it was turned about (${first} opened first)`, async () => {
    meshless = true;
    await open('house');
    await turn(QUARTER, [4.1, 0.3, 0.2]);
    await add('far');
    assert.deepEqual(state().models.get('house')?.geometryResult?.coordinateInfo.wasmRtcOffset, FAR);
    assert.deepEqual(heading(), { angle: QUARTER, pivot: PIVOT }, 'the same point in the frame it has taken over');
    for (let round = 0; round < 3; round++) {
      await open(first, first === 'house' ? 'far' : 'house');
      assert.deepEqual(heading(), { angle: QUARTER, pivot: PIVOT });
      assert.deepEqual(savedHouse()?.rotation, { angle: QUARTER, pivot: PIVOT });
    }
  });
}

it('#14889 a heading an earlier viewer saved for a LandXML file without a surface is read about its point, when that file was given a shift of its own', async () => {
  meshless = true;
  await saveLines();
  rewrite({ pivotOffset: undefined });
  shift = 20_000;
  for (const [first, second] of [['house', 'far'], ['far', 'house'], ['house', 'far']]) {
    await open(first, second);
    assert.deepEqual(state().models.get('house')?.geometryResult?.coordinateInfo.originShift, ZERO, 'it has taken over the whole frame');
    assert.deepEqual(heading(), { angle: QUARTER, pivot: PIVOT }, `${first} opened first`);
    rewrite({ pivotOffset: undefined });
  }
});

/** The far model as a shared room brings it in: registered finished, and without the content hash that saved places need. */
const roomModel = () => ({ ...model('far', 2, FAR), sourceContentHash: undefined });
/** The house is still being read, and a room brings in the far model meanwhile. */
async function openWhileLoading(geometry: 'drawn' | 'not drawn yet') {
  await open('house');
  state().updateModel('house', { loadState: 'streaming-geometry', ...(geometry === 'drawn' ? {} : { geometryResult: null }) }); // its content hash is known while it is read
  state().addModel(roomModel());
  await wait();
}
const EDITS: Array<[string, () => void, moved: number, locked: boolean]> = [
  ['left alone', () => {}, 0, false],
  ['locked', () => state().setModelPositionLocked('house', true), 0, true],
  ['moved', () => { state().openReposition(['house']); state().previewModelTranslation([7, 0, 0]); state().applyModelTranslation(); }, 7, false],
  ['moved and moved back', () => { EDITS[2][1](); state().undoModelTranslation(); }, 0, false],
];
for (const [edit, run, moved, locked] of EDITS) for (const [name, geometry, frame] of [
  ['drawn already', 'drawn', null], ['not drawn yet', 'not drawn yet', null], ['not drawn yet, and read in the shared frame', 'not drawn yet', FAR],
] as const) {
  it(`#14889 a house that is still loading beside a room model keeps its saved heading: ${name}, ${edit}`, async () => {
    const turned = await saveHeading(), before = savedHouse();
    await openWhileLoading(geometry);
    run();
    await wait();
    const place = () => { const { translation, locked: isLocked, rotation } = placementFor(state().modelPlacement, 'house'); return [translation[0], isLocked, rotation.angle]; };
    assert.deepEqual(place(), [moved, locked, QUARTER]);
    if (geometry === 'not drawn yet') {
      const { geometryResult } = model('house', 1, frame);
      state().updateModel('house', { geometryResult });
      await wait();
    }
    assert.deepEqual(corners(), turned, 'while it loads');
    state().updateModel('house', { loadState: 'complete' });
    await wait();
    assert.deepEqual(corners(), turned, 'when it has finished');
    await add('more', 3); // moves the house onto the frame
    assert.deepEqual(state().models.get('house')?.geometryResult?.coordinateInfo.wasmRtcOffset, FAR);
    assert.deepEqual([corners(), place()], [turned, [moved, locked, QUARTER]]);
    assert.deepEqual([heading(), savedHouse()?.rotation], [before?.rotation, before?.rotation]);
    for (const first of ['house', 'far']) {
      await open(first, first === 'house' ? 'far' : 'house');
      assert.deepEqual([corners(), place()], [turned, [moved, locked, QUARTER]], `opened again, ${first} first`);
    }
  });
}

it('#14889 a heading that has followed a loading house is still taken back when a second copy of the house arrives', async () => {
  await saveHeading();
  await openWhileLoading('not drawn yet');
  state().updateModel('house', { geometryResult: model('house', 1, null).geometryResult });
  await wait();
  assert.equal(heading().angle, QUARTER);
  state().addModel({ ...model('copy', 5, null), sourceContentHash: 'house' });
  await wait();
  assert.deepEqual([corners(), heading().angle], [PLAIN, 0]);
});

it('#14889 a house whose frame is known only when it has finished is turned about its saved point', async () => {
  const turned = await saveHeading();
  await openWhileLoading('drawn');
  const { geometryResult } = model('house', 1, FAR);
  state().updateModel('house', { geometryResult, loadState: 'complete' }); // in one step, as the loader does
  await add('more', 3);
  assert.deepEqual(corners(), turned);
  assert.deepEqual(heading(), { angle: QUARTER, pivot: PIVOT });
});

it('#14889 a house that only loaded in part is turned about the same point, and stays where it was turned', async () => {
  const turned = await saveHeading(), before = savedHouse();
  await open('house');
  state().updateModel('house', { loadState: 'error', loadError: 'broken' });
  for (const id of ['far', 'more']) {
    await add(id);
    assert.deepEqual(corners(), turned);
    assert.deepEqual(savedHouse()?.rotation, before?.rotation);
  }
});

for (const field of [false, true]) {
  it(`#14889 a house that is loading alone keeps the heading of its own place when a room brings in the far model, saved ${field ? 'with' : 'by an earlier viewer without'} its offset`, async () => {
    await open('house');
    await turn(QUARTER, [4.1, 0.3, 0.2]);
    const turned = corners(), alone = key();
    if (!field) rewrite({ pivotOffset: undefined });
    const record = localStorage.getItem(alone);
    await open();
    state().addModel({ ...model('house', 1, null), loadState: 'streaming-geometry' });
    await wait();
    assert.deepEqual(corners(), turned);
    if (!field) assert.throws(() => state().setModelPositionLocked('house', true), { message: STILL_LOADING });
    state().addModel(roomModel());
    await wait();
    assert.deepEqual([corners(), heading().pivot], [turned, [4.1, 0.3, 0.2]], 'when the room is there');
    state().updateModel('house', { loadState: 'complete' });
    await wait();
    assert.deepEqual([localStorage.getItem(alone), savedHouse()?.pivotOffset], [record, [0, 0, 0]], 'the record stays, and there is one for the shared frame');
    await add('more', 3);
    assert.deepEqual([corners(), heading()], [turned, { angle: QUARTER, pivot: PIVOT }], 'on the shared frame');
    for (const order of [['house'], ['far', 'house'], ['house', 'far']]) {
      await open(...order);
      assert.deepEqual(corners(), turned, order.join(', '));
    }
  });
}

const OWN: ModelRotation['pivot'] = [4.1, 0.3, 0.2], TURNED = [[4.4, -3.8], [4.4, -0.8], [3.4, -0.8]];
const rounded = ({ angle, pivot }: ModelRotation) => ({ angle, pivot: pivot.map((value) => Math.round(value * 1e6) / 1e6) });
const manifestOf = (id: string, rotation: ModelRotation) => makePlacementManifest(new Map([...state().models].filter(([one]) => one === id)), new Map([[id, { translation: [0, 0, 0], rotation, locked: false }]]), placementFrameKey(state()));
/** Store a heading of `id` as an earlier viewer saved it in this workspace. Returns what is stored. */
function storeOldRecord(id: string, pivot: ModelRotation['pivot']) {
  const manifest = manifestOf(id, { angle: QUARTER, pivot }), stored = JSON.stringify({ ...manifest, models: manifest.models.map((one) => ({ ...one, pivotOffset: undefined })) });
  localStorage.setItem(key(), stored);
  return stored;
}
/** `id` is loading beside the room model, and an earlier viewer saved its heading about a point in its own frame, because it could not be moved. Returns what is stored. */
async function openOldRecord(id: string, drawn = true) {
  await open('far', id);
  const stored = storeOldRecord(id, OWN);
  await open();
  state().addModel({ ...model(id, 1, null), loadState: 'streaming-geometry', ...(drawn ? {} : { geometryResult: null }) });
  state().addModel(roomModel());
  await wait();
  assert.equal(heading(id).angle, QUARTER);
  return stored;
}
/** The part arrives that says that `id` cannot be moved, and the model is complete. */
async function finishUnmovable(id: string) {
  noteInstancedShardModel(id);
  state().updateModel(id, { loadState: 'complete', geometryResult: state().models.get(id)?.geometryResult ?? model(id, 1, null).geometryResult });
  await wait();
}
/**
 * `id` stands where it was turned when it is opened from what is saved. A new record can be read in either order. An old
 * one does not say which frame it is from: it can only be read for certain when `id` stands in the frame it was saved in.
 */
async function standsWhenReopened(id: string, record: 'old' | 'new') {
  for (const order of record === 'old' ? [[id, 'far']] : [['far', id], [id, 'far']]) {
    await open(...order);
    assert.deepEqual([corners(id), placementFor(state().modelPlacement, id).locked], [TURNED, false], order.join(', '));
  }
}

const ALIGNMENT = { pivot: [0, 0, 0], delta: [1, 0, 0], movingPlanLength: 3, check: {} } as unknown as TwoPointAlignment;
/** Every command that changes the place of a model. */
const COMMANDS: Array<[string, (id: string) => void]> = [
  ['move', (id) => state().openReposition([id])],
  ['move with another', (id) => state().openReposition(['far', id])],
  ['apply a move', (id) => { useViewerStore.setState({ modelPlacement: beginPlacement(state().modelPlacement, [id], new Set([id])) }); try { state().applyModelTranslation(); } finally { state().closeReposition(); } }],
  ['turn', (id) => state().setModelRotation([id], { angle: 1, pivot: [1, 1, 0] })],
  ['turn half a millimetre beside its point', (id) => state().setModelRotation([id], { angle: 1, pivot: [heading(id).pivot[0] + 5e-4, heading(id).pivot[1], 0] })],
  ['turn with another', (id) => state().setModelRotation(['far', id], { angle: 1, pivot: [1, 1, 0] })],
  ['align', (id) => state().alignModels([id], { ...ALIGNMENT, heading: 0.5 })],
  ['align without a turn', (id) => state().alignModels([id], { ...ALIGNMENT, heading: 0 })],
  ['lock', (id) => state().setModelPositionLocked(id, true)],
  ['reset', (id) => state().resetModelTranslations([id])],
  ['import', (id) => state().importModelPlacements(manifestOf(id, { angle: 1, pivot: heading(id).pivot }))],
];
it('#14889 the place of a loading model with an old record cannot be changed in any way before that can be read, and can afterwards', async () => {
  const stored = await openOldRecord('block'), frame = key(), before = placementFor(state().modelPlacement, 'block');
  for (const [name, run] of COMMANDS) {
    assert.throws(() => run('block'), { message: STILL_LOADING }, name);
    assert.equal(placementFor(state().modelPlacement, 'block'), before, name);
  }
  const command = { id: 1, timestamp: 1, before: new Map([['block', before]]), after: new Map([['block', before]]) };
  useViewerStore.setState({ modelPlacement: { ...state().modelPlacement, undo: [command], redo: [command] } });
  for (const replay of [() => state().undoModelTranslation(), () => state().redoModelTranslation()]) assert.throws(replay, { message: STILL_LOADING });
  for (const direction of ['undo', 'redo'] as const) replayWorkspaceHistory(state(), direction);
  const reference = state().anchorModelIdOverride;
  state().setAnchorModelIdOverride('block');
  assert.equal(await federation.realignFederation(), false);
  assert.equal(state().anchorModelIdOverride, reference, 'the menu names the reference the models still stand in');
  assert.deepEqual(getToasts().map(({ message, count }) => [message, count]), [[STILL_LOADING, 3]]);
  useViewerStore.setState({ modelPlacement: { ...state().modelPlacement, undo: [], redo: [] } });
  state().setModelPositionLocked('far', true); // another model stays free, and saving it leaves the record
  await wait();
  assert.equal(localStorage.getItem(key()), stored);

  await finishUnmovable('block');
  assert.deepEqual([rounded(heading('block')), corners('block')], [{ angle: QUARTER, pivot: OWN }, TURNED]);
  assert.equal(localStorage.getItem(key()), stored, 'reading it changes nothing');
  await standsWhenReopened('block', 'old');
  for (const [name, run] of COMMANDS) {
    localStorage.setItem(frame, stored); // the command before it was saved, a lock too
    await open('block', 'far');
    assert.equal(heading('block').angle, QUARTER, name);
    assert.doesNotThrow(() => run('block'), name);
    state().closeReposition();
  }
});

for (const [id, drawn] of [['post', false], ['wall', true]] as const) {
  it(`#14889 a model with an old record that cannot be moved keeps it when it is locked as soon as it has loaded, and is saved about the same point when it is turned (${drawn ? 'drawn before' : 'not drawn before'})`, async () => {
    await openOldRecord(id, drawn);
    const record = saved(id);
    await finishUnmovable(id);
    state().setModelPositionLocked(id, true);
    await wait();
    assert.deepEqual(saved(id), record, 'a lock does not say which frame the point is from');
    state().setModelPositionLocked(id, false);
    for (const angle of [1, QUARTER]) state().setModelRotation([id], { angle, pivot: OWN });
    await wait();
    assert.deepEqual([rounded(saved(id)!.rotation!), saved(id)?.pivotOffset], [{ angle: QUARTER, pivot: OWN }, [0, 0, 0]]);
    await standsWhenReopened(id, 'new');
  });
}

for (const [id, frame, pivot, right, wrong] of [
  ['door', 'its own frame', OWN, ['door', 'far'], ['far', 'door']], ['window', 'the shared frame', PIVOT, ['far', 'window'], ['window', 'far']],
] as const) {
  it(`#14889 an old record saved in ${frame} by a model that cannot be moved stays as it is when the models are opened in the other order, whatever is changed then`, async () => {
    noteInstancedShardModel(id);
    await open('far', id);
    const stored = storeOldRecord(id, pivot), place = key(), record = saved(id);
    for (const [name, change] of [
      ['the other model locked', () => state().setModelPositionLocked('far', true)],
      ['locked', () => state().setModelPositionLocked(id, true)],
      ['moved', () => { state().openReposition([id]); state().previewModelTranslation([7, 0, 0]); state().applyModelTranslation(); }],
    ] as const) {
      localStorage.setItem(place, stored);
      await open(...wrong);
      assert.notDeepEqual(corners(id), TURNED, 'the known limit: the record does not say which frame it is from');
      assert.equal(localStorage.getItem(place), stored, 'reading it changes nothing');
      change();
      await wait();
      assert.deepEqual(saved(id), record, name);
      if (name === 'the other model locked') assert.equal(saved('far')?.locked, true, 'which is saved');
      await open(...right);
      assert.deepEqual(corners(id), TURNED, name);
    }
  });
}

for (const [name, turnAgain, offset] of [
  ['turned', () => state().setModelRotation(['gate'], { angle: 1, pivot: [1, 1, 0] }), [0, 0, 0]],
  ['aligned', () => state().alignModels(['gate'], { ...ALIGNMENT, heading: 0.5 }), [0, 0, 0]],
  ['reset', () => state().resetModelTranslations(['gate']), undefined], // no rotation, no point
] as const) {
  it(`#14889 a model with an old record that cannot be moved is found again in either order once it was ${name} anew`, async () => {
    noteInstancedShardModel('gate');
    await open('far', 'gate');
    storeOldRecord('gate', OWN);
    const record = saved('gate');
    await open('gate', 'far');
    assert.deepEqual(corners('gate'), TURNED);
    turnAgain();
    await wait();
    const turned = corners('gate');
    state().undoModelTranslation();
    await wait();
    assert.deepEqual([corners('gate'), saved('gate')], [TURNED, record], 'undone, the old record is there again');
    state().redoModelTranslation();
    await wait();
    assert.deepEqual(corners('gate'), turned);
    assert.notDeepEqual(turned, TURNED);
    assert.deepEqual(saved('gate')?.pivotOffset, offset);
    for (const order of [['far', 'gate'], ['gate', 'far']]) {
      await open(...order);
      assert.deepEqual(corners('gate'), turned, order.join(', '));
    }
  });
}

for (const [name, id, end, stays] of [
  ['fails before its frame is known', 'slab', () => state().updateModel('slab', { loadState: 'error', loadError: 'broken' }), true],
  ['ends without a word', 'plate', () => markModelLoadEnded('plate'), true],
  ['is cancelled', 'beam', () => { state().resetViewerState(); state().clearAllModels(); }, false],
] as Array<[string, string, () => void, boolean]>) {
  it(`#14889 an old record stays as it is when the load of its model ${name}`, async () => {
    const stored = await openOldRecord(id, id === 'plate'), frame = key();
    end();
    await wait();
    if (stays) { // it is not refused for good, and what is changed now is not saved
      for (const change of [() => state().setModelPositionLocked(id, true), () => state().setModelPositionLocked(id, false), () => state().setModelRotation([id], { angle: 1, pivot: [1, 1, 0] }), () => state().resetModelTranslations([id])]) {
        change();
        await wait();
        assert.equal(localStorage.getItem(frame), stored);
      }
      assert.equal(placementExportRefusal(state()), translate('notices.placement.notExported', { model: state().models.get(id)!.name }), 'nor is it written to a file');
    }
    assert.equal(localStorage.getItem(frame), stored);
    noteInstancedShardModel(id);
    await standsWhenReopened(id, 'old');
  });
}

it('#14889 an old record is read again when its model is loaded again under the same id after a failure', async () => {
  const stored = await openOldRecord('column', false), frame = key();
  state().updateModel('column', { loadState: 'error', loadError: 'broken' });
  await wait();
  state().setModelRotation(['column'], { angle: 1, pivot: [1, 1, 0] });
  await wait();
  // What a load that shows its model while it loads does first, in one step (`modelInitialize.ts`).
  state().resetViewerState();
  state().clearAllModels();
  state().upsertModel({ ...model('column', 1, null), loadState: 'streaming-geometry', geometryResult: null });
  state().addModel(roomModel());
  await wait();
  assert.deepEqual([heading('column').angle, placementFor(state().modelPlacement, 'column').unread], [QUARTER, 'loading']);
  await finishUnmovable('column');
  assert.deepEqual([rounded(heading('column')), corners('column'), localStorage.getItem(frame)], [{ angle: QUARTER, pivot: OWN }, TURNED, stored]);
  assert.equal(placementExportRefusal(state()), null);
  await standsWhenReopened('column', 'old');
});

it('#14889 a move begun before the old record of a loading model was found does not replace its heading', async () => {
  const stored = await openOldRecord('stair');
  await open();
  state().addModel({ ...model('stair', 1, null), loadState: 'streaming-geometry', sourceContentHash: undefined });
  state().addModel(roomModel());
  await wait();
  state().openReposition(['stair']);
  state().previewModelTranslation([7, 0, 0]);
  state().updateModel('stair', { sourceContentHash: 'stair' });
  await wait();
  assert.deepEqual([state().modelPlacement.preview, state().repositionOpen, heading('stair').angle], [null, false, QUARTER]);
  await finishUnmovable('stair');
  assert.deepEqual([corners('stair'), localStorage.getItem(key())], [TURNED, stored]);
});

it('#14889 a loading model without a saved place, or with one that was only moved, can be changed as before', async () => {
  for (const moved of [false, true]) for (const [name, run] of COMMANDS) {
    localStorage.clear();
    if (moved) {
      await open('far', 'house');
      state().openReposition(['house']); state().previewModelTranslation([7, 0, 0]); state().applyModelTranslation();
      await wait();
      assert.deepEqual([savedHouse()?.translation, savedHouse()?.pivotOffset], [[7, 0, 0], undefined]);
    }
    await open();
    state().addModel({ ...model('house', 1, null), loadState: 'streaming-geometry' });
    state().addModel(roomModel());
    await wait();
    assert.equal(state().modelPlacement.placements.get('house')?.translation[0], moved ? 7 : undefined);
    assert.doesNotThrow(() => run('house'), name);
    state().closeReposition();
  }
});

it('#14889 the old record of a model that can be moved stays as it is when it is read after loading, until its place is changed', async () => {
  await open('far', 'shelf');
  const stored = storeOldRecord('shelf', PIVOT);
  await open();
  state().addModel({ ...model('shelf', 1, null), loadState: 'streaming-geometry' });
  state().addModel(roomModel());
  await wait();
  state().updateModel('shelf', { loadState: 'complete' });
  await wait();
  assert.deepEqual([corners('shelf'), placementFor(state().modelPlacement, 'shelf').unread, localStorage.getItem(key())], [TURNED, undefined, stored]);
  state().setModelPositionLocked('shelf', true);
  await wait();
  assert.deepEqual([rounded(saved('shelf')!.rotation!), saved('shelf')?.pivotOffset, saved('shelf')?.locked], [{ angle: QUARTER, pivot: OWN }, [0, 0, 0], true]);
});

/** The notices that a place is not certain or not saved. Adding a model that cannot be moved shows another one, that it renders apart. */
const unsavedNotices = () => getToasts().filter(({ key: name }) => name === 'placement-frame-unknown' || name === 'placement-session-only');
const notices = () => unsavedNotices().map(({ message, count }) => [message, count]);
const dismissNotices = () => { for (const { id } of unsavedNotices()) dismiss(id); };
/** What the notice about old records whose frame is not known says for the models `ids`. */
const uncertain = (...ids: string[]) => [[translate('notices.placement.frameUnknown', { models: ids.map((id) => state().models.get(id)!.name).join(', ') }), 1]];
/** `ids` cannot be moved, and an earlier viewer saved a heading of each beside the far model, about a point in its own frame. */
async function oldRecords(...ids: string[]) {
  ids.forEach(noteInstancedShardModel);
  await open('far', ...ids);
  const records = ids.map((id) => { storeOldRecord(id, OWN); return saved(id)!; });
  localStorage.setItem(key(), JSON.stringify({ ...JSON.parse(localStorage.getItem(key())!), models: records }));
}

for (const [id, ...order] of [['lamp', 'lamp', 'far'], ['bench', 'far', 'bench']]) {
  it(`#14889 the user is told once, until it is dismissed, that a model with an old record may stand in the wrong place (${order.join(', ')})`, async () => {
    await oldRecords(id);
    await open(...order);
    assert.deepEqual(notices(), uncertain(id));
    for (const locked of [true, false]) for (const one of [id, 'far']) state().setModelPositionLocked(one, locked);
    await add('third', 3);
    assert.deepEqual(notices(), uncertain(id), 'not again with every change');
    dismissNotices();
    state().setModelPositionLocked(id, true);
    await add('fourth', 4);
    assert.deepEqual(notices(), [], 'nor once it is dismissed');
  });
}

it('#14889 the user is told that a model may stand in the wrong place as soon as it has loaded, not before', async () => {
  await openOldRecord('ramp');
  assert.deepEqual(notices(), []);
  await finishUnmovable('ramp');
  assert.deepEqual(notices(), uncertain('ramp'));
});

for (const [name, id, settle] of [
  ['turned', 'kerb', () => state().setModelRotation(['kerb'], { angle: 1, pivot: [1, 1, 0] })],
  ['reset', 'pier', () => state().resetModelTranslations(['pier'])],
] as const) {
  it(`#14889 the notice about a model that may stand in the wrong place is gone once it is ${name}, and does not come back`, async () => {
    await oldRecords(id);
    await open(id, 'far');
    assert.deepEqual(notices(), uncertain(id));
    settle();
    assert.deepEqual(notices(), []);
    state().undoModelTranslation();
    await wait();
    assert.deepEqual([notices(), corners(id)], [[], TURNED]);
  });
}

it('#14889 one notice names every model that may stand in the wrong place, and only as long as it may', async () => {
  await oldRecords('tank', 'pump');
  await open('far', 'tank', 'pump');
  assert.deepEqual(notices(), uncertain('tank', 'pump'));
  state().resetModelTranslations(['tank']);
  assert.deepEqual(notices(), uncertain('pump'));
  state().clearAllModels();
  assert.deepEqual(notices(), []);
});

it('#14889 there is no notice for a new record, without a rotation, or for a model that can be moved', async () => {
  noteInstancedShardModel('sign');
  await open('far', 'sign');
  state().setModelRotation(['sign'], { angle: QUARTER, pivot: PIVOT });
  await wait();
  for (const order of [['sign', 'far'], ['far', 'sign']]) {
    await open(...order);
    assert.deepEqual([notices(), corners('sign')], [[], TURNED], 'a new record');
  }
  state().resetModelTranslations(['sign']);
  state().setModelPositionLocked('sign', true);
  await wait();
  await open('sign', 'far');
  assert.deepEqual([notices(), placementFor(state().modelPlacement, 'sign').locked], [[], true], 'no rotation');
  localStorage.clear();
  await open('far', 'house');
  storeOldRecord('house', PIVOT);
  for (const order of [['house', 'far'], ['far', 'house']]) {
    await open(...order);
    assert.deepEqual([notices(), corners()], [[], TURNED], 'it can be moved');
  }
});

it('#14889 the old record of a model that gives the workspace its frame is certain: there is no notice, and a lock is saved', async () => {
  noteInstancedShardModel('tower');
  const openTower = async () => { await open(); state().addModel(model('tower', 1, FAR)); await wait(); };
  for (const alone of [true, false]) {
    await openTower();
    storeOldRecord('tower', PIVOT);
    await openTower();
    if (!alone) await add('house');
    assert.deepEqual([notices(), corners('tower')], [[], TURNED]);
    state().setModelPositionLocked('tower', true);
    await wait();
    assert.deepEqual([saved('tower')?.locked, saved('tower')?.pivotOffset], [true, [FAR.x, FAR.y, FAR.z]]);
  }
});

for (const [name, id, confirm] of [
  ['turned', 'crane', () => state().setModelRotation(['crane'], heading('crane'))],
  ['imported', 'fence', () => state().importModelPlacements(manifestOf('fence', heading('fence')))],
] as const) {
  it(`#14889 an old record is settled when its model is ${name} exactly as it stands`, async () => {
    await oldRecords(id);
    await open(id, 'far');
    confirm();
    await wait();
    assert.deepEqual([notices(), corners(id), saved(id)?.pivotOffset], [[], TURNED, [0, 0, 0]]);
    await standsWhenReopened(id, 'new');
  });
}

it('#14889 a place imported exactly as it stands after a failed load replaces the record that could not be read', async () => {
  await openOldRecord('attic');
  state().updateModel('attic', { loadState: 'error', loadError: 'broken' });
  await wait();
  assert.equal(saved('attic')?.pivotOffset, undefined);
  state().importModelPlacements(manifestOf('attic', heading('attic')));
  await wait();
  assert.deepEqual([placementFor(state().modelPlacement, 'attic').unread, saved('attic')?.pivotOffset], [undefined, [0, 0, 0]]);
});

it('#14889 the user is told once that changes to a model with an old record are not saved when it did not load completely', async () => {
  const unfinished = () => [[translate('notices.placement.sessionOnly', { models: state().models.get('shed')!.name }), 1]];
  const again = () => { state().resetViewerState(); state().clearAllModels(); state().upsertModel({ ...model('shed', 1, null), loadState: 'streaming-geometry', geometryResult: null }); state().addModel(roomModel()); };
  for (const [name, end] of [
    ['dismissed', dismissNotices], ['loaded again', again], ['removed', () => state().removeModel('shed')],
    ['imported', () => state().importModelPlacements(manifestOf('shed', heading('shed')))],
  ] as const) {
    const stored = await openOldRecord('shed');
    assert.deepEqual(notices(), [], 'not while it is loading');
    state().updateModel('shed', { loadState: 'error', loadError: 'broken' });
    await wait();
    assert.deepEqual(notices(), unfinished());
    for (const locked of [true, false]) state().setModelPositionLocked('shed', locked);
    await wait();
    assert.deepEqual([notices(), localStorage.getItem(key())], [unfinished(), stored], 'not again with every change, none of which is saved');
    end();
    await wait();
    state().setModelPositionLocked('far', true);
    assert.deepEqual(notices(), [], name);
  }
});

it('#14889 there is no notice when a model without a saved rotation, or with a new record, did not load completely, and its changes are saved', async () => {
  for (const [name, change] of [
    ['nothing saved', () => {}], ['only moved', () => { state().openReposition(['house']); state().previewModelTranslation([7, 0, 0]); state().applyModelTranslation(); }],
    ['a new record', () => state().setModelRotation(['house'], { angle: QUARTER, pivot: PIVOT })],
  ] as const) {
    localStorage.clear();
    await open('far', 'house');
    change();
    await wait();
    await open();
    state().addModel({ ...model('house', 1, null), loadState: 'streaming-geometry' });
    state().addModel(roomModel());
    await wait();
    state().updateModel('house', { loadState: 'error', loadError: 'broken' });
    state().setModelPositionLocked('house', true);
    await wait();
    assert.deepEqual([notices(), savedHouse()?.locked], [[], true], name);
  }
});

it('#14889 a place that was only read does not replace the one saved for the frame it comes into; one the user gives does', async () => {
  await open('house');
  await turn(1, [4.1, 0.3, 0.2]);
  await open('far', 'house');
  await turn(QUARTER);
  const stored = savedHouse();
  assert.equal(stored?.rotation?.angle, QUARTER);
  await open('house', 'far');
  assert.equal(heading().angle, 1, 'read before the far model came');
  state().setModelPositionLocked('far', true);
  await wait();
  assert.deepEqual([savedHouse(), saved('far')?.locked], [stored, true]);
  await turn(2);
  assert.equal(savedHouse()?.rotation?.angle, 2);
});

it('#14889 moving a house onto the shared frame does not rewrite the record it was read from', async () => {
  const turned = await saveHeading();
  rewrite({ pivotOffset: undefined });
  const stored = localStorage.getItem(key());
  beforeConverged = () => wait(10); // the record is read before the house is moved
  await open('house', 'far');
  assert.deepEqual([corners(), heading(), localStorage.getItem(key())], [turned, { angle: QUARTER, pivot: PIVOT }, stored]);
});

it('#14889 a change of one model does not write back an older place of another', async () => {
  await saveHeading();
  rewrite({ rotation: { angle: 1, pivot: PIVOT } }); // as another tab does
  state().setModelPositionLocked('far', true);
  await wait();
  assert.deepEqual([savedHouse()?.rotation?.angle, saved('far')?.locked], [1, true]);
});

for (const geometry of ['drawn', 'not drawn yet'] as const) {
  it(`#14889 a place this session saved does not replace a later one of another tab when only its frame changes, ${geometry}`, async () => {
    await saveHeading();
    await openWhileLoading(geometry);
    state().setModelPositionLocked('house', true);
    await wait();
    assert.equal(savedHouse()?.locked, true, 'saved by this session');
    rewrite({ translation: [5, 0, 0] }); // as another tab does
    const stored = savedHouse();
    if (geometry === 'not drawn yet') {
      assert.deepEqual(rounded(heading()).pivot, rounded({ angle: QUARTER, pivot: PIVOT }).pivot);
      state().updateModel('house', { geometryResult: model('house', 1, null).geometryResult });
      await wait();
    }
    assert.deepEqual(rounded(heading()).pivot, OWN, 'about its point in its own frame');
    state().addModel(model('other', 3, FAR));
    await wait();
    state().setModelPositionLocked('other', true);
    await wait();
    assert.deepEqual([savedHouse(), saved('other')?.locked], [stored, true], 'when another model is changed');
    state().updateModel('house', { loadState: 'complete' });
    await wait();
    await add('more', 4); // moves the house onto the frame
    assert.deepEqual(rounded(heading()).pivot, rounded({ angle: QUARTER, pivot: PIVOT }).pivot);
    assert.deepEqual(savedHouse(), stored, 'when the house is moved onto the shared frame');
    state().setModelPositionLocked('house', false);
    await turn(2);
    assert.deepEqual([savedHouse()?.rotation?.angle, savedHouse()?.translation], [2, [0, 0, 0]], 'a change by the user is saved');
  });
}

it('#14889 a heading follows the frame of geometry that is shown before the record of its model has it', async () => {
  await open('house');
  await turn(QUARTER, OWN);
  await open();
  state().addModel({ ...model('house', 1, null), loadState: 'streaming-geometry', geometryResult: null });
  state().addModel({ ...model('third', 2, null), geometryResult: null });
  await wait();
  assert.deepEqual(heading(), { angle: QUARTER, pivot: OWN });
  useViewerStore.setState({ geometryResult: model('house', 1, FAR).geometryResult });
  await wait();
  const followed = rounded({ angle: QUARTER, pivot: PIVOT });
  assert.deepEqual(rounded(heading()), followed);
  assert.deepEqual([rounded(savedHouse()!.rotation!), savedHouse()?.pivotOffset], [followed, [FAR.x, FAR.y, FAR.z]], 'saved with the frame its point is measured from');
  rewrite({ translation: [5, 0, 0] }); // as another tab does
  const stored = savedHouse();
  markModelLoadEnded('house');
  state().openReposition(['third']); state().previewModelTranslation([7, 0, 0]); state().applyModelTranslation();
  await wait();
  assert.deepEqual([savedHouse(), saved('third')?.translation], [stored, [7, 0, 0]], 'when another model is moved');
});

it('#14889 the record of a source that is open twice stays, whichever copy is changed', async () => {
  await saveHeading();
  const stored = savedHouse();
  state().addModel({ ...model('copy', 5, null), sourceContentHash: 'house' });
  await wait();
  for (const id of ['copy', 'house', 'far']) state().setModelPositionLocked(id, true);
  await wait();
  assert.deepEqual([savedHouse(), saved('far')?.locked], [stored, true]);
});

it('#14889 nothing is written over records that cannot be read, and the user is told', async () => {
  await saveHeading();
  const manifest = JSON.parse(localStorage.getItem(key())!) as PlacementManifest;
  const damaged = JSON.stringify({ ...manifest, models: [...manifest.models, { ...manifest.models[0], instanceId: 'closed', sourceContentHash: 'closed', pivotOffset: ['x', 0, 0] }] });
  localStorage.setItem(key(), damaged);
  state().setModelPositionLocked('far', true);
  await wait();
  assert.equal(localStorage.getItem(key()), damaged);
  assert.ok(getToasts().some(({ message, action }) => action && message ===
    translate('notices.placement.affected', { count: 1 }) + ' ' + translate('notices.placement.partial')));
});

for (const [name, id, end, hashLater] of [
  ['had failed before the room brought in its frame', 'mast', () => state().updateModel('mast', { loadState: 'error', loadError: 'broken' }), false],
  ['had ended without a word before its content was known', 'boom', () => markModelLoadEnded('boom'), true],
] as const) {
  it(`#14889 an old record that is found when the load of its model ${name} is not taken as certain, and does not lock the model for good`, async () => {
    await open('far', id);
    const stored = storeOldRecord(id, PIVOT);
    await open();
    state().addModel({ ...model(id, 1, null), loadState: 'streaming-geometry', ...(hashLater ? { sourceContentHash: undefined } : {}) });
    await wait();
    end();
    state().addModel(roomModel());
    if (hashLater) state().updateModel(id, { sourceContentHash: id });
    await wait();
    assert.deepEqual([heading(id).angle, placementFor(state().modelPlacement, id).unread], [QUARTER, 'failed']);
    assert.doesNotThrow(() => state().setModelPositionLocked(id, true));
    await wait();
    assert.equal(localStorage.getItem(key()), stored);
    assert.deepEqual(getToasts().filter((item) => item.key === 'placement-session-only').map(({ message }) => message), [translate('notices.placement.sessionOnly', { models: id })]);
  });
}

for (const [name, id, complete] of [['while it loads', 'blind', false], ['when it has loaded', 'awning', true]] as const) {
  it(`#14889 a move begun before the saved place of a model was found does not wipe its turn and its lock (${name})`, async () => {
    await open('far', id);
    state().setModelRotation([id], { angle: QUARTER, pivot: PIVOT });
    state().setModelPositionLocked(id, true);
    await wait();
    const stored = localStorage.getItem(key());
    await open();
    state().addModel({ ...model(id, 1, null), loadState: 'streaming-geometry', sourceContentHash: undefined });
    state().addModel(roomModel());
    await wait();
    state().openReposition([id]);
    state().previewModelTranslation([7, 0, 0]);
    state().updateModel(id, { sourceContentHash: id, ...(complete ? { loadState: 'complete' as const } : {}) });
    await wait();
    assert.deepEqual([state().modelPlacement.preview, state().repositionOpen], [null, false]);
    state().applyModelTranslation();
    await wait();
    const { rotation, locked, translation } = placementFor(state().modelPlacement, id);
    assert.deepEqual([rotation.angle, locked, translation, localStorage.getItem(key())], [QUARTER, true, [0, 0, 0], stored]);
  });
}

/** The places in the file that the button of the panel saves. */
async function exportFile(): Promise<PlacementManifestEntry[]> {
  let file: Blob | undefined;
  const before = URL.createObjectURL;
  URL.createObjectURL = (blob: Blob | MediaSource) => { file = blob as Blob; return 'blob:placements'; };
  try {
    const ui = render(<PlacementFiles />);
    click([...ui.querySelectorAll('button')].find((one) => one.textContent === translate('repositionPanel.files.exportButton'))!);
  } finally { URL.createObjectURL = before; }
  assert.ok(file);
  return parsePlacementManifest(await file.text()).models;
}

for (const [name, damage] of [['of another version', (text: string) => text.replace('"version":1', '"version":2')], ['no JSON', () => '{broken']] as const) {
  it(`#14889 the user is told when a model is opened that its saved place cannot be read, which stays as it is: ${name}`, async () => {
    await saveHeading();
    const place = key(), damaged = damage(localStorage.getItem(place)!);
    assert.notEqual(damaged, localStorage.getItem(place));
    localStorage.setItem(place, damaged);
    await open('house', 'far');
    assert.equal(key(), place);
    assert.deepEqual([corners(), heading().angle, localStorage.getItem(place)], [PLAIN, 0, damaged]);
    const reason = name === 'no JSON' ? 'notices.placement.damaged' : 'notices.placement.newer';
    assert.ok(getToasts().some(({ message, action }) => action && message.includes(translate(reason))));
  });
}

it('#14889 the user is told when the browser refuses to store a place, and the next change saves it too', async (t) => {
  await saveHeading();
  const stored = localStorage.getItem(key());
  const refused = t.mock.method(localStorage, 'setItem', () => { throw new DOMException('full', 'QuotaExceededError'); });
  await turn(1);
  assert.ok(refused.mock.callCount() > 0, 'the place was to be stored');
  assert.deepEqual([heading().angle, localStorage.getItem(key())], [1, stored], 'it is shown, and what was saved stays');
  assert.ok(getToasts().some(({ message }) => message === translate('notices.placement.notSaved')), 'the user is told');
  refused.mock.restore();
  state().setModelPositionLocked('far', true);
  await wait();
  assert.deepEqual([savedHouse()?.rotation?.angle, saved('far')?.locked], [1, true]);
});

for (const [name, prepare] of [
  ['open twice', async () => { await open('house', 'far'); state().addModel({ ...model('copy', 5, null), sourceContentHash: 'house' }); await wait(); }],
  ['saved where it cannot be drawn', async () => { rewrite({ pivotOffset: [1e200, 0, 0] }); await open('far', 'house'); }],
] as const) {
  it(`#14889 a file holds the place a model is shown at when its saved place is not used, which stays saved: ${name}`, async () => {
    await saveHeading();
    await prepare();
    const stored = localStorage.getItem(key());
    assert.deepEqual([corners(), heading().angle], [PLAIN, 0]);
    const entries = (await exportFile()).filter((one) => one.sourceContentHash === 'house');
    assert.equal(entries.length, name === 'open twice' ? 2 : 1);
    for (const { translation, rotation, pivotOffset, locked } of entries) assert.deepEqual([translation, rotation?.angle, pivotOffset, locked], [[0, 0, 0], 0, undefined, false]);
    assert.deepEqual([localStorage.getItem(key()), savedHouse()?.rotation?.angle], [stored, QUARTER]);
  });
}

it('#14889 a heading of a model that is not drawn yet goes into a file with the frame its point is measured from', async () => {
  await saveHeading();
  await openWhileLoading('not drawn yet');
  const entry = (await exportFile()).find((one) => one.sourceContentHash === 'house');
  assert.deepEqual([entry?.rotation, entry?.pivotOffset], [{ angle: QUARTER, pivot: PIVOT }, [FAR.x, FAR.y, FAR.z]]);
});

it('#14889 a heading followed when a load ends without a word is still taken back when a second copy arrives', async () => {
  await openOldRecord('roof');
  markModelLoadEnded('roof');
  await wait();
  assert.equal(placementFor(state().modelPlacement, 'roof').unread, 'failed');
  // A single atomic undoable edit on another model makes the store subscriber run with a changed undo stack,
  // so only the update inside `follow()` keeps `roof` tracked as automatically restored.
  state().setModelRotation(['far'], { angle: 1, pivot: [0, 0, 0] });
  await wait();
  assert.equal(heading('roof').angle, QUARTER);
  state().addModel({ ...model('roof-copy', 5, null), sourceContentHash: 'roof' });
  await wait();
  assert.deepEqual([corners('roof'), heading('roof').angle], [PLAIN, 0]);
});

it('#14889 finishing a load in the same frame where its old record was read does not save again', async () => {
  await openOldRecord('porch');
  assert.equal(placementFor(state().modelPlacement, 'porch').unread, 'loading');
  localStorage.removeItem(key());
  state().updateModel('porch', { loadState: 'complete' });
  await wait();
  assert.equal(placementFor(state().modelPlacement, 'porch').unread, undefined);
  assert.equal(localStorage.getItem(key()), null);
});

// Last: a model id that ever had instanced shapes counts as having them for good.
it('#14889 a house that cannot be moved onto the shared frame keeps its heading, in either order and in a file', async () => {
  // An earlier viewer saved the point in the house's own frame, and only a part of it says that it cannot be moved.
  await saveHeading();
  rewrite({ rotation: { angle: QUARTER, pivot: [4.1, 0.3, 0.2] }, pivotOffset: undefined });
  await openWhileLoading('drawn');
  noteInstancedShardModel('house');
  state().updateModel('house', { loadState: 'complete' });
  await wait();
  assert.deepEqual(corners(), [[4.4, -3.8], [4.4, -0.8], [3.4, -0.8]]);
  localStorage.clear();
  await open('house', 'far');
  assert.equal(state().models.get('house')?.geometryResult?.coordinateInfo.wasmRtcOffset, undefined);
  await turn(QUARTER, [4.1, 0.3, 0.2]);
  const turned = corners();
  assert.deepEqual(turned, [[4.4, -3.8], [4.4, -0.8], [3.4, -0.8]]);
  const file = JSON.stringify(makePlacementManifest(state().models, state().modelPlacement.placements, placementFrameKey(state())));
  for (const first of ['house', 'far', 'far', 'house', 'house']) {
    await open(first, first === 'house' ? 'far' : 'house');
    assert.deepEqual(corners(), turned, `${first} opened first`);
    const micrometres = (point: readonly number[]) => point.map((value) => Math.round(value * 1e6));
    assert.deepEqual(micrometres(heading().pivot), micrometres(first === 'house' ? [4.1, 0.3, 0.2] : PIVOT));
    await turn(1, heading().pivot);
    await turn(QUARTER, heading().pivot); // saved once more
  }
  for (const first of ['house', 'far']) {
    localStorage.clear();
    await open(first, first === 'house' ? 'far' : 'house');
    assert.deepEqual(corners(), PLAIN);
    state().importModelPlacements(parsePlacementManifest(file), new Map());
    await wait();
    assert.deepEqual(corners(), turned, `imported, ${first} opened first`);
  }
  // An earlier viewer saved such a point in the house's own frame.
  await open('house', 'far');
  await turn(1, [4.1, 0.3, 0.2]); await turn(QUARTER, [4.1, 0.3, 0.2]);
  rewrite({ pivotOffset: undefined });
  await open('house', 'far');
  assert.deepEqual(corners(), turned);
});
