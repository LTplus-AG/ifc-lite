/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14874: new and deleted elements can be undone and redone after the model of a shared room was built again, with all
 * that was edited on them before. What someone else did with them since stays.
 *
 * Real parts throughout: the viewer store joins, edits and rebuilds through its own actions, on a real room document.
 */

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { PropertyValueType } from '@ifc-lite/data';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import { useViewerStore } from '@/store';
import { modelEditTarget, recordModellingEdit } from '@/store/slices/mutation-modelling-records.js';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh, triangleFor } from '@/test/scripted-mesher';
import { entityForPath } from './entity-paths.js';

const STOREY = '0storey000000000000000', UPPER = '1storey000000000000000', ADDED = '2storey000000000000000', WALL = '0wall00000000000000000', OTHER = '1wall00000000000000000';
const MINE = '2wall00000000000000000', SECOND = '3wall00000000000000000', LIST = '0relnew000000000000000', USE = '0relmat000000000000000';
const STEP = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));', '#20=IFCLOCALPLACEMENT($,#6);',
  `#30=IFCBUILDINGSTOREY('${STOREY}',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);`,
  `#31=IFCBUILDINGSTOREY('${UPPER}',$,'Level 1',$,$,#20,$,$,.ELEMENT.,3.);`,
  `#50=IFCWALL('${WALL}',$,'Wall',$,$,$,$,$,$);`, `#51=IFCWALL('${OTHER}',$,'Other wall',$,$,$,$,$,$);`,
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30,#31));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#51),#30);",
  "#60=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('New'),$);",
  "#61=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_Own',$,(#60));",
  "#62=IFCRELDEFINESBYPROPERTIES('0relps0000000000000000',$,$,$,(#50,#51),#61);",
]);
const state = () => useViewerStore.getState();
const reference = (guid: string) => ({ 'ifc-lite::entityPath': roomPath(guid) });
const NEIGHBOUR = 'someone-new-';

async function join() {
  const joined = await joinRoom(STEP), { doc, modelId } = joined;
  const dataStore = () => state().models.get(modelId)!.ifcDataStore!;
  const id = (guid: string) => entityForPath(dataStore(), roomPath(guid))!;
  const peer = (change: (doc: RoomDoc) => void) => {
    const other: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(other, roomYjs.encodeStateAsUpdate(doc));
    change(other);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(other));
  };
  return {
    ...joined, id, peer,
    has: (guid: string) => collab.hasEntity(doc, roomPath(guid)),
    /** All that the room has of every element, but for those that only make this model be built again. */
    held: () => Object.fromEntries(Object.entries(structuredClone(doc.getMap('entities').toJSON())).filter(([path]) => !path.includes(NEIGHBOUR))),
    /** Where this model has the element. */
    storeyOf: (guid: string) => dataStore().spatialHierarchy?.elementToStorey.get(id(guid)),
    /** Someone else adds an element and makes `change`, and this model is built again. */
    rebuild: async (change: (doc: RoomDoc) => void = () => {}) => {
      const before = dataStore();
      peer((other) => {
        collab.createEntity(other, roomPath(`${NEIGHBOUR}${Math.random()}`), { ifcClass: 'IfcWall' });
        change(other);
      });
      for (const end = Date.now() + 30_000; dataStore() === before;) {
        assert.ok(Date.now() < end, 'the model was not built again');
        await new Promise((next) => setTimeout(next, 20));
      }
      modelEditTarget(state(), modelId);
    },
    undo: () => { useViewerStore.setState({ collabGeometryNotice: null }); state().undo(modelId); },
    redo: () => { useViewerStore.setState({ collabGeometryNotice: null }); state().redo(modelId); },
    canUndo: () => state().canUndo(modelId),
    canRedo: () => state().canRedo(modelId),
  };
}
type Room = Awaited<ReturnType<typeof join>>;

/** A new wall with a placement and a set, in the storey: the first one makes the list, the next one is added to it. */
const addWall = (room: Room, guid: string) => recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
  const point = draft.addEntity('IfcCartesianPoint', [[1, 2, 0]]).expressId;
  const axis = draft.addEntity('IfcAxis2Placement3D', [`#${point}`, null, null]).expressId;
  const placement = draft.addEntity('IfcLocalPlacement', [null, `#${axis}`]).expressId;
  const wall = draft.addEntity('IfcWall', [guid, null, 'Mine', null, null, `#${placement}`, null, null, null]).expressId;
  draft.getMutationView().createPropertySet(wall, 'Pset_Mine', [{ name: 'Mark', value: 'M1', type: PropertyValueType.Label }]);
  if (guid === MINE) draft.addEntity('IfcRelContainedInSpatialStructure', [LIST, null, null, null, [`#${wall}`], `#${room.id(STOREY)}`]);
  else draft.setPositionalAttribute(room.id(LIST), 4, [`#${room.id(MINE)}`, `#${wall}`]);
});
/** As a script deletes an element of the file. */
const remove = (room: Room, guid: string) =>
  assert.ok(createStoreAdapter(useViewerStore).removeEntity({ modelId: room.modelId, expressId: room.id(guid) }));
const setStatus = (room: Room, value: string) =>
  state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Status', value, PropertyValueType.Label);
const setTag = (room: Room, guid: string, value: string) =>
  recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => { draft.setPositionalAttribute(room.id(guid), 7, value); });
const rename = (guid: string) => (doc: RoomDoc) => collab.setAttribute(doc, roomPath(guid), 'bsi::ifc::prop::Name', 'Theirs');
const nameOf = (room: Room, guid: string) => collab.entityToJSON(collab.getEntity(room.doc, roomPath(guid))!).attributes['bsi::ifc::prop::Name'];

let mesher: ReturnType<typeof installScriptedMesher>;
// These walls have no shape.
beforeEach(() => { mesher = installScriptedMesher(() => []); });
afterEach(async () => { await settleRemesh(); mesher.restore(); leaveRoom(); });

describe('new elements after the model was built again (#14874)', () => {
  for (const rebuilds of [1, 3]) {
    it(`go back and forward one at a time with all their records, after ${rebuilds} rebuilds`, async () => {
      const room = await join(), stages = [room.held()];
      for (const guid of [MINE, SECOND]) { addWall(room, guid); stages.push(room.held()); }
      const id = room.id(MINE), again = async () => { for (let count = 0; count < rebuilds; count++) await room.rebuild(); };
      await again();
      assert.deepEqual([room.storeyOf(MINE), room.storeyOf(SECOND)], [room.id(STOREY), room.id(STOREY)]);
      for (const stage of [1, 0]) { room.undo(); assert.deepEqual(room.held(), stages[stage]); }
      assert.equal(room.canUndo(), false);
      await again();
      assert.equal(room.id(MINE), null);
      for (const stage of [1, 2]) { room.redo(); assert.deepEqual(room.held(), stages[stage]); }
      await again();
      assert.deepEqual([room.id(MINE), room.storeyOf(MINE), room.storeyOf(SECOND)], [id, room.id(STOREY), room.id(STOREY)]);
      room.undo();
      assert.deepEqual(room.held(), stages[1]);
      assert.equal(state().collabGeometryNotice, null);
    });
  }

  it('come back with a later edit and a move, which wait for them', async () => {
    const room = await join(), where = () => collab.getEntityPlacement(room.doc, roomPath(MINE))?.location;
    addWall(room, MINE);
    const added = room.held();
    setTag(room, MINE, 'T1');
    assert.ok(state().translateEntity(room.modelId, room.id(MINE), [5, 0, 0]).ok);
    const moved = where();
    assert.ok(moved);
    room.undo();
    // Undoing the move leaves a placement in the room that moves nothing.
    const tagged = room.held();
    for (let count = 0; count < 2; count++) room.undo();
    assert.equal(room.has(MINE), false);
    for (let count = 0; count < 2; count++) await room.rebuild();
    room.redo();
    assert.deepEqual(Object.keys(room.held()).sort(), Object.keys(added).sort());
    room.redo();
    assert.deepEqual(room.held()[roomPath(MINE)].attributes, tagged[roomPath(MINE)].attributes);
    await room.rebuild();
    room.redo();
    assert.deepEqual(where(), moved);
    assert.equal(state().collabGeometryNotice, null);
  });
});

describe('deleted elements after the model was built again (#14874)', () => {
  it('come back as they were, with their number and their place, and go again', async () => {
    const room = await join(), id = room.id(WALL);
    setStatus(room, 'Mine');
    await room.rebuild();
    const before = room.held();
    remove(room, WALL);
    const after = room.held();
    assert.equal(room.has(WALL), false);
    for (let count = 0; count < 2; count++) {
      await room.rebuild();
      room.undo();
      assert.deepEqual(room.held(), before);
      await room.rebuild();
      assert.deepEqual([room.id(WALL), room.storeyOf(WALL)], [id, room.id(STOREY)]);
      room.redo();
      assert.deepEqual(room.held(), after);
    }
    assert.equal(state().collabGeometryNotice, null);
  });

  for (const between of [false, true]) {
    it(`give back the older edits made on them too${between ? ', with a rebuild before each' : ''}`, async () => {
      const room = await join(), stages = [room.held()];
      setStatus(room, 'Mine');
      stages.push(room.held());
      state().setAttribute(room.modelId, room.id(WALL), 'Name', 'My wall', 'Wall');
      stages.push(room.held());
      setTag(room, WALL, 'T1');
      stages.push(room.held());
      remove(room, WALL);
      for (let count = 0; count < 2; count++) await room.rebuild();
      const wall = (all: ReturnType<Room['held']>) => {
        const { attributes, psets } = all[roomPath(WALL)];
        return [psets.Pset_Own.Status.value, attributes['bsi::ifc::prop::Name'], attributes['bsi::ifc::prop::Tag'] ?? null];
      };
      for (const stage of [...stages].reverse()) {
        room.undo();
        assert.deepEqual(wall(room.held()), wall(stage));
        if (between) await room.rebuild();
      }
      assert.equal(room.canUndo(), false);
      assert.equal(state().collabGeometryNotice, null);
    });
  }

  it('bring along a shape that the room had not got yet', async () => {
    const room = await join(), id = room.id(WALL), sent: Array<[number, number]> = [];
    remove(room, WALL);
    useViewerStore.setState({
      removedMeshes: new Map([[`${room.modelId}:${id}`, { meshes: [triangleFor(id)] }]]),
      mirrorEntityGeometry: (_model, entityId, meshes) => { sent.push([entityId, meshes.length]); },
    });
    for (let count = 0; count < 2; count++) await room.rebuild();
    room.undo();
    assert.deepEqual(sent, [[id, 1]]);
  });
});

describe('new and deleted elements that someone else changed since (#14874)', () => {
  it('a new wall they renamed stays', async () => {
    const room = await join();
    addWall(room, MINE);
    await room.rebuild();
    await room.rebuild(rename(MINE));
    room.undo();
    assert.equal(nameOf(room, MINE), 'Theirs');
  });

  it('a new wall they refer to stays until they no longer do', async () => {
    const room = await join();
    addWall(room, MINE);
    await room.rebuild((doc) => collab.createEntity(doc, roomPath(USE), {
      ifcClass: 'IfcRelAssociatesMaterial', attributes: { 'bsi::ifc::prop::RelatedObjects': [reference(MINE)] },
    }));
    const now = room.held();
    room.undo();
    assert.deepEqual(room.held(), now);
    assert.ok(room.canUndo(), 'it is there to try again');
    room.peer((doc) => { collab.deleteEntity(doc, roomPath(USE)); });
    room.undo();
    assert.equal(room.has(MINE), false);
  });

  it('a deleted wall they refer to stays until they no longer do', async () => {
    const room = await join();
    remove(room, WALL);
    await room.rebuild();
    room.undo();
    assert.ok(room.has(WALL));
    await room.rebuild((doc) => collab.createEntity(doc, roomPath(USE), {
      ifcClass: 'IfcRelAssociatesMaterial', attributes: { 'bsi::ifc::prop::RelatedObjects': [reference(WALL)] },
    }));
    const now = room.held();
    room.redo();
    assert.deepEqual(room.held(), now);
    assert.ok(room.canRedo(), 'it is there to try again');
    room.peer((doc) => { collab.deleteEntity(doc, roomPath(USE)); });
    room.redo();
    assert.equal(room.has(WALL), false);
  });

  it('a list they added to stays', async () => {
    const room = await join();
    for (const guid of [MINE, SECOND]) addWall(room, guid);
    await room.rebuild();
    const theirs = [MINE, SECOND, OTHER].map(reference);
    room.peer((doc) => collab.setAttribute(doc, roomPath(LIST), 'bsi::ifc::prop::RelatedElements', theirs));
    room.undo();
    assert.ok(room.has(SECOND));
    assert.deepEqual(room.held()[roomPath(LIST)].attributes['bsi::ifc::prop::RelatedElements'], theirs);
  });

  for (const [kind, press] of [['a new', 'undo'], ['a deleted', 'redo']] as const) {
    for (const rebuilt of [false, true]) {
      it(`${kind} storey they moved a wall to stays, and ${press} says so${rebuilt ? ', also after another rebuild' : ''}`, async () => {
        const room = await join(), storey = kind === 'a new' ? ADDED : UPPER;
        if (kind === 'a new') recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
          draft.addEntity('IfcBuildingStorey', [ADDED, null, 'Mine', null, null, null, null, null, '.ELEMENT.', 6]);
        });
        else remove(room, UPPER);
        await room.rebuild();
        if (press === 'redo') room.undo();
        assert.ok(room.has(storey));
        const move = (doc: RoomDoc) => {
          collab.setChild(doc, roomPath(storey), roomPath(WALL), roomPath(WALL));
          collab.removeChild(doc, roomPath(STOREY), roomPath(WALL));
        };
        if (rebuilt) await room.rebuild(move);
        else room.peer(move);
        const now = room.held();
        assert.deepEqual(Object.values(now[roomPath(storey)].children), [roomPath(WALL)]);
        room[press]();
        assert.deepEqual(room.held(), now);
        assert.match(String(state().collabGeometryNotice), /can no longer be (undone|redone)/);
      });
    }
  }

  it('a list that holds a later wall stays, when the step that added that wall is gone', async () => {
    const room = await join();
    addWall(room, MINE);
    await room.rebuild();
    recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      const wall = draft.addEntity('IfcWall', [SECOND, null, 'Later', null, null, null, null, null, null]).expressId;
      draft.setPositionalAttribute(room.id(LIST), 4, [room.id(MINE), wall].map((id) => `#${id}`));
    });
    // Someone else changed the list since, so the step that added SECOND is gone; Step 1 must still not drop LIST.
    await room.rebuild((doc) => collab.setAttribute(doc, roomPath(LIST), 'bsi::ifc::prop::RelatedElements', [MINE, SECOND, OTHER].map(reference)));
    const now = room.held();
    for (let count = 0; count < 2; count++) {
      room.undo();
      assert.deepEqual(room.held(), now);
    }
    assert.ok(room.has(LIST) && room.has(SECOND));
  });

  it('a wall they made again in place of a deleted one stays, and undo says so', async () => {
    const room = await join(), first = nameOf(room, OTHER);
    state().setAttribute(room.modelId, room.id(OTHER), 'Name', 'Mine', 'Other wall');
    remove(room, WALL);
    await room.rebuild((doc) => { collab.createEntity(doc, roomPath(WALL), { ifcClass: 'IfcWall' }); rename(WALL)(doc); });
    room.undo();
    assert.deepEqual([nameOf(room, WALL), nameOf(room, OTHER)], ['Theirs', 'Mine']);
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
    room.undo();
    assert.deepEqual([nameOf(room, WALL), nameOf(room, OTHER)], ['Theirs', first], 'the older edit of another wall');
  });
});

describe('an undo of new elements that the room does not take (#14874)', () => {
  it('leaves everything as it was when it fails part-way, and works the next time', async () => {
    const room = await join();
    addWall(room, MINE);
    const first = room.held();
    addWall(room, SECOND);
    await room.rebuild();
    const both = room.held(), { mirrorAttributeEdit } = state();
    useViewerStore.setState({ mirrorAttributeEdit: () => false });
    room.undo();
    assert.deepEqual(room.held(), both);
    useViewerStore.setState({ mirrorAttributeEdit });
    room.undo();
    assert.deepEqual(room.held(), first);
  });

  it('changes nothing for someone who can no longer edit, and is there when they can again', async () => {
    const room = await join();
    addWall(room, MINE);
    await room.rebuild();
    const now = room.held();
    useViewerStore.setState({ collabRole: 'viewer' });
    room.undo();
    assert.deepEqual(room.held(), now);
    useViewerStore.setState({ collabRole: 'editor' });
    room.undo();
    assert.equal(room.has(MINE), false);
  });

  it('changes nothing in a room that this person has left', async () => {
    const room = await join();
    addWall(room, MINE);
    await room.rebuild();
    const now = room.held();
    state().stopCollab();
    room.undo();
    assert.deepEqual(room.held(), now);
  });
});
