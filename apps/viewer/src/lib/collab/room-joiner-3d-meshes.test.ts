/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14903: what someone adds after joining a shared room is drawn. Their model is rebuilt from the room and has no IFC
 * file, so the wasm mesher refuses it, and only elements that are drawn from their parameters were on screen.
 *
 * The building stands at (10, 20) and the storey 3 m above it, turned by a quarter: local +X is +Y of the model, which
 * is -Z on screen, and local +Y is -X.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { addRailingToStore, addStairToStore, resolveSpatialAnchor } from '@ifc-lite/create';
import type { MeshData } from '@ifc-lite/geometry';
import { cutMesh, type CutBox } from '@/lib/authoring/cut-mesh.js';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake.js';
import { Scene } from '../../../../../packages/renderer/src/scene.js';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId.js';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import { remeshAfterCommit } from '@/lib/remesh/remesh-registry.js';
import { editHostedFillIn } from '@/store/slices/mutation-hosted-fill.js';
import { modelEditTarget, recordModellingEdit, recordResolvedModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import { completeStairRailingGeometry } from '@/store/slices/mutation-stair-railing.js';
import { roomYjs } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { pathForEntity } from './entity-paths.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
type Room = Awaited<ReturnType<typeof joinRoom>>;
type Vec3 = [number, number, number];
const STOREY = '0storey000000000000000';

function fileOf(schema: Schema, unit: 'metre' | 'millimetre'): string {
  const scale = unit === 'metre' ? 1 : 1000, owner = schema === 'IFC2X3' ? '#2' : '$';
  const length = (metres: number) => (metres * scale).toFixed(6);
  return stepFile([
    `#1=IFCPROJECT('0proj00000000000000000',${owner},'P',$,$,$,$,(#7),#9);`,
    '#2=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,1700000000);', '#3=IFCPERSONANDORGANIZATION(#30,#31,$);', "#30=IFCPERSON($,'Doe','Jo',$,$,$,$,$);",
    "#31=IFCORGANIZATION($,'Office',$,$,$);", "#4=IFCAPPLICATION(#31,'1','Tool','tool');",
    '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
    "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);", '#9=IFCUNITASSIGNMENT((#8));',
    `#8=IFCSIUNIT(*,.LENGTHUNIT.,${unit === 'metre' ? '$' : '.MILLI.'},.METRE.);`,
    "#70=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#7,$,.MODEL_VIEW.,$);",
    "#71=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis','Model',*,*,*,*,#7,$,.GRAPH_VIEW.,$);",
    `#10=IFCCARTESIANPOINT((${length(10)},${length(20)},0.));`, '#11=IFCAXIS2PLACEMENT3D(#10,$,$);', '#12=IFCLOCALPLACEMENT($,#11);',
    `#13=IFCCARTESIANPOINT((0.,0.,${length(3)}));`, '#14=IFCDIRECTION((0.,0.,1.));', '#15=IFCDIRECTION((0.,1.,0.));',
    '#16=IFCAXIS2PLACEMENT3D(#13,#14,#15);', '#17=IFCLOCALPLACEMENT(#12,#16);',
    `#40=IFCBUILDING('0bldg00000000000000000',${owner},'House',$,$,#12,$,$,.ELEMENT.,$,$,$);`,
    `#41=IFCBUILDINGSTOREY('${STOREY}',${owner},'Ground',$,$,#17,$,$,.ELEMENT.,${length(3)});`,
    `#50=IFCRELAGGREGATES('0relagg000000000000000',${owner},$,$,#1,(#40));`,
    `#51=IFCRELAGGREGATES('1relagg000000000000000',${owner},$,$,#40,(#41));`,
  ], schema);
}

const state = () => useViewerStore.getState();
const meshesOf = (room: Room, id: number): MeshData[] => {
  const globalId = toGlobalIdFromModels(state().models, room.modelId, id);
  return (state().models.get(room.modelId)?.geometryResult?.meshes ?? []).filter(({ expressId }) => expressId === globalId);
};
const pointOf = ({ positions, origin = [0, 0, 0] }: MeshData, i: number): Vec3 =>
  [positions[i * 3] + origin[0], positions[i * 3 + 1] + origin[1], positions[i * 3 + 2] + origin[2]];

/** Lowest and highest x, y and z. */
function assertExtent(meshes: readonly MeshData[], expected: readonly (readonly [number, number])[], tolerance = 1e-3): void {
  const points = meshes.flatMap((mesh) => Array.from({ length: mesh.positions.length / 3 }, (_, i) => pointOf(mesh, i)));
  const extent = [0, 1, 2].map((axis) => [Math.min(...points.map((p) => p[axis])), Math.max(...points.map((p) => p[axis]))]);
  assert.ok(expected.every((range, axis) => range.every((value, i) => Math.abs(value - extent[axis][i]) <= tolerance)),
    `drawn at ${JSON.stringify(extent)}, not at ${JSON.stringify(expected)}`);
}

/** How many faces a line along +X at this height and depth goes through. */
function facesAlongX(meshes: readonly MeshData[], y: number, z: number): number {
  let count = 0;
  for (const mesh of meshes) for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => pointOf(mesh, mesh.indices[i + k]));
    const side = (p: Vec3, q: Vec3) => (q[1] - p[1]) * (z - p[2]) - (q[2] - p[2]) * (y - p[1]);
    const sides = [side(a, b), side(b, c), side(c, a)];
    if (sides.every((s) => s > 0) || sides.every((s) => s < 0)) count++;
  }
  return count;
}

const WALL = { Name: 'Wall', Start: [1, 0, 0] as Vec3, End: [5, 0, 0] as Vec3, Thickness: 0.2, Height: 2.5 };
const WALL_EXTENT = [[9.9, 10.1], [3, 5.5], [-25, -21]] as const;

/** Their own wall, from (10, 21) to (10, 25) in the model. */
async function addWall(room: Room): Promise<number> {
  const wall = state().addWall(room.modelId, room.id(STOREY), WALL);
  assert.ok('expressId' in wall, 'error' in wall ? wall.error : '');
  await settleRemesh();
  assertExtent(meshesOf(room, wall.expressId), WALL_EXTENT);
  return wall.expressId;
}

async function addDoor(room: Room, wall: number, Offset: number): Promise<number> {
  const door = state().addHostedFill(room.modelId, wall, { kind: 'door', params: { Offset, Width: 0.9, Height: 2.1, Name: 'Door' } });
  assert.ok('expressId' in door, 'error' in door ? door.error : '');
  await settleRemesh();
  return door.expressId;
}
const DOOR_EXTENT = (from: number, to: number) => [[9.975, 10.025], [3, 5.1], [from, to]] as const;
/** What a line through the wall meets at knee height, at each depth: 0 in a hole. */
const across = (room: Room, wall: number, ...depths: number[]) => depths.map((z) => facesAlongX(meshesOf(room, wall), 4.03, z));

/** Undo batch of the last edit. */
function lastBatch(room: Room): string {
  const last = state().undoStacks.get(room.modelId)?.at(-1), batch = last && state().mutationBatchTags.get(last.id);
  assert.ok(batch);
  return batch;
}
async function editDoor(room: Room, door: number, patch: Parameters<typeof editHostedFillIn>[3]): Promise<void> {
  const edited = editHostedFillIn(useViewerStore, room.modelId, door, patch);
  assert.ok(edited.ok, JSON.stringify(edited));
  remeshAfterCommit(useViewerStore.getState, room.modelId, lastBatch(room), edited.remesh, 'hostsChanged');
  await settleRemesh();
}
async function undo(room: Room): Promise<void> {
  state().undo(room.modelId);
  await settleRemesh();
}
/** The record that attribute `slot` of a new record refers to; the first one of a list. */
function follow(room: Room, id: number, ...slots: number[]): number {
  return slots.reduce((from, slot) => {
    const value = state().mutationViews.get(room.modelId)?.getNewEntity(from)?.attributes[slot];
    const ref = Number(String(Array.isArray(value) ? value[0] : value).replace('#', ''));
    assert.ok(Number.isSafeInteger(ref), `#${from}[${slot}] is a reference`);
    return ref;
  }, id);
}
/** The body solid of a new element. */
function solidOf(room: Room, id: number): number {
  const shape = follow(room, id, 6), view = state().mutationViews.get(room.modelId);
  const representations = view?.getNewEntity(shape)?.attributes[2];
  assert.ok(Array.isArray(representations), 'the product shape has a list of representations');
  const body = representations.map((ref) => Number(String(ref).replace('#', '')))
    .find((ref) => view?.getNewEntity(ref)?.attributes[1] === 'Body');
  assert.ok(body);
  return follow(room, body, 3);
}
async function until(done: () => boolean, what: string): Promise<void> {
  for (const end = Date.now() + 5_000; !done();) {
    assert.ok(Date.now() < end, what);
    await new Promise((next) => setTimeout(next, 15));
  }
}

let mesher: ReturnType<typeof installScriptedMesher>;
beforeEach(() => { mesher = installScriptedMesher(); });
afterEach(async () => { await settleRemesh(); leaveRoom(); mesher.restore(); });

describe('someone who joined a shared room sees what they add in 3D (#14903)', () => {
  for (const [schema, unit] of [['IFC4', 'metre'], ['IFC2X3', 'millimetre'], ['IFC4X3', 'millimetre']] as const) {
    it(`a door in its wall, and the wall with the hole, ${schema} in ${unit}`, async () => {
      const room = await joinRoom(fileOf(schema, unit), { schema }), wall = await addWall(room);
      assert.equal(facesAlongX(meshesOf(room, wall), 4.03, -22.07), 2);
      const door = state().addHostedFill(room.modelId, wall, { kind: 'door', params: { Offset: 1, Width: 0.9, Height: 2.1, Name: 'Door' } });
      assert.ok('expressId' in door, 'error' in door ? door.error : '');
      await settleRemesh();
      const drawn = meshesOf(room, door.expressId);
      assert.deepEqual(drawn.map(({ ifcType }) => ifcType), ['IfcDoor']);
      assertExtent(drawn, [[9.975, 10.025], [3, 5.1], [-22.45, -21.55]]);
      const cut = meshesOf(room, wall);
      assertExtent(cut, WALL_EXTENT);
      assert.equal(facesAlongX(cut, 4.03, -22.07), 0, 'nothing of the wall is in front of the door');
      assert.equal(facesAlongX(cut, 5.31, -22.07), 2, 'the wall goes on above it');
      assert.equal(facesAlongX(cut, 4.03, -23.57), 2, 'and beside it');
    });

    it(`all parts of a curtain wall, ${schema} in ${unit}`, async () => {
      const room = await joinRoom(fileOf(schema, unit), { schema }), before = new Set(state().mutationViews.get(room.modelId)?.getNewEntities().map(({ expressId }) => expressId));
      createStoreAdapter(useViewerStore).addCurtainWall!(room.modelId, room.id(STOREY),
        { Name: 'Facade', Start: WALL.Start, End: WALL.End, Height: 3, UGrid: 2, VGrid: 2 });
      await settleRemesh();
      const parts = state().mutationViews.get(room.modelId)!.getNewEntities()
        .filter(({ expressId, type }) => !before.has(expressId) && /^Ifc(Member|Plate)$/.test(type));
      assert.equal(parts.filter(({ type }) => type === 'IfcPlate').length, 4);
      for (const { expressId, type } of parts) {
        const [mesh, ...others] = meshesOf(room, expressId);
        assert.ok(mesh && others.length === 0, `${type} #${expressId} is drawn once`);
        assert.equal(mesh.color[3] < 1, type === 'IfcPlate', 'only the panes are glass');
      }
      const drawn = parts.flatMap(({ expressId }) => meshesOf(room, expressId));
      assertExtent(drawn, [[10, 10], [3, 6], [-25, -21]], 0.15);
      assertExtent(drawn.map((mesh) => ({ ...mesh, positions: mesh.positions.map((v, i) => i % 3 === 0 ? 0 : v), origin: undefined })),
        [[0, 0], [3, 6], [-25, -21]]);
    });
  }

  it('the hole of an opening closes with undo and comes back with redo', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre')), wall = await addWall(room);
    const opening = state().addHostedFill(room.modelId, wall, { kind: 'opening', params: { Offset: 2, Sill: 1, Width: 1, Height: 1, Name: 'Hatch' } });
    assert.ok('expressId' in opening, 'error' in opening ? opening.error : '');
    await settleRemesh();
    const through = () => facesAlongX(meshesOf(room, wall), 4.47, -23.07);
    assert.equal(through(), 0);
    assert.equal(facesAlongX(meshesOf(room, wall), 3.53, -23.07), 2, 'the wall is whole below the sill');
    assert.equal(meshesOf(room, opening.expressId).length, 0, 'an opening is seen as the hole in its wall');
    state().undo(room.modelId);
    await settleRemesh();
    assert.equal(through(), 2);
    assertExtent(meshesOf(room, wall), WALL_EXTENT);
    state().redo(room.modelId);
    await settleRemesh();
    assert.equal(through(), 0);
  });

  it('cuts both faces when CutDepth equals the wall thickness', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre')), wall = await addWall(room);
    const result = state().addHostedFill(room.modelId, wall, {
      kind: 'opening', params: { Offset: 2, Sill: 0.5, Width: 1, Height: 1, CutDepth: WALL.Thickness, Name: 'Flush' },
    });
    assert.ok('expressId' in result, JSON.stringify(result));
    await settleRemesh();
    assert.deepEqual(across(room, wall, -22.07, -23.07, -24.07), [2, 0, 2]);
    await undo(room);
    assert.equal(facesAlongX(meshesOf(room, wall), 4.03, -23.07), 2);
  });

  it('recuts two equal openings whose sills swap in one redraw', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre')), wall = await addWall(room);
    const ids: number[] = [];
    for (const [Offset, Sill] of [[1, 0.2], [3, 1.5]]) {
      const result = state().addHostedFill(room.modelId, wall, {
        kind: 'opening', params: { Offset, Sill, Width: 0.8, Height: 0.6, Name: 'Vent' },
      });
      assert.ok('expressId' in result, JSON.stringify(result));
      ids.push(result.expressId);
      await settleRemesh();
    }
    const holes = () => [3.53, 4.87].flatMap(y => [-22.07, -24.07].map(z => facesAlongX(meshesOf(room, wall), y, z)));
    assert.deepEqual(holes(), [0, 2, 2, 0]);
    const first = editHostedFillIn(useViewerStore, room.modelId, ids[0], { Sill: 1.5 });
    assert.ok(first.ok, JSON.stringify(first));
    await editDoor(room, ids[1], { Sill: 0.2 });
    assert.deepEqual(holes(), [2, 0, 0, 2]);
  });

  it('a second door leaves the first hole open, and undo closes only its own', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre')), wall = await addWall(room);
    for (const Offset of [1, 3]) {
      const door = state().addHostedFill(room.modelId, wall, { kind: 'door', params: { Offset, Width: 0.9, Height: 2.1, Name: 'Door' } });
      assert.ok('expressId' in door, 'error' in door ? door.error : '');
      await settleRemesh();
    }
    const holes = () => [-22.07, -24.07].map((z) => facesAlongX(meshesOf(room, wall), 4.03, z));
    assert.deepEqual(holes(), [0, 0]);
    state().undo(room.modelId);
    await settleRemesh();
    assert.deepEqual(holes(), [0, 2]);
  });

  it('a door that slides takes its hole along, and undo brings both back', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre')), wall = await addWall(room), door = await addDoor(room, wall, 1);
    await editDoor(room, door, { Offset: 3 });
    assertExtent(meshesOf(room, door), DOOR_EXTENT(-24.45, -23.55));
    assert.deepEqual(across(room, wall, -22.07, -24.07), [2, 0]);
    await undo(room);
    assertExtent(meshesOf(room, door), DOOR_EXTENT(-22.45, -21.55));
    assert.deepEqual(across(room, wall, -22.07, -24.07), [0, 2]);
  });

  it('a door that gets wider gets a wider hole, and undo makes both narrow again', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre')), wall = await addWall(room), door = await addDoor(room, wall, 2);
    assert.deepEqual(across(room, wall, -23.07, -23.57), [0, 2]);
    await editDoor(room, door, { OverallWidth: 1.4 });
    assertExtent(meshesOf(room, door), DOOR_EXTENT(-23.7, -22.3));
    assert.deepEqual(across(room, wall, -23.07, -23.57), [0, 0]);
    await undo(room);
    assertExtent(meshesOf(room, door), DOOR_EXTENT(-23.45, -22.55));
    assert.deepEqual(across(room, wall, -23.07, -23.57), [0, 2]);
  });

  it('a wall whose start point moves takes its door and the hole along', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre')), wall = await addWall(room), door = await addDoor(room, wall, 2);
    const location = follow(room, wall, 5, 1, 0), profile = follow(room, solidOf(room, wall), 0), centre = follow(room, profile, 2, 0);
    // As the resize writes it: from half a metre further on, and that much shorter.
    recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      draft.setPositionalAttribute(location, 0, [1.5, 0, 0]);
      draft.setPositionalAttribute(profile, 3, 3.5);
      draft.setPositionalAttribute(centre, 0, [1.75, 0]);
    });
    remeshAfterCommit(useViewerStore.getState, room.modelId, lastBatch(room), [wall], 'hostsChanged');
    await settleRemesh();
    assertExtent(meshesOf(room, wall), [[9.9, 10.1], [3, 5.5], [-25, -21.5]]);
    assertExtent(meshesOf(room, door), DOOR_EXTENT(-23.95, -23.05));
    assert.deepEqual(across(room, wall, -22.67, -23.57), [2, 0]);
    await undo(room);
    assertExtent(meshesOf(room, wall), WALL_EXTENT);
    assertExtent(meshesOf(room, door), DOOR_EXTENT(-23.45, -22.55));
    assert.deepEqual(across(room, wall, -22.67, -23.57), [0, 2]);
  });

  it('keeps the hole of an opening that is not a box when another door comes and goes', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre')), wall = await addWall(room);
    await addDoor(room, wall, 1);
    const opening = state().addHostedFill(room.modelId, wall, { kind: 'opening', params: { Offset: 2, Sill: 0.5, Width: 0.6, Height: 1, Name: 'Hatch' } });
    assert.ok('expressId' in opening, 'error' in opening ? opening.error : '');
    await settleRemesh();
    // The hole stays in the wall that is drawn. Its records now say a five-sided opening, which nothing here cuts.
    const solid = solidOf(room, opening.expressId);
    recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      const points = [[-0.3, 0], [0.3, 0], [0.3, 0.8], [0, 1], [-0.3, 0.8], [-0.3, 0]]
        .map((at) => `#${draft.addEntity('IfcCartesianPoint', [at]).expressId}`);
      const line = draft.addEntity('IfcPolyline', [points]).expressId;
      draft.setPositionalAttribute(solid, 0, `#${draft.addEntity('IfcArbitraryClosedProfileDef', ['.AREA.', null, `#${line}`]).expressId}`);
    });
    await addDoor(room, wall, 3);
    assert.deepEqual(across(room, wall, -22.07, -23.07, -24.07), [0, 0, 0]);
    await undo(room);
    assert.deepEqual(across(room, wall, -22.07, -23.07, -24.07), [0, 0, 2]);
  });

  it('two people with a door each in one wall: the hole of a door that went does not come back', async () => {
    const file = fileOf('IFC4', 'metre'), first = await joinRoom(file), theirs = await addWall(first);
    const wallPath = pathForEntity(first.store(), theirs)!, shapeOf = () => JSON.stringify(collab.getGeometryRef(first.doc, wallPath) ?? null);
    await until(() => shapeOf() !== 'null', 'the room has the wall');
    const whole = shapeOf(), before = new Set(first.doc.getMap('entities').keys());
    await addDoor(first, theirs, 1);
    await until(() => shapeOf() !== whole, 'the room has the wall with the first hole');
    const doorPaths = [...first.doc.getMap('entities').keys()].filter((path) => !before.has(path));
    const seededRoom = { update: roomYjs.encodeStateAsUpdate(first.doc), blobs: first.blobs };
    leaveRoom();

    const room = await joinRoom(file, { seededRoom }), wall = () => room.id(wallPath.split('/').pop()!);
    await until(() => meshesOf(room, wall()).length > 0, 'the second person sees the wall');
    assert.deepEqual(across(room, wall(), -22.07, -24.07), [0, 2]);
    await addDoor(room, wall(), 3);
    assert.deepEqual(across(room, wall(), -22.07, -24.07), [0, 0]);
    // The first person takes the first door back.
    room.doc.transact(() => { for (const path of doorPaths) collab.deleteEntity(room.doc, path); });
    await room.rebuilt();
    // The meshes of the room come in a moment after the model.
    await new Promise((next) => setTimeout(next, 200));
    const hatch = state().addHostedFill(room.modelId, wall(), { kind: 'opening', params: { Offset: 2, Sill: 1.5, Width: 0.4, Height: 0.4, Name: 'Hatch' } });
    assert.ok('expressId' in hatch, 'error' in hatch ? hatch.error : '');
    await settleRemesh();
    assert.deepEqual(across(room, wall(), -22.07, -24.07), [2, 0]);
    await undo(room);
    assert.deepEqual(across(room, wall(), -22.07, -24.07), [2, 0]);
  });

  /** A door in a wall, in a room model that was built again since, as it is a second after each edit. */
  async function wallWithDoor(): Promise<{ room: Room; wall: string; door: string }> {
    const room = await joinRoom(fileOf('IFC4', 'metre')), wallId = await addWall(room), doorId = await addDoor(room, wallId, 1);
    const [wall, door] = [wallId, doorId].map((id) => pathForEntity(room.store(), id)!.split('/').pop()!);
    await shared(room, wall, door);
    await room.rebuilt();
    await pause(200);
    assertExtent(meshesOf(room, room.id(door)), DOOR_EXTENT(-22.45, -21.55));
    return { room, wall, door };
  }
  const pause = (ms: number) => new Promise((next) => setTimeout(next, ms));
  async function shared(room: Room, ...guids: string[]): Promise<void> {
    await until(() => guids.every((guid) => collab.getGeometryRef(room.doc, roomPath(guid))), 'the room has the shapes');
    await pause(100);
  }
  /** The meshes with the moves and turns that wait for the next picture: what is on screen. */
  function onScreen(room: Room, guid: string): MeshData[] {
    const id = room.id(guid), globalId = toGlobalIdFromModels(state().models, room.modelId, id);
    const [mx, my, mz] = state().pendingMeshTranslations?.get(globalId) ?? [0, 0, 0], turn = state().pendingMeshRotations?.get(globalId);
    const cos = Math.cos(turn?.angle ?? 0), sin = Math.sin(turn?.angle ?? 0), [px, , pz] = turn?.pivot ?? [0, 0, 0];
    return meshesOf(room, id).map((mesh) => {
      const positions = new Float32Array(mesh.positions.length);
      for (let i = 0; i < positions.length / 3; i++) {
        const [x, y, z] = pointOf(mesh, i), dx = x + mx - px, dz = z + mz - pz;
        positions.set([px + dx * cos + dz * sin, y + my, pz - dx * sin + dz * cos], i * 3);
      }
      return { ...mesh, positions, origin: undefined };
    });
  }
  /** Leaves, and joins the same room as someone who comes later. */
  async function comeLater(room: Room, ...guids: string[]): Promise<Room> {
    await shared(room, ...guids);
    const seededRoom = { update: roomYjs.encodeStateAsUpdate(room.doc), blobs: room.blobs };
    leaveRoom();
    const later = await joinRoom(fileOf('IFC4', 'metre'), { seededRoom });
    await until(() => guids.every((guid) => meshesOf(later, later.id(guid)).length > 0), 'who comes later sees them');
    await pause(200);
    return later;
  }
  /** One metre along local +Y, which is -X on screen. */
  const MOVED_WALL = [[8.9, 9.1], [3, 5.5], [-25, -21]] as const, MOVED_DOOR = (from: number, to: number) => [[8.975, 9.025], [3, 5.1], [from, to]] as const;
  async function moveWall(room: Room, wall: string): Promise<void> {
    const result = state().translateEntity(room.modelId, room.id(wall), [0, 1, 0]);
    assert.ok(result.ok, JSON.stringify(result));
    await settleRemesh();
  }

  it('cuts through flush faces with either winding and leaves a wall touching from outside intact', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre')), wall = await addWall(room);
    const [mesh] = meshesOf(room, wall);
    const box: CutBox = { corner: [9.9, 3.5, -22.5], edges: [[0, 0, -1], [0, 1, 0], [0.2, 0, 0]] };
    for (const indices of [mesh.indices, mesh.indices.slice().reverse()]) {
      const body = { ...mesh, indices };
      const through = cutMesh(body, [box]);
      assert.equal(facesAlongX([through], 4.03, -23.07), 0);
      assert.equal(facesAlongX([through], 4.03, -24.07), 2);
      assert.equal(cutMesh(body, [{ ...box, corner: [10.1, 3.5, -22.5] }]), body);
    }
  });

  it('moves a small through opening even when its volume and the wall bounds stay the same', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre')), wall = await addWall(room);
    const hatch = state().addHostedFill(room.modelId, wall, {
      kind: 'opening', params: { Offset: 3.8, Sill: 0.17, Width: 0.05, Height: 0.05, Name: 'Vent' },
    });
    assert.ok('expressId' in hatch, JSON.stringify(hatch));
    await settleRemesh();
    const through = () => [-24.81, -24.72].map(z => facesAlongX(meshesOf(room, wall), 3.19, z));
    assert.deepEqual(through(), [0, 2]);
    await editDoor(room, hatch.expressId, { Offset: 3.71 });
    assert.deepEqual(through(), [2, 0]);
  });

  it('refuses a filling before creating records when a moved wall has no room pivot', async () => {
    const { room, wall } = await wallWithDoor();
    await moveWall(room, wall);
    const row = room.doc.getMap('entities').get(roomPath(wall)) as { get(key: string): { delete(key: string): void } };
    row.get('meta').delete('placementPoint');
    const before = new Set(room.doc.getMap('entities').keys());
    const result = state().addHostedFill(room.modelId, room.id(wall), {
      kind: 'door', params: { Offset: 3, Width: 0.9, Height: 2.1, Name: 'Door' },
    });
    assert.match('error' in result ? result.error : 'added', /cannot determine where to place/);
    assert.deepEqual(new Set(room.doc.getMap('entities').keys()), before);
  });

  it('shares a new door and its cut after a wall move and a local model heading change', async () => {
    const { room, wall, door } = await wallWithDoor();
    await moveWall(room, wall);
    const geometry = state().models.get(room.modelId)!.geometryResult!;
    let added: string;
    try {
      modelRotationBaker.reconcile(new Map([[room.modelId, { geometry, rotation: { angle: Math.PI / 2, pivot: [3, 0, 0] } }]]));
      assert.ok(modelRotationBaker.turnOf(room.modelId)?.heading);
      const id = await addDoor(room, room.id(wall), 3);
      added = pathForEntity(room.store(), id)!.split('/').pop()!;
    } finally {
      modelRotationBaker.clear();
    }
    const later = await comeLater(room, wall, door, added);
    assertExtent(onScreen(later, added), MOVED_DOOR(-24.45, -23.55));
    assert.equal(facesAlongX(onScreen(later, wall), 4.03, -24.07), 0);
  });

  it('a wall that moves takes its door along once, here and for who comes later', async () => {
    const { room, wall, door } = await wallWithDoor();
    await moveWall(room, wall);
    const check = (viewer: Room) => {
      assertExtent(onScreen(viewer, wall), MOVED_WALL);
      assertExtent(onScreen(viewer, door), MOVED_DOOR(-22.45, -21.55));
    };
    check(room);
    check(await comeLater(room, wall, door));
  });

  it('a wall that turns takes its door along once', async () => {
    const { room, wall, door } = await wallWithDoor(), wallShape = meshesOf(room, room.id(wall)), doorShape = meshesOf(room, room.id(door));
    const result = state().rotateEntity(room.modelId, room.id(wall), Math.PI / 2);
    assert.ok(result.ok, JSON.stringify(result));
    await settleRemesh();
    // Whether the turn waits to be drawn or not, it is the same for both, and neither got another shape.
    assert.deepEqual(meshesOf(room, room.id(wall)), wallShape);
    assert.deepEqual(meshesOf(room, room.id(door)), doorShape);
    const check = (viewer: Room) => {
      assertExtent(onScreen(viewer, wall), [[6, 10], [3, 5.5], [-21.1, -20.9]]);
      assertExtent(onScreen(viewer, door), [[8.55, 9.45], [3, 5.1], [-21.025, -20.975]]);
    };
    check(room);
    check(await comeLater(room, wall, door));
  });

  for (const drained of [false, true]) {
    it(`adds and slides a door after a quarter turn, with the turn ${drained ? 'drawn' : 'queued'}`, async () => {
      const { room, wall, door } = await wallWithDoor();
      const result = state().rotateEntity(room.modelId, room.id(wall), Math.PI / 2);
      assert.ok(result.ok, JSON.stringify(result));
      await settleRemesh();
      if (drained) {
        const scene = new Scene();
        for (const guid of [wall, door]) for (const mesh of meshesOf(room, room.id(guid))) scene.addMeshData(mesh);
        scene.rotateMeshesForEntities(state().pendingMeshRotations ?? new Map());
        state().clearPendingMeshRotations();
      }
      // Intersect along Z after the turn. The wall used to run along -Z and now runs along -X.
      const holes = (viewer: Room) => {
        const acrossZ = onScreen(viewer, wall).map(mesh => ({
          ...mesh, positions: mesh.positions.map((v, i, xyz) => i % 3 === 2 ? xyz[i - 2] : i % 3 === 0 ? xyz[i + 2] : v),
        }));
        return [8.93, 7.93, 6.93].map(x => facesAlongX(acrossZ, 4.03, x));
      };
      const added = pathForEntity(room.store(), await addDoor(room, room.id(wall), 3))!.split('/').pop()!;
      assert.deepEqual(holes(room), [0, 2, 0]);
      await editDoor(room, room.id(door), { Offset: 2 });
      const check = (viewer: Room) => {
        assert.deepEqual(holes(viewer), [2, 0, 0]);
        assertExtent(onScreen(viewer, door), [[7.55, 8.45], [3, 5.1], [-21.025, -20.975]]);
        assertExtent(onScreen(viewer, added), [[6.55, 7.45], [3, 5.1], [-21.025, -20.975]]);
      };
      check(room);
      check(await comeLater(room, wall, door, added));
    });
  }

  it('places an off-centre door once when a symmetric wall already has a half turn in its records', async () => {
    const builder = await joinRoom(fileOf('IFC4', 'metre')), id = await addWall(builder);
    const wall = pathForEntity(builder.store(), id)!.split('/').pop()!;
    // Centre the rectangular profile on its placement. Rotating by pi can no longer change its bounds.
    const centre = follow(builder, solidOf(builder, id), 0, 2, 0);
    recordModellingEdit(useViewerStore, builder.modelId, (_methods, editor) => editor.setPositionalAttribute(centre, 0, [0, 0]));
    remeshAfterCommit(useViewerStore.getState, builder.modelId, lastBatch(builder), [id], 'shape');
    await settleRemesh();
    // Start from a fully hydrated wall. A replacement store can arrive before its geometry.
    const room = await comeLater(builder, wall);
    const wallId = room.id(wall), records = room.store().sharedFile!.records;
    assertExtent(onScreen(room, wall), [[9.9, 10.1], [3, 5.5], [-23, -19]]);
    // Reproduce an edited RefDirection on an existing record alongside the room's displayed turn.
    const dir = [5, 1, 2].reduce((from, slot) => Number(String(records.get(from)!.attributes[slot]).slice(1)), wallId);
    assert.ok(state().collabRotateEntity(room.modelId, wallId, Math.PI));
    state().mutationViews.get(room.modelId)!.setPositionalAttribute(dir, 0, [-1, 0, 0]);
    const doorId = await addDoor(room, wallId, 1);
    const door = pathForEntity(room.store(), doorId)!.split('/').pop()!;
    assert.equal(room.id(door), doorId);
    assert.equal(meshesOf(room, doorId).length, 1, 'the local door has a mesh before the next rebuild');
    const check = (viewer: Room) => {
      assertExtent(onScreen(viewer, door), DOOR_EXTENT(-20.45, -19.55));
      assert.equal(facesAlongX(onScreen(viewer, wall), 4.03, -20.07), 0);
      assert.equal(facesAlongX(onScreen(viewer, wall), 4.03, -22.07), 2);
    };
    check(room);
    check(await comeLater(room, wall, door));
  });

  // #14903: a move stays separate from the shared shape. The door and its hole must change together
  // before and after the renderer consumes the move, after reconstruction and for a newcomer.
  for (const drained of [false, true]) {
    it(`slides a door and its hole in a translated wall with the move ${drained ? 'drawn' : 'queued'}`, async () => {
      const { room, wall, door } = await wallWithDoor();
      await moveWall(room, wall);
      if (drained) {
        const scene = new Scene();
        for (const mesh of [...meshesOf(room, room.id(wall)), ...meshesOf(room, room.id(door))]) scene.addMeshData(mesh);
        scene.translateMeshesForEntities(state().pendingMeshTranslations ?? new Map());
        state().clearPendingMeshTranslations();
        assertExtent(onScreen(room, wall), MOVED_WALL);
      }
      await editDoor(room, room.id(door), { Offset: 3 });
      const check = (viewer: Room) => {
        assertExtent(onScreen(viewer, wall), MOVED_WALL);
        assertExtent(onScreen(viewer, door), MOVED_DOOR(-24.45, -23.55));
        assert.equal(facesAlongX(onScreen(viewer, wall), 4.03, -22.07), 2);
        assert.equal(facesAlongX(onScreen(viewer, wall), 4.03, -24.07), 0);
      };
      check(room);
      await room.rebuilt();
      check(room);
      check(await comeLater(room, wall, door));
    });
  }

  it('a new door in a wall that was moved is drawn in the wall, here and for who comes later', async () => {
    const { room, wall, door } = await wallWithDoor();
    await moveWall(room, wall);
    const added = pathForEntity(room.store(), await addDoor(room, room.id(wall), 3))!.split('/').pop()!;
    const check = (viewer: Room) => {
      assertExtent(onScreen(viewer, wall), MOVED_WALL);
      assertExtent(onScreen(viewer, door), MOVED_DOOR(-22.45, -21.55));
      assertExtent(onScreen(viewer, added), MOVED_DOOR(-24.45, -23.55));
      assert.equal(facesAlongX(onScreen(viewer, wall), 4.03, -22.07), 0);
      assert.equal(facesAlongX(onScreen(viewer, wall), 4.03, -24.07), 0);
    };
    check(room);
    await room.rebuilt();
    check(room);
    check(await comeLater(room, wall, door, added));
  });

  it('a new door in a wall that was moved a moment ago is drawn in the wall, here and for who comes later', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre')), wallId = await addWall(room);
    const wall = pathForEntity(room.store(), wallId)!.split('/').pop()!;
    await moveWall(room, wall);
    const added = pathForEntity(room.store(), await addDoor(room, wallId, 3))!.split('/').pop()!;
    const check = (viewer: Room) => {
      assertExtent(onScreen(viewer, wall), MOVED_WALL);
      assertExtent(onScreen(viewer, added), MOVED_DOOR(-24.45, -23.55));
      assert.equal(facesAlongX(onScreen(viewer, wall), 4.03, -22.07), 2);
      assert.equal(facesAlongX(onScreen(viewer, wall), 4.03, -24.07), 0);
    };
    check(room);
    await room.rebuilt();
    check(room);
    check(await comeLater(room, wall, added));
  });

  it('a slab keeps the hole of its opening when it is drawn again, and undo closes it', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre'));
    const slab = state().addSlab(room.modelId, room.id(STOREY), { Name: 'Slab', Position: [1, 2, 0], Width: 4, Depth: 3, Thickness: 0.2 });
    assert.ok('expressId' in slab, 'error' in slab ? slab.error : '');
    await settleRemesh();
    const through = () => facesAlongX(meshesOf(room, slab.expressId).map((mesh) => {
      const positions = new Float32Array(mesh.positions.length);
      for (let i = 0; i < positions.length / 3; i++) { const [x, y, z] = pointOf(mesh, i); positions.set([y, x, z], i * 3); }
      return { ...mesh, positions, origin: undefined };
    }), 6.47, -23.07);
    assert.equal(through(), 2);
    // The tool refuses slabs in a joined model here, so the records are written below it: 1 m by 1 m around local (3, 3.5).
    const onStorey = follow(room, slab.expressId, 5, 0), context = follow(room, slab.expressId, 6, 2, 0), target = modelEditTarget(state(), room.modelId);
    assert.ok(target);
    const opening = recordResolvedModellingCommit(useViewerStore, target, (editor) => editor.runAtomic((draft) => {
      const add = (type: string, ...attributes: Parameters<typeof draft.addEntity>[1]) => `#${draft.addEntity(type, attributes).expressId}`;
      const frame = (at: number[]) => add('IfcAxis2Placement3D', add('IfcCartesianPoint', at), null, null);
      const profile = add('IfcRectangleProfileDef', '.AREA.', null, add('IfcAxis2Placement2D', add('IfcCartesianPoint', [0, 0]), null), 1, 1);
      const solid = add('IfcExtrudedAreaSolid', profile, frame([0, 0, 0]), add('IfcDirection', [0, 0, 1]), 0.5);
      const shape = add('IfcProductDefinitionShape', null, null, [add('IfcShapeRepresentation', `#${context}`, 'Body', 'SweptSolid', [solid])]);
      const placement = add('IfcLocalPlacement', `#${onStorey}`, frame([3, 3.5, -0.1]));
      const made = draft.addEntity('IfcOpeningElement', ['0slabopening0000000000', null, 'Shaft', null, null, placement, shape, null, null]).expressId;
      add('IfcRelVoidsElement', '1slabopening0000000000', null, null, null, `#${slab.expressId}`, `#${made}`);
      return made;
    }), 'slab-opening', false, undefined, undefined, false);
    remeshAfterCommit(useViewerStore.getState, room.modelId, 'slab-opening', [opening, slab.expressId], 'created');
    await settleRemesh();
    assert.equal(through(), 0);
    remeshAfterCommit(useViewerStore.getState, room.modelId, 'again', [slab.expressId], 'shape');
    await settleRemesh();
    assert.equal(through(), 0);
    await undo(room);
    assert.equal(through(), 2);
  });

  it('the room gets the shape of the door, so everyone else in it sees it too', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre')), wall = await addWall(room);
    const door = state().addHostedFill(room.modelId, wall, { kind: 'door', params: { Offset: 1, Width: 0.9, Height: 2.1, Name: 'Door' } });
    assert.ok('expressId' in door, 'error' in door ? door.error : '');
    const path = pathForEntity(room.store(), door.expressId)!;
    for (const end = Date.now() + 2_000; Date.now() < end && !collab.getGeometryRef(room.doc, path);) {
      await new Promise((next) => setTimeout(next, 15));
    }
    assert.ok(collab.getGeometryRef(room.doc, path));
  });

  /** Writes with the builder and completes as the tool does, whether or not the tool accepts a joined model yet. */
  async function place(room: Room, ifcType: 'IFCSTAIR' | 'IFCRAILING'): Promise<number> {
    const storeyId = room.id(STOREY), target = modelEditTarget(state(), room.modelId);
    assert.ok(target);
    const written = recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      const anchor = resolveSpatialAnchor(target.dataStore, storeyId, draft.getMutationView());
      if (ifcType === 'IFCRAILING') return { expressId: addRailingToStore(draft, anchor, { Path: [[1, 0, 0], [4, 0, 0], [4, 3, 0]], Height: 1.1 }).railingId };
      const { stairId, flightId } = addStairToStore(draft, anchor, { Position: [1, 2, 0], NumberOfRisers: 4, RiserHeight: 0.17, TreadLength: 0.28, Width: 1.2 });
      return { expressId: stairId, flightId };
    });
    const last = state().undoStacks.get(room.modelId)?.at(-1);
    assert.ok(last);
    completeStairRailingGeometry(useViewerStore, room.modelId, storeyId, written, ifcType, state().mutationBatchTags.get(last.id) ?? null);
    await settleRemesh();
    return 'flightId' in written && written.flightId !== undefined ? written.flightId : written.expressId;
  }

  it('the steps of a stair', async () => {
    const room = await joinRoom(fileOf('IFC4', 'millimetre')), drawn = meshesOf(room, await place(room, 'IFCSTAIR'));
    assert.deepEqual(drawn.map(({ ifcType }) => ifcType), ['IfcStairFlight']);
    assertExtent(drawn, [[6.8, 8], [3, 3.68], [-22.12, -21]]);
    // 0.31 m up, the flight is there from the second step on.
    assert.equal(facesAlongX(drawn, 3.31, -21.13), 0);
    assert.equal(facesAlongX(drawn, 3.31, -21.43), 2);
  });

  it('the rail and the posts of a railing', async () => {
    const room = await joinRoom(fileOf('IFC4', 'millimetre')), drawn = meshesOf(room, await place(room, 'IFCRAILING'));
    assert.deepEqual(drawn.map(({ ifcType }) => ifcType), ['IfcRailing']);
    assertExtent(drawn, [[7, 10], [3, 4.1], [-24, -21]], 0.05);
    assertExtent(drawn.map((mesh) => ({ ...mesh, positions: mesh.positions.map((v, i) => i % 3 === 1 ? v : 0), origin: undefined })),
      [[0, 0], [3, 4.1], [0, 0]]);
  });
});
