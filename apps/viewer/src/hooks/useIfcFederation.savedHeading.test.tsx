/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14889: a house near the origin was turned beside a model far from it. Opened again, and the far model after it, the
 * house was turned about a point thousands of kilometres away, and further away every time. Drives the real add and the
 * real saving around a stand-in loader.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useModelPlacementPersistence } from '@/components/viewer/useModelPlacementPersistence';
import { useModelRotationSync } from '@/components/viewer/useModelRotationSync';
import { makePlacementManifest, parsePlacementManifest, type PlacementManifest, type PlacementManifestEntry } from '@/lib/model-placement/manifest';
import { placementFrameKey } from '@/lib/model-placement/persistence';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import type { ModelRotation } from '@/lib/model-placement/rotation';
import { emptyPlacementState, placementFor } from '@/lib/model-placement/state';
import { useViewerStore, type FederatedModel } from '@/store';
import { noteInstancedShardModel } from '@/store/instancedShardModels';
import { cleanup, render } from '@/test/render';
import { fixtureModel } from '@/test/store-fixture';
import { useIfcFederation } from './useIfcFederation';

const FAR = { x: 2_600_000.123, y: 1_200_000.456, z: 431.7 }, ZERO = { x: 0, y: 0, z: 0 };
/** The point the house is turned about, in the frame of the far model. */
const PIVOT: [number, number, number] = [4.1 - FAR.x, 0.3 - FAR.y, 0.2 - FAR.z];
const QUARTER = Math.PI / 2;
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
afterEach(() => { react.IS_REACT_ACT_ENVIRONMENT = kept; cleanup(); localStorage.clear(); });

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
    const turned = corners();
    if (!field) rewrite({ pivotOffset: undefined });
    await open();
    state().addModel({ ...model('house', 1, null), loadState: 'streaming-geometry' });
    await wait();
    assert.deepEqual(corners(), turned);
    state().addModel(roomModel());
    await wait();
    assert.deepEqual([corners(), heading().pivot], [turned, [4.1, 0.3, 0.2]], 'when the room is there');
    state().updateModel('house', { loadState: 'complete' });
    await add('more', 3);
    assert.deepEqual([corners(), heading()], [turned, { angle: QUARTER, pivot: PIVOT }], 'on the shared frame');
  });
}

const OWN: ModelRotation['pivot'] = [4.1, 0.3, 0.2], MINE: ModelRotation['pivot'] = [1, 1, 0];
const rounded = ({ angle, pivot }: ModelRotation) => ({ angle, pivot: pivot.map((value) => Math.round(value * 1e6) / 1e6) });
/** `id` is loading beside the room model, and an earlier viewer saved its heading about a point in its own frame, because it could not be moved. */
async function openOldRecord(id: string, drawn: boolean, pivot = OWN) {
  await open('far', id);
  const manifest = makePlacementManifest(state().models, new Map([[id, { translation: [0, 0, 0], rotation: { angle: QUARTER, pivot }, locked: false }]]), placementFrameKey(state()));
  localStorage.setItem(key(), JSON.stringify({ ...manifest, models: manifest.models.map((one) => ({ ...one, pivotOffset: undefined })) }));
  await open();
  state().addModel({ ...model(id, 1, null), loadState: 'streaming-geometry', ...(drawn ? {} : { geometryResult: null }) });
  state().addModel(roomModel());
  await wait();
  assert.equal(heading(id).angle, QUARTER);
}
/** The part arrives that says that `id` cannot be moved, and the model is complete. */
async function finishUnmovable(id: string) {
  noteInstancedShardModel(id);
  state().updateModel(id, { loadState: 'complete', geometryResult: state().models.get(id)?.geometryResult ?? model(id, 1, null).geometryResult });
  await wait();
}
/** `id` stands the same when it is opened from what is saved, in either order. */
async function staysWhenReopened(id: string, locked = false) {
  const stood = corners(id);
  for (const order of [['far', id], [id, 'far']]) {
    await open(...order);
    assert.deepEqual([corners(id), placementFor(state().modelPlacement, id).locked], [stood, locked], order.join(', '));
  }
}

const UNDO = () => state().undoModelTranslation(), REDO = () => state().redoModelTranslation();
for (const [name, id, meanwhile, after, expected] of [
  ['stays', 'block', () => {}, () => {}, { angle: 1, pivot: MINE }],
  ['is there again after undo and redo', 'slab', () => {}, () => { UNDO(); REDO(); }, { angle: 1, pivot: MINE }],
  ['is there again when it was undone meanwhile', 'plate', UNDO, REDO, { angle: 1, pivot: MINE }],
  ['can be undone to the saved one', 'beam', () => {}, UNDO, { angle: QUARTER, pivot: OWN }],
] as Array<[string, string, () => void, () => void, ModelRotation]>) {
  it(`#14889 a heading the user gives a loading model with an old record, before it is known that it cannot be moved, ${name}`, async () => {
    await openOldRecord(id, true);
    state().setModelRotation([id], { angle: 1, pivot: MINE });
    meanwhile();
    await wait();
    await finishUnmovable(id);
    after();
    await wait();
    assert.deepEqual(rounded(heading(id)), rounded(expected));
    await staysWhenReopened(id);
  });
}

it('#14889 a heading whose angle alone the user changes while the model loads keeps the point of its old record', async () => {
  await openOldRecord('stair', true, [4.10004, 0.30003, 0.2]);
  // As the panel does it: the shown point, rounded, and no height.
  const [x, y] = heading('stair').pivot.map((value) => Number(value.toFixed(4)));
  assert.notDeepEqual([x, y], heading('stair').pivot.slice(0, 2));
  state().setModelRotation(['stair'], { angle: 1, pivot: [x, y, 0] });
  await wait();
  await finishUnmovable('stair');
  assert.deepEqual([heading('stair').angle, ...heading('stair').pivot.slice(0, 2).map((value) => Number(value.toFixed(3)))], [1, OWN[0], OWN[1]]);
  await staysWhenReopened('stair');
});

for (const [id, drawn] of [['post', false], ['wall', true]] as const) {
  it(`#14889 a model with an old record that is locked while it loads, and cannot be moved, is turned about the same point the next time (${drawn ? 'drawn already' : 'not drawn yet'})`, async () => {
    await openOldRecord(id, drawn);
    const old = saved(id);
    state().setModelPositionLocked(id, true);
    await wait();
    assert.deepEqual([old?.rotation?.pivot, saved(id)], [OWN, old], 'the record stays until it can be read');
    await finishUnmovable(id);
    assert.deepEqual(rounded(heading(id)), { angle: QUARTER, pivot: [...OWN] });
    assert.deepEqual([saved(id)?.locked, saved(id)?.pivotOffset], [true, [0, 0, 0]]);
    assert.deepEqual(corners(id), [[4.4, -3.8], [4.4, -0.8], [3.4, -0.8]]);
    await staysWhenReopened(id, true);
  });
}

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
