/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15013: whoever reads released shapes completes the stored copies that are still open. The app releases a model, and
 * another one joins or an element is made in it. Nothing here seals a stored copy, as nothing in the app does then.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it, type TestContext } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { gatherReleasedElements } from '@/lib/clash/clash-released-shapes';
import { liveDrawingGeometry } from '@/lib/drawing/drawing-geometry-context';
import { useViewerStore, type FederatedModel } from '@/store';
import { FLAT, INSTANCED, SECOND, addMesh, addSecond, at, cleanUp, load, move, storeOf, triangle } from '@/test/moved-shapes-fixture';
import { withInstancedMeshes, withReleasedExportGeometry } from '@/utils/instancedExport';
import { getPlacementBoundsRevision } from '@/lib/model-placement/bounds-revision';
import { noteSceneGeometry } from '@/lib/released-mesh-provenance';
import { rebuildReleasedScene } from './released-device-recovery';
import { withCutGeometry } from './cut-readback';
import { feedReadbackAt } from './readback-measure';
import { sceneGeometryReleased } from './scene-released';

afterEach(cleanUp);

type Places = Record<number, number[]>;
const places = (meshes: readonly MeshData[]): Places => Object.fromEntries(meshes.map((mesh) => [mesh.expressId, at(mesh)]));
const allMeshes = () => [...useViewerStore.getState().models.values()].flatMap(({ geometryResult }) => geometryResult!.meshes);

async function drawn(meshes = allMeshes()): Promise<Places> {
  const shapes: MeshData[] = [], drawing = await liveDrawingGeometry(meshes, () => true);
  for await (const batch of drawing.source(() => true, { instanced: true }).pass('geometry')) shapes.push(...batch);
  return places(shapes);
}

const exported = async ({ id, idOffset }: FederatedModel): Promise<Places> => places((await withReleasedExportGeometry((context) =>
  withInstancedMeshes(useViewerStore.getState().models.get(id)!.geometryResult!, { modelId: id, idOffset: idOffset ?? 0, maxExpressId: 9 }, context), [id])).meshes);

/** The app released the first model, the second one joined, and the scene drew the first one again: that ends with a release of the whole scene. */
async function secondJoined(t: TestContext, loadState?: FederatedModel['loadState']) {
  const loaded = await load(t, 0, undefined, true);
  Object.assign(loaded.model, { ifcDataStore: await storeOf(FLAT, INSTANCED) });
  await loaded.release();
  const second = await addSecond(loaded, loadState);
  loaded.scene.releaseGeometryData();
  assert.ok(sceneGeometryReleased(loaded.renderer), 'setup: no shape of the scene is in memory');
  assert.equal(second.geometryResult!.meshes[0].positions.length, 9, 'setup: the list of the second model still is');
  return { ...loaded, second, complete: () => loaded.tap.status().find(({ modelId }) => modelId === second.id)!.complete };
}

const FIRST_PLACES: Places = { [FLAT]: [0, 0, 0], [INSTANCED]: [0, 0, 0] };
const SECOND_PLACES: Places = { [SECOND + FLAT]: [0, 0, 0], [SECOND + INSTANCED]: [3, 0, 0] };

it('#15013 a drawing has both models after a second one joined a released one', { timeout: 30_000 }, async (t) => {
  await secondJoined(t);
  assert.deepEqual(await drawn(), { ...FIRST_PLACES, ...SECOND_PLACES });
});

it('#15013 a drawing has the second model while the released one is hidden', { timeout: 30_000 }, async (t) => {
  const { model, second } = await secondJoined(t);
  useViewerStore.setState((state) => ({ models: new Map([...state.models].map(([id, m]) => [id, id === model.id ? { ...m, visible: false } : m])) }));
  assert.deepEqual(await drawn(second.geometryResult!.meshes), SECOND_PLACES);
});

it('#15013 an export has a model that joined a released one', { timeout: 30_000 }, async (t) => {
  const { second } = await secondJoined(t);
  assert.deepEqual(await exported(second), SECOND_PLACES);
});

it('#15013 a clash run has a model that joined a released one', { timeout: 30_000 }, async (t) => {
  await secondJoined(t);
  const { elements } = await gatherReleasedElements();
  const xOf = (id: number) => elements.filter(({ ref }) => ref === id).map(({ positions }) => Math.round(positions[0])).sort();
  assert.deepEqual({ flat: xOf(FLAT), instanced: xOf(INSTANCED) }, { flat: [0, 0], instanced: [0, 3] });
});

it('#15013 the measure tool meets a shape of a model that joined a released one', { timeout: 30_000 }, async (t) => {
  const { renderer } = await secondJoined(t);
  const fed: MeshData[] = [];
  Object.assign(renderer, { getPickGeometryRevision: () => 0, pick: async () => ({ expressId: SECOND + INSTANCED, modelIndex: 1 }),
    setReadbackRaycastMeshes: (meshes: readonly MeshData[] | null) => { fed.splice(0, fed.length, ...meshes ?? []); } });
  assert.equal(await feedReadbackAt(renderer, 0, 0, {}), 'fed');
  assert.deepEqual(places(fed), { [SECOND + INSTANCED]: [3, 0, 0] });
});

it('#15013 the measure tool meets a moved flat shape of a resident model beside a released one', { timeout: 30_000 }, async (t) => {
  const { renderer, second } = await secondJoined(t);
  assert.deepEqual(await drawn(), { ...FIRST_PLACES, ...SECOND_PLACES });
  assert.equal(second.geometryResult!.meshes[0].positions.length, 9, 'setup: the second model still keeps its flat shape in memory');
  await move([[SECOND + FLAT, [4, 0, 0]]]);
  const fed: MeshData[] = [];
  Object.assign(renderer, { getPickGeometryRevision: () => 0, pick: async () => ({ expressId: SECOND + FLAT, modelIndex: 1 }),
    setReadbackRaycastMeshes: (meshes: readonly MeshData[] | null) => { fed.splice(0, fed.length, ...meshes ?? []); } });
  assert.equal(await feedReadbackAt(renderer, 0, 0, {}), 'fed');
  assert.deepEqual(places(fed), { [SECOND + FLAT]: [4, 0, 0] });
});

it('#15013 a concurrent drawing refreshes state after waiting for another reader to complete an open copy', { timeout: 30_000 }, async (t) => {
  const { second } = await secondJoined(t);
  const first = drawn(), other = drawn();
  // Both read state before their first await; hiding the second model while they wait must show up in both drawings.
  useViewerStore.setState((state) => ({ models: new Map([...state.models].map(([id, m]) => [id, id === second.id ? { ...m, visible: false } : m])) }));
  const [a, b] = await Promise.all([first, other]);
  const expected: Places = { ...FIRST_PLACES, [SECOND + FLAT]: [0, 0, 0] };
  assert.deepEqual(a, expected);
  assert.deepEqual(b, expected);
});

const readers: Record<string, (model: FederatedModel) => Promise<Places>> = {
  exported, drawn: () => drawn(), cut: () => withCutGeometry(allMeshes(), { axis: 'y', position: 0.5 }, 0, async (meshes) => places(meshes)),
};
for (const [reader, read] of Object.entries(readers)) {
  it(`#15013 an element made in a released model is ${reader} with it`, { timeout: 30_000 }, async (t) => {
    const MADE = 5, loaded = await load(t, 0, undefined, true);
    Object.assign(loaded.model, { ifcDataStore: await storeOf(FLAT, INSTANCED) });
    await loaded.release();
    await addMesh(loaded, triangle(MADE));
    // A cut is one of the ordinary meshes alone.
    const { [INSTANCED]: repeated, ...ordinary } = FIRST_PLACES;
    assert.deepEqual(await read(loaded.model), { ...ordinary, ...(reader === 'cut' ? {} : { [INSTANCED]: repeated }), [MADE]: [0, 0, 0] });
  });
}

it('#15013 the copy of a model that is still loading is left open', { timeout: 30_000 }, async (t) => {
  const { second, complete } = await secondJoined(t, 'streaming-geometry');
  await assert.rejects(drawn(), /incomplete/);
  assert.equal(complete(), false, 'every batch after a seal would store it from the start');
  useViewerStore.setState((state) => ({ models: new Map([...state.models].map(([id, m]) => [id, id === second.id ? { ...m, loadState: 'complete' as const } : m])) }));
  assert.deepEqual(await drawn(), { ...FIRST_PLACES, ...SECOND_PLACES });
  assert.equal(complete(), true);
});

it('#15013 device recovery of a released model refreshes placement bounds only when current', { timeout: 30_000 }, async (t) => {
  const loaded = await load(t, 0, undefined, true);
  await loaded.release();
  noteSceneGeometry(loaded.model.geometryResult!.meshes);
  t.after(() => noteSceneGeometry(undefined));
  const staleBefore = getPlacementBoundsRevision();
  assert.equal(await rebuildReleasedScene({ device: loaded.renderer.getGPUDevice()!, pipeline: {}, scene: loaded.scene, instancedModelIndices: new Set([0]), isCurrent: () => false, requestRender() {} } as never), false);
  assert.equal(getPlacementBoundsRevision(), staleBefore, 'stale device recovery must not publish bounds');
  const before = getPlacementBoundsRevision();
  await loaded.loseDevice(() => {});
  assert.equal(getPlacementBoundsRevision(), before + 1);
});
