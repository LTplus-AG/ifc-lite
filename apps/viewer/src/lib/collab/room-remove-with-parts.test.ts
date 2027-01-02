/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared-room behavior of `bim.store.removeWithParts` (#16138 Points 3 & 5):
 * - Owner with full STEP index removes a curtain wall and a session-created part
 *   with exactly one mirror call per deletion, rollback on refusal, and working
 *   room undo and redo.
 * - Joiner whose hydrated room model lacks a STEP entity index is refused before
 *   changing anything, in both preview and commit.
 */

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import * as collab from '@ifc-lite/collab';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import { useViewerStore } from '@/store';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';

const STOREY = '0storey000000000000000';
const CW = '0cwall0000000000000000';
const MULLION = '0mullion00000000000000';
const PANEL = '0panel0000000000000000';
const WALL = '0wall00000000000000000';
const ADDED_PART = '1panel0000000000000000';
const ADDED_REL = '1relagg000000000000000';

const MESHED_STEP = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));',
  '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#9=IFCUNITASSIGNMENT((#8));',
  '#20=IFCLOCALPLACEMENT($,#6);',
  `#30=IFCBUILDINGSTOREY('${STOREY}',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);`,
  "#40=IFCRELAGGREGATES('0relproj00000000000000',$,$,$,#1,(#30));",
  `#50=IFCCURTAINWALL('${CW}',$,'CW-1',$,$,#51,$,$,.NOTDEFINED.);`,
  '#51=IFCLOCALPLACEMENT(#20,#6);',
  `#60=IFCMEMBER('${MULLION}',$,'Mullion 1',$,$,#61,#80,$,.MULLION.);`,
  '#61=IFCLOCALPLACEMENT(#51,#6);',
  `#62=IFCPLATE('${PANEL}',$,'Panel 1',$,$,#63,#81,$,.CURTAIN_PANEL.);`,
  '#63=IFCLOCALPLACEMENT(#51,#6);',
  `#70=IFCWALL('${WALL}',$,'Wall 1',$,$,#71,#82,$,$);`,
  '#71=IFCLOCALPLACEMENT(#20,#6);',
  '#80=IFCPRODUCTDEFINITIONSHAPE($,$,(#84));',
  '#81=IFCPRODUCTDEFINITIONSHAPE($,$,(#84));',
  '#82=IFCPRODUCTDEFINITIONSHAPE($,$,(#84));',
  "#84=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#85));",
  '#85=IFCEXTRUDEDAREASOLID($,#6,$,1.);',
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#70),#30);",
  "#42=IFCRELAGGREGATES('0relcw0000000000000000',$,$,$,#50,(#60,#62));",
]);

function makeMesh(expressId: number): MeshData {
  return {
    expressId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]),
    normals: new Float32Array(9),
    indices: new Uint32Array([0, 1, 2]),
    color: [1, 1, 1, 1],
  } as MeshData;
}

function attachMeshes(modelId: string, expressIds: readonly number[]) {
  const meshes = expressIds.map(makeMesh);
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const geometryResult = {
    meshes,
    totalTriangles: meshes.length,
    totalVertices: 3 * meshes.length,
    coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false },
    instancedGeometryAabbs: new Map(),
  } as unknown as GeometryResult;
  const models = new Map(state().models);
  const model = models.get(modelId)!;
  models.set(modelId, { ...model, geometryResult });
  useViewerStore.setState({ models, geometryResult, hiddenEntities: new Set(), pendingMeshRemovals: null });
}

const drawnIds = (modelId: string) =>
  (state().models.get(modelId)!.geometryResult?.meshes ?? []).map((m) => m.expressId).sort((a, b) => a - b);

const STEP = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));',
  '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#9=IFCUNITASSIGNMENT((#8));',
  '#20=IFCLOCALPLACEMENT($,#6);',
  `#30=IFCBUILDINGSTOREY('${STOREY}',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);`,
  "#40=IFCRELAGGREGATES('0relproj00000000000000',$,$,$,#1,(#30));",
  `#50=IFCCURTAINWALL('${CW}',$,'CW-1',$,$,#51,$,$,.NOTDEFINED.);`,
  '#51=IFCLOCALPLACEMENT(#20,#6);',
  `#60=IFCMEMBER('${MULLION}',$,'Mullion 1',$,$,#61,$,$,.MULLION.);`,
  '#61=IFCLOCALPLACEMENT(#51,#6);',
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50),#30);",
  "#42=IFCRELAGGREGATES('0relcw0000000000000000',$,$,$,#50,(#60));",
]);

const state = () => useViewerStore.getState();

let mesher: ReturnType<typeof installScriptedMesher>;
beforeEach(() => { mesher = installScriptedMesher(() => []); });
afterEach(async () => { await settleRemesh(); mesher.restore(); leaveRoom(); });

describe('shared-room bim.store.removeWithParts (#16138 Points 3 & 5)', () => {
  it('mirrors each deletion once (including a room-created part), rolls back on refusal, and supports room undo/redo', async (t) => {
    const room = await joinRoom(STEP, { owner: true });
    const adapter = createStoreAdapter(useViewerStore);
    const cwId = room.id(CW);
    const mullionId = room.id(MULLION);

    // Create a new part and aggregate it under the curtain wall in the shared room.
    const addedPart = adapter.addEntity(room.modelId, {
      type: 'IfcPlate',
      attributes: [ADDED_PART, null, 'Added Panel', null, null, null, null, null, '.CURTAIN_PANEL.'],
    });
    const addedRel = adapter.addEntity(room.modelId, {
      type: 'IfcRelAggregates',
      attributes: [ADDED_REL, null, null, null, `#${cwId}`, [`#${addedPart.expressId}`]],
    });
    assert.equal(collab.hasEntity(room.doc, roomPath(ADDED_PART)), true);

    // Refusal rollback: if mirrorEntityRemove throws, neither local state nor the room changes.
    const origMirrorRemove = state().mirrorEntityRemove;
    t.after(() => useViewerStore.setState({ mirrorEntityRemove: origMirrorRemove }));
    const undoCountBeforeRefusal = state().undoStacks.get(room.modelId)?.length ?? 0;
    useViewerStore.setState({
      mirrorEntityRemove: (modelId, expressId) => {
        if (expressId === addedPart.expressId) throw new Error('room refused deletion');
        return origMirrorRemove(modelId, expressId);
      },
    });
    assert.throws(
      () => adapter.removeWithParts!({ modelId: room.modelId, expressId: cwId }),
      /room refused deletion/,
    );
    const view = state().mutationViews.get(room.modelId)!;
    assert.equal(view.isDeleted(cwId), false, 'rollback keeps CW live locally');
    assert.equal(view.isDeleted(mullionId), false, 'rollback keeps source part live locally');
    assert.equal(view.isDeleted(addedPart.expressId), false, 'rollback keeps created part live locally');
    assert.equal(collab.hasEntity(room.doc, roomPath(CW)), true, 'rollback keeps CW in room');
    assert.equal(collab.hasEntity(room.doc, roomPath(MULLION)), true, 'rollback keeps source part in room');
    assert.equal(collab.hasEntity(room.doc, roomPath(ADDED_PART)), true, 'rollback keeps created part in room');
    assert.equal(state().undoStacks.get(room.modelId)?.length ?? 0, undoCountBeforeRefusal);

    // Normal removal: count mirrorEntityRemove calls — each deleted id must be mirrored at most once.
    const mirrored = new Map<number, number>();
    useViewerStore.setState({
      mirrorEntityRemove: (modelId, expressId) => {
        mirrored.set(expressId, (mirrored.get(expressId) ?? 0) + 1);
        return origMirrorRemove(modelId, expressId);
      },
    });
    const removed = adapter.removeWithParts!({ modelId: room.modelId, expressId: cwId });
    assert.deepEqual(removed.removed.map((r) => r.expressId), [cwId, mullionId, addedPart.expressId]);
    assert.equal(mirrored.get(cwId), 1, 'CW mirrored once');
    assert.equal(mirrored.get(mullionId), 1, 'source part mirrored once');
    assert.equal(mirrored.get(addedPart.expressId), 1, 'room-created part mirrored once, not twice');
    assert.equal(mirrored.get(addedRel.expressId), 1, 'room-created relation mirrored once');
    assert.equal(collab.hasEntity(room.doc, roomPath(CW)), false);
    assert.equal(collab.hasEntity(room.doc, roomPath(MULLION)), false);
    assert.equal(collab.hasEntity(room.doc, roomPath(ADDED_PART)), false);

    // Restore original mirror function for undo/redo verification.
    useViewerStore.setState({ mirrorEntityRemove: origMirrorRemove });

    // Room undo restores CW, source part, and created part both locally and in the room doc.
    state().undo(room.modelId);
    assert.equal(view.isDeleted(cwId), false);
    assert.equal(view.isDeleted(mullionId), false);
    assert.equal(view.isDeleted(addedPart.expressId), false);
    assert.equal(collab.hasEntity(room.doc, roomPath(CW)), true);
    assert.equal(collab.hasEntity(room.doc, roomPath(MULLION)), true);
    assert.equal(collab.hasEntity(room.doc, roomPath(ADDED_PART)), true);

    // Room redo removes them all again both locally and in the room doc.
    state().redo(room.modelId);
    assert.equal(view.isDeleted(cwId), true);
    assert.equal(view.isDeleted(mullionId), true);
    assert.equal(view.isDeleted(addedPart.expressId), true);
    assert.equal(collab.hasEntity(room.doc, roomPath(CW)), false);
    assert.equal(collab.hasEntity(room.doc, roomPath(MULLION)), false);
    assert.equal(collab.hasEntity(room.doc, roomPath(ADDED_PART)), false);
  });

  it('refuses a joiner hydrated room model without a STEP entity index in both preview and commit (Point 3)', async () => {
    const room = await joinRoom(STEP, { owner: false });
    const adapter = createStoreAdapter(useViewerStore);
    const cwId = room.id(CW);
    const versionBefore = state().mutationVersion;

    assert.throws(
      () => adapter.removeWithParts!({ modelId: room.modelId, expressId: cwId }, { preview: true }),
      /not supported for IFCX, tabular, or hydrated room models/i,
    );
    assert.throws(
      () => adapter.removeWithParts!({ modelId: room.modelId, expressId: cwId }),
      /not supported for IFCX, tabular, or hydrated room models/i,
    );
    assert.equal(state().mutationVersion, versionBefore);
    assert.equal(collab.hasEntity(room.doc, roomPath(CW)), true);
  });

  it('rolls back a failed undo of an ordinary meshed product deletion completely, then succeeds on retry', async (t) => {
    t.mock.method(console, 'error', () => {});
    const room = await joinRoom(MESHED_STEP, { owner: true });
    const adapter = createStoreAdapter(useViewerStore);
    const wallId = room.id(WALL);
    const mullionId = room.id(MULLION);
    const panelId = room.id(PANEL);
    attachMeshes(room.modelId, [mullionId, panelId, wallId]);

    assert.equal(adapter.removeEntity({ modelId: room.modelId, expressId: wallId }), true);
    const view = state().mutationViews.get(room.modelId)!;
    const undoBefore = (state().undoStacks.get(room.modelId) ?? []).map((m) => m.id);
    assert.ok(undoBefore.length > 0);
    assert.deepEqual(drawnIds(room.modelId), [mullionId, panelId]);
    assert.equal(state().removedMeshes.has(`${room.modelId}:${wallId}`), true);
    assert.equal(collab.hasEntity(room.doc, roomPath(WALL)), false);

    // Room refuses restore on undo: rollback must leave the product deleted everywhere (scene and stash included).
    const origRestore = state().mirrorEntityRestore;
    t.after(() => useViewerStore.setState({ mirrorEntityRestore: origRestore }));
    useViewerStore.setState({
      mirrorEntityRestore: (modelId, entityId, meshes) => {
        if (entityId === wallId) throw new Error('room refused restore');
        return origRestore(modelId, entityId, meshes);
      },
    });
    state().undo(room.modelId);

    assert.equal(view.isDeleted(wallId), true, 'tombstone stays after failed undo');
    assert.deepEqual(drawnIds(room.modelId), [mullionId, panelId], 'deleted product must not reappear on screen');
    assert.equal(state().removedMeshes.has(`${room.modelId}:${wallId}`), true, 'mesh stays stashed for retry');
    assert.deepEqual([...state().hiddenEntities], [], 'visibility stays clean');
    assert.equal(collab.hasEntity(room.doc, roomPath(WALL)), false, 'room still has product deleted');
    assert.deepEqual((state().undoStacks.get(room.modelId) ?? []).map((m) => m.id), undoBefore, 'undo stack unmoved');
    assert.deepEqual(state().redoStacks.get(room.modelId) ?? [], [], 'redo stack still empty');

    // Retry undo once the room accepts restores: everything returns cleanly.
    useViewerStore.setState({ mirrorEntityRestore: origRestore });
    state().undo(room.modelId);

    assert.equal(view.isDeleted(wallId), false);
    assert.deepEqual(drawnIds(room.modelId), [mullionId, panelId, wallId]);
    assert.equal(state().removedMeshes.has(`${room.modelId}:${wallId}`), false);
    assert.deepEqual([...state().hiddenEntities], []);
    assert.equal(collab.hasEntity(room.doc, roomPath(WALL)), true);
    assert.deepEqual(state().undoStacks.get(room.modelId) ?? [], []);
    assert.equal((state().redoStacks.get(room.modelId) ?? []).length, undoBefore.length);
  });

  it('rolls back a failed undo of removeWithParts completely (scene, stash, room, stacks), then succeeds on retry', async (t) => {
    t.mock.method(console, 'error', () => {});
    const room = await joinRoom(MESHED_STEP, { owner: true });
    const adapter = createStoreAdapter(useViewerStore);
    const cwId = room.id(CW);
    const mullionId = room.id(MULLION);
    const panelId = room.id(PANEL);
    const wallId = room.id(WALL);
    attachMeshes(room.modelId, [mullionId, panelId, wallId]);

    const res = adapter.removeWithParts!({ modelId: room.modelId, expressId: cwId });
    assert.deepEqual(res.removed.map((r) => r.expressId), [cwId, mullionId, panelId]);
    const view = state().mutationViews.get(room.modelId)!;
    const undoBefore = (state().undoStacks.get(room.modelId) ?? []).map((m) => m.id);
    assert.ok(undoBefore.length > 0);
    assert.deepEqual(drawnIds(room.modelId), [wallId]);
    assert.equal(state().removedMeshes.has(`${room.modelId}:${mullionId}`), true);
    assert.equal(state().removedMeshes.has(`${room.modelId}:${panelId}`), true);

    // Refuse restore on one removed part during undo: all parts stay deleted locally, on screen, in stash, and in room.
    const origRestore = state().mirrorEntityRestore;
    t.after(() => useViewerStore.setState({ mirrorEntityRestore: origRestore }));
    useViewerStore.setState({
      mirrorEntityRestore: (modelId, entityId, meshes) => {
        if (entityId === mullionId) throw new Error('room refused part restore');
        return origRestore(modelId, entityId, meshes);
      },
    });
    state().undo(room.modelId);

    for (const id of [cwId, mullionId, panelId]) assert.equal(view.isDeleted(id), true, `#${id} tombstone stays`);
    assert.deepEqual(drawnIds(room.modelId), [wallId], 'removed assembly meshes must not reappear on screen');
    assert.equal(state().removedMeshes.has(`${room.modelId}:${mullionId}`), true, 'mullion mesh stays stashed');
    assert.equal(state().removedMeshes.has(`${room.modelId}:${panelId}`), true, 'panel mesh stays stashed');
    assert.deepEqual([...state().hiddenEntities], []);
    for (const guid of [CW, MULLION, PANEL]) assert.equal(collab.hasEntity(room.doc, roomPath(guid)), false);
    assert.deepEqual((state().undoStacks.get(room.modelId) ?? []).map((m) => m.id), undoBefore, 'undo stack unmoved');
    assert.deepEqual(state().redoStacks.get(room.modelId) ?? [], [], 'redo stack still empty');

    // Retry undo once room accepts restores: full assembly returns cleanly.
    useViewerStore.setState({ mirrorEntityRestore: origRestore });
    state().undo(room.modelId);

    for (const id of [cwId, mullionId, panelId]) assert.equal(view.isDeleted(id), false);
    assert.deepEqual(drawnIds(room.modelId), [mullionId, panelId, wallId]);
    assert.equal(state().removedMeshes.has(`${room.modelId}:${mullionId}`), false);
    assert.equal(state().removedMeshes.has(`${room.modelId}:${panelId}`), false);
    assert.deepEqual([...state().hiddenEntities], []);
    for (const guid of [CW, MULLION, PANEL]) assert.equal(collab.hasEntity(room.doc, roomPath(guid)), true);
    assert.deepEqual(state().undoStacks.get(room.modelId) ?? [], []);
    assert.equal((state().redoStacks.get(room.modelId) ?? []).length, undoBefore.length);
  });
});
