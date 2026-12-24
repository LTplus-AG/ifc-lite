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
import { after, afterEach, before, beforeEach, it } from 'node:test';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { useModelPlacementPersistence } from '@/components/viewer/useModelPlacementPersistence';
import { subscribeModelRotationSync } from '@/components/viewer/useModelRotationSync';
import { resolve as t } from '@/i18n/registry';
import type { PlacementManifest, PlacementManifestEntry } from '@/lib/model-placement/manifest';
import { placementFrameKey } from '@/lib/model-placement/persistence';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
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

/** A model with one triangle at its own origin. The house is drawn in the frame it is given, the far model always in its own. */
function model(id: string, loadedAt: number, frame: typeof FAR | null): FederatedModel {
  const { x, y, z } = id === 'far' || !frame ? ZERO : { x: -frame.x, y: -frame.z, z: frame.y };
  const bounds = { min: { x, y, z: z - 1 }, max: { x: x + 3, y: y + 2, z } };
  return { ...fixtureModel(id), idOffset: loadedAt * 100, maxExpressId: 9, loadedAt, loadState: 'complete', sourceContentHash: id, geometryResult: {
    totalTriangles: 1, totalVertices: 3,
    meshes: [{ expressId: loadedAt * 100 + 1, positions: new Float32Array([0, 0, 0, 3, 0, 0, 3, 2, -1]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1], origin: [x, y, z] } as MeshData],
    coordinateInfo: { originShift: ZERO, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: !!frame, ...(frame ? { wasmRtcOffset: { ...frame } } : {}) } as CoordinateInfo } };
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
function Probe() { useModelPlacementPersistence(); federation = useIfcFederation(loadFile); return null; }

const react = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }, kept = react.IS_REACT_ACT_ENVIRONMENT;
let unsubscribe = () => {};
before(() => { unsubscribe = subscribeModelRotationSync(); });
after(() => { unsubscribe(); });
beforeEach(() => { localStorage.clear(); for (const { id } of [...getToasts()]) dismiss(id); beforeConverged = undefined; });
afterEach(() => { react.IS_REACT_ACT_ENVIRONMENT = kept; cleanup(); localStorage.clear(); });

/** Open one model in a fresh session, and add the other. React runs as in the browser: its effects follow each store change at once. */
async function open(...ids: Array<'house' | 'far'>) {
  react.IS_REACT_ACT_ENVIRONMENT = kept;
  cleanup();
  state().clearAllModels();
  modelRotationBaker.clear();
  useViewerStore.setState({ modelPlacement: emptyPlacementState() });
  render(<Probe />);
  react.IS_REACT_ACT_ENVIRONMENT = false;
  state().addModel(model(ids[0], 1, ids[0] === 'far' ? FAR : null));
  await wait();
  for (const id of ids.slice(1)) assert.equal(await federation.addModel(new File([id], `${id}.ifc`), { modelId: id, loadedAt: 2 }), id);
  await wait();
}
/** The house's corners in the metres of its own file, whatever frame it is drawn in, to the millimetre. */
function corners() {
  const { meshes: [{ positions, origin = [0, 0, 0] }], coordinateInfo } = state().models.get('house')!.geometryResult!;
  const { x, y } = coordinateInfo.wasmRtcOffset ?? ZERO;
  return [0, 3, 6].map((i) => [positions[i] + origin[0] + x, y - positions[i + 2] - origin[2]].map((value) => Math.round(value * 1000) / 1000 || 0));
}
const heading = () => placementFor(state().modelPlacement, 'house').rotation;
const key = () => `ifc-lite:placements:v1:${placementFrameKey(state())}`;
const savedHouse = () => (JSON.parse(localStorage.getItem(key()) ?? '{"models":[]}') as PlacementManifest).models.find((one) => one.sourceContentHash === 'house');
const turn = async (angle: number, pivot = PIVOT) => { state().setModelRotation(['house'], { angle, pivot }); await wait(); };
const notices = () => getToasts().map(({ message }) => message);
/** Turn the house beside the far model, which saves it. Returns its corners unturned and turned. */
async function saveHeading() {
  await open('house', 'far');
  const plain = corners();
  assert.deepEqual(plain, [[0, 0], [3, 0], [3, 1]]);
  await turn(QUARTER);
  return { plain, turned: corners() };
}
/** Change what is saved for the house and the far model, as an earlier viewer or the user would have left it. */
function rewrite(change: Partial<PlacementManifestEntry>) {
  const manifest = JSON.parse(localStorage.getItem(key()) ?? '') as PlacementManifest;
  localStorage.setItem(key(), JSON.stringify({ ...manifest, models: manifest.models.map((one) => one.sourceContentHash === 'house' ? { ...one, ...change } : one) }));
}

for (const pause of [false, true]) for (const [name, rounds] of [
  ['the house first', ['house', 'house', 'house']], ['the far model first', ['far', 'far', 'far']], ['in changing order', ['house', 'far', 'house']],
] as const) {
  it(`#14889 a turned house stands where it was turned every time it is opened again, ${name}${pause ? ', with a pause before it is moved' : ''}`, async () => {
    if (pause) beforeConverged = () => wait(10);
    const { turned } = await saveHeading();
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

it('#14889 a heading the house has in its own frame is saved for the far one with its point in that frame, before the house is moved', async () => {
  await open('house');
  await turn(QUARTER, [4.1, 0.3, 0.2]);
  let early: PlacementManifestEntry | undefined;
  beforeConverged = async () => { await wait(); early = savedHouse(); assert.equal(state().models.get('house')?.geometryResult?.coordinateInfo.wasmRtcOffset, undefined); };
  assert.equal(await federation.addModel(new File(['far'], 'far.ifc'), { modelId: 'far', loadedAt: 2 }), 'far');
  await wait();
  assert.deepEqual(early?.rotation, { angle: QUARTER, pivot: PIVOT });
  assert.deepEqual(savedHouse()?.rotation, early?.rotation);
  assert.deepEqual(corners(), [[4.4, -3.8], [4.4, -0.8], [3.4, -0.8]]);
});

for (const first of ['house', 'far'] as const) for (const times of [1, 2, 3]) {
  it(`#14889 a heading an earlier viewer saved about a point shifted ${times} times is not applied, and the user is told (${first} opened first)`, async () => {
    const { plain, turned } = await saveHeading(), other = first === 'house' ? 'far' : 'house';
    rewrite({ translation: [5, 0, 0], locked: true, rotation: { angle: QUARTER, pivot: [PIVOT[0] - times * FAR.x, PIVOT[1] - times * FAR.y, PIVOT[2] - times * FAR.z] } });
    await open(first, other);
    assert.deepEqual(corners(), plain);
    const { translation, locked, rotation } = placementFor(state().modelPlacement, 'house');
    assert.deepEqual([translation, locked, rotation.angle], [[5, 0, 0], true, 0], 'the rest of its place stays');
    assert.deepEqual(notices(), [t('notices.placement.headingNotApplied', { model: 'house' })]);

    state().setModelPositionLocked('house', false);
    state().resetModelTranslations(['house']);
    await turn(QUARTER);
    await open(first, other);
    assert.deepEqual(corners(), turned, 'turned again, it stays');
  });
}

for (const [name, pivot, translation] of [
  ['the centre of a group 900 m away', [PIVOT[0] - 700, PIVOT[1] - 550, 0]],
  ['the far model itself', [1.5, 0.5, 0]],
  ['a point half way between the two', [PIVOT[0] / 2, PIVOT[1] / 2, 0]],
  ['a point typed in the coordinates of the map', [FAR.x, FAR.y, 0]],
  ['a point 200 km away on the other side', [PIVOT[0] - 180_000, PIVOT[1] - 90_000, 0]],
  // A quarter turn about the shifted point, and the move that brings the house back.
  ['a shifted point, and the house moved back by hand', [PIVOT[0] - FAR.x, PIVOT[1] - FAR.y, 0], [FAR.x + FAR.y, FAR.y - FAR.x, 0]],
] as Array<[string, [number, number, number], [number, number, number]?]>) {
  it(`#14889 a heading saved about ${name} is applied as it is`, async () => {
    await saveHeading();
    rewrite({ rotation: { angle: QUARTER, pivot }, ...(translation ? { translation } : {}) });
    for (const ids of [['house', 'far'], ['far', 'house']] as const) {
      await open(...ids);
      const { angle, pivot: now } = heading();
      assert.deepEqual([angle, now.map((value) => Math.round(value * 1e6))], [QUARTER, pivot.map((value) => Math.round(value * 1e6))]);
      assert.deepEqual(notices(), []);
    }
  });
}

// Last: a model id that ever had instanced shapes counts as having them for good.
it('#14889 a house that cannot be moved onto the shared frame keeps its heading about the point it was turned about', async () => {
  noteInstancedShardModel('house');
  await open('house', 'far');
  assert.equal(state().models.get('house')?.geometryResult?.coordinateInfo.wasmRtcOffset, undefined);
  await turn(QUARTER, [4.1, 0.3, 0.2]);
  const turned = corners();
  for (let round = 0; round < 3; round++) {
    await open('house', 'far');
    assert.deepEqual(corners(), turned);
    assert.deepEqual(heading().pivot, [4.1, 0.3, 0.2]);
    assert.deepEqual(savedHouse()?.rotation?.pivot, [4.1, 0.3, 0.2]);
  }
});
