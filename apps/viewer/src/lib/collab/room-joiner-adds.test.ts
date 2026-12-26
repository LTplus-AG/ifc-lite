/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14903: someone who joined a shared room could not add an element. Their model is rebuilt from the room, which had
 * the elements of the file, but not the records without a GlobalId that a new element refers to.
 *
 * Every file here has a storey that is moved and turned, under a building that is too, so an element that lost a part
 * of that would be elsewhere.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { QuantityType } from '@ifc-lite/data';
import type { MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { getSchemaRegistryForVersion, type IfcDataStore } from '@ifc-lite/parser';
import { evaluateFilterGroupsFederated } from '@ifc-lite/rules';
import { useViewerStore } from '@/store';
import { setWallTop } from '@/components/viewer/model-inspector/WallTopRow.js';
import { addClassificationAssociation, addMaterialAssociation } from '@/lib/authoring/associations.js';
import { storeyAuthoringFrame } from '@/lib/authoring/storey-authoring-frame.js';
import { DOOR_PLACE, OPENING_PLACE, WINDOW_PLACE } from '@/lib/commands/modeling/commands/hosted-place.js';
import type { CommandContext, Workplane } from '@/lib/commands/modeling/types.js';
import { recordWallTop, resolveWallTop } from '@/lib/commands/modeling/wall-top.js';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import type { AuthoredElement } from '@/store/slices/authoredElement.js';
import { commitStoreyOp, storeyOpRefusals } from '@/store/slices/mutation-storey.js';
import { editsLostByLeaving } from '@/store/slices/unsent-edit-leave.js';
import { ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, parseStep, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { entityForPath, pathForEntity, registerEntityPath } from './entity-paths.js';
import { attachRemoteApply, type CollabDocApi } from './mutation-bridge.js';
import { roomSlotRef } from './model-slot-ref.js';
import { createRemoteOverlayEntity } from './remote-entity-create.js';
import { deletedRoomEntity, noteDeletedRoomEntity } from './deleted-room-entities.js';
import { exportFailureMessage, exportModelStep } from '@/lib/export/model-step-export.js';
import { StepExporter } from '@ifc-lite/export';
import { canExportRoomAsStep, roomStepExportSource } from './room-step-export.js';
import { attributeNamesForStore, referenceAttributeSlotsForStore } from './schema-attribute-names.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
const PLACED = '0storey000000000000000', UNPLACED = '1storey000000000000000';
const UNITS = {
  metre: { scale: 1, records: ['#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'] },
  millimetre: { scale: 1000, records: ['#8=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'] },
  foot: { scale: 1 / 0.3048, records: [
    '#8=IFCCONVERSIONBASEDUNIT(#80,.LENGTHUNIT.,\'FOOT\',#81);', '#80=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);',
    '#81=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#82);', '#82=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  ] },
};

/** The building stands at (10, 20); the storey is 3 m above, turned by a quarter. */
function fileOf(schema: Schema = 'IFC4', unit: keyof typeof UNITS = 'metre'): string {
  const { scale, records } = UNITS[unit], owner = schema === 'IFC2X3' ? '#2' : '$';
  const length = (metres: number) => (metres * scale).toFixed(6);
  return stepFile([
    `#1=IFCPROJECT('0proj00000000000000000',${owner},'P',$,$,$,$,(#7),#9);`,
    '#2=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,1700000000);', "#3=IFCPERSONANDORGANIZATION(#30,#31,$);", "#30=IFCPERSON($,'Doe','Jo',$,$,$,$,$);",
    "#31=IFCORGANIZATION($,'Office',$,$,$);", "#4=IFCAPPLICATION(#31,'1','Tool','tool');",
    '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
    "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);", '#9=IFCUNITASSIGNMENT((#8));', ...records,
    "#70=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#7,$,.MODEL_VIEW.,$);",
    "#71=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis','Model',*,*,*,*,#7,$,.GRAPH_VIEW.,$);",
    `#10=IFCCARTESIANPOINT((${length(10)},${length(20)},0.));`, '#11=IFCAXIS2PLACEMENT3D(#10,$,$);', '#12=IFCLOCALPLACEMENT($,#11);',
    `#13=IFCCARTESIANPOINT((0.,0.,${length(3)}));`, '#14=IFCDIRECTION((0.,0.,1.));', '#15=IFCDIRECTION((0.,1.,0.));',
    '#16=IFCAXIS2PLACEMENT3D(#13,#14,#15);', '#17=IFCLOCALPLACEMENT(#12,#16);',
    `#40=IFCBUILDING('0bldg00000000000000000',${owner},'House',$,$,#12,$,$,.ELEMENT.,$,$,$);`,
    `#41=IFCBUILDINGSTOREY('${PLACED}',${owner},'Placed',$,$,#17,$,$,.ELEMENT.,${length(3)});`,
    `#42=IFCBUILDINGSTOREY('${UNPLACED}',${owner},'Unplaced',$,$,$,$,$,.ELEMENT.,${length(6)});`,
    `#50=IFCRELAGGREGATES('0relagg000000000000000',${owner},$,$,#1,(#40));`,
    `#51=IFCRELAGGREGATES('1relagg000000000000000',${owner},$,$,#40,(#41,#42));`,
  ], schema);
}

const named = { Name: 'New', Description: 'Added', ObjectType: 'Type A' }, tagged = { ...named, Tag: 'T1' };
const line = { Start: [1, 0, 0] as [number, number, number], End: [5, 0, 0] as [number, number, number] };
const WALL: AuthoredElement = { kind: 'wall', params: { ...tagged, ...line, Thickness: 0.2, Height: 2.5 } };
const ELEMENTS: AuthoredElement[] = [
  WALL,
  { kind: 'column', params: { ...tagged, Position: [1, 2, 0], Width: 0.3, Depth: 0.3, Height: 3 } },
  { kind: 'slab', params: { ...tagged, Position: [1, 2, 0], Width: 4, Depth: 3, Thickness: 0.2 } },
  { kind: 'beam', params: { ...tagged, ...line, Width: 0.2, Height: 0.4 } },
  { kind: 'member', params: { ...tagged, ...line, Width: 0.1, Height: 0.1 } },
  { kind: 'plate', params: { ...tagged, Position: [1, 2, 0], Width: 1, Depth: 1, Thickness: 0.02 } },
  { kind: 'door', params: { ...tagged, Position: [1, 2, 0], Width: 0.9, Height: 2.1 } },
  { kind: 'window', params: { ...tagged, Position: [1, 2, 1], Width: 1.2, Height: 1.2 } },
  { kind: 'space', params: { ...named, Position: [1, 2, 0], Width: 4, Depth: 3, Height: 3 } },
  { kind: 'roof', params: { ...tagged, Position: [1, 2, 0], Width: 4, Depth: 3, Thickness: 0.2 } },
];

type Room = Awaited<ReturnType<typeof joinRoom>>;
const state = () => useViewerStore.getState();

/** Adds with the tool. Returns the GlobalId of the element. */
async function add(room: Room, element: AuthoredElement, storey = PLACED): Promise<string> {
  const result = tryAdd(room, element, storey);
  assert.ok('expressId' in result, 'error' in result ? result.error : '');
  await settleRemesh();
  return pathForEntity(room.store(), result.expressId)!.split('/').pop()!;
}
function tryAdd(room: Room, element: AuthoredElement, storey = PLACED): { expressId: number } | { error: string } {
  const action = Reflect.get(state(), `add${element.kind[0].toUpperCase()}${element.kind.slice(1)}`) as (m: string, s: number, p: unknown) => { expressId: number };
  return action(room.modelId, room.id(storey), element.params);
}

const byGuid = (file: IfcDataStore, guid: string): number => {
  const id = file.entities.getExpressIdByGlobalId(guid);
  assert.ok(id > 0, `${guid} is in the file`);
  return id;
};

/** A record with everything it refers to in place of the references, and without identities of its own. */
function written(file: IfcDataStore, id: number): unknown {
  const record = file.getEntity(id);
  assert.ok(record, `#${id} is in the file`);
  const names = attributeNamesForStore(file, record.type), refers = referenceAttributeSlotsForStore(file, record.type);
  const expand = (value: unknown): unknown => typeof value === 'number' ? written(file, value) : Array.isArray(value) ? value.map(expand) : value;
  return [record.type.toUpperCase(), ...record.attributes.map((value, i) => names[i] === 'GlobalId' ? 'guid' : refers[i] ? expand(value) : value)];
}

/** The element as it is in the owner's file, and the storey that has it. */
async function inOwnersFile(room: Room, guid: string) {
  const file = await room.file(), id = byGuid(file, guid);
  const holders = ['IFCRELCONTAINEDINSPATIALSTRUCTURE', 'IFCRELAGGREGATES'].flatMap((type) => file.getEntitiesByType(type))
    .filter(({ attributes }) => attributes.slice(4).some((value) => Array.isArray(value) && value.includes(id)));
  return { element: written(file, id), holders: holders.map((holder) => written(file, holder.expressId)) };
}

let mesher: ReturnType<typeof installScriptedMesher>;
beforeEach(() => { mesher = installScriptedMesher(); });
afterEach(async () => { await settleRemesh(); leaveRoom(); mesher.restore(); });

describe('someone who joined a shared room adds an element (#14903)', () => {
  for (const [schema, unit] of [['IFC4', 'metre'], ['IFC2X3', 'millimetre'], ['IFC4X3', 'foot']] as const) {
    for (const element of ELEMENTS) {
      it(`${element.kind}, ${schema} in ${unit}: the owner's file gets what it gets when the owner adds it`, async () => {
        const file = fileOf(schema, unit), joined = await joinRoom(file, { schema });
        const byJoiner = await inOwnersFile(joined, await add(joined, element));
        leaveRoom();
        const owner = await joinRoom(file, { schema, owner: true });
        assert.deepEqual(byJoiner, await inOwnersFile(owner, await add(owner, element)));
        assert.equal(byJoiner.holders.length, 1, 'it is on the storey');
      });
    }
  }

  it('everyone in the room sees it on its storey, and who joins later too', async () => {
    const room = await joinRoom(fileOf()), present = room.person();
    await present.now();
    const guid = await add(room, WALL);
    for (const model of [await present.now(), await room.late()]) {
      const wall = entityForPath(model, roomPath(guid))!;
      assert.equal(model.entities.getName(wall), 'New');
      assert.equal(model.spatialHierarchy?.elementToStorey.get(wall), entityForPath(model, roomPath(PLACED)));
    }
  });

  it('sees it in the place where the file has it', async () => {
    const room = await joinRoom(fileOf('IFC4', 'millimetre'));
    await add(room, WALL);
    const meshes = state().models.get(room.modelId)!.geometryResult!.meshes;
    assert.equal(meshes.length, 1);
    const { positions, origin = [0, 0, 0] } = meshes[0], range = (axis: number) => {
      const values = Array.from(positions).filter((_, i) => i % 3 === axis).map((value) => value + origin[axis]);
      return [Math.min(...values), Math.max(...values)].map((value) => Number(value.toFixed(3)));
    };
    // Along +Y of the model, which is -Z on screen, from (10, 21) to (10, 25), 3 m up.
    assert.deepEqual([range(0), range(1), range(2)], [[9.9, 10.1], [3, 5.5], [-25, -21]]);
  });

  const yRangeOf = (room: Room) => {
    const meshes = state().models.get(room.modelId)!.geometryResult!.meshes;
    assert.equal(meshes.length, 1);
    const { positions, origin = [0, 0, 0] } = meshes[0];
    const ys = Array.from(positions).filter((_, i) => i % 3 === 1).map((v) => v + origin[1]);
    return [Math.min(...ys), Math.max(...ys)].map((v) => Number(v.toFixed(3)));
  };
  const COLUMN: AuthoredElement = { kind: 'column', params: { ...tagged, Position: [0, 0, 0], Width: 0.3, Depth: 0.3, Height: 3 } };

  it('draws at building + storey placement height above sea level (400 + 3 = 403 m) even when Elevation is 3', async () => {
    const highBuilding = fileOf().replace('#10=IFCCARTESIANPOINT((10.000000,20.000000,0.));', '#10=IFCCARTESIANPOINT((10.000000,20.000000,400.));');
    const room = await joinRoom(highBuilding);
    await add(room, COLUMN, PLACED);
    assert.deepEqual(yRangeOf(room), [403, 406]);
  });

  it('draws at storey placement height (3 m) even when Elevation is 403', async () => {
    const highElevation = fileOf().replace('ELEMENT.,3.000000);', 'ELEMENT.,403.000000);');
    const room = await joinRoom(highElevation);
    await add(room, COLUMN, PLACED);
    assert.deepEqual(yRangeOf(room), [3, 6]);
  });

  it('draws at the raised storey placement height (7 m) after a peer updates the point and rebuilds', async () => {
    const room = await joinRoom(fileOf());
    collab.setAttribute(room.doc, roomPath('ifc-lite-ref-13'), 'bsi::ifc::prop::Coordinates', [0, 0, 7]);
    await room.rebuilt();
    await add(room, COLUMN, PLACED);
    assert.deepEqual(yRangeOf(room), [7, 10]);
  });

  const remoteDelta = (baseDoc: RoomDoc, edit: (peer: RoomDoc) => void): Uint8Array => {
    const peer = collab.createCollabDoc();
    try {
      roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(baseDoc));
      peer.transact(() => edit(peer));
      return roomYjs.encodeStateAsUpdate(peer);
    } finally {
      peer.destroy();
    }
  };

  const waitForGeometryRef = async (doc: RoomDoc, path: string): Promise<boolean> => {
    for (const end = Date.now() + 2_000; Date.now() < end;) {
      if (collab.getGeometryRef(doc, path)) return true;
      await new Promise((next) => setTimeout(next, 15));
    }
    return Boolean(collab.getGeometryRef(doc, path));
  };

  it('applies a remote Storey Manager height edit (3 m -> 7 m) to the owner export and to a joiner adding immediately before rebuild', async () => {
    const file = fileOf().replace('ELEMENT.,6.000000);', 'ELEMENT.,10.000000);');
    const author = await joinRoom(file, { owner: true });
    const initialDoc = roomYjs.encodeStateAsUpdate(author.doc);
    const outcome = commitStoreyOp(useViewerStore, author.modelId, {
      kind: 'level', edit: { kind: 'elevation', storeyId: 41, Elevation: 7 },
    });
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    const delta = roomYjs.encodeStateAsUpdate(author.doc);
    leaveRoom();

    const owner = await joinRoom(file, { owner: true, initialDoc });
    roomYjs.applyUpdate(owner.doc, delta);
    assert.equal(state().collabGeometryNotice, null);
    const ownerFrame = storeyAuthoringFrame(owner.store(), 41, undefined, state().mutationViews.get(owner.modelId));
    assert.equal(ownerFrame.unavailable, undefined);
    assert.equal(ownerFrame.elevation, 7);
    const exported = await owner.file();
    assert.equal(exported.getEntity(41)?.attributes[9], 7);
    const placementId = Number(exported.getEntity(41)?.attributes[5]);
    const axisId = Number(exported.getEntity(placementId)?.attributes[1]);
    const pointId = Number(exported.getEntity(axisId)?.attributes[0]);
    assert.deepEqual(exported.getEntity(pointId)?.attributes[0], [0, 0, 7]);
    leaveRoom();

    const joined = await joinRoom(file, { initialDoc });
    roomYjs.applyUpdate(joined.doc, delta);
    assert.equal(state().collabGeometryNotice, null);
    // Add immediately BEFORE rebuild: the joiner draws at 7..10 m and publishes its mesh ref to the room.
    const guid = await add(joined, COLUMN, PLACED);
    assert.deepEqual(yRangeOf(joined), [7, 10]);
    assert.equal(await waitForGeometryRef(joined.doc, roomPath(guid)), true, 'geometry ref reaches the room');
  });

  it('applies a remote shared-point Coordinates edit (3 m -> 7 m) to the owner export and to a joiner adding immediately before rebuild', async () => {
    const owner = await joinRoom(fileOf(), { owner: true });
    const initialDoc = roomYjs.encodeStateAsUpdate(owner.doc);
    const delta = remoteDelta(owner.doc, (peer) => {
      collab.setAttribute(peer, roomPath('ifc-lite-ref-13'), 'bsi::ifc::prop::Coordinates', [0, 0, 7]);
    });
    roomYjs.applyUpdate(owner.doc, delta);
    assert.equal(state().collabGeometryNotice, null);
    const ownerFrame = storeyAuthoringFrame(owner.store(), 41, undefined, state().mutationViews.get(owner.modelId));
    assert.equal(ownerFrame.unavailable, undefined);
    assert.equal(ownerFrame.elevation, 7);
    const exported = await owner.file();
    assert.deepEqual(exported.getEntity(13)?.attributes[0], [0, 0, 7]);
    leaveRoom();

    const joined = await joinRoom(fileOf(), { initialDoc });
    roomYjs.applyUpdate(joined.doc, delta);
    assert.equal(state().collabGeometryNotice, null);
    // Add immediately BEFORE rebuild: the joiner draws at 7..10 m and publishes its mesh ref to the room.
    const guid = await add(joined, COLUMN, PLACED);
    assert.deepEqual(yRangeOf(joined), [7, 10]);
    assert.equal(await waitForGeometryRef(joined.doc, roomPath(guid)), true, 'geometry ref reaches the room');
  });

  it('notifies the owner and keeps the valid source placement when a malformed remote ObjectPlacement arrives live', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const owner = await joinRoom(fileOf(), { owner: true });
    const delta = remoteDelta(owner.doc, (peer) => {
      collab.setAttribute(peer, roomPath(PLACED), 'bsi::ifc::prop::ObjectPlacement', '[object Object]');
    });
    roomYjs.applyUpdate(owner.doc, delta);
    assert.match(String(state().collabGeometryNotice), /expected IFC references in this room attribute/);
    const exported = await owner.file();
    assert.equal(exported.getEntity(41)?.attributes[5], 17);
    assert.deepEqual(exported.getEntity(13)?.attributes[0], [0, 0, 3]);
  });

  it('gives a storey that has no placement in the file one, as the owner does', async () => {
    const joined = await joinRoom(fileOf('IFC4', 'millimetre'));
    const byJoiner = await inOwnersFile(joined, await add(joined, WALL, UNPLACED));
    leaveRoom();
    const owner = await joinRoom(fileOf('IFC4', 'millimetre'), { owner: true });
    assert.deepEqual(byJoiner, await inOwnersFile(owner, await add(owner, WALL, UNPLACED)));
  });

  it('takes it back with undo, and nothing of the file with it', async () => {
    const room = await joinRoom(fileOf()), content = () => [...collab.iterEntities(room.doc)].map(([path]) => path).sort(), before = content();
    const guid = await add(room, WALL);
    state().undo(room.modelId);
    assert.deepEqual(content(), before);
    state().redo(room.modelId);
    assert.ok(collab.hasEntity(room.doc, roomPath(guid)));
  });

  it('keeps editsLostByLeaving accurate across joiner add, unsent edit, rebuild, redo, and delete (#14875)', async () => {
    const room = await joinRoom(fileOf());
    const guid = await add(room, WALL, PLACED);
    assert.equal(editsLostByLeaving(useViewerStore), 0, 'sent joiner add is not unsent');
    await room.rebuilt();
    state().setQuantity(room.modelId, room.id(guid), 'Qto', 'Length', 4.5, QuantityType.Length);
    assert.equal(editsLostByLeaving(useViewerStore), 1);
    state().undo(room.modelId);
    assert.equal(editsLostByLeaving(useViewerStore), 0);
    collab.createEntity(room.doc, roomPath('0peerwall0000000000000'), { ifcClass: 'IfcWall' });
    await room.rebuilt();
    state().redo(room.modelId);
    assert.equal(editsLostByLeaving(useViewerStore), 1);
    state().undo(room.modelId);
    assert.equal(editsLostByLeaving(useViewerStore), 0);
  });
});

const isFileRecord = (path: string) => path.includes('/ifc-lite-ref-');
const olderRoom = (doc: RoomDoc) => {
  for (const path of Array.from(collab.iterEntities(doc), ([key]) => key)) if (isFileRecord(path)) collab.deleteEntity(doc, path);
  for (const storey of [PLACED, UNPLACED]) collab.deleteAttribute(doc, roomPath(storey), 'bsi::ifc::prop::ObjectPlacement');
};

describe('a room without the records of the file (#14903)', () => {

  it('says that it has to be shared again, and adds nothing', async () => {
    const room = await joinRoom(fileOf(), { changeRoom: olderRoom }), before = [...collab.iterEntities(room.doc)].length;
    for (const storey of [PLACED, UNPLACED]) {
      const result = tryAdd(room, WALL, storey);
      assert.match('error' in result ? result.error : 'added', /share it again in a new room/);
    }
    assert.equal([...collab.iterEntities(room.doc)].length, before);
    assert.equal(state().mutationViews.get(room.modelId)!.getNewEntities().length, 0);
  });

  /** The room lost `attribute` of the record that is #`id` in the file. */
  const without = (id: number, attribute: string) => (doc: RoomDoc) => collab.deleteAttribute(doc, roomPath(`ifc-lite-ref-${id}`), `bsi::ifc::prop::${attribute}`);

  it('refuses a storey when a record far below its placement is not whole, and names what is missing', async () => {
    const room = await joinRoom(fileOf(), { changeRoom: without(13, 'Coordinates') }), before = [...collab.iterEntities(room.doc)].length;
    const result = tryAdd(room, WALL, PLACED);
    assert.match('error' in result ? result.error : 'added', /share it again in a new room/);
    assert.equal([...collab.iterEntities(room.doc)].length, before);
    assert.match(String(state().collabGeometryNotice), /ifc-lite-ref-13\.Coordinates: missing/);
    await add(room, WALL, UNPLACED);
  });

  for (const [id, attribute, what] of [[5, 'Coordinates', 'the origin of the context'], [70, 'TargetView', 'the Body context, though the one above it is whole']] as const) {
    it(`refuses every storey without ${what}`, async () => {
      const room = await joinRoom(fileOf(), { changeRoom: without(id, attribute) }), before = [...collab.iterEntities(room.doc)].length;
      for (const storey of [PLACED, UNPLACED]) {
        const result = tryAdd(room, WALL, storey);
        assert.match('error' in result ? result.error : 'added', /share it again in a new room/);
      }
      assert.equal([...collab.iterEntities(room.doc)].length, before);
      assert.equal(state().mutationViews.get(room.modelId)!.getNewEntities().length, 0);
    });
  }

  const levels = Array.from({ length: 1_001 }, (_, i) => `#${1000 + i}=IFCLOCALPLACEMENT(${i === 1_000 ? '$' : `#${1001 + i}`},#6);`).join('\n');
  for (const [what, placement, more] of [['cannot be read', 999, ''], ['has too many records', 1000, `\n${levels}`]] as const) {
    it(`refuses only the storey whose placement ${what}`, async () => {
      const room = await joinRoom(fileOf().replace('#17,$,$,.ELEMENT.', `#${placement},$,$,.ELEMENT.`).replace('\nENDSEC;\nEND-ISO', `${more}\nENDSEC;\nEND-ISO`));
      const refused = tryAdd(room, WALL, PLACED);
      assert.match('error' in refused ? refused.error : 'added', /Correct the source file before sharing it again/);
      await add(room, WALL, UNPLACED);
      assert.ok([...collab.iterEntities(room.doc)].length < 100, 'a part of a placement is not shared');
    });
  }

  it('refuses every storey when a context in the file cannot be read', async () => {
    const room = await joinRoom(fileOf().replace('#6=IFCAXIS2PLACEMENT3D(#5,$,$);', '#6=IFCAXIS2PLACEMENT3D(#999,$,$);'));
    for (const storey of [PLACED, UNPLACED]) {
      const result = tryAdd(room, WALL, storey);
      assert.match('error' in result ? result.error : 'added', /People who joined cannot add elements on this storey.*Correct the source file before sharing it again/);
    }
    assert.equal([...collab.iterEntities(room.doc)].filter(([path]) => isFileRecord(path)).length, 0);
  });

  it('refuses every storey with the source-file notice when the file has no representation context at all', async () => {
    const noContexts = fileOf()
      .replace("(#7),#9", "$,#9")
      .replace(/^#7=.*\n/m, '')
      .replace(/^#70=.*\n/m, '')
      .replace(/^#71=.*\n/m, '');
    const room = await joinRoom(noContexts);
    for (const storey of [PLACED, UNPLACED]) {
      const result = tryAdd(room, WALL, storey);
      assert.match('error' in result ? result.error : 'added', /People who joined cannot add elements on this storey.*Correct the source file before sharing it again/);
    }
    assert.equal([...collab.iterEntities(room.doc)].filter(([path]) => isFileRecord(path)).length, 0);
  });

  it('drops storeys past the 5,000 cumulative file-record cap while keeping earlier storeys', async () => {
    // 6 storeys with 900 placement hops each: first 5 fit (~4,500 records), 6th crosses 5,000 and is skipped.
    const extraLines: string[] = [];
    const extraGuids: string[] = [];
    for (let s = 0; s < 6; s++) {
      const base = 2000 + s * 1000;
      for (let i = 0; i < 900; i++) {
        extraLines.push(`#${base + i}=IFCLOCALPLACEMENT(${i === 899 ? '$' : `#${base + i + 1}`},#6);`);
      }
      const guid = `0capstorey00000000000${s}`;
      extraGuids.push(guid);
      extraLines.push(`#${base + 950}=IFCBUILDINGSTOREY('${guid}',#10,'Cap ${s}',$,$,#${base},$,$,.ELEMENT.,${s}.);`);
    }
    const extraRefs = extraGuids.map((_, s) => `#${2000 + s * 1000 + 950}`).join(',');
    const source = fileOf()
      .replace('(#30,#31)', `(#30,#31,${extraRefs})`)
      .replace('\nENDSEC;\nEND-ISO', `\n${extraLines.join('\n')}\nENDSEC;\nEND-ISO`);
    const room = await joinRoom(source);
    await add(room, WALL, PLACED);
    const refused = tryAdd(room, WALL, extraGuids[5]!);
    assert.match('error' in refused ? refused.error : 'added', /Correct the source file before sharing it again/);
  });

  it('drops a placement with an undecodable room reference and warns', async () => {
    const corrupt = (doc: RoomDoc) => collab.setAttribute(doc, roomPath('ifc-lite-ref-17'), 'bsi::ifc::prop::RelativePlacement', { 'ifc-lite::entityPath': '/0/missing-ref' });
    const room = await joinRoom(fileOf(), { changeRoom: corrupt });
    const result = tryAdd(room, WALL, PLACED);
    assert.match('error' in result ? result.error : 'added', /share it again in a new room/);
    assert.match(String(state().collabGeometryNotice), /ifc-lite-ref-17\.RelativePlacement: unresolved room reference/);
    await add(room, WALL, UNPLACED);
  });

  it('warns and leaves the room share intact when reading file records throws', async (t) => {
    const warnings: unknown[][] = [];
    t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args); });
    const { shareFileRecords } = await import('./file-records.js');
    const doc = collab.createCollabDoc();
    const store = await parseStep(fileOf());
    t.mock.method(store.entityIndex.byType, 'get', () => { throw new Error('boom'); });
    shareFileRecords({ doc, transact: (fn) => fn() }, collab, store, roomSlotRef(0));
    assert.equal(warnings.length, 1);
    assert.equal([...collab.iterEntities(doc)].length, 0);
  });

  it('leaves store.sharedFile unset for native IFC5 rooms', async () => {
    const { hydrateStructuredEntityAttributes } = await import('./room-structured-attributes.js');
    const store = await parseStep(fileOf());
    store.sharedFile = undefined;
    hydrateStructuredEntityAttributes(store, new Map(), () => undefined, 'IFC5');
    assert.equal(store.sharedFile, undefined);
  });
});

describe('the records of the file in a room (#14903)', () => {
  for (const schema of ['IFC2X3', 'IFC4'] as const) it(`are those that new elements refer to, without the people of the file, in ${schema}`, async () => {
    const room = await joinRoom(fileOf(schema), { schema });
    const classes = [...collab.iterEntities(room.doc)].filter(([path]) => isFileRecord(path)).map(([, entity]) =>
      (collab.entityToJSON(entity).attributes['bsi::ifc::class'] as { code: string }).code).sort();
    assert.deepEqual(classes, [
      'IfcAxis2Placement3D', 'IfcAxis2Placement3D', 'IfcAxis2Placement3D', 'IfcCartesianPoint', 'IfcCartesianPoint', 'IfcCartesianPoint',
      'IfcDirection', 'IfcDirection', 'IfcGeometricRepresentationContext', 'IfcGeometricRepresentationSubContext',
      'IfcGeometricRepresentationSubContext', 'IfcLocalPlacement', 'IfcLocalPlacement', 'IfcOwnerHistory',
    ]);
    assert.doesNotMatch(JSON.stringify(collab.snapshotToIfcx(room.doc)), /Doe|Office/);
  });

  it('are found again by an owner who comes back to the room', async () => {
    const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore(), slot = roomSlotRef(0);
    const share = async () => {
      const store = await parseStep(fileOf());
      await ownerShare(doc, blobs, [{ modelId: 'owner', name: 'a.ifc', store, isIfcx: false, meshes: [], idOffset: 0, schemaVersion: 'IFC4' }], new Map([['owner', slot]]));
      return entityForPath(store, roomPath('ifc-lite-ref-17'));
    };
    assert.equal(await share(), 17);
    assert.equal(await share(), 17);
  });

  it('keep an IFC export of the whole room possible, until one of them is changed (including live before rebuild)', async () => {
    const room = await joinRoom(fileOf()), point = roomPath('ifc-lite-ref-13');
    assert.ok(canExportRoomAsStep(room.store()));
    assert.ok(canExportRoomAsStep(await room.late()));
    collab.setAttribute(room.doc, point, 'bsi::ifc::prop::Coordinates', [0, 0, 4]);
    assert.ok(!canExportRoomAsStep(room.store()), 'live current() check sees the edit before reconstruct drains');
    assert.ok(!canExportRoomAsStep(await room.late()), 'the file that was shared has the storey at 3 m');
  });

  it('do not hide from the export that a storey got the placement of another', async () => {
    const room = await joinRoom(fileOf()), store = room.store(), view = new MutablePropertyView(store.properties, room.modelId);
    assert.ok(canExportRoomAsStep(store, view));
    view.setPositionalAttribute(room.id(UNPLACED), 5, `#${room.id('ifc-lite-ref-17')}`);
    assert.ok(!canExportRoomAsStep(store, view), 'an edit here that the room does not have yet');
    const { attributes } = collab.entityToJSON(collab.getEntity(room.doc, roomPath(PLACED))!);
    collab.setAttribute(room.doc, roomPath(UNPLACED), 'bsi::ifc::prop::ObjectPlacement', attributes['bsi::ifc::prop::ObjectPlacement']);
    assert.ok(!canExportRoomAsStep(await room.late()), 'the file that was shared has no placement for it');
  });

  it('are changed when they have another class', async () => {
    const room = await joinRoom(fileOf()), file = await parseStep(fileOf());
    const { isFileRecordUnchanged } = await import('./file-records.js');
    const { attributes } = collab.entityToJSON(collab.getEntity(room.doc, roomPath('ifc-lite-ref-14'))!);
    assert.ok(isFileRecordUnchanged(file, roomSlotRef(0), 14, attributes));
    assert.ok(!isFileRecordUnchanged(file, roomSlotRef(0), 14, { ...attributes, 'bsi::ifc::class': { code: 'IfcCartesianPoint' } }));
  });

  it('are not mistaken for another record that has the same number in a rebuilt model', async () => {
    const room = await joinRoom(fileOf()), store = room.store(), view = new MutablePropertyView(store.properties, room.modelId);
    const own = room.id('ifc-lite-ref-13'), other = roomPath('ifc-lite-ref-900');
    const write = createRemoteOverlayEntity(store, view, other, 'IfcCartesianPoint', { 'bsi::ifc::prop::Coordinates': [7, 7, 7] }, undefined, own);
    write?.();
    assert.equal(entityForPath(store, roomPath('ifc-lite-ref-13')), own);
    assert.notEqual(entityForPath(store, other), own);
  });

  const SECOND_HISTORY = [
    '#200=IFCOWNERHISTORY(#201,#204,$,.ADDED.,$,$,$,1700000001);',
    '#201=IFCPERSONANDORGANIZATION(#202,#203,$);',
    "#202=IFCPERSON($,'Smith','Alice',$,$,$,$,$);",
    "#203=IFCORGANIZATION($,'SecretFirm',$,$,$);",
    "#204=IFCAPPLICATION(#203,'2','SecretCAD','secretcad');",
    '#206=IFCCARTESIANPOINT((0.,0.,0.));',
    '#207=IFCAXIS2PLACEMENT3D(#206,$,$);',
    '#208=IFCLOCALPLACEMENT(#17,#207);',
    "#210=IFCWALL('0wall2hist000000000000',#200,'W2',$,$,#208,$,$,$);",
    "#211=IFCRELCONTAINEDINSPATIALSTRUCTURE('0rel2hist0000000000000',#200,$,$,(#210),#41);",
  ].join('\n');

  for (const schema of ['IFC2X3', 'IFC4'] as const) {
    it(`keeps person, organisation and application out of the room when the owner duplicates an element with a second IfcOwnerHistory (${schema})`, async () => {
      const file = fileOf(schema).replace('\nENDSEC;\nEND-ISO', `\n${SECOND_HISTORY}\nENDSEC;\nEND-ISO`);
      const room = await joinRoom(file, { schema, owner: true });
      const model = state().models.get(room.modelId)!;
      const wallMesh: MeshData = {
        expressId: state().toGlobalId(room.modelId, 210), ifcType: 'IfcWall',
        positions: new Float32Array([0, 0, 0, 2, 0, 0, 2, 2, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1],
      };
      useViewerStore.setState({ models: new Map(state().models).set(room.modelId, { ...model, geometryResult: { meshes: [wallMesh], totalTriangles: 1, totalVertices: 3 } as typeof model.geometryResult }) });
      const dup = state().duplicateEntity(room.modelId, 210);
      assert.ok(dup && typeof dup === 'object' && 'expressId' in dup, dup && 'error' in dup ? String(dup.error) : '');
      // The second IfcOwnerHistory itself IS referenced in the room, without its person, organisation or application.
      assert.ok(collab.hasEntity(room.doc, roomPath('ifc-lite-ref-200')));
      assert.doesNotMatch(JSON.stringify(collab.snapshotToIfcx(room.doc)), /Doe|Office|Tool|Smith|Alice|SecretFirm|SecretCAD/);
    });
  }

  it('keeps person, organisation and application out of the room when the owner adds a wall after file records could not be shared', async () => {
    const unreadable = fileOf('IFC2X3').replace('#6=IFCAXIS2PLACEMENT3D(#5,$,$);', '#6=IFCAXIS2PLACEMENT3D(#999,$,$);')
      .replace('#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,\'Model\',3,1.E-05,#6,$);', '#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,\'Model\',3,1.E-05,#6,$);\n#60=IFCAXIS2PLACEMENT3D(#5,$,$);\n#72=IFCGEOMETRICREPRESENTATIONCONTEXT($,\'Plan\',2,1.E-05,#60,$);');
    const room = await joinRoom(unreadable, { schema: 'IFC2X3', owner: true });
    assert.equal([...collab.iterEntities(room.doc)].filter(([path]) => isFileRecord(path)).length, 0);
    await add(room, WALL, PLACED);
    assert.doesNotMatch(JSON.stringify(collab.snapshotToIfcx(room.doc)), /Doe|Office|Tool/);
  });

  it('keeps person, organisation and application out of the room when an edit points OwnerHistory to a second IfcOwnerHistory', async () => {
    const file = fileOf('IFC4').replace('\nENDSEC;\nEND-ISO', `\n${SECOND_HISTORY}\nENDSEC;\nEND-ISO`);
    const room = await joinRoom(file, { schema: 'IFC4', owner: true });
    const script = createStoreAdapter(useViewerStore);
    script.setPositionalAttribute({ modelId: room.modelId, expressId: 41 }, 1, '#200');
    assert.doesNotMatch(JSON.stringify(collab.snapshotToIfcx(room.doc)), /Doe|Office|Tool|Smith|Alice|SecretFirm|SecretCAD/);
  });

  it('keeps shared file helper records out of the joined model entity table and filters (4 objects, zero helper types)', async () => {
    const room = await joinRoom(fileOf()), store = room.store();
    const joinedTypes = (await evaluateFilterGroupsFederated(
      [{ id: room.modelId, store }],
      [{ combinator: 'AND', rules: [{ kind: 'ifcType', op: 'notIn', values: ['IfcNonExistent'] }] }],
      { limit: Infinity },
    )).map((row) => row.ifcType).sort();
    assert.deepEqual(joinedTypes, ['IfcBuilding', 'IfcBuildingStorey', 'IfcBuildingStorey', 'IfcProject']);
    assert.equal(store.entities.count, 4);
  });

  it('skips room attribute names that the shared file schema does not declare without failing hydration', async () => {
    // In IFC2X3 IfcBuildingStorey has no PredefinedType; an older or IFC4 room attribute for it is ignored cleanly.
    const withExtraAttr = (doc: RoomDoc) => collab.setAttribute(doc, roomPath(PLACED), 'bsi::ifc::prop::PredefinedType', '.USERDEFINED.');
    const room = await joinRoom(fileOf('IFC2X3'), { schema: 'IFC2X3', changeRoom: withExtraAttr });
    await add(room, WALL, PLACED);
    assert.equal(state().collabGeometryNotice, null);
  });

  it('does not backfill file records into an existing room slot when the owner reconnects', async () => {
    const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore(), slot = roomSlotRef(0);
    const store = await parseStep(fileOf());
    await ownerShare(doc, blobs, [{ modelId: 'owner', name: 'a.ifc', store, isIfcx: false, meshes: [], idOffset: 0, schemaVersion: 'IFC4' }], new Map([['owner', slot]]));
    olderRoom(doc);
    assert.equal([...collab.iterEntities(doc)].filter(([path]) => isFileRecord(path)).length, 0);
    const storeAgain = await parseStep(fileOf());
    await ownerShare(doc, blobs, [{ modelId: 'owner', name: 'a.ifc', store: storeAgain, isIfcx: false, meshes: [], idOffset: 0, schemaVersion: 'IFC4' }], new Map([['owner', slot]]));
    assert.equal([...collab.iterEntities(doc)].filter(([path]) => isFileRecord(path)).length, 0);
  });

  it('writes the plain storey GlobalId (not the room path) into TopConstraint when a joiner attaches a wall to the storey above', async () => {
    const room = await joinRoom(fileOf());
    state().setAuthoringDefaults({ wallTop: 'storeyAbove' });
    const top = resolveWallTop(state(), room.modelId, room.id(PLACED), 0);
    assert.equal(top.attachTo, UNPLACED, 'resolveWallTop returns the plain IFC GlobalId, not /m0/...');
    const added = tryAdd(room, WALL, PLACED);
    assert.ok('expressId' in added);
    recordWallTop(state(), room.modelId, added.expressId, top.attachTo!);
    await settleRemesh();
    const guid = pathForEntity(room.store(), added.expressId)!.split('/').pop()!;
    const file = await room.file();
    const wallId = byGuid(file, guid);
    const psetRel = file.getEntitiesByType('IFCRELDEFINESBYPROPERTIES').find(({ attributes }) => Array.isArray(attributes[4]) && attributes[4].includes(wallId));
    assert.ok(psetRel, 'owner saved STEP has IfcRelDefinesByProperties for the new wall');
    const pset = file.getEntity(psetRel.attributes[5] as number);
    assert.equal(pset?.attributes[2], 'IfcLite_StoreyAttachment');
    const propIds = (pset?.attributes[4] ?? []) as number[];
    const topProp = propIds.map((id) => file.getEntity(id)).find((e) => e?.attributes[0] === 'TopConstraint');
    assert.deepEqual(topProp?.attributes[2], ['IFCLABEL', UNPLACED], 'owner saved STEP holds the plain GlobalId in TopConstraint');
  });

  it('isolates a throwing property write on a new element so other elements and later events still apply, with one notice', async () => {
    const store = await parseStep(fileOf());
    registerEntityPath(store, 41, '/m0/existing');
    registerEntityPath(store, 1001, '/m0/first');
    registerEntityPath(store, 1002, '/m0/second');
    const doc = collab.createCollabDoc(), sender = collab.createCollabDoc();
    sender.transact(() => {
      collab.createEntity(sender, '/m0/existing', { ifcClass: 'IfcBuildingStorey', attributes: { 'bsi::ifc::class': { code: 'IfcBuildingStorey' } } });
    });
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(sender));

    const props: string[] = [], attrs: string[] = [], refused: string[] = [];
    const docApi: CollabDocApi = {
      hasEntity: collab.hasEntity, setPropertyValue: collab.setPropertyValue, deletePropertyValue: collab.deletePropertyValue,
      setAttribute: collab.setAttribute, deleteAttribute: collab.deleteAttribute, setEntityPlacement: collab.setEntityPlacement,
      deleteEntity: collab.deleteEntity, createEntity: collab.createEntity, XFORMOP_KEY: 'usd::xformop',
      placementFromXformOp: () => null, PROPERTY_TYPE_NAMES: {},
    };
    const fakeSession = { doc, transact: (fn: () => void) => doc.transact(fn) } as unknown as collab.CollabSession;
    const detach = attachRemoteApply(docApi, fakeSession, () => ({ modelId: 'm', store }), {
      isLocallyDeleted: () => false,
      onRejectedWrite: (reason) => refused.push(reason),
      onProperty: (_m, id, pset, prop, val) => {
        if (id === 1001) throw new Error('prop-boom');
        props.push(`${id}:${pset}.${prop}=${String(val)}`);
      },
      onPropertyDelete: () => {},
      onAttribute: (_m, id, name, val) => attrs.push(`${id}:${name}=${String(val)}`),
      onEntityCreate: () => () => {},
    });
    sender.transact(() => {
      collab.createEntity(sender, '/m0/first', { ifcClass: 'IfcWall', psets: { Pset_A: { P1: { type: 'IfcLabel', value: 'bad' } } } });
      collab.createEntity(sender, '/m0/second', { ifcClass: 'IfcWall', psets: { Pset_A: { P2: { type: 'IfcLabel', value: 'ok' } } } });
      collab.setAttribute(sender, '/m0/existing', 'bsi::ifc::prop::Name', 'Later');
    });
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(sender));
    detach();
    assert.deepEqual(props, ['1002:Pset_A.P2=ok'], 'second element properties still apply when first throws');
    assert.deepEqual(attrs, ['41:bsi::ifc::prop::Name=Later'], 'later events in the same update still apply');
    assert.equal(refused.length, 1, 'exactly one notice for the failing property');
    assert.match(refused[0], /\/m0\/first.*prop-boom/);
  });

  it('collects un-applied quantities, classifications, materials, and invalid or untyped properties on new elements into one notice', async () => {
    const store = await parseStep(fileOf());
    registerEntityPath(store, 1001, '/m0/created');
    const doc = collab.createCollabDoc(), sender = collab.createCollabDoc();
    const applied: Array<[string, string, unknown]> = [], refused: string[] = [];
    const docApi: CollabDocApi = {
      hasEntity: collab.hasEntity, setPropertyValue: collab.setPropertyValue, deletePropertyValue: collab.deletePropertyValue,
      setAttribute: collab.setAttribute, deleteAttribute: collab.deleteAttribute, setEntityPlacement: collab.setEntityPlacement,
      deleteEntity: collab.deleteEntity, createEntity: collab.createEntity, XFORMOP_KEY: 'usd::xformop',
      placementFromXformOp: () => null, PROPERTY_TYPE_NAMES: {},
    };
    const fakeSession = { doc, transact: (fn: () => void) => doc.transact(fn) } as unknown as collab.CollabSession;
    const detach = attachRemoteApply(docApi, fakeSession, () => ({ modelId: 'm', store }), {
      isLocallyDeleted: () => false,
      onRejectedWrite: (reason) => refused.push(reason),
      onProperty: (_m, _id, pset, prop, val) => applied.push([pset, prop, val]),
      onPropertyDelete: () => {},
      onAttribute: () => {},
      onEntityCreate: () => () => {},
    });
    sender.transact(() => {
      collab.createEntity(sender, '/m0/unknown-class', { ifcClass: 'IfcBogusElement' });
      collab.createEntity(sender, '/m0/created', {
        ifcClass: 'IfcWall',
        psets: {
          Pset_Test: {
            Good: { type: 'IfcLabel', value: 'valid' },
            PlainText: 'bare-string' as unknown as { type: string; value: string },
            UntypedNum: { value: 42 } as unknown as { type: string; value: number },
            UntypedBool: { value: true } as unknown as { type: string; value: boolean },
            UnknownType: { type: 'IfcNotAType', value: 'x' },
            ArrayVal: { type: 'IfcLabel', value: [1, 2] as unknown as string },
            TooLong: { type: 'IfcLabel', value: 'x'.repeat(260) },
          },
        },
        quantities: { Qto_WallBaseQuantities: { Length: 5 } },
        classifications: [{ system: 'Uniclass', code: 'Ss_25' }],
        materials: [{ materialId: 'mat-concrete' }],
      });
    });
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(sender));
    detach();
    assert.deepEqual(applied, [['Pset_Test', 'Good', 'valid']], 'only the valid property is written; plain text never becomes empty');
    assert.equal(refused.length, 1, 'one collected notice for unknown class and all skipped items in the creating update');
    assert.ok(refused[0].includes('IfcBogusElement'), `notice names unknown class: ${refused[0]}`);
    assert.ok(refused[0].includes('(+5)'), `notice caps long list with (+N): ${refused[0]}`);
    // Also verify each individual category (quantities, classifications, materials, unknown class) emits a notice on its own.
    for (const [label, opts] of [
      ['IfcNotReal', { ifcClass: 'IfcNotReal' }],
      ['quantities', { ifcClass: 'IfcWall', quantities: { Qto_W: { Length: 5 } } }],
      ['classifications', { ifcClass: 'IfcWall', classifications: [{ system: 'Uniclass', code: 'Ss_25' }] }],
      ['materials', { ifcClass: 'IfcWall', materials: [{ materialId: 'mat-concrete' }] }],
    ] as const) {
      const d2 = collab.createCollabDoc(), s2 = collab.createCollabDoc(), r2: string[] = [];
      const fs2 = { doc: d2, transact: (fn: () => void) => d2.transact(fn) } as unknown as collab.CollabSession;
      const off2 = attachRemoteApply(docApi, fs2, () => ({ modelId: 'm', store }), {
        isLocallyDeleted: () => false, onRejectedWrite: (reason) => r2.push(reason),
        onProperty: () => {}, onPropertyDelete: () => {}, onAttribute: () => {}, onEntityCreate: () => () => {},
      });
      s2.transact(() => { collab.createEntity(s2, `/m0/one-${label}`, opts as Parameters<typeof collab.createEntity>[2]); });
      roomYjs.applyUpdate(d2, roomYjs.encodeStateAsUpdate(s2));
      off2();
      assert.equal(r2.length, 1, `${label} produces one notice`);
      assert.ok(r2[0].includes(label), `notice mentions ${label}: ${r2[0]}`);
    }
  });

  it('gives every relation a joiner creates in an IFC2X3 room a valid OwnerHistory and valid IFC2X3 mandatory attributes', async () => {
    const room = await joinRoom(fileOf('IFC2X3'), { schema: 'IFC2X3' });
    const wallRes = tryAdd(room, WALL, PLACED);
    assert.ok('expressId' in wallRes, 'error' in wallRes ? wallRes.error : '');
    const wallId = wallRes.expressId;
    const spaceRes = tryAdd(room, ELEMENTS.find((e) => e.kind === 'space')!, PLACED);
    assert.ok('expressId' in spaceRes, 'error' in spaceRes ? spaceRes.error : '');

    // Type (IfcRelDefinesByType), material (IfcRelAssociatesMaterial),
    // classification (IfcRelAssociatesClassification), and property set (IfcRelDefinesByProperties).
    const script = createStoreAdapter(useViewerStore);
    const wallType = script.addElementType(room.modelId, { Type: 'IfcWallType', Name: 'WT-1' });
    script.assignType(room.modelId, wallType.expressId, [wallId]);
    const matRes = addMaterialAssociation(room.modelId, wallId, { name: 'Brick', color: '#aa4422' });
    assert.deepEqual(matRes, { ok: true });
    const clsRes = addClassificationAssociation(room.modelId, wallId, { system: 'Uniclass', identification: 'EF_25_10', name: 'Walls' });
    assert.deepEqual(clsRes, { ok: true });
    recordWallTop(state(), room.modelId, wallId, UNPLACED);
    await settleRemesh();

    const file = await room.file();
    const registry = getSchemaRegistryForVersion('IFC2X3');
    const expectedRels = [
      'IFCRELCONTAINEDINSPATIALSTRUCTURE',
      'IFCRELAGGREGATES',
      'IFCRELASSOCIATESMATERIAL',
      'IFCRELASSOCIATESCLASSIFICATION',
      'IFCRELDEFINESBYTYPE',
      'IFCRELDEFINESBYPROPERTIES',
    ];
    for (const relType of expectedRels) {
      const rels = file.getEntitiesByType(relType);
      assert.ok(rels.length > 0, `owner IFC2X3 file contains ${relType}`);
      for (const rel of rels) {
        assert.equal(typeof rel.attributes[1], 'number', `${relType} #${rel.expressId} has an OwnerHistory reference`);
        assert.equal(file.getEntity(rel.attributes[1] as number)?.type.toUpperCase(), 'IFCOWNERHISTORY', `${relType} #${rel.expressId} OwnerHistory points to IfcOwnerHistory`);
      }
    }
    // Validate EVERY entity in the exported IFC2X3 file against all non-optional IFC2X3 attributes.
    const schemaAttrsOf = (typeName: string) => {
      const canonical = Object.keys(registry.entities).find((k) => k.toUpperCase() === typeName.toUpperCase());
      const chain: Array<{ name: string; optional: boolean }> = [];
      const walk = (name: string | undefined) => {
        if (!name) return;
        const def = registry.entities[name];
        if (!def) return;
        walk(def.parent);
        for (const attr of def.attributes) chain.push(attr);
      };
      walk(canonical);
      return chain;
    };
    assert.equal(schemaAttrsOf('IfcRelAssociatesMaterial')[1]?.optional, false, 'sanity: IFC2X3 OwnerHistory is mandatory');
    const violations: string[] = [];
    for (const [id] of file.entityIndex.byId) {
      const entity = file.getEntity(id);
      if (!entity) continue;
      const schemaAttrs = schemaAttrsOf(entity.type);
      for (let i = 0; i < schemaAttrs.length; i++) {
        if (!schemaAttrs[i].optional && (entity.attributes[i] === null || entity.attributes[i] === undefined)) {
          violations.push(`#${id} ${entity.type}.${schemaAttrs[i].name} (slot ${i}) is null/undefined`);
        }
      }
    }
    assert.deepEqual(violations, [], `IFC2X3 mandatory attribute violations:\n${violations.join('\n')}`);
  });

  it('converts a non-zero storey elevation with a large RTC + originShift offset identically for owner and joiner', async () => {
    const elevatedFile = fileOf().replace('#10=IFCCARTESIANPOINT((10.000000,20.000000,0.));', '#10=IFCCARTESIANPOINT((10.000000,20.000000,400.000000));');
    const largeCoord = {
      originShift: { x: 10, y: 120, z: -20 },
      wasmRtcOffset: { x: 500_000, y: 200_000, z: 280 },
      originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
      shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
      hasLargeCoordinates: true,
    };
    for (const owner of [true, false]) {
      leaveRoom();
      const room = await joinRoom(elevatedFile, { owner });
      const frame = storeyAuthoringFrame(room.store(), room.id(PLACED), largeCoord, state().mutationViews.get(room.modelId));
      // World storey placement Z = 400 + 3 = 403 m; render Y = 403 - (originShift.y 120 + wasmRtcOffset.z 280) = 3 m.
      assert.equal(frame.elevation, 3, `owner=${owner}: elevation uses shared world-frame RTC + originShift conversion`);
    }
  });

  it('refuses Storey Manager elevation edits and deletes cleanly on a joined model instead of throwing TypeError', async () => {
    const withExistingWall = fileOf().replace(
      '\nENDSEC;\nEND-ISO',
      "\n#206=IFCCARTESIANPOINT((0.,0.,0.));\n#207=IFCAXIS2PLACEMENT3D(#206,$,$);\n#208=IFCLOCALPLACEMENT(#17,#207);\n#210=IFCWALL('0existwall000000000000',$,'Existing',$,$,#208,$,$,$);\n#211=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relexist0000000000000',$,$,$,(#210),#41);\nENDSEC;\nEND-ISO",
    );
    const room = await joinRoom(withExistingWall);
    const storeyId = room.id(PLACED);
    const editRefusals = storeyOpRefusals(state(), room.modelId, { kind: 'level', edit: { kind: 'elevation', storeyId, Elevation: 5 } });
    assert.ok(editRefusals.length > 0 && /room joiner/i.test(editRefusals[0].message), JSON.stringify(editRefusals));
    const editOutcome = commitStoreyOp(useViewerStore, room.modelId, { kind: 'level', edit: { kind: 'elevation', storeyId, Elevation: 5 } });
    assert.equal(editOutcome.ok, false);
    const delRefusals = storeyOpRefusals(state(), room.modelId, { kind: 'delete', storeyId, mode: { kind: 'empty' } });
    assert.ok(delRefusals.length > 0 && /room joiner/i.test(delRefusals[0].message), JSON.stringify(delRefusals));
  });

  it('keeps type and material assignments editable across a room rebuild (#14903)', async () => {
    const room = await joinRoom(fileOf());
    const guid = await add(room, WALL);
    await room.rebuilt();
    const wall = room.id(guid);
    const script = createStoreAdapter(useViewerStore);
    const type = script.addElementType(room.modelId, { Type: 'IfcWallType', Name: 'Rebuilt type' });
    script.assignType(room.modelId, type.expressId, [wall]);
    assert.deepEqual(addMaterialAssociation(room.modelId, wall, { name: 'Brick', color: '#aa4422' }), { ok: true });
    await room.rebuilt();
    const owner = await room.file();
    for (const file of [owner, room.store(), await room.late()]) {
      const id = file === owner ? byGuid(file, guid) : entityForPath(file, roomPath(guid));
      for (const [relation, target] of [['IFCRELDEFINESBYTYPE', 'IFCWALLTYPE'], ['IFCRELASSOCIATESMATERIAL', 'IFCMATERIAL']]) {
        const links = file.getEntitiesByType(relation);
        const link = links.find(r => Array.isArray(r.attributes[4]) && r.attributes[4].some(v => Number(String(v).replace('#', '')) === id));
        assert.ok(link, relation);
        assert.equal(file.getEntity(Number(String(link.attributes[5]).replace('#', '')))?.type.toUpperCase(), target);
      }
    }
  });

  const withExistingWall = fileOf('IFC2X3').replace('\nENDSEC;\nEND-ISO', [
    '',
    '#206=IFCCARTESIANPOINT((0.,0.,0.));',
    '#207=IFCAXIS2PLACEMENT3D(#206,$,$);',
    '#208=IFCLOCALPLACEMENT(#17,#207);',
    '#209=IFCEXTRUDEDAREASOLID(#214,#207,#14,2.5);',
    "#210=IFCWALL('0existwall000000000000',#2,'Existing',$,$,#208,#216,$);",
    "#211=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relexist0000000000000',#2,$,$,(#210),#41);",
    '#212=IFCCARTESIANPOINT((3.,0.));',
    '#213=IFCAXIS2PLACEMENT2D(#212,$);',
    '#214=IFCRECTANGLEPROFILEDEF(.AREA.,$,#213,6.,0.2);',
    "#215=IFCSHAPEREPRESENTATION(#70,'Body','SweptSolid',(#209));",
    '#216=IFCPRODUCTDEFINITIONSHAPE($,$,(#215));',
    'ENDSEC;', 'END-ISO',
  ].join('\n'));

  const specs = [
    { kind: 'door', params: { Offset: 1, Width: 0.9, Height: 2.1, Name: 'South door' } },
    { kind: 'window', params: { Offset: 3, Sill: 0.9, Width: 1, Height: 1.2, Name: 'East window' } },
    { kind: 'opening', params: { Offset: 5, Width: 0.8, Height: 2, Name: 'Vent' } },
  ] as const;
  for (const spec of specs) {
    it('a joiner places ' + (spec.kind === 'opening' ? 'an ' : 'a ') + spec.kind + ' on an existing file wall for the owner and a third person (#14903)', async () => {
      const room = await joinRoom(withExistingWall, { schema: 'IFC2X3' });
      const host = room.id('0existwall000000000000');
      const result = state().addHostedFill(room.modelId, host, spec);
      assert.ok('expressId' in result, JSON.stringify(result));
      const path = pathForEntity(room.store(), result.expressId)!;
      await settleRemesh();
      const owner = await room.file();
      const guid = path.split('/').pop()!;
      assert.equal(owner.entities.getName(byGuid(owner, guid)), spec.params.Name);
      const [rel] = owner.getEntitiesByType('IFCRELVOIDSELEMENT');
      assert.equal(rel.attributes[4], 210);
      assert.equal(owner.getEntity(Number(rel.attributes[5]))?.type.toUpperCase(), 'IFCOPENINGELEMENT');
      await room.rebuilt();
      for (const store of [room.store(), await room.late()]) {
        const id = entityForPath(store, path);
        assert.ok(id);
        assert.equal(store.entities.getName(id), spec.params.Name);
        const source = roomStepExportSource(store, undefined, room.modelId);
        assert.ok(source, 'the guest can export the complete room');
        const bytes = new StepExporter(source.dataStore, source.mutationView).export({ schema: 'IFC2X3', applyMutations: true }).content;
        const guest = await parseStep(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes));
        assert.deepEqual(written(guest, byGuid(guest, guid)), written(owner, byGuid(owner, guid)));
        assert.deepEqual(written(guest, guest.getEntitiesByType('IFCRELVOIDSELEMENT')[0].expressId), written(owner, rel.expressId));
      }
      const duplicate = state().addHostedFill(room.modelId, room.id('0existwall000000000000'), spec);
      assert.ok('error' in duplicate && /overlap/i.test(duplicate.error), JSON.stringify(duplicate));
    });
  }

  const existing = '0existwall000000000000';
  async function guestFile(room: Room, dataStore: IfcDataStore, warning?: RegExp) {
    const result = await exportModelStep({
      modelId: room.modelId, dataStore, options: { schema: 'IFC2X3', applyMutations: true }, scheduleState: null,
    });
    if (warning) assert.match(result.stats.warnings.join('\n'), warning);
    else assert.doesNotMatch(result.stats.warnings.join('\n'), /still in the room|old place/i);
    return parseStep(typeof result.content === 'string' ? result.content : new TextDecoder().decode(result.content));
  }

  it('a new editor can place a door on a colleague’s room wall after rejoining (#14903)', async () => {
    const file = fileOf('IFC2X3');
    const author = await joinRoom(file, { schema: 'IFC2X3' });
    const wall = await add(author, WALL);
    const initialDoc = roomYjs.encodeStateAsUpdate(author.doc);
    leaveRoom();
    const room = await joinRoom(file, { schema: 'IFC2X3', initialDoc });
    const host = room.id(wall);
    assert.ok(host && room.id(PLACED));
    assert.equal(room.store().spatialHierarchy?.elementToStorey.get(host), room.id(PLACED));
    const placed = state().addHostedFill(room.modelId, host, specs[0]);
    assert.ok('expressId' in placed, JSON.stringify(placed));
    const path = pathForEntity(room.store(), placed.expressId)!;
    await room.rebuilt();
    for (const model of [room.store(), await room.late()]) {
      assert.ok(entityForPath(model, path));
      const saved = await guestFile(room, model);
      const [rel] = saved.getEntitiesByType('IFCRELVOIDSELEMENT');
      assert.equal(rel.attributes[4], byGuid(saved, wall));
      assert.ok(byGuid(saved, path.split('/').pop()!));
    }
  });

  it('keeps a hosted creation as one Undo and Redo, including after the room refreshes (#14903)', async () => {
    const room = await joinRoom(withExistingWall, { schema: 'IFC2X3' });
    const paths = () => [...room.doc.getMap('entities').keys()].sort();
    const before = paths();
    const result = state().addHostedFill(room.modelId, room.id(existing), specs[0]);
    assert.ok('expressId' in result, JSON.stringify(result));
    const placed = paths();
    assert.ok(placed.length > before.length);
    await settleRemesh();
    const owner = await room.file();
    for (const rebuild of [false, true]) {
      if (rebuild) await room.rebuilt();
      state().undo(room.modelId);
      assert.deepEqual(paths(), before);
      assert.equal((await room.file()).getEntitiesByType('IFCRELVOIDSELEMENT').length, 0);
      if (rebuild) await room.rebuilt();
      state().redo(room.modelId);
      assert.deepEqual(paths(), placed);
      const saved = await room.file();
      assert.deepEqual(written(saved, saved.getEntitiesByType('IFCDOOR')[0].expressId),
        written(owner, owner.getEntitiesByType('IFCDOOR')[0].expressId));
    }
    await room.rebuilt();
    const guest = await guestFile(room, room.store());
    assert.equal(guest.getEntitiesByType('IFCDOOR').length, 1);
    assert.equal(guest.getEntitiesByType('IFCRELVOIDSELEMENT').length, 1);
  });

  it('holds a named window when its wall loses the body, then restores the same path (#14903)', async () => {
    const room = await joinRoom(withExistingWall, { schema: 'IFC2X3' });
    const result = state().addHostedFill(room.modelId, room.id(existing), specs[1]);
    assert.ok('expressId' in result, JSON.stringify(result));
    const path = pathForEntity(room.store(), result.expressId)!;
    await settleRemesh();
    await room.file();
    const other = collab.createCollabDoc(), wall = roomPath(existing), key = 'bsi::ifc::prop::Representation';
    roomYjs.applyUpdate(other, roomYjs.encodeStateAsUpdate(room.doc));
    const previous = collab.entityToJSON(collab.getEntity(other, wall)!).attributes[key];
    const replace = (value: unknown) => {
      collab.setAttribute(other, wall, key, value);
      roomYjs.applyUpdate(room.doc, roomYjs.encodeStateAsUpdate(other));
    };
    replace(null);
    assert.match(state().collabGeometryNotice ?? '', /East window/);
    assert.equal((await room.file(/East window/)).getEntitiesByType('IFCWINDOW').length, 0);
    await room.rebuilt();
    assert.equal(entityForPath(room.store(), path), null);
    await assert.rejects(guestFile(room, room.store()), (error: unknown) =>
      /East window/.test(exportFailureMessage(error, key => key)));
    assert.doesNotMatch(state().collabGeometryNotice ?? '', /not shared could not be kept/);
    replace(previous);
    assert.doesNotMatch(state().collabGeometryNotice ?? '', /East window/);
    await room.rebuilt();
    assert.ok(entityForPath(room.store(), path));
    assert.equal((await room.file()).getEntitiesByType('IFCWINDOW').length, 1);
    assert.equal((await guestFile(room, room.store())).getEntitiesByType('IFCWINDOW').length, 1);
  });

  for (const order of ['move first', 'place first', 'delete concurrently'] as const) {
    it('keeps the same hosted paths through movement, deletion, rejoin and Undo: ' + order + ' (#14903)', async () => {
      const room = await joinRoom(withExistingWall, { schema: 'IFC2X3' });
      const third = room.person();
      const other = collab.createCollabDoc(), wallPath = roomPath(existing);
      const receive = () => roomYjs.applyUpdate(room.doc, roomYjs.encodeStateAsUpdate(other));
      const send = () => roomYjs.applyUpdate(other, roomYjs.encodeStateAsUpdate(room.doc));
      const move = () => other.transact(() => {
        // Like placementToMoveFrom, establish where a meshless wall started.
        collab.setPlacementBaseline(other, wallPath, { location: [0, 0, 0] });
        collab.setEntityPlacement(other, wallPath, { location: [2, 0, 0] });
      });
      const remove = () => { noteDeletedRoomEntity(other, wallPath); collab.deleteEntity(other, wallPath); };
      send();
      if (order === 'move first') { move(); receive(); await room.rebuilt(); }
      if (order === 'delete concurrently') remove();
      const spec = order === 'place first' ? specs[1] : specs[0];
      const result = state().addHostedFill(room.modelId, room.id(existing), spec);
      assert.ok('expressId' in result, JSON.stringify(result));
      const path = pathForEntity(room.store(), result.expressId)!;
      const paths = () => [...room.doc.getMap('entities').keys()].sort();
      const authored = paths();
      await settleRemesh();
      const compare = async () => {
        const currentWall = room.id(existing), currentProduct = entityForPath(room.store(), path)!;
        assert.ok(!state().hiddenEntities.has(currentWall) && !state().hiddenEntities.has(currentProduct));
        if (order !== 'delete concurrently') {
          const pending = state().pendingMeshTranslations;
          assert.equal(pending?.get(currentWall)?.[0], 2, 'the wall moved 2 m');
          assert.deepEqual(pending?.get(currentProduct), pending?.get(currentWall), 'the displayed fill moves exactly once');
        }
        const owner = await room.file();
        const guid = path.split('/').pop()!;
        const wall = owner.getEntity(210)!;
        const opening = owner.getEntitiesByType('IFCOPENINGELEMENT')[0];
        const placement = owner.getEntity(Number(opening.attributes[5]))!;
        assert.equal(placement.attributes[0], wall.attributes[5], 'the cut follows the wall');
        for (const model of [room.store(), await third.now(), await room.late()]) {
          assert.equal(model.entities.getName(entityForPath(model, path)!), spec.params.Name);
          const saved = await guestFile(room, model);
          assert.deepEqual(written(saved, byGuid(saved, guid)), written(owner, byGuid(owner, guid)));
          assert.deepEqual(written(saved, 210), written(owner, 210));
        }
      };
      if (order !== 'delete concurrently') {
        send();
        if (order === 'place first') { await room.file(); move(); receive(); }
        await room.rebuilt();
        await compare();
        remove();
      }
      receive();
      const warning = new RegExp(spec.params.Name + '.*left out of the export');
      assert.match(state().collabGeometryNotice ?? '', warning);
      assert.ok(state().hiddenEntities.has(result.expressId), 'the orphaned fill is hidden immediately');
      const owner = await room.file(warning);
      await room.rebuilt();
      const late = await room.person().now(warning);
      for (const model of [room.store(), await third.now(warning), late]) {
        assert.equal(entityForPath(model, path), null);
        assert.equal(entityForPath(model, wallPath), null);
        const saved = await guestFile(room, model, warning);
        for (const type of ['IFCWALL', 'IFCOPENINGELEMENT', 'IFCDOOR', 'IFCWINDOW', 'IFCRELVOIDSELEMENT', 'IFCRELFILLSELEMENT']) {
          assert.equal(saved.getEntitiesByType(type).length, 0, type);
          assert.equal(owner.getEntitiesByType(type).length, 0, type);
        }
      }
      collab.createEntity(other, wallPath, deletedRoomEntity(other, wallPath)!);
      receive();
      assert.deepEqual(paths(), authored);
      await room.rebuilt();
      await compare();
    });
  }

  it('the interactive tools and script can use room walls before and after rebuild, and still work for the owner', async () => {
    const room = await joinRoom(fileOf('IFC2X3'), { schema: 'IFC2X3' });
    const ownWallGuid = await add(room, WALL);
    const makeCtx = (modelId: string, storeyId: number): CommandContext => ({
      get: state,
      modelId,
      storeyId,
      workplane: {
        spec: { kind: 'storey', storeyId, offset: 0 },
        modelId,
        localToRender: ([x, y, z]) => [x, z, -y],
        renderToLocal: ([x, y, z]) => [x, -z, y],
        plane: { origin: [0, 0, 0], normal: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
        intersectRay: () => null,
      } satisfies Workplane,
    });
    for (const rebuilt of [false, true]) {
      if (rebuilt) await room.rebuilt();
      const ctx = makeCtx(room.modelId, room.id(PLACED));
      for (const cmd of [DOOR_PLACE, WINDOW_PLACE, OPENING_PLACE]) {
        const moved = cmd.pointerMove(cmd.init(ctx), { local: [3, 0], winner: null, guides: [], locked: false }, ctx);
        assert.deepEqual(cmd.validate!(moved, ctx), { ok: true }, cmd.id);
      }
    }
    const script = createStoreAdapter(useViewerStore);
    const door = script.addHostedDoor(room.modelId, room.id(ownWallGuid), { Offset: 1, Width: 0.9, Height: 2.1 });
    assert.ok(door.expressId > 0);
    assert.equal((await room.file()).getEntitiesByType('IFCRELFILLSELEMENT').length, 1);
    leaveRoom();
    const ownerRoom = await joinRoom(withExistingWall, { owner: true, schema: 'IFC2X3' });
    const ownerWall = tryAdd(ownerRoom, WALL, PLACED);
    assert.ok('expressId' in ownerWall, 'error' in ownerWall ? ownerWall.error : '');
    const ownerCtx = makeCtx(ownerRoom.modelId, ownerRoom.id(PLACED));
    for (const cmd of [DOOR_PLACE, WINDOW_PLACE, OPENING_PLACE]) {
      const moved = cmd.pointerMove(cmd.init(ownerCtx), { local: [3, 0], winner: null, guides: [], locked: false }, ownerCtx);
      assert.deepEqual(cmd.validate!(moved, ownerCtx), { ok: true }, `${cmd.id} stays valid for the owner`);
    }
    const doorOut = state().addHostedFill(ownerRoom.modelId, ownerWall.expressId, { kind: 'door', params: { Offset: 1.5, Width: 0.9, Height: 2.1, Name: 'OwnerDoor' } });
    assert.ok(!('error' in doorOut), 'error' in doorOut ? doorOut.error : '');
    const ownerFile = await ownerRoom.file();
    for (const relType of ['IFCRELVOIDSELEMENT', 'IFCRELFILLSELEMENT']) {
      const rels = ownerFile.getEntitiesByType(relType);
      assert.ok(rels.length > 0, `owner IFC2X3 file contains ${relType}`);
      for (const rel of rels) {
        assert.equal(ownerFile.getEntity(rel.attributes[1] as number)?.type.toUpperCase(), 'IFCOWNERHISTORY');
      }
    }
  });

  it('writes the plain storey GlobalId via WallTopRow.setWallTop and bim.store.setTopConstraint for a joiner', async () => {
    const twoPlacedStoreys = fileOf().replace(
      `#42=IFCBUILDINGSTOREY('${UNPLACED}',$,'Unplaced',$,$,$,$,$,.ELEMENT.,6.000000);`,
      `#23=IFCCARTESIANPOINT((0.,0.,6.000000));\n#26=IFCAXIS2PLACEMENT3D(#23,#14,#15);\n#27=IFCLOCALPLACEMENT(#12,#26);\n#42=IFCBUILDINGSTOREY('${UNPLACED}',$,'Upper',$,$,#27,$,$,.ELEMENT.,6.000000);`,
    );
    const room = await joinRoom(twoPlacedStoreys);
    state().setAuthoringDefaults({ wallTop: 'fixed' });
    const added = tryAdd(room, WALL, PLACED);
    assert.ok('expressId' in added);
    await settleRemesh();

    // WallTopRow.setWallTop -> plain GlobalId, never /m0/...
    assert.equal(setWallTop(room.modelId, added.expressId, 'storeyAbove'), true);
    assert.equal(
      state().mutationViews.get(room.modelId)?.getPropertyValue(added.expressId, 'IfcLite_StoreyAttachment', 'TopConstraint'),
      UNPLACED,
      'WallTopRow.setWallTop writes plain storey GlobalId',
    );

    // bim.store.setTopConstraint (storeyAbove & explicit storey) -> plain GlobalId, never '' or NextStoreyAbove
    const script = createStoreAdapter(useViewerStore);
    script.setTopConstraint!({ modelId: room.modelId, expressId: added.expressId }, { kind: 'fixed' });
    script.setTopConstraint!({ modelId: room.modelId, expressId: added.expressId }, { kind: 'storeyAbove' });
    assert.equal(
      state().mutationViews.get(room.modelId)?.getPropertyValue(added.expressId, 'IfcLite_StoreyAttachment', 'TopConstraint'),
      UNPLACED,
      'bim.store.setTopConstraint(storeyAbove) finds the storey above and writes its plain GlobalId',
    );
    script.setTopConstraint!({ modelId: room.modelId, expressId: added.expressId }, { kind: 'storey', storeyId: room.id(UNPLACED) });
    assert.equal(
      state().mutationViews.get(room.modelId)?.getPropertyValue(added.expressId, 'IfcLite_StoreyAttachment', 'TopConstraint'),
      UNPLACED,
      'bim.store.setTopConstraint(storey) writes the plain GlobalId (never empty string)',
    );
  });
});
