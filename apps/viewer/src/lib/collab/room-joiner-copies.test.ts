/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { extractGridAxesForStorey, rectangularGridAxes } from '@ifc-lite/create';
import { QuantityType } from '@ifc-lite/data';
import type { MeshData } from '@ifc-lite/geometry';
import { extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId.js';
import { ELEMENT_ARRAY } from '@/lib/commands/modeling/commands/element-array.js';
import { ELEMENT_OFFSET } from '@/lib/commands/modeling/commands/element-offset.js';
import { ELEMENT_PASTE } from '@/lib/commands/modeling/commands/element-paste.js';
import { copySources } from '@/lib/commands/modeling/copy-elements.js';
import { copySelectionToClipboard } from '@/lib/commands/modeling/copy-clipboard.js';
import { runTransaction } from '@/lib/commands/modeling/transaction.js';
import type { CommandContext, ModelingCommand } from '@/lib/commands/modeling/types.js';
import { buildStoreyWorkplane, isWorkplane } from '@/lib/commands/modeling/workplane.js';
import { authoredGridMeshes } from '@/lib/grids/authored-grid-meshes.js';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import { recordModellingEdit } from '@/store/slices/mutation-modelling-records.js';
import { addGridIn } from '@/store/slices/mutation-curtain-grid.js';
import { commitStoreyOp } from '@/store/slices/mutation-storey.js';
import { joiner, localIdOf, roomYjs } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { pathForEntity } from './entity-paths.js';

type Schema = 'IFC2X3' | 'IFC4';
type Unit = 'metre' | 'millimetre';
type Room = Awaited<ReturnType<typeof joinRoom>>;
type Vec3 = [number, number, number];
const GROUND = '0storey000000000000000', UPPER = '1storey000000000000000', FILE_WALL = '0wall00000000000000000', SET = 'Pset_Own';
const OF_FILE = /shared file cannot be copied in this room/, MOVED = /moved or turned in the room cannot be copied/;

/** Two storeys, at 3 m and 6 m, and a wall with a body on the lower one. */
function fileOf(schema: Schema = 'IFC4', unit: Unit = 'metre', extra: readonly string[] = []): string {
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
    '#12=IFCLOCALPLACEMENT($,#6);', `#13=IFCCARTESIANPOINT((0.,0.,${length(3)}));`, `#23=IFCCARTESIANPOINT((0.,0.,${length(6)}));`,
    '#14=IFCDIRECTION((0.,0.,1.));', '#15=IFCDIRECTION((1.,0.,0.));',
    '#16=IFCAXIS2PLACEMENT3D(#13,$,$);', '#17=IFCLOCALPLACEMENT(#12,#16);', '#26=IFCAXIS2PLACEMENT3D(#23,$,$);', '#27=IFCLOCALPLACEMENT(#12,#26);',
    `#40=IFCBUILDING('0bldg00000000000000000',${owner},'House',$,$,#12,$,$,.ELEMENT.,$,$,$);`,
    `#41=IFCBUILDINGSTOREY('${GROUND}',${owner},'Ground',$,$,#17,$,$,.ELEMENT.,${length(3)});`,
    `#42=IFCBUILDINGSTOREY('${UPPER}',${owner},'Upper',$,$,#27,$,$,.ELEMENT.,${length(6)});`,
    `#50=IFCRELAGGREGATES('0relagg000000000000000',${owner},$,$,#1,(#40));`,
    `#51=IFCRELAGGREGATES('1relagg000000000000000',${owner},$,$,#40,(#41,#42));`,
    '#207=IFCAXIS2PLACEMENT3D(#5,#14,#15);', '#208=IFCLOCALPLACEMENT(#17,#207);', `#209=IFCEXTRUDEDAREASOLID(#214,#6,#14,${length(2.5)});`,
    `#210=IFCWALL('${FILE_WALL}',${owner},'Existing',$,$,#208,#216,$${schema === 'IFC2X3' ? '' : ',.NOTDEFINED.'});`,
    `#211=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relwall00000000000000',${owner},$,$,(#210),#41);`,
    `#212=IFCCARTESIANPOINT((${length(1)},0.));`, '#213=IFCAXIS2PLACEMENT2D(#212,$);', `#214=IFCRECTANGLEPROFILEDEF(.AREA.,$,#213,${length(2)},${length(0.2)});`,
    "#215=IFCSHAPEREPRESENTATION(#70,'Body','SweptSolid',(#209));", '#216=IFCPRODUCTDEFINITIONSHAPE($,$,(#215));',
    ...extra,
  ], schema);
}

const state = () => useViewerStore.getState();
const guidOf = (room: Room, id: number) => pathForEntity(room.store(), id)!.split('/').pop()!;

function added<T extends object>(result: T): Exclude<T, { error: string }> {
  assert.ok(!('error' in result), 'error' in result ? String(result.error) : '');
  return result as Exclude<T, { error: string }>;
}

/** A wall of 4 m along y with a door and a property, drawn in the room, in a model that was built again since. */
async function ownWall(room: Room): Promise<string> {
  const { expressId } = added(state().addWall(room.modelId, room.id(GROUND), {
    Name: 'Own', Start: [10, 0, 0], End: [10, 4, 0], Thickness: 0.2, Height: 2.5,
  }));
  await settleRemesh();
  const wall = guidOf(room, expressId);
  added(state().addHostedFill(room.modelId, expressId, { kind: 'door', params: { Offset: 1, Width: 0.9, Height: 2.1, Name: 'Door' } }));
  assert.ok(state().setProperty(room.modelId, expressId, SET, 'Note', 'mine'));
  await settleRemesh();
  await room.rebuilt();
  assert.equal(state().mutationViews.get(room.modelId)?.getNewEntity(room.id(wall)) ?? null, null, 'it is not new in this model any more');
  return wall;
}

function contextOf(room: Room, storey = GROUND): CommandContext {
  const storeyId = room.id(storey), workplane = buildStoreyWorkplane(state(), room.modelId, storeyId, 0);
  assert.ok(isWorkplane(workplane));
  return { get: state, modelId: room.modelId, storeyId, workplane };
}

function select(room: Room, guid: string): void {
  const globalId = toGlobalIdFromModels(state().models, room.modelId, room.id(guid));
  useViewerStore.setState({ selectedEntityId: globalId, selectedEntityIds: new Set([globalId]) });
}

function run<G>(command: ModelingCommand<G>, gesture: NoInfer<G>, ctx: CommandContext): readonly number[] {
  // Bind the typed gesture before passing the command to the generic transaction runner.
  const { id, labelKey, snap } = command;
  const outcome = runTransaction(useViewerStore, {
    id, labelKey, snap, hud: {}, init: () => null, pointerMove: (g) => g, pointerDown: (g) => g,
    commit: (_g, tx) => command.commit(gesture, tx),
  }, null, ctx);
  assert.ok(outcome.ok, outcome.ok ? '' : outcome.reason);
  return outcome.result.created;
}

/** Where each way to copy puts its copies of the wall: x and y on the storey, in metres, and the storey. */
const WAYS: { name: string; at: readonly (readonly [number | null, number, string])[]; copy: (room: Room, wall: string) => readonly number[] }[] = [
  { name: 'Duplicate', at: [[null, 0, GROUND]], copy: (room, wall) => [added(state().duplicateEntity(room.modelId, room.id(wall))).expressId] },
  { name: 'Paste', at: [[20, 5, GROUND]], copy(room, wall) {
    assert.deepEqual(copySelectionToClipboard(state(), room.modelId, [room.id(wall)]), { ok: true, count: 1 });
    const ctx = contextOf(room), gesture = ELEMENT_PASTE.init(ctx);
    return run(ELEMENT_PASTE, { ...gesture, cursor: [20, 5] }, ctx);
  } },
  { name: 'Array', at: [[13, 0, GROUND], [16, 0, GROUND]], copy(room, wall) {
    select(room, wall);
    const ctx = contextOf(room), gesture = ELEMENT_ARRAY.init(ctx);
    return run(ELEMENT_ARRAY, { ...gesture, count: 3, anchor: [0, 0], cursor: [3, 0] }, ctx);
  } },
  { name: 'Copy to storeys', at: [[10, 0, UPPER]], copy(room, wall) {
    const sources = copySources(state(), room.modelId, [room.id(wall)]);
    assert.ok('ids' in sources, JSON.stringify(sources));
    return createStoreAdapter(useViewerStore).copyElements!(room.modelId, sources.ids, [{ targetStoreyId: room.id(UPPER) }]).map((ref) => ref.expressId);
  } },
  { name: 'Offset', at: [[13, 0, GROUND]], copy(room, wall) {
    assert.ok(state().readWallEndpoints(room.modelId, room.id(wall)), 'the ends of the wall can be read');
    select(room, wall);
    const ctx = contextOf(room), gesture = ELEMENT_OFFSET.init(ctx);
    return run(ELEMENT_OFFSET, { ...gesture, distance: 3, side: -1 }, ctx);
  } },
];

const byGuid = (file: IfcDataStore, guid: string): number => {
  const id = file.entities.getExpressIdByGlobalId(guid);
  assert.ok(id > 0, `${guid} is in the file`);
  return id;
};
/** The record that attribute `slot` refers to; of a list, the first one. */
const follow = (file: IfcDataStore, id: number, ...slots: number[]): number => slots.reduce((from, slot) => {
  const value = file.getEntity(from)?.attributes[slot], next = Array.isArray(value) ? value[0] : value;
  assert.ok(typeof next === 'number', `#${from}[${slot}] is a reference`);
  return next;
}, id);
const related = (file: IfcDataStore, type: string, from: number, slot: number, to: number): unknown[] =>
  file.getEntitiesByType(type).filter(({ attributes }) => attributes[from] === slot).map(({ attributes }) => attributes[to]);
const storeyOf = (file: IfcDataStore, id: number): unknown[] => file.getEntitiesByType('IFCRELCONTAINEDINSPATIALSTRUCTURE')
  .filter(({ attributes }) => (attributes[4] as unknown[]).includes(id)).map(({ attributes }) => file.getEntity(attributes[5] as number)?.attributes[0]);

/** Every record that the shape of an element uses, without the contexts of the model. */
function shapeRecords(file: IfcDataStore, id: number): Set<number> {
  const found = new Set<number>(), pending = [follow(file, id, 6)];
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (found.has(next) || /CONTEXT/i.test(file.getEntity(next)?.type ?? '')) continue;
    found.add(next);
    const values = [...file.getEntity(next)?.attributes ?? []];
    for (const value of values) {
      if (Array.isArray(value)) values.push(...value);
      else if (typeof value === 'number' && Number.isInteger(value) && value > 4 && /^IFC(PRODUCTDEF|SHAPEREP|EXTRUDED|RECT|AXIS2|POLYLINE)/i.test(file.getEntity(next)!.type)
        && file.getEntity(value) && !/^IFC(REL|WALL|DOOR|BUILDING|PROJECT|SI|UNIT)/i.test(file.getEntity(value)!.type)) pending.push(value);
    }
  }
  return found;
}

const guidOfRecord = (file: IfcDataStore, id: number) => file.getEntity(id)?.attributes[0] as string;

async function until(done: () => boolean, what: string): Promise<void> {
  for (const end = Date.now() + 5_000; !done();) {
    assert.ok(Date.now() < end, what);
    await new Promise((next) => setTimeout(next, 15));
  }
}

/** Waits for the room to hold geometry refs for every guid and asserts a peer reconstructs non-empty meshes for each. */
async function assertPeerMeshes(room: Room, guids: readonly string[], label: string): Promise<void> {
  await until(
    () => guids.every((guid) => (collab.getGeometryRef(room.doc, roomPath(guid))?.geomIds.length ?? 0) > 0),
    `${label}: the room receives geometry refs for every copied wall and filling`,
  );
  const peerDoc = collab.createCollabDoc();
  const peer = joiner(peerDoc, room.blobs, 'peer');
  roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(room.doc));
  await peer.reconstructor.reconstruct();
  assert.deepEqual(peer.notices, []);
  const peerModel = [...peer.store.get().models.values()][0];
  assert.ok(peerModel?.geometryResult, `${label}: peer holds the reconstructed room model`);
  for (const guid of guids) {
    const peerId = localIdOf(peerModel, roomPath(guid));
    const peerGlobalId = toGlobalIdFromModels(peer.store.get().models, peerModel.id, peerId);
    const meshes: MeshData[] = peerModel.geometryResult.meshes.filter((mesh) => mesh.expressId === peerGlobalId);
    assert.ok(
      meshes.length > 0 && meshes.some((mesh) => mesh.positions.length > 0 && mesh.indices.length > 0),
      `${label}: peer receives a non-empty 3D mesh for ${guid}`,
    );
  }
}

let mesher: ReturnType<typeof installScriptedMesher>;
beforeEach(() => { mesher = installScriptedMesher(); });
afterEach(async () => { await settleRemesh(); leaveRoom(); mesher.restore(); });

describe('someone who joined a shared room copies what was drawn in it (#14903)', () => {
  for (const [schema, unit] of [['IFC4', 'metre'], ['IFC2X3', 'millimetre']] as const) {
    for (const { name, at, copy } of WAYS) {
      it(`${name} after the room refreshes, ${schema} in ${unit}: the owner's file has the wall with its door and its data`, async () => {
        const room = await joinRoom(fileOf(schema, unit), { schema }), wall = await ownWall(room);
        const copies = copy(room, wall).map((id) => guidOf(room, id));
        const rebuilt = room.rebuilt();
        await settleRemesh();
        assert.equal(copies.length, at.length);
        const file = await room.file(), scale = unit === 'metre' ? 1 : 1000, source = byGuid(file, wall);
        assert.equal(file.getEntitiesByType('IFCWALL').length, 2 + copies.length);
        assert.equal(file.getEntitiesByType('IFCDOOR').length, 1 + copies.length);
        const used = [...shapeRecords(file, source)], copiedDoors: string[] = [];
        copies.forEach((guid, i) => {
          const id = byGuid(file, guid), [x, y, storey] = at[i];
          const place = file.getEntity(follow(file, id, 5, 1, 0))?.attributes[0] as number[];
          if (x === null) assert.notDeepEqual(place, file.getEntity(follow(file, source, 5, 1, 0))?.attributes[0], 'beside the source');
          else assert.deepEqual(place.slice(0, 2).map((value) => Number((value / scale).toFixed(6))), [x, y]);
          assert.deepEqual(storeyOf(file, id), [storey]);
          const own = shapeRecords(file, id);
          assert.ok(own.size > 3, 'it has a body');
          if (schema === 'IFC2X3') assert.ok(!used.includes(follow(file, id, 6)), 'one shape for one product');
          assert.deepEqual(used.filter((record) => own.has(record) && /SOLID|PROFILE|REPRESENTATION$/i.test(file.getEntity(record)!.type)), [], 'the body is its own');
          const [opening, ...others] = related(file, 'IFCRELVOIDSELEMENT', 4, id, 5);
          assert.equal(others.length, 0);
          const [door] = related(file, 'IFCRELFILLSELEMENT', 4, opening as number, 5);
          assert.equal(file.getEntity(door as number)?.type.toUpperCase(), 'IFCDOOR');
          copiedDoors.push(guidOfRecord(file, door as number));
          assert.deepEqual(storeyOf(file, door as number), [storey]);
          assert.equal(extractPropertiesOnDemand(file, id).find((set) => set.name === SET)?.properties[0]?.value, 'mine');
        });
        await assertPeerMeshes(room, [...copies, ...copiedDoors], `${name} (${schema} ${unit})`);
        await rebuilt;
        for (const guid of copies) assert.ok(room.id(guid), 'it is there after the next refresh');
      });
    }
  }

  it('refuses duplicate and clipboard copy when just the bare opening moved in the room', async () => {
    const room = await joinRoom(fileOf());
    const wall = added(state().addWall(room.modelId, room.id(GROUND), {
      Name: 'Own', Start: [10, 0, 0], End: [10, 4, 0], Thickness: 0.2, Height: 2.5,
    })).expressId;
    const opening = added(state().addHostedFill(room.modelId, wall, {
      kind: 'opening', params: { Offset: 1, Width: 0.9, Height: 1, Sill: 0.5, Name: 'Hatch' },
    })).expressId;
    await settleRemesh();
    assert.ok('ids' in copySources(state(), room.modelId, [wall]));
    collab.setEntityPlacement(room.doc, pathForEntity(room.store(), opening)!, { location: [0, 2, 0] });
    const duplicate = state().duplicateEntity(room.modelId, wall);
    assert.match('error' in duplicate ? duplicate.error : 'copied', MOVED);
    const clipboard = copySelectionToClipboard(state(), room.modelId, [wall]);
    assert.match(clipboard.ok ? 'copied' : clipboard.reason ?? '', MOVED);
  });

  it('rolls back the entire host and opening batch when its dependency snapshot is too large', async () => {
    const room = await joinRoom(fileOf());
    const before = new Set(room.doc.getMap('entities').keys());
    const view = state().mutationViews.get(room.modelId)!;
    const count = view.getNewEntities().length;
    assert.throws(() => recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      const add = (type: string, ...attributes: Parameters<typeof draft.addEntity>[1]) => `#${draft.addEntity(type, attributes).expressId}`;
      const point = add('IfcCartesianPoint', [0, 0, 0]);
      const placement = add('IfcLocalPlacement', null, add('IfcAxis2Placement3D', point, null, null));
      const shape = add('IfcProductDefinitionShape', 'x'.repeat(132_000), null, []);
      const wall = add('IfcWall', '0largewall000000000000', null, 'Host', null, null, placement, shape, null, null);
      const opening = add('IfcOpeningElement', '0largevoid000000000000', null, 'Hole', null, null, placement, null, null, null);
      add('IfcRelVoidsElement', '0largelink000000000000', null, null, null, wall, opening);
    }), /could not be published to the room|too large to check/);
    assert.deepEqual(new Set(room.doc.getMap('entities').keys()), before);
    assert.equal(view.getNewEntities().length, count);
  });

  it('copies a wall with its door that was drawn a moment ago', async () => {
    const room = await joinRoom(fileOf());
    const { expressId } = added(state().addWall(room.modelId, room.id(GROUND), {
      Name: 'Own', Start: [10, 0, 0], End: [10, 4, 0], Thickness: 0.2, Height: 2.5,
    }));
    added(state().addHostedFill(room.modelId, expressId, { kind: 'door', params: { Offset: 1, Width: 0.9, Height: 2.1, Name: 'Door' } }));
    const copy = guidOf(room, added(state().duplicateEntity(room.modelId, expressId)).expressId);
    await settleRemesh();
    const file = await room.file(), id = byGuid(file, copy);
    const [opening] = related(file, 'IFCRELVOIDSELEMENT', 4, id, 5), [door] = related(file, 'IFCRELFILLSELEMENT', 4, opening as number, 5);
    assert.equal(file.getEntity(door as number)?.type.toUpperCase(), 'IFCDOOR');
    const doorGuid = guidOfRecord(file, door as number);
    await assertPeerMeshes(room, [copy, doorGuid], 'Duplicate (fresh)');
    // The door knows its new wall, so that it moves with it.
    const row = room.doc.getMap('entities').get(pathForEntity(room.store(), room.id(doorGuid))!) as { get(key: string): { get(key: string): unknown } };
    assert.equal((row.get('meta').get('ifc-lite::wallHost') as { wall: string }).wall, pathForEntity(room.store(), room.id(copy)));
  });

  it('keeps same-named property and quantity sets when only one kind was edited after the room refreshes', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre'), { schema: 'IFC4' });
    const { expressId } = added(state().addWall(room.modelId, room.id(GROUND), {
      Name: 'Own', Start: [10, 0, 0], End: [10, 4, 0], Thickness: 0.2, Height: 2.5,
    }));
    await settleRemesh();
    const wall = guidOf(room, expressId);
    assert.ok(state().setProperty(room.modelId, expressId, 'Shared_A', 'Note', 'before'));
    assert.ok(state().setQuantity(room.modelId, expressId, 'Shared_A', 'Length', 4, QuantityType.Length));
    assert.ok(state().setProperty(room.modelId, expressId, 'Shared_B', 'Note', 'kept'));
    assert.ok(state().setQuantity(room.modelId, expressId, 'Shared_B', 'Length', 4, QuantityType.Length));
    await room.rebuilt();
    assert.equal(state().mutationViews.get(room.modelId)?.getNewEntity(room.id(wall)) ?? null, null);
    assert.ok(state().setProperty(room.modelId, room.id(wall), 'Shared_A', 'Note', 'edited'));
    assert.ok(state().setQuantity(room.modelId, room.id(wall), 'Shared_B', 'Length', 5, QuantityType.Length));
    const copy = guidOf(room, added(state().duplicateEntity(room.modelId, room.id(wall))).expressId);
    await settleRemesh();
    const file = await room.file(), copyId = byGuid(file, copy);
    const psets = extractPropertiesOnDemand(file, copyId), qsets = extractQuantitiesOnDemand(file, copyId);
    assert.equal(psets.find((set) => set.name === 'Shared_A')?.properties.find((p) => p.name === 'Note')?.value, 'edited');
    assert.equal(qsets.find((set) => set.name === 'Shared_A')?.quantities.find((q) => q.name === 'Length')?.value, 4);
    assert.equal(psets.find((set) => set.name === 'Shared_B')?.properties.find((p) => p.name === 'Note')?.value, 'kept');
    assert.equal(qsets.find((set) => set.name === 'Shared_B')?.quantities.find((q) => q.name === 'Length')?.value, 5);
  });

  it('does not copy an element of the shared file, and says why', async () => {
    const room = await joinRoom(fileOf()), id = room.id(FILE_WALL);
    const duplicate = state().duplicateEntity(room.modelId, id);
    assert.match('error' in duplicate ? duplicate.error : 'copied', OF_FILE);
    const clipboard = copySelectionToClipboard(state(), room.modelId, [id]);
    assert.match(clipboard.ok ? 'copied' : clipboard.reason ?? '', OF_FILE);
    const sources = copySources(state(), room.modelId, [id]);
    assert.match('refusal' in sources ? sources.refusal.reason : 'copied', OF_FILE);
    select(room, FILE_WALL);
    const ctx = contextOf(room);
    for (const [command, gesture] of [
      [ELEMENT_ARRAY, ELEMENT_ARRAY.init(ctx)],
      [ELEMENT_OFFSET, { ...ELEMENT_OFFSET.init(ctx) as object, storey: ctx.storeyId, plane: ctx.workplane, start: [0, 0], normal: [0, 1], distance: 1 }],
    ] as const) {
      const outcome = runTransaction(useViewerStore, command as Parameters<typeof runTransaction>[1], gesture, ctx);
      assert.match(outcome.ok ? 'copied' : outcome.reason, OF_FILE);
    }
    assert.throws(() => createStoreAdapter(useViewerStore).copyElements!(room.modelId, [id], [{ targetStoreyId: room.id(UPPER) }]), OF_FILE);
    assert.equal((await room.file()).getEntitiesByType('IFCWALL').length, 1);
  });

  it('does not put a copy of a moved wall at its old place, and says why', async () => {
    const room = await joinRoom(fileOf()), wall = await ownWall(room);
    const moved = state().translateEntity(room.modelId, room.id(wall), [1, 0, 0]);
    assert.ok(moved.ok, JSON.stringify(moved));
    await settleRemesh();
    await room.rebuilt();
    const duplicate = state().duplicateEntity(room.modelId, room.id(wall));
    assert.match('error' in duplicate ? duplicate.error : 'copied', MOVED);
  });

  for (const [how, move] of [
    ['moved', (modelId: string, id: number) => state().translateEntity(modelId, id, [1, 0, 0])],
    ['turned', (modelId: string, id: number) => state().rotateEntity(modelId, id, Math.PI / 2)],
  ] as const) {
    it(`does not copy a wall that was drawn and ${how} a moment ago either`, async () => {
      const room = await joinRoom(fileOf());
      const { expressId } = added(state().addWall(room.modelId, room.id(GROUND), {
        Name: 'Own', Start: [10, 0, 0], End: [10, 4, 0], Thickness: 0.2, Height: 2.5,
      }));
      await settleRemesh();
      const result = move(room.modelId, expressId);
      assert.ok(result.ok, JSON.stringify(result));
      assert.ok(state().mutationViews.get(room.modelId)?.getNewEntity(expressId), 'the model was not built again yet');
      const duplicate = state().duplicateEntity(room.modelId, expressId);
      assert.match('error' in duplicate ? duplicate.error : 'copied', MOVED);
      const clipboard = copySelectionToClipboard(state(), room.modelId, [expressId]);
      assert.match(clipboard.ok ? 'copied' : clipboard.reason ?? '', MOVED);
    });
  }
});

/** Axis 2 is at x = 8 and axis B at y = 7 of the storey. */
const GRID = { Name: 'Grid', Position: [2, 3, 0] as Vec3, ...rectangularGridAxes({ UOffsets: [0, 6], VOffsets: [0, 4] }) };
/** A strip per axis, of twelve triangles. */
const AXES = 4, STRIP = 36;
const gridIndices = () => authoredGridMeshes(state()).reduce((sum, { indices }) => sum + indices.length, 0);

describe('a grid drawn in a shared room, after the room refreshes (#14903)', () => {
  it('draws shared axes for a new arrival before they open an editor', async () => {
    const file = fileOf('IFC4', 'millimetre'), room = await joinRoom(file);
    added(addGridIn(useViewerStore, room.modelId, room.id(GROUND), GRID));
    await settleRemesh();
    const seededRoom = { update: roomYjs.encodeStateAsUpdate(room.doc), blobs: room.blobs };
    leaveRoom();
    await joinRoom(file, { seededRoom });
    // The harness opens an editor for commands. The first frame of a read-only join has none.
    const cold = { ...state(), mutationVersion: 0, mutationViews: new Map(), storeEditors: new Map() };
    const strips = authoredGridMeshes(cold);
    assert.equal(strips.reduce((sum, mesh) => sum + mesh.indices.length, 0), AXES * STRIP);
  });

  it('is still drawn in 3D, at the same place', async () => {
    const room = await joinRoom(fileOf('IFC4', 'millimetre'));
    added(addGridIn(useViewerStore, room.modelId, room.id(GROUND), GRID));
    await settleRemesh();
    assert.equal(gridIndices(), AXES * STRIP);
    await room.rebuilt();
    assert.equal(gridIndices(), AXES * STRIP);
    const xs = authoredGridMeshes(state()).flatMap(({ positions, origin }) => Array.from(positions).filter((_, i) => i % 3 === 0).map((x) => x + (origin?.[0] ?? 0)));
    assert.ok(Math.max(...xs) > 7.9 && Math.max(...xs) < 12, `it is some metres wide, not ${Math.max(...xs)}`);
  });

  it('has its axes in metres to snap to, in a file in millimetres', async () => {
    const room = await joinRoom(fileOf('IFC4', 'millimetre'));
    added(addGridIn(useViewerStore, room.modelId, room.id(GROUND), GRID));
    await settleRemesh();
    await room.rebuilt();
    const { axes } = extractGridAxesForStorey(room.store(), room.id(GROUND), state().mutationViews.get(room.modelId));
    const two = axes.find(({ AxisTag }) => AxisTag === '2'), b = axes.find(({ AxisTag }) => AxisTag === 'B');
    assert.ok(two && b);
    for (const end of [two.a, two.b]) assert.ok(Math.abs(end[0] - 8) < 1e-6, `axis 2 is at ${end[0]}`);
    for (const end of [b.a, b.b]) assert.ok(Math.abs(end[1] - 7) < 1e-6, `axis B is at ${end[1]}`);
  });

  it('is the only one drawn here: a grid of the shared file has its own lines', async () => {
    const room = await joinRoom(fileOf('IFC4', 'metre', [
      '#300=IFCCARTESIANPOINT((0.,0.));', '#301=IFCCARTESIANPOINT((5.,0.));', '#302=IFCCARTESIANPOINT((0.,5.));',
      '#303=IFCPOLYLINE((#300,#301));', '#304=IFCPOLYLINE((#300,#302));', "#305=IFCGRIDAXIS('A',#303,.T.);", "#306=IFCGRIDAXIS('1',#304,.T.);",
      "#307=IFCGRID('0grid00000000000000000',$,'File grid',$,$,#309,$,(#305),(#306),$,$);",
      "#308=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relgrid00000000000000',$,$,$,(#307),#41);", '#309=IFCLOCALPLACEMENT(#17,#6);',
    ]));
    assert.equal(gridIndices(), 0);
    added(addGridIn(useViewerStore, room.modelId, room.id(GROUND), GRID));
    await settleRemesh();
    await room.rebuilt();
    assert.equal(gridIndices(), AXES * STRIP);
  });
});

describe('someone who joined a shared room adds a storey (#14903)', () => {
  for (const [schema, unit] of [['IFC4', 'metre'], ['IFC2X3', 'millimetre']] as const) {
    it(`builds on it after the room refreshes, ${schema} in ${unit}`, async () => {
      const room = await joinRoom(fileOf(schema, unit), { schema });
      const outcome = commitStoreyOp(useViewerStore, room.modelId, { kind: 'add', params: { Name: 'Loft', Elevation: 9, referenceStoreyId: room.id(UPPER) } });
      assert.ok(outcome.ok && outcome.storeyId !== null, JSON.stringify(outcome));
      const loft = guidOf(room, outcome.storeyId);
      await room.rebuilt();
      const { expressId } = added(state().addWall(room.modelId, room.id(loft), {
        Name: 'On the loft', Start: [1, 0, 0], End: [5, 0, 0], Thickness: 0.2, Height: 2.5,
      }));
      await settleRemesh();
      const wall = guidOf(room, expressId), file = await room.file(), storey = byGuid(file, loft), scale = unit === 'metre' ? 1 : 1000;
      assert.equal(file.getEntity(storey)?.attributes[2], 'Loft');
      assert.equal(Number(file.getEntity(storey)?.attributes[9]) / scale, 9);
      assert.deepEqual(storeyOf(file, byGuid(file, wall)), [loft]);
      assert.equal(follow(file, byGuid(file, wall), 5, 0), follow(file, storey, 5), 'the wall stands on the placement of the storey');
    });
  }
});
