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
import { addSlabToStore, setTopConstraintInStore } from '@ifc-lite/create';
import { StoreEditor } from '@ifc-lite/mutations';
import { setWallOffset } from '@/components/viewer/model-inspector/wall-constraint-edits';
import { getToasts } from '@/components/ui/toast-store';
import { resolve } from '@/i18n/registry';
import { planElementTransform } from '@/lib/element-transform/plan';
import { whenSceneSettled } from '@/lib/scene-settled';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { newMutationBatchId } from '@/store/slices/mutation-batch-tags';
import { WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { installScriptedMesher } from '@/test/scripted-mesher';
import { CHAIR, DOOR, HANDLE, NAMES, ON_WALL, OPENING, SHELF, WALL, WINDOW, withHostedElements } from '@/test/hosted-on-wall-fixture';
import { resolveSpatialAnchor } from '../../../../../packages/create/src/in-store/resolve-anchor';
import { expandAffectedSet } from './affected-set';
import { requestRemesh, setRemeshClientFactory } from './remesh-service';
import { remeshAfterCommit } from './remesh-registry';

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

async function seedSlabs(shelfOnWall = false) {
  await seed((step) => {
    const independentBody = [...step.matchAll(/^#8[0-8]=.+$/gm)].map(([line]) => line.replace(/#(8[0-8])\b/g, '#8$1')).join('\n');
    return step.replace(/^(#50=.+),#80,/m, '$1,#880,').replace('ENDSEC;\nEND-ISO', `${independentBody}\nENDSEC;\nEND-ISO`)
      .replace(/^#17[01]=.*\n/gm, '').replace('#121=IFCLOCALPLACEMENT(#111,', '#121=IFCLOCALPLACEMENT(#51,');
  });
  const { dataStore, view } = target();
  const editor = new StoreEditor(dataStore, view);
  const anchor = resolveSpatialAnchor(dataStore, 40, view);
  const slab = (z: number) => addSlabToStore(editor, anchor, {
    Position: [0, 0, z], Width: 10, Depth: 8, Thickness: 0.3, ExtrudedDirection: [0, 0, -1],
  });
  const lower = slab(4), upper = slab(8);
  if (!shelfOnWall) editor.setPositionalAttribute(131, 0, `#${lower.placementId}`); // Shelf
  editor.setPositionalAttribute(141, 0, `#${upper.placementId}`); // Chair
  setTopConstraintInStore(dataStore, editor, WALL, { kind: 'slab', slabId: lower.slabId });
  useViewerStore.setState({ storeEditors: new Map([[WALL_MODEL, editor]]) });
  const { requests } = installScriptedMesher();
  return { lower: lower.slabId, upper: upper.slabId, requests };
}

it('a moved slab carries its shelf when the attached wall sorts first (#14992)', async () => {
  const { lower, requests } = await seedSlabs();
  assert.ok(WALL < lower);
  assert.ok(state().translateEntity(WALL_MODEL, lower, [0, 0, 1]).ok);
  assert.ok(await whenSceneSettled(() => true, 1_000));
  const ids = requests.flatMap(({ targets }) => [...targets]);
  assert.ok(ids.includes(WALL), 'the lower-ID wall refits to the slab');
  assert.ok(ids.includes(SHELF), 'the shelf follows the moved slab');
  assert.ok(!ids.includes(HANDLE), 'refitting the wall does not move its placement children');
});

it('undo and redo of two slab moves remesh the dependents of both slabs (#14992)', async () => {
  const { lower, upper, requests } = await seedSlabs();
  const batch = newMutationBatchId();
  for (const id of [lower, upper]) assert.ok(state().translateEntity(WALL_MODEL, id, [0, 0, 1], batch).ok);
  assert.ok(await whenSceneSettled(() => true, 1_000));
  for (const action of ['undo', 'redo'] as const) {
    requests.length = 0;
    state()[action](WALL_MODEL);
    assert.ok(await whenSceneSettled(() => true, 1_000));
    const ids = requests.flatMap(({ targets }) => [...targets]);
    assert.ok(ids.includes(SHELF) && ids.includes(CHAIR), `${action} carries the shelf and chair on both slabs`);
  }
});

for (const shapeFirst of [false, true]) {
  it(`undo and redo carry the shelf on a slab-bound wall when ${shapeFirst ? 'shape' : 'move'} is recorded first (#14992)`, async () => {
    const { requests } = await seedSlabs(true);
    if (shapeFirst) {
      const batch = newMutationBatchId();
      remeshAfterCommit(state, WALL_MODEL, batch, [WALL], 'shape');
      assert.ok(state().translateEntity(WALL_MODEL, WALL, [0, 0, 0.5], batch).ok);
    } else {
      assert.ok(setWallOffset(WALL_MODEL, WALL, 'base', 0.5), 'the inspector accepts the base offset');
    }
    assert.ok(await whenSceneSettled(() => true, 1_000));
    for (const action of ['undo', 'redo'] as const) {
      requests.length = 0;
      state()[action](WALL_MODEL);
      assert.ok(await whenSceneSettled(() => true, 1_000));
      const ids = requests.flatMap(({ targets }) => [...targets]);
      assert.ok(ids.includes(SHELF), `${action} carries the shelf even when a shape edit shares the batch`);
    }
  });
}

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

it('a merged shelf leaves the slab-bound wall and its readable dependent in the undo remesh (#14992)', async () => {
  await seedSlabs(true);
  const { targets } = usePartialGeometry();
  assert.ok(setWallOffset(WALL_MODEL, WALL, 'base', 0.5));
  assert.ok(await whenSceneSettled(() => true, 1_000));
  targets.length = 0;
  state().undo(WALL_MODEL);
  assert.ok(await whenSceneSettled(() => true, 1_000));
  assert.ok(targets.includes(WALL) && targets.includes(HANDLE) && !targets.includes(SHELF));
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
