/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14874: what a modelling tool wrote in a slot of a record, a number, a text, a reference or a list of them, can be
 * undone and redone for everyone in a shared room, before and after the model was built again.
 *
 * Real parts throughout: the viewer store joins, edits and rebuilds through its own actions, on a real room document.
 */

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import type { IfcAttributeValue } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import { modelEditTarget, recordModellingCommit, recordModellingEdit } from '@/store/slices/mutation-modelling-records.js';
import { mirrorSlotStep } from '@/store/slices/mutation-room-slots.js';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { entityForPath, pathForEntity } from './entity-paths.js';

const STOREY = '0storey000000000000000', WALL = '0wall00000000000000000', MINE = '2wall00000000000000000', USE = '0relmat000000000000000';
const STEP = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));', '#20=IFCLOCALPLACEMENT($,#6);',
  `#30=IFCBUILDINGSTOREY('${STOREY}',$,'Level 1',$,$,#20,$,$,.ELEMENT.,3.);`,
  `#50=IFCWALL('${WALL}',$,'Wall',$,$,$,$,$,$);`,
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50),#30);",
]);
const state = () => useViewerStore.getState();

/** A room with a wall of one's own, and two materials of which both walls have the first. All of it was built again once.
 * With `older`, a tag was given to the wall of the file before that. */
async function join({ older = false } = {}) {
  const joined = await joinRoom(STEP), { doc, modelId } = joined;
  const dataStore = () => state().models.get(modelId)!.ifcDataStore!;
  if (older) recordModellingEdit(useViewerStore, modelId, (_methods, draft) => {
    draft.setPositionalAttribute(entityForPath(dataStore(), roomPath(WALL))!, 7, 'Older');
  });
  const made = recordModellingCommit(useViewerStore, modelId, (editor) => {
    const oak = editor.addEntity('IfcMaterial', ['Oak', null, null]).expressId;
    const steel = editor.addEntity('IfcMaterial', ['Steel', null, null]).expressId;
    const wall = editor.addEntity('IfcWall', [MINE, null, 'Mine', 'By hand', null, null, null, null, null]).expressId;
    const walls = [`#${entityForPath(dataStore(), roomPath(WALL))}`, `#${wall}`];
    editor.addEntity('IfcRelAssociatesMaterial', [USE, null, null, null, walls, `#${oak}`]);
    return { oak, steel };
  });
  const paths: Record<string, string> = { oak: pathForEntity(dataStore(), made.oak)!, steel: pathForEntity(dataStore(), made.steel)! };
  const path = (key: string) => paths[key] ?? roomPath(key);
  const peer = (change: (doc: RoomDoc) => void) => {
    const other: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(other, roomYjs.encodeStateAsUpdate(doc));
    change(other);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(other));
  };
  const room = {
    ...joined, path, peer,
    /** The number an element or a material has in this model now. */
    id: (key: string) => entityForPath(dataStore(), path(key))!,
    /** What the room has in an attribute; null when it is cleared. */
    held: (key: string, name: string) =>
      collab.entityToJSON(collab.getEntity(doc, path(key))!).attributes[`bsi::ifc::prop::${name}`] ?? null,
    /** Someone else adds an element and makes `change`, and this model is built again. */
    rebuild: async (change: (doc: RoomDoc) => void = () => {}) => {
      const before = dataStore();
      peer((other) => {
        collab.createEntity(other, roomPath(`new-${Math.random()}`), { ifcClass: 'IfcWall' });
        change(other);
      });
      for (const end = Date.now() + 30_000; dataStore() === before;) {
        assert.ok(Date.now() < end, 'the model was not built again');
        await new Promise((next) => setTimeout(next, 20));
      }
      modelEditTarget(state(), modelId);
    },
    undo: () => { useViewerStore.setState({ collabGeometryNotice: null }); state().undo(modelId); },
    redo: () => state().redo(modelId),
  };
  await room.rebuild();
  return room;
}
type Room = Awaited<ReturnType<typeof join>>;

/** An edit as the modelling tools make it: it is sent, and it is one step. */
const write = (room: Room, key: string, slot: number, value: IfcAttributeValue) =>
  recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => { draft.setPositionalAttribute(room.id(key), slot, value); });
const reference = (path: string) => ({ 'ifc-lite::entityPath': path });

interface Case {
  kind: string;
  slot: [key: string, index: number, name: string];
  value: (room: Room) => IfcAttributeValue;
  /** What the room has after the edit. */
  after: (room: Room) => unknown;
  theirs: (room: Room) => unknown;
}
const CASES: Case[] = [
  { kind: 'a number', slot: [STOREY, 9, 'Elevation'], value: () => ({ real: 4 }), after: () => 4, theirs: () => 9 },
  { kind: 'a new text', slot: [MINE, 7, 'Tag'], value: () => 'T1', after: () => 'T1', theirs: () => 'Theirs' },
  { kind: 'a cleared text', slot: [MINE, 3, 'Description'], value: () => null, after: () => null, theirs: () => 'Theirs' },
  { kind: 'a reference', slot: [USE, 5, 'RelatingMaterial'], value: ({ id }) => `#${id('steel')}`,
    after: ({ path }) => reference(path('steel')), theirs: () => null },
  { kind: 'a list of references', slot: [USE, 4, 'RelatedObjects'], value: ({ id }) => [`#${id(MINE)}`],
    after: ({ path }) => [reference(path(MINE))], theirs: ({ path }) => [reference(path(WALL))] },
];

let mesher: ReturnType<typeof installScriptedMesher>;
beforeEach(() => { mesher = installScriptedMesher(); });
afterEach(async () => { await settleRemesh(); mesher.restore(); leaveRoom(); });

for (const { kind, slot: [key, index, name], value, after, theirs } of CASES) {
  describe(`${kind} that a modelling tool wrote (#14874)`, () => {
    it('goes back and forward for everyone, also after more than one rebuild', async () => {
      const room = await join(), old = room.held(key, name);
      write(room, key, index, value(room));
      const made = after(room);
      assert.deepEqual(room.held(key, name), made, 'the edit was sent');
      assert.notDeepEqual(made, old);
      for (let count = 0; count < 2; count++) await room.rebuild();
      room.undo();
      assert.deepEqual(room.held(key, name), old);
      await room.rebuild();
      assert.deepEqual(room.held(key, name), old);
      room.redo();
      assert.deepEqual(room.held(key, name), made);
      await room.rebuild();
      room.undo();
      assert.deepEqual(room.held(key, name), old);
      assert.equal(state().collabGeometryNotice, null);
    });

    it('goes back and forward for everyone while nothing was built again', async () => {
      const room = await join(), old = room.held(key, name);
      write(room, key, index, value(room));
      room.undo();
      assert.deepEqual(room.held(key, name), old);
      room.redo();
      assert.deepEqual(room.held(key, name), after(room));
    });

    it('stays as someone else wrote it since, and undo says so', async () => {
      // With nothing older left, the message about the cleared history comes at once instead.
      const room = await join({ older: true });
      write(room, key, index, value(room));
      const changed = theirs(room);
      await room.rebuild((doc) => collab.setAttribute(doc, room.path(key), `bsi::ifc::prop::${name}`, changed));
      room.undo();
      assert.deepEqual([room.held(key, name), room.held(WALL, 'Tag')], [changed, 'Older']);
      assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
    });
  });
}

describe('undo of a slot a modelling tool wrote (#14874)', () => {
  it('goes through an edit by place and one by name of the same attribute in turn', async () => {
    const room = await join(), description = () => room.held(MINE, 'Description');
    state().setAttribute(room.modelId, room.id(MINE), 'Description', 'By name', 'By hand');
    write(room, MINE, 3, 'By a tool');
    await room.rebuild();
    for (const want of ['By name', 'By hand']) { room.undo(); assert.equal(description(), want); }
    await room.rebuild();
    for (const want of ['By name', 'By a tool']) { room.redo(); assert.equal(description(), want); }
  });

  it('brings back a reference that was edited by name', async () => {
    const room = await join(), [oak, steel] = ['oak', 'steel'].map((key) => reference(room.path(key)));
    state().setAttribute(room.modelId, room.id(USE), 'RelatingMaterial', `#${room.id('steel')}`, `#${room.id('oak')}`);
    assert.deepEqual(room.held(USE, 'RelatingMaterial'), steel);
    await room.rebuild();
    room.undo();
    assert.deepEqual(room.held(USE, 'RelatingMaterial'), oak);
    room.redo();
    assert.deepEqual(room.held(USE, 'RelatingMaterial'), steel);
  });

  it('is not offered when what it would refer to is gone', async () => {
    const room = await join();
    write(room, USE, 5, `#${room.id('steel')}`);
    await room.rebuild((doc) => { collab.deleteEntity(doc, room.path('oak')); });
    room.undo();
    assert.deepEqual(room.held(USE, 'RelatingMaterial'), reference(room.path('steel')));
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
  });

  it('gives the others a list without an element that someone else deleted meanwhile', async () => {
    const room = await join();
    write(room, USE, 4, [`#${room.id(WALL)}`]);
    room.peer((doc) => { collab.deleteEntity(doc, room.path(WALL)); });
    room.undo();
    assert.deepEqual(room.held(USE, 'RelatedObjects'), [reference(room.path(MINE))]);
  });

  it('refuses an over-budget reference list before filtering or reading it on the published path', async () => {
    const room = await join(), wallId = room.id(WALL), useId = room.id(USE);
    write(room, USE, 4, [`#${wallId}`]);
    room.peer((doc) => { collab.deleteEntity(doc, room.path(WALL)); });
    const before = room.held(USE, 'RelatedObjects');
    let reads = 0;
    const huge: string[] = new Proxy(new Array<string>(10_001).fill(`#${wallId}`), {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) reads += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    const view = state().getMutationView(room.modelId)!;
    const top = state().undoStacks.get(room.modelId)!.at(-1)!;
    view.getPositionalMutationsForEntity(useId)!.set(4, huge);
    assert.throws(
      () => mirrorSlotStep(state(), room.modelId, view, top, new Set()),
      /exceeds 10000 nodes/,
    );
    assert.equal(reads, 0);
    assert.deepEqual(room.held(USE, 'RelatedObjects'), before);
  });
});
