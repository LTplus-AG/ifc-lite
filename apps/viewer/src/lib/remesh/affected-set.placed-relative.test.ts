/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An element that is meshed again because it was moved or turned takes along
 * everything the file places relative to it, not only doors and windows in its
 * openings (#14992).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import type { RemeshRequest, RemeshResult } from '@ifc-lite/geometry/remesh';
import { getToasts } from '@/components/ui/toast-store';
import { resolve } from '@/i18n/registry';
import { commitElementAlignment } from '@/lib/element-transform/commit';
import { planElementTransform } from '@/lib/element-transform/plan';
import { buildStoreyWorkplane, isWorkplane } from '@/lib/commands/modeling/workplane';
import { whenSceneSettled } from '@/lib/scene-settled';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { newMutationBatchId } from '@/store/slices/mutation-batch-tags';
import { WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { CHAIR, DOOR, HANDLE, NAMES, ON_WALL, OPENING, SHELF, WALL, WINDOW, withHostedElements } from '@/test/hosted-on-wall-fixture';
import { expandAffectedSet } from './affected-set';
import { requestRemesh, setRemeshClientFactory } from './remesh-service';

const state = () => useViewerStore.getState();
const seed = (rewrite: (step: string) => string = (step) => step) =>
  seedRectangleWall(WALL_UNITS[0].unit, 1, (step) => rewrite(withHostedElements(1)(step)));
const target = () => ({ dataStore: state().models.get(WALL_MODEL)!.ifcDataStore!, view: state().mutationViews.get(WALL_MODEL)! });
const missing = (ids: Iterable<number>, wanted: readonly number[]) => { const has = new Set(ids); return wanted.filter((id) => !has.has(id)).map((id) => NAMES.get(id)); };

afterEach(() => { setRemeshClientFactory(null); state().clearPendingMeshTranslations(); });

it('what stands on a moved or turned wall is meshed again with it, and nothing else (#14992)', async () => {
  await seed();
  const { dataStore, view } = target(), affected = expandAffectedSet(dataStore, view, [WALL], 'hostsChanged');
  assert.deepEqual(missing(affected, [WALL, ...ON_WALL]), []);
  assert.equal(affected.has(CHAIR), false);
});

it('the Move command writes a wall and what stands on it once when both are selected (#14992)', async () => {
  await seed();
  const plan = planElementTransform({ ...target(), selected: [WALL, WINDOW, SHELF, HANDLE], storeyOf: () => 40 });
  // The door fills an opening of the wall but stands on the storey, so the command writes it too.
  assert.deepEqual(plan.roots.map((root) => root.expressId).sort((a, b) => a - b), [WALL, DOOR]);
});

it('what stands on a moved slab is meshed again with it (#14992)', async () => {
  await seed((step) => step.replace('IFCWALL(', 'IFCSLAB(').replace('.STANDARD.)', '.FLOOR.)'));
  const asked: number[] = [];
  setRemeshClientFactory(async () => ({ alive: true, setConfig: () => {}, dispose: () => {},
    styleWire: async () => ({ styleIds: new Uint32Array(), styleColors: new Uint8Array(),
      materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array() }),
    remesh: async (request: RemeshRequest): Promise<RemeshResult> => { asked.push(...request.targets); return { meshes: [], csgFailures: 0, ms: { prepass: 0, produce: 0 } }; } }));
  assert.ok(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const moved = [...(state().pendingMeshTranslations?.keys() ?? [])].map((id) => id - state().models.get(WALL_MODEL)!.idOffset);
  assert.deepEqual(missing([...asked, ...moved], [WALL, ...ON_WALL]), []);
});

function usePartialGeometry() {
  const { models } = state(), model = models.get(WALL_MODEL)!, geometry = model.geometryResult!;
  const [wall] = geometry.meshes;
  const global = (id: number) => toGlobalIdFromModels(models, WALL_MODEL, id);
  const window = { ...wall, expressId: global(WINDOW), ifcType: 'IfcWindow' };
  const shelf = { ...wall, expressId: global(SHELF), ifcType: 'IfcFurniture',
    entityIds: Uint32Array.of(global(SHELF), global(SHELF), global(CHAIR), global(CHAIR)) };
  const geometryResult = { ...geometry, meshes: [wall, window, shelf] };
  useViewerStore.setState({ models: new Map(models).set(WALL_MODEL, { ...model, geometryResult }), geometryResult });
  const targets: number[] = [];
  setRemeshClientFactory(async () => ({ alive: true, setConfig: () => {}, dispose: () => {},
    styleWire: async () => ({ styleIds: new Uint32Array(), styleColors: new Uint8Array(),
      materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array() }),
    remesh: async (request: RemeshRequest): Promise<RemeshResult> => {
      targets.push(...request.targets);
      const positions = Float32Array.from(wall.positions, (value, i) => i % 3 === 0 ? value + 1 : value);
      return { meshes: [{ ...wall, expressId: WALL, positions }], csgFailures: 0, ms: { prepass: 0, produce: 0 } };
    } }));
  const before = Math.max(-1, ...getToasts().map(({ seq }) => seq));
  const messages = () => getToasts().filter(({ seq }) => seq > before).map(({ message }) => message);
  return { targets, messages, initialX: wall.positions[0] };
}

it('a partially failed turn reports both the merged part and the missing replacement (#14992)', async () => {
  await seed();
  const { targets, messages } = usePartialGeometry();
  assert.equal((await requestRemesh(state, WALL_MODEL, [WALL], 'turned')).status, 'applied');
  assert.ok(targets.includes(WINDOW) && !targets.includes(SHELF));
  assert.deepEqual(new Set(messages()), new Set([resolve('remesh.refused.colourMerged'), resolve('remesh.refused.unreadable')]));
});

it('a colour-merged dependent does not block a moved slab or its readable dependents (#14992)', async () => {
  await seed((step) => step.replace('IFCWALL(', 'IFCSLAB(').replace('.STANDARD.)', '.FLOOR.)'));
  const { targets, initialX } = usePartialGeometry();
  assert.ok(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok);
  assert.equal(await whenSceneSettled(() => true, 1_000), true);
  assert.ok(targets.includes(WALL) && targets.includes(WINDOW) && !targets.includes(SHELF));
  const meshes = state().models.get(WALL_MODEL)!.geometryResult!.meshes;
  assert.equal(meshes.find((mesh) => mesh.expressId === WALL)?.positions[0], initialX + 1);
});

it('Align remeshes placement-only dependents of the moved wall (#14992)', async () => {
  await seed();
  const plane = buildStoreyWorkplane(state(), WALL_MODEL, 40, 0);
  assert.ok(isWorkplane(plane));
  const result = commitElementAlignment({ api: useViewerStore, modelId: WALL_MODEL, storeyId: 40, workplane: plane,
    batchId: newMutationBatchId(), get store() { return state(); } }, WALL_MODEL, { reference: CHAIR, targets: [WALL], mode: 'left' }, new Map([
    [WALL, { min: [2, 1], max: [6, 2], z0: 0, z1: 3 }], [CHAIR, { min: [4, 4], max: [5, 5], z0: 0, z1: 1 }],
  ]), plane);
  assert.deepEqual(missing(result.remesh, [WALL, ...ON_WALL]), []);
  assert.ok(!result.remesh.includes(CHAIR));
});

it('cyclic and broken placement links terminate without carrying unrelated products (#14992)', async () => {
  await seed((step) => step.replace('#51=IFCLOCALPLACEMENT(#41,', '#51=IFCLOCALPLACEMENT(#121,')
    .replace('#131=IFCLOCALPLACEMENT(#51,', '#131=IFCLOCALPLACEMENT(#999999,'));
  const { dataStore, view } = target(), carried = expandAffectedSet(dataStore, view, [WALL], 'hostsChanged');
  assert.deepEqual(missing(carried, [OPENING, WINDOW, HANDLE]), []);
  for (const id of [CHAIR, SHELF]) assert.ok(!carried.has(id), NAMES.get(id));
});

it('a deleted product stays out, but a live window still follows its deleted opening’s placement (#14992)', async () => {
  await seed();
  const { dataStore, view } = target();
  assert.ok(view.deleteEntity(SHELF));
  assert.ok(view.deleteEntity(OPENING));
  const carried = expandAffectedSet(dataStore, view, [WALL], 'hostsChanged');
  assert.deepEqual(missing(carried, [WINDOW, HANDLE]), []);
  assert.ok(!carried.has(SHELF) && !carried.has(OPENING));
});
