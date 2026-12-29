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
import { StepExporter } from '@ifc-lite/export';
import { IfcParser } from '@ifc-lite/parser';
import { setWallOffset } from '@/components/viewer/model-inspector/wall-constraint-edits';
import { getToasts } from '@/components/ui/toast-store';
import { resolve } from '@/i18n/registry';
import { authoringGhosts } from '@/lib/actions/model-authoring-ghost';
import { parseModelAuthoringBatch } from '@/lib/actions/model-authoring';
import { previewModelAuthoring } from '@/lib/actions/model-authoring-preview';
import { composeWorldPlacement } from '@/lib/compare/worldPlacement';
import { commitElementAlignment, commitElementTransform } from '@/lib/element-transform/commit';
import { planElementTransform } from '@/lib/element-transform/plan';
import { ELEMENT_MOVE } from '@/lib/commands/modeling/commands/element-move';
import { readTransformSelection, transformedGhosts } from '@/lib/commands/modeling/commands/element-transform-shared';
import { buildStoreyWorkplane, isWorkplane } from '@/lib/commands/modeling/workplane';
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
async function savedPlacementX(ids: readonly number[]): Promise<number[]> {
  const { dataStore, view } = target();
  const { content } = new StepExporter(dataStore, view).export({ schema: 'IFC4', applyMutations: true });
  const saved = await new IfcParser().parseColumnar(new Uint8Array(content).buffer, { disableWorkerScan: true });
  return ids.map((id) => composeWorldPlacement(saved, id)![3]);
}

const missing = (ids: Iterable<number>, wanted: readonly number[]) => { const has = new Set(ids); return wanted.filter((id) => !has.has(id)).map((id) => NAMES.get(id)); };

afterEach(() => { setRemeshClientFactory(null); state().clearPendingMeshTranslations(); });

it('what stands on a moved or turned wall is meshed again with it, and nothing else (#14992)', async () => {
  await seed();
  const { dataStore, view } = target(), affected = expandAffectedSet(dataStore, view, [WALL], 'hostsChanged');
  assert.deepEqual(missing(affected, [WALL, ...ON_WALL]), []);
  assert.equal(affected.has(CHAIR), false);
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

it('Align moves placement-only dependents of the wall in saved IFC and remeshes them (#14992)', async () => {
  await seed();
  const ids = [WALL, WINDOW, HANDLE, SHELF, CHAIR];
  const before = await savedPlacementX(ids);
  const plane = buildStoreyWorkplane(state(), WALL_MODEL, 40, 0);
  assert.ok(isWorkplane(plane));
  const result = commitElementAlignment({ api: useViewerStore, modelId: WALL_MODEL, storeyId: 40, workplane: plane,
    batchId: newMutationBatchId(), get store() { return state(); } }, WALL_MODEL, { reference: CHAIR, targets: [WALL], mode: 'left' }, new Map([
    [WALL, { min: [2, 1], max: [6, 2], z0: 0, z1: 3 }], [CHAIR, { min: [4, 4], max: [5, 5], z0: 0, z1: 1 }],
  ]), plane);
  assert.deepEqual(missing(result.remesh, [WALL, ...ON_WALL]), []);
  assert.ok(!result.remesh.includes(CHAIR));
  assert.deepEqual(await savedPlacementX(ids), before.map((x, index) => x + (ids[index] === CHAIR ? 0 : 2)));
});

it('the Move command writes a wall and what stands on it once when both are selected (#14992)', async () => {
  await seed();
  const plan = planElementTransform({ ...target(), selected: [WALL, WINDOW, SHELF, HANDLE], storeyOf: () => 40 });
  // The door fills an opening of the wall but stands on the storey, so the command writes it too.
  assert.deepEqual(plan.roots.map((root) => root.expressId).sort((a, b) => a - b), [WALL, DOOR]);
});

// Put the wall below a carrier and place the second filling on its opening
// too. In the original fixture that door stands independently on the storey.
const CARRIER = 180;
function underCarrier(step: string, kind: 'assembly' | 'slab'): string {
  const product = kind === 'assembly'
    ? "IFCELEMENTASSEMBLY('2cUkl32yn9qRSPvBJVy180',$,'Frame',$,$,#181,$,$,$,.NOTDEFINED.)"
    : "IFCSLAB('2cUkl32yn9qRSPvBJVy180',$,'Floor',$,$,#181,#80,$,.FLOOR.)";
  return step.replace('#50,#110', '#180,#50,#110')
    .replace('#51=IFCLOCALPLACEMENT(#41,', '#51=IFCLOCALPLACEMENT(#181,')
    .replace('#161=IFCLOCALPLACEMENT(#41,', '#161=IFCLOCALPLACEMENT(#151,')
    .replace('ENDSEC;\nEND-ISO', `#180=${product};
#181=IFCLOCALPLACEMENT(#41,#182);
#182=IFCAXIS2PLACEMENT3D(#183,$,$);
#183=IFCCARTESIANPOINT((1.,0.,0.));
ENDSEC;\nEND-ISO`);
}

const wallChain = [WALL, WINDOW, HANDLE, SHELF];
const carriedChain = [CARRIER, ...wallChain, OPENING, 150, DOOR];
const moveCases: { selected: number[]; ids: number[]; fixed: number[]; carrier?: 'assembly' | 'slab' }[] = [
  ...[[WALL], [WINDOW, WALL], [WALL, WINDOW]].map(selected => ({ selected, ids: wallChain, fixed: [CHAIR] })),
  { selected: [WINDOW], ids: [OPENING, WINDOW, HANDLE], fixed: [WALL, SHELF, DOOR, CHAIR] },
  { selected: [CARRIER], ids: carriedChain, fixed: [CHAIR], carrier: 'assembly' },
  { selected: [CARRIER], ids: carriedChain, fixed: [CHAIR], carrier: 'slab' },
  { selected: [WINDOW, CARRIER], ids: carriedChain, fixed: [CHAIR], carrier: 'assembly' },
];
for (const { selected, ids, fixed, carrier } of moveCases) {
  it(`Move preview agrees with the saved placements through undo and redo for ${selected} ${carrier ?? 'on storey'} (#14992)`, async () => {
    await seed(step => carrier ? underCarrier(step, carrier) : step);
    const plane = buildStoreyWorkplane(state(), WALL_MODEL, 40, 0);
    assert.ok(isWorkplane(plane));
    const position = () => savedPlacementX([...ids, ...fixed]);
    const before = await position();
    const { models } = state(), model = models.get(WALL_MODEL)!, geometry = model.geometryResult!;
    const globalId = (id: number) => toGlobalIdFromModels(models, WALL_MODEL, id);
    // Anchor each mesh's first vertex at its original placement along the move axis.
    const template = geometry.meshes[0];
    const meshes = [...ids, ...fixed].map((id, i) => ({
      ...template, expressId: globalId(id),
      positions: template.positions.map((v, j) => j % 3 === 0 ? v - template.positions[0] + before[i] : v),
    }));
    const geometryResult = { ...geometry, meshes };
    useViewerStore.setState({
      models: new Map(models).set(WALL_MODEL, { ...model, geometryResult }), geometryResult,
      selectedEntityId: globalId(selected.at(-1)!), selectedEntityIds: new Set(selected.map(globalId)),
    });
    const { selection } = ELEMENT_MOVE.init({ get: state, modelId: WALL_MODEL, storeyId: 40, workplane: plane });
    assert.ok(selection);
    assert.equal(selection.refusal, null);
    assert.deepEqual(selection.ids, selected);
    const op = { kind: 'move' as const, from: plane.localToRender([0, 0, 0]), to: plane.localToRender([1, 0, 0]) };
    const ghosts = transformedGhosts(state(), selection, op, plane.plane.normal, -1);
    const preview = ghosts.map(mesh => mesh.positions[0]);
    const result = commitElementTransform(
      { api: useViewerStore, modelId: WALL_MODEL, storeyId: 40, workplane: plane, batchId: newMutationBatchId(), get store() { return state(); } },
      WALL_MODEL, selection.ids, op,
    );
    for (const id of ids) assert.equal(selection.movedGlobalIds.filter(value => value === globalId(id)).length, 1);
    for (const id of fixed) assert.ok(!selection.movedGlobalIds.includes(globalId(id)));
    assert.deepEqual(preview, before.slice(0, ids.length).map(x => x + 1));
    const expected = [...preview, ...before.slice(ids.length)];
    assert.deepEqual(await position(), expected, 'saved placements match the preview and unrelated placements stay put');
    assert.deepEqual(missing(result.remesh, ids), []);
    if (selected.length === 1 && selected[0] === WINDOW) {
      const { dataStore, view } = target();
      assert.ok(expandAffectedSet(dataStore, view, result.remesh, 'shape').has(WALL), 'recut the stationary wall');
    }
    state().undo(WALL_MODEL);
    assert.deepEqual(await position(), before, 'Undo restores the complete chain');
    state().redo(WALL_MODEL);
    assert.deepEqual(await position(), expected, 'Redo reproduces the preview');
  });
}

it('Move honours a filling reassigned to a separate placement after load (#14992)', async () => {
  await seed(step => underCarrier(step, 'assembly'));
  const { dataStore, view } = target();
  // The source places both fillings below the wall. The effective second
  // filling now stands on the storey, beyond the assembly's placement chain.
  new StoreEditor(dataStore, view).setPositionalAttribute(173, 5, `#${CHAIR}`);
  const plane = buildStoreyWorkplane(state(), WALL_MODEL, 40, 0);
  assert.ok(isWorkplane(plane));
  const ids = [...carriedChain, CHAIR];
  const before = await savedPlacementX(ids);
  assert.throws(() => commitElementTransform(
    { api: useViewerStore, modelId: WALL_MODEL, storeyId: 40, workplane: plane, batchId: newMutationBatchId(), get store() { return state(); } },
    WALL_MODEL, [CARRIER], { kind: 'move', from: plane.localToRender([0, 0, 0]), to: plane.localToRender([1, 0, 0]) },
  ), /shared occurrences/);
  assert.deepEqual(await savedPlacementX(ids), before);
});

it('reading a selection for transform handles does not scan the source placement graph (#14992)', async t => {
  await seed();
  const id = toGlobalIdFromModels(state().models, WALL_MODEL, WINDOW);
  useViewerStore.setState({ selectedEntityId: id, selectedEntityIds: new Set([id]) });
  const index = target().dataStore.entityIndex.byId;
  const walk = t.mock.method(index, Symbol.iterator);
  assert.deepEqual(readTransformSelection(state())?.ids, [WINDOW]);
  assert.equal(walk.mock.callCount(), 0);
  assert.ok(readTransformSelection(state(), 'move')?.movedGlobalIds.includes(toGlobalIdFromModels(state().models, WALL_MODEL, HANDLE)));
  assert.ok(walk.mock.callCount() > 0, 'the cold command exercises the instrumented index');
});

it('Move refuses a chair sharing the wall placement itself, without writing either product (#14992)', async () => {
  await seed(step => step.replace('#141,#80', '#51,#80'));
  const plane = buildStoreyWorkplane(state(), WALL_MODEL, 40, 0);
  assert.ok(isWorkplane(plane));
  const before = await savedPlacementX([WALL, CHAIR]);
  assert.equal(before[0], before[1]);
  assert.throws(() => commitElementTransform(
    { api: useViewerStore, modelId: WALL_MODEL, storeyId: 40, workplane: plane, batchId: newMutationBatchId(), get store() { return state(); } },
    WALL_MODEL, [WALL], { kind: 'move', from: plane.localToRender([0, 0, 0]), to: plane.localToRender([1, 0, 0]) },
  ), /shared occurrences/);
  assert.deepEqual(await savedPlacementX([WALL, CHAIR]), before);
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

it('Delete preview leaves the placement-only shelf out of the removal ghost (#14992)', async () => {
  await seedRectangleWall(WALL_UNITS[0].unit, 1, (step) => {
    const shelf = withHostedElements(1)(step).match(/^#13[0-3]=.+$/gm)!;
    return step.replace('(#50),#40);', '(#50,#130),#40);')
      .replace('ENDSEC;\nEND-ISO', `${shelf.join('\n')}\nENDSEC;\nEND-ISO`);
  });
  const { models } = state(), model = models.get(WALL_MODEL)!, geometry = model.geometryResult!;
  const wall = geometry.meshes[0];
  const meshes = [wall, { ...wall, expressId: SHELF, positions: wall.positions.map((x) => x + 20) }];
  const geometryResult = { ...geometry, meshes };
  useViewerStore.setState({ models: new Map(models).set(WALL_MODEL, { ...model, geometryResult }), geometryResult, editEnabled: true });
  const { dataStore } = target();
  const targetId = { globalId: dataStore.entities.getGlobalId(WALL), ifcClass: 'IfcWall', name: dataStore.entities.getName(WALL) };
  const batch = parseModelAuthoringBatch(JSON.stringify({ version: 1, kind: 'model.authoring', units: 'm',
    frame: 'storey-local', title: 'Remove wall', operations: [{ op: 'element.delete', target: targetId }] }));
  const preview = previewModelAuthoring(state(), batch);
  assert.equal(preview.rows[0].status, 'ready');
  assert.equal(authoringGhosts(state(), preview).length, 1, 'only the wall is painted as deleted');
});
