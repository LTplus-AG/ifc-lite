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
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import type { AuthoredElement } from '@/store/slices/authoredElement.js';
import { ownerShare, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, parseStep, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { entityForPath, pathForEntity } from './entity-paths.js';
import { roomSlotRef } from './model-slot-ref.js';
import { createRemoteOverlayEntity } from './remote-entity-create.js';
import { canExportRoomAsStep } from './room-step-export.js';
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

  it('takes it back whole or not at all once the model was built again', async () => {
    const room = await joinRoom(fileOf()), content = () => [...collab.iterEntities(room.doc)].map(([path]) => path).sort(), before = content();
    const guid = await add(room, WALL, UNPLACED), added = content();
    await room.rebuilt();
    assert.ok(room.id(guid), 'it is in the model that was built from the room');
    const offered = state().canUndo(room.modelId);
    if (offered) state().undo(room.modelId);
    assert.deepEqual(content(), offered ? before : added);
    assert.equal(entityForPath(await room.late(), roomPath(guid)) === null, offered);
  });
});

const isFileRecord = (path: string) => path.includes('/ifc-lite-ref-');

describe('a room without the records of the file (#14903)', () => {
  const olderRoom = (doc: RoomDoc) => {
    for (const [path] of [...collab.iterEntities(doc)]) if (isFileRecord(path)) collab.deleteEntity(doc, path);
    for (const storey of [PLACED, UNPLACED]) collab.deleteAttribute(doc, roomPath(storey), 'bsi::ifc::prop::ObjectPlacement');
  };

  it('says that it has to be shared again, and adds nothing', async () => {
    const room = await joinRoom(fileOf(), { changeRoom: olderRoom }), before = [...collab.iterEntities(room.doc)].length;
    for (const storey of [PLACED, UNPLACED]) {
      const result = tryAdd(room, WALL, storey);
      assert.match('error' in result ? result.error : 'added', /has to share it again/);
    }
    assert.equal([...collab.iterEntities(room.doc)].length, before);
    assert.equal(state().mutationViews.get(room.modelId)!.getNewEntities().length, 0);
  });

  /** The room lost `attribute` of the record that is #`id` in the file. */
  const without = (id: number, attribute: string) => (doc: RoomDoc) => collab.deleteAttribute(doc, roomPath(`ifc-lite-ref-${id}`), `bsi::ifc::prop::${attribute}`);

  it('refuses a storey when a record far below its placement is not whole, and names what is missing', async () => {
    const room = await joinRoom(fileOf(), { changeRoom: without(13, 'Coordinates') }), before = [...collab.iterEntities(room.doc)].length;
    const result = tryAdd(room, WALL, PLACED);
    assert.match('error' in result ? result.error : 'added', /has to share it again/);
    assert.equal([...collab.iterEntities(room.doc)].length, before);
    assert.match(String(state().collabGeometryNotice), /ifc-lite-ref-13\.Coordinates: missing/);
    await add(room, WALL, UNPLACED);
  });

  for (const [id, attribute, what] of [[5, 'Coordinates', 'the origin of the context'], [70, 'TargetView', 'the Body context, though the one above it is whole']] as const) {
    it(`refuses every storey without ${what}`, async () => {
      const room = await joinRoom(fileOf(), { changeRoom: without(id, attribute) }), before = [...collab.iterEntities(room.doc)].length;
      for (const storey of [PLACED, UNPLACED]) {
        const result = tryAdd(room, WALL, storey);
        assert.match('error' in result ? result.error : 'added', /has to share it again/);
      }
      assert.equal([...collab.iterEntities(room.doc)].length, before);
      assert.equal(state().mutationViews.get(room.modelId)!.getNewEntities().length, 0);
    });
  }

  const levels = Array.from({ length: 1_001 }, (_, i) => `#${1000 + i}=IFCLOCALPLACEMENT(${i === 1_000 ? '$' : `#${1001 + i}`},#6);`).join('\n');
  for (const [what, placement, more] of [['cannot be read', 999, ''], ['has too many records', 1000, `\n${levels}`]] as const) {
    it(`refuses only the storey whose placement ${what}`, async () => {
      const room = await joinRoom(fileOf().replace('#17,$,$,.ELEMENT.', `#${placement},$,$,.ELEMENT.`).replace('\nENDSEC;\nEND-ISO', `${more}\nENDSEC;\nEND-ISO`));
      assert.ok('error' in tryAdd(room, WALL, PLACED));
      await add(room, WALL, UNPLACED);
      assert.ok([...collab.iterEntities(room.doc)].length < 100, 'a part of a placement is not shared');
    });
  }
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

  it('keep an IFC export of the whole room possible, until one of them is changed', async () => {
    const room = await joinRoom(fileOf()), point = roomPath('ifc-lite-ref-13');
    assert.ok(canExportRoomAsStep(room.store()));
    assert.ok(canExportRoomAsStep(await room.late()));
    collab.setAttribute(room.doc, point, 'bsi::ifc::prop::Coordinates', [0, 0, 4]);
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
});
