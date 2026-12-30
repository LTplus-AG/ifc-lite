/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14866, #14867: which edits a shared room holds, what its people are told about the others, and that a rebuild of
 * the model keeps those.
 *
 * Real parts throughout: the viewer store joins through its own `startCollab`, edits through its own actions, and
 * rebuilds its model when the document changes. Only the transport is replaced.
 */

import 'fake-indexeddb/auto';
import { register } from 'node:module';
import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';

register('../../test/collab-session-race-hook.mjs', import.meta.url);

import * as collab from '@ifc-lite/collab';
import type { CollabSession } from '@ifc-lite/collab';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { IfcParser } from '@ifc-lite/parser';
import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import { toast } from '@/components/ui/toast';
import { recordRun } from '@/lib/model-placement/history.js';
import { compareOperations } from '@/lib/model-placement/operation-order.js';
import { useViewerStore } from '@/store';
import { revertedMutationIds } from '@/store/slices/mutation-inverse-registry.js';
import { modelEditTarget, recordModellingEdit } from '@/store/slices/mutation-modelling-records.js';
import { joiner, type RoomTestState, localIdOf, ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { droppedEditsNotice } from './dropped-edits-notice.js';
import { entityForPath, registerStoreSlot } from './entity-paths.js';
import { roomSlotPath, roomSlotRef } from './model-slot-ref.js';
import { bindRoomPropertyApi } from './room-property-api.js';
import { unsentEdits } from './sent-edits.js';

const SLOT = roomSlotRef(0);
const WALL = '0wall00000000000000000', OTHER = '0wall00000000000000001';
const STEP = [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('walls.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj000000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));', '#20=IFCLOCALPLACEMENT($,#6);',
  "#30=IFCBUILDINGSTOREY('0storey0000000000000000',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);",
  `#50=IFCWALL('${WALL}',$,'Wall',$,$,$,$,$,$);`,
  `#51=IFCWALL('${OTHER}',$,'Other wall',$,$,$,$,$,$);`,
  "#40=IFCRELAGGREGATES('0relagg0000000000000000',$,$,$,#1,(#30));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon0000000000000000',$,$,$,(#50,#51),#30);",
  "#60=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('New'),$);",
  "#61=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_Own',$,(#60));",
  "#62=IFCRELDEFINESBYPROPERTIES('0relps00000000000000000',$,$,$,(#50),#61);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

interface Hook { __collabSessionCreated?: (session: CollabSession) => void }
const hook = globalThis as Hook;
const initial = useViewerStore.getState();
const state = () => useViewerStore.getState();
let rooms = 0;

/** The document of a room the owner has just shared. */
async function ownersRoom(): Promise<RoomDoc> {
  const bytes = new TextEncoder().encode(STEP);
  const store = await new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
  registerStoreSlot(store, SLOT);
  const doc: RoomDoc = collab.createCollabDoc();
  await ownerShare(doc, new collab.MemoryBlobStore(), [{
    modelId: 'owner', name: 'walls.ifc', store, isIfcx: false, meshes: [], idOffset: 0,
    schemaVersion: 'IFC4', fileName: 'walls.ifc', portableStepSource: undefined,
  } as unknown as Parameters<typeof ownerShare>[2][number]], new Map([['owner', SLOT]]));
  return doc;
}

/** The viewer store as someone who joined, and the owner's document, linked both ways. */
async function join(t: TestContext) {
  const said: string[] = [];
  t.mock.method(toast, 'info', (message: string) => { said.push(message); });
  const doc = await ownersRoom();
  let session!: CollabSession;
  hook.__collabSessionCreated = (created) => {
    session = created;
    roomYjs.applyUpdate(created.doc as RoomDoc, roomYjs.encodeStateAsUpdate(doc));
  };
  // A room of its own: the browser keeps what was in one of the same name.
  await state().startCollab({ roomId: `unsent-${++rooms}`, role: 'editor' });
  const modelId = [...state().collabRoomModels.keys()][0];
  assert.ok(modelId, 'joined');
  const dataStore = () => state().models.get(modelId)!.ifcDataStore!;
  const path = (guid: string) => roomSlotPath(SLOT, guid);
  const id = (guid: string) => entityForPath(dataStore(), path(guid))!;
  assert.ok(id(WALL));
  modelEditTarget(state(), modelId);
  useViewerStore.setState({ editEnabled: true });
  return {
    modelId, id, said, dataStore, path, doc: session.doc as RoomDoc,
    view: () => state().getMutationView(modelId)!,
    undoSteps: () => state().undoStacks.get(modelId) ?? [],
    /** Someone else changes a value, which arrives here at once and builds nothing again before this returns. */
    peer: (change: (doc: RoomDoc) => void) => {
      const other: RoomDoc = collab.createCollabDoc();
      roomYjs.applyUpdate(other, roomYjs.encodeStateAsUpdate(session.doc as RoomDoc));
      change(other);
      roomYjs.applyUpdate(session.doc as RoomDoc, roomYjs.encodeStateAsUpdate(other));
    },
    /** Someone else changes something, and this model is built again. `first` runs before that change. */
    rebuild: async (change: (doc: RoomDoc) => void = () => {}) => {
      const before = dataStore();
      const update = roomYjs.encodeStateAsUpdate(session.doc as RoomDoc);
      const other: RoomDoc = collab.createCollabDoc();
      roomYjs.applyUpdate(other, update);
      collab.createEntity(other, path(`new-${Math.random()}`), { ifcClass: 'IfcWall' });
      change(other);
      roomYjs.applyUpdate(session.doc as RoomDoc, roomYjs.encodeStateAsUpdate(other));
      for (const end = Date.now() + 30_000; dataStore() === before;) {
        assert.ok(Date.now() < end, 'the model was not built again');
        await new Promise((next) => setTimeout(next, 20));
      }
      modelEditTarget(state(), modelId);
    },
  };
}
type Room = Awaited<ReturnType<typeof join>>;

afterEach(() => {
  state().stopCollab();
  delete hook.__collabSessionCreated;
  useViewerStore.setState(initial, true);
});

const quantity = (room: Room, guid = WALL) => room.view().getQuantitiesForEntity(room.id(guid))
  .find(({ name }) => name === 'Qto')?.quantities.find(({ name }) => name === 'Length')?.value;
const property = (room: Room, set: string, name: string, guid = WALL) => room.view().getPropertyValue(room.id(guid), set, name);
const settled = () => new Promise((next) => setTimeout(next, 0));
/** A quantity a bulk writer put into the view, which nobody sends. */
const unsentQuantity = (room: Room, guid: string, value: number) =>
  recordRun(state, room.modelId)([room.view().setQuantity(room.id(guid), 'Qto', 'Length', value, QuantityType.Length)]);

/** Every kind of edit that nobody sends. `shown` reads it back; before the edit it gives `undefined` or null. */
const UNSENT: Array<{ kind: string; edit: (room: Room) => unknown; shown: (room: Room) => unknown; value: unknown }> = [
  { kind: 'a quantity of a bulk edit', value: 12.5, shown: (room) => quantity(room, OTHER),
    edit: (room) => unsentQuantity(room, OTHER, 12.5) },
  { kind: 'a quantity set of a bulk edit', value: 7, shown: (room) => quantity(room, OTHER),
    edit: ({ modelId, id, view }) => recordRun(state, modelId)([
      view().createQuantitySet(id(OTHER), 'Qto', [{ name: 'Length', value: 7, quantityType: QuantityType.Length }])]) },
  { kind: 'another class', value: 'IfcBeam', shown: ({ view, id }) => view().getEntityTypeMutation(id(OTHER))?.newType,
    edit: ({ modelId, id }) => state().setEntityType(modelId, id(OTHER), 'IfcBeam') },
  { kind: 'a raw value', value: 'raw', shown: ({ view, id }) => view().getPositionalMutationsForEntity(id(OTHER))?.get(4),
    edit: ({ modelId, id }) => state().setPositionalAttribute(modelId, id(OTHER), 4, 'raw') },
  { kind: 'a bulk edit', value: 'x', shown: (room) => property(room, 'Bulk', 'b', OTHER),
    edit: ({ modelId, id, view }) => recordRun(state, modelId)([view().setProperty(id(OTHER), 'Bulk', 'b', 'x')] as Mutation[]) },
];

describe('an edit the room does not hold survives a change by someone else (#14866)', () => {
  for (const { kind, edit, shown, value } of UNSENT) {
    it(`${kind}: value, undo and redo`, async (t) => {
      const room = await join(t);
      edit(room);
      assert.deepEqual(shown(room), value);
      const steps = room.undoSteps().length;
      assert.ok(steps > 0);
      await room.rebuild((doc) => { collab.deleteEntity(doc, room.path(WALL)); });
      assert.deepEqual(shown(room), value);
      assert.equal(room.undoSteps().length, steps);
      assert.ok(state().dirtyModels.has(room.modelId), 'still unsaved');
      state().undo(room.modelId);
      assert.notDeepEqual(shown(room), value);
      await room.rebuild();
      assert.notDeepEqual(shown(room), value, 'an undone edit stays undone');
      await room.rebuild();
      state().redo(room.modelId);
      assert.deepEqual(shown(room), value, 'offered again after a second rebuild');
      await room.rebuild();
      assert.deepEqual(shown(room), value, 'a redone edit is kept like any other');
      state().undo(room.modelId);
      assert.notDeepEqual(shown(room), value);
    });
  }

  it('several values of one edit are undone and redone together after a rebuild', async (t) => {
    const room = await join(t), wall = () => room.id(OTHER);
    const values = () => [3, 4].map((slot) => room.view().getPositionalMutationsForEntity(wall())?.get(slot));
    state().setPositionalAttributesBatch(room.modelId, [{ entityId: wall(), index: 3, value: 'a' }, { entityId: wall(), index: 4, value: 'b' }]);
    state().undo(room.modelId);
    await room.rebuild();
    state().redo(room.modelId);
    assert.deepEqual(values(), ['a', 'b']);
    await room.rebuild();
    assert.deepEqual(values(), ['a', 'b']);
    state().undo(room.modelId);
    assert.deepEqual(values(), [undefined, undefined]);
  });

  it('a carried edit leaves its change set with undo and returns with redo', async (t) => {
    const room = await join(t), inSets = () => [...state().changeSets.values()].map(({ name, mutations }) => [name, mutations.length]);
    const own = state().createChangeSet('Mine');
    unsentQuantity(room, OTHER, 12.5);
    state().setActiveChangeSet(state().createChangeSet('Later'));
    assert.ok(state().changeSets.has(own));
    await room.rebuild();
    assert.deepEqual(inSets(), [['Mine', 1], ['Later', 0]]);
    state().undo(room.modelId);
    assert.deepEqual(inSets(), [['Mine', 0], ['Later', 0]]);
    await room.rebuild();
    state().redo(room.modelId);
    assert.deepEqual(inSets(), [['Mine', 1], ['Later', 0]]);
  });

  it('undo after a rebuild goes back one local value at a time, and so does redo', async (t) => {
    const room = await join(t);
    useViewerStore.setState({ mirrorAttributeEdit: () => {} });
    const name = () => room.view().getAttributeMutationsForEntity(room.id(OTHER)).find((each) => each.name === 'Name')?.value;
    state().setAttribute(room.modelId, room.id(OTHER), 'Name', 'B', 'Other wall');
    state().setAttribute(room.modelId, room.id(OTHER), 'Name', 'C', 'B');
    await room.rebuild();
    assert.equal(name(), 'C');
    state().undo(room.modelId);
    assert.equal(name(), 'B');
    state().undo(room.modelId);
    assert.equal(name(), undefined, 'the name the room gives');
    await room.rebuild();
    state().redo(room.modelId);
    assert.equal(name(), 'B');
    state().redo(room.modelId);
    assert.equal(name(), 'C');
    state().undo(room.modelId);
    assert.equal(name(), 'B');
  });
});

describe('what a rebuild carries over (#14866)', () => {
  it('leaves an edit the room holds to the room', async (t) => {
    const room = await join(t);
    state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Status', 'Mine', PropertyValueType.Label);
    await room.rebuild((doc) => collab.setPropertyValue(doc, room.path(WALL), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'Theirs' }));
    assert.equal(property(room, 'Pset_Own', 'Status'), 'Theirs');
    assert.deepEqual(room.view().getMutations(), []);
  });

  it('does not bring an unsent value back over a newer one that was sent', async (t) => {
    const room = await join(t);
    recordRun(state, room.modelId)([room.view().setProperty(room.id(WALL), 'Pset_Own', 'Status', 'Bulk')] as Mutation[]);
    state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Status', 'Sent', PropertyValueType.Label);
    await room.rebuild();
    assert.equal(property(room, 'Pset_Own', 'Status'), 'Sent');
    await room.rebuild((doc) => collab.setPropertyValue(doc, room.path(WALL), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'Theirs' }));
    assert.equal(property(room, 'Pset_Own', 'Status'), 'Theirs', 'the last one sent is not local any more');
  });

  it('keeps an unsent value in sight when someone else changes the same one', async (t) => {
    const room = await join(t);
    recordRun(state, room.modelId)([room.view().setProperty(room.id(WALL), 'Pset_Own', 'Status', 'Bulk')] as Mutation[]);
    await room.rebuild((doc) => collab.setPropertyValue(doc, room.path(WALL), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'Theirs' }));
    assert.equal(property(room, 'Pset_Own', 'Status'), 'Bulk');
    assert.ok(state().dirtyModels.has(room.modelId));
  });

  it('never undoes something else in place of a step that is gone', async (t) => {
    const room = await join(t);
    unsentQuantity(room, WALL, 12.5);
    // Newer, and sent: a rebuild takes its undo step.
    state().setProperty(room.modelId, room.id(OTHER), 'Pset_Own', 'Status', 'Sent', PropertyValueType.Label);
    // It gives it a new one (#14874), which is the first to be undone.
    await room.rebuild();
    state().undo(room.modelId);
    assert.equal(quantity(room), 12.5, 'the older quantity is not undone in its place');
    // A step made since is undone, and only that one.
    unsentQuantity(room, WALL, 13);
    state().undo(room.modelId);
    assert.equal(quantity(room), 12.5);
    state().undo(room.modelId);
    assert.equal(quantity(room), undefined, 'its own step');
  });

  it('drops an edit whose element someone else removed, says so, and keeps the others', async (t) => {
    const room = await join(t);
    for (const guid of [WALL, OTHER]) unsentQuantity(room, guid, 3);
    await room.rebuild((doc) => { collab.deleteEntity(doc, room.path(OTHER)); });
    assert.equal(quantity(room), 3);
    assert.equal(room.undoSteps().length, 1);
    assert.match(String(state().collabGeometryNotice), /could not be kept after the room changed: Other wall \(Qto\.Length\)$/);
  });

  it('keeps what a value refers to, and drops the edit when that is gone', async (t) => {
    const room = await join(t);
    const PLACEMENT = 5;
    const edit = (guid: string) => state().setPositionalAttribute(room.modelId, room.id(guid), PLACEMENT, `#${room.id(OTHER)}`);
    const value = (guid: string) => room.view().getPositionalMutationsForEntity(room.id(guid))?.get(PLACEMENT);
    edit(OTHER);
    await room.rebuild((doc) => { collab.deleteEntity(doc, room.path(WALL)); });
    assert.equal(value(OTHER), `#${room.id(OTHER)}`);

    const second = await join(t);
    state().setPositionalAttribute(second.modelId, second.id(WALL), PLACEMENT, `#${second.id(OTHER)}`);
    await second.rebuild((doc) => { collab.deleteEntity(doc, second.path(OTHER)); });
    assert.equal(second.view().getPositionalMutationsForEntity(second.id(WALL)) ?? null, null);
    assert.match(String(state().collabGeometryNotice), /could not be kept after the room changed: Wall \(ObjectPlacement\)$/);
  });

  it('keeps an edit written straight into the view, and one whose send did not go through', async (t) => {
    const room = await join(t);
    room.view().createQuantitySet(room.id(WALL), 'Qto', [{ name: 'Length', value: 4, quantityType: QuantityType.Length }]);
    state().markModelsDirty([room.modelId]);
    useViewerStore.setState({ mirrorAttributeEdit: () => {} });
    state().setAttribute(room.modelId, room.id(WALL), 'Name', 'Not sent', 'Wall');
    await settled();
    assert.equal(room.said.length, 1);
    await room.rebuild();
    assert.equal(quantity(room), 4);
    assert.deepEqual(room.view().getAttributeMutationsForEntity(room.id(WALL)), [{ name: 'Name', value: 'Not sent' }]);
    assert.equal(room.undoSteps().length, 1);
  });

  it('keeps a new element the room did not get, with the edits made on it', async (t) => {
    const room = await join(t);
    const { editor, view } = modelEditTarget(state(), room.modelId)!;
    const from = view.getMutationCount();
    const { expressId } = editor.addEntity('IfcWall', ['0mine0000000000000000', null, 'Mine', null, null, `#${room.id(OTHER)}`, null, null, null]);
    view.setProperty(expressId, 'Pset_Mine', 'x', 1, PropertyValueType.Real);
    state().recordMutationBatch(room.modelId, view.getMutations(from));
    await room.rebuild((doc) => { collab.deleteEntity(doc, room.path(WALL)); });
    const [mine, ...more] = room.view().getNewEntities();
    assert.equal(more.length, 0);
    assert.equal(mine.attributes[2], 'Mine');
    assert.equal(mine.attributes[5], `#${room.id(OTHER)}`);
    assert.equal(room.view().getPropertyValue(mine.expressId, 'Pset_Mine', 'x'), 1);
    state().undo(room.modelId);
    assert.deepEqual(room.view().getNewEntities(), []);
  });

  it('keeps an edit through several rebuilds', async (t) => {
    const room = await join(t);
    unsentQuantity(room, WALL, 12.5);
    for (let count = 0; count < 3; count++) await room.rebuild();
    assert.equal(quantity(room), 12.5);
    assert.equal(room.undoSteps().length, 1);
  });
});

/** Kinds of edit the room gets. `value` is what `shown` gives after the edit, `before` what it gives without. */
const SENT: Array<{ kind: string; edit: (room: Room) => unknown; shown: (room: Room) => unknown; value: unknown; before: unknown }> = [
  { kind: 'a changed property', value: 'Mine', before: 'New', shown: (room) => property(room, 'Pset_Own', 'Status'),
    edit: ({ modelId, id }) => state().setProperty(modelId, id(WALL), 'Pset_Own', 'Status', 'Mine', PropertyValueType.Label) },
  { kind: 'a new property', value: 2.5, before: null, shown: (room) => property(room, 'Pset_Mine', 'x'),
    edit: ({ modelId, id }) => state().setProperty(modelId, id(WALL), 'Pset_Mine', 'x', 2.5, PropertyValueType.Real) },
  { kind: 'a deleted property', value: null, before: 'New', shown: (room) => property(room, 'Pset_Own', 'Status'),
    edit: ({ modelId, id }) => state().deleteProperty(modelId, id(WALL), 'Pset_Own', 'Status') },
  { kind: 'an attribute', value: 'Renamed', before: 'Wall', shown: (room) => attribute(room, 'Name'),
    edit: ({ modelId, id }) => state().setAttribute(modelId, id(WALL), 'Name', 'Renamed', 'Wall') },
  { kind: 'an attribute that was not set', value: 'Text', before: null, shown: (room) => attribute(room, 'Description'),
    edit: ({ modelId, id }) => state().setAttribute(modelId, id(WALL), 'Description', 'Text', null) },
  { kind: 'a new set', value: 5, before: null, shown: (room) => property(room, 'Pset_New', 'x'),
    edit: ({ modelId, id }) => state().createPropertySet(modelId, id(WALL), 'Pset_New', [{ name: 'x', value: 5, type: PropertyValueType.Real }]) },
  { kind: 'a deleted set', value: null, before: 'New', shown: (room) => property(room, 'Pset_Own', 'Status'),
    edit: ({ modelId, id }) => state().deletePropertySet(modelId, id(WALL), 'Pset_Own') },
];
/** An attribute of the wall with the edits here; null when it is not set. */
function attribute(room: Room, name: 'Name' | 'Description'): unknown {
  const id = room.id(WALL), edited = room.view().getAttributeMutationsForEntity(id).find((each) => each.name === name)?.value;
  // What someone else writes is kept by its position.
  const at = name === 'Name' ? 2 : 3, theirs = room.view().getPositionalMutationsForEntity(id)?.get(at);
  const value = edited ?? theirs ?? room.dataStore().getEntity(id)?.attributes[at] ?? null;
  return value === '$' ? null : value;
}
const setStatus = (room: Room, guid: string, value: string) =>
  state().setProperty(room.modelId, room.id(guid), 'Pset_Own', 'Status', value, PropertyValueType.Label);
const theirs = (room: Room, guid: string, name: string) => (doc: RoomDoc) =>
  collab.setPropertyValue(doc, room.path(guid), 'Pset_Own', name, { type: 'IfcLabel', value: 'Theirs' });
const inRoom = (room: Room, guid: string, name = 'Status') => collab.getPropertyValue(room.doc, room.path(guid), 'Pset_Own', name)?.value;

describe('an edit the room holds can be undone after the model was built again (#14874)', () => {
  for (const { kind, edit, shown, value, before } of SENT) {
    it(`${kind}: undo and redo, also for the others`, async (t) => {
      const room = await join(t);
      assert.equal(shown(room), before);
      edit(room);
      assert.equal(shown(room), value);
      await room.rebuild((doc) => { collab.deleteEntity(doc, room.path(OTHER)); });
      assert.equal(shown(room), value);
      assert.equal(room.undoSteps().length, 1);
      assert.deepEqual(room.view().getMutations(), [], 'the room has it: it is not written again');
      assert.equal(state().dirtyModels.has(room.modelId), false);
      state().undo(room.modelId);
      assert.equal(shown(room), before);
      await room.rebuild();
      assert.equal(shown(room), before, 'the undo went to the room');
      state().redo(room.modelId);
      assert.equal(shown(room), value);
      for (let count = 0; count < 2; count++) await room.rebuild();
      assert.equal(shown(room), value, 'and so did the redo');
      state().undo(room.modelId);
      assert.equal(shown(room), before);
      await room.rebuild();
      assert.equal(shown(room), before);
    });
  }

  it('a new property that was undone after a rebuild and is added again goes away with one undo', async (t) => {
    const room = await join(t), span = () => [property(room, 'Pset_Own', 'Span'), inRoom(room, WALL, 'Span')];
    const add = (value: number) => state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Span', value, PropertyValueType.Real);
    add(3);
    await room.rebuild();
    state().undo(room.modelId);
    assert.deepEqual(span(), [null, undefined]);
    add(5);
    assert.deepEqual(span(), [5, 5]);
    state().undo(room.modelId);
    assert.deepEqual(span(), [null, undefined], 'the first value does not come back');
    state().redo(room.modelId);
    assert.deepEqual(span(), [5, 5]);
  });

  it('several edits of one value go back one at a time', async (t) => {
    const room = await join(t);
    for (const value of ['A', 'B', 'C']) setStatus(room, WALL, value);
    await room.rebuild();
    for (const value of ['B', 'A', 'New']) {
      state().undo(room.modelId);
      assert.deepEqual([property(room, 'Pset_Own', 'Status'), inRoom(room, WALL)], [value, value]);
    }
    await room.rebuild();
    for (const value of ['A', 'B', 'C']) {
      state().redo(room.modelId);
      assert.deepEqual([property(room, 'Pset_Own', 'Status'), inRoom(room, WALL)], [value, value]);
    }
  });

  it('goes back to an unsent value beneath it, and says that there is no step below that', async (t) => {
    const room = await join(t);
    recordRun(state, room.modelId)([room.view().setProperty(room.id(WALL), 'Pset_Own', 'Status', 'Bulk')] as Mutation[]);
    setStatus(room, WALL, 'Sent');
    await room.rebuild();
    assert.equal(room.undoSteps().length, 1);
    state().undo(room.modelId);
    assert.deepEqual([property(room, 'Pset_Own', 'Status'), inRoom(room, WALL)], ['Bulk', 'Bulk']);
    state().undo(room.modelId);
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
    assert.deepEqual([property(room, 'Pset_Own', 'Status'), inRoom(room, WALL)], ['Bulk', 'Bulk']);
    assert.equal(state().canUndo(room.modelId), false);
  });

  it('is not offered once someone else changed the same value, and the older step is not taken for it', async (t) => {
    const room = await join(t);
    setStatus(room, WALL, 'A1');
    setStatus(room, OTHER, 'A2');
    await room.rebuild(theirs(room, OTHER, 'Status'));
    state().undo(room.modelId);
    assert.deepEqual([inRoom(room, WALL), inRoom(room, OTHER)], ['A1', 'Theirs']);
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
    state().undo(room.modelId);
    assert.deepEqual([inRoom(room, WALL), inRoom(room, OTHER)], ['New', 'Theirs']);
  });

  it('stays when someone else changed another value of the element, which an undo leaves alone', async (t) => {
    const room = await join(t);
    setStatus(room, WALL, 'Mine');
    await room.rebuild(theirs(room, WALL, 'Mark'));
    state().undo(room.modelId);
    assert.deepEqual([inRoom(room, WALL), inRoom(room, WALL, 'Mark')], ['New', 'Theirs']);
  });

  it('is not offered when its element is gone, which is said at once', async (t) => {
    const room = await join(t);
    setStatus(room, OTHER, 'Mine');
    await room.rebuild((doc) => { collab.deleteEntity(doc, room.path(OTHER)); });
    assert.match(String(state().collabGeometryNotice), /history was cleared/);
    assert.equal(state().canUndo(room.modelId), false);
  });

  it('is still there beneath a newer step that cannot be kept, which undo names first', async (t) => {
    const room = await join(t);
    setStatus(room, WALL, 'Mine');
    // A relationship that puts one wall of the file under another.
    recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      draft.addEntity('IfcRelAggregates', ['0relnew0000000000000000', null, null, null, `#${room.id(WALL)}`, [`#${room.id(OTHER)}`]]);
    });
    await room.rebuild();
    state().undo(room.modelId);
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
    assert.equal(property(room, 'Pset_Own', 'Status'), 'Mine');
    state().undo(room.modelId);
    assert.equal(property(room, 'Pset_Own', 'Status'), 'New');
  });

  it('stays in its change set, and leaves it with undo', async (t) => {
    const room = await join(t), count = (id: string) => state().changeSets.get(id)?.mutations.length;
    const own = state().createChangeSet('Mine');
    setStatus(room, WALL, 'Mine');
    state().setActiveChangeSet(state().createChangeSet('Later'));
    await room.rebuild();
    assert.equal(count(own), 1);
    state().undo(room.modelId);
    assert.equal(count(own), 0);
    await room.rebuild();
    state().redo(room.modelId);
    assert.equal(count(own), 1);
  });

  it('keeps its place among the moves of whole models, whose redo stays', async (t) => {
    const room = await join(t);
    const move = (id: number) => ({ id, timestamp: 0, before: new Map(), after: new Map() });
    setStatus(room, WALL, 'Mine');
    const later = move(1);
    useViewerStore.setState({ modelPlacement: { ...state().modelPlacement, undo: [later] } });
    useViewerStore.setState({ modelPlacement: { ...state().modelPlacement, redo: [move(2)] } });
    await room.rebuild();
    assert.ok(compareOperations(later, room.undoSteps()[0]) > 0, 'the move is still the newer one');
    assert.equal(state().modelPlacement.redo.length, 1);
  });
});

describe('someone else changes the element of the newest step, and nothing is built again (#14874)', () => {
  const statuses = (room: Room) => [WALL, OTHER].map((guid) => property(room, 'Pset_Own', 'Status', guid));

  it('the same value, then Undo: says so, and only the next one takes the older edit back', async (t) => {
    const room = await join(t);
    setStatus(room, WALL, 'A1');
    setStatus(room, OTHER, 'A2');
    room.peer(theirs(room, OTHER, 'Status'));
    state().undo(room.modelId);
    assert.deepEqual(statuses(room), ['A1', 'Theirs']);
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
    assert.ok(state().canUndo(room.modelId));
    state().undo(room.modelId);
    assert.deepEqual(statuses(room), ['New', 'Theirs']);
    assert.deepEqual([inRoom(room, WALL), inRoom(room, OTHER)], ['New', 'Theirs']);
  });

  it('another value, then Undo: takes the newest edit back', async (t) => {
    const room = await join(t);
    setStatus(room, WALL, 'A1');
    setStatus(room, OTHER, 'A2');
    room.peer(theirs(room, OTHER, 'Mark'));
    state().undo(room.modelId);
    assert.deepEqual(statuses(room), ['A1', null]);
    assert.equal(property(room, 'Pset_Own', 'Mark', OTHER), 'Theirs');
    state().undo(room.modelId);
    assert.deepEqual(statuses(room), ['New', null]);
  });

  it('the same value, then Redo: says so, and only the next one brings the following edit back', async (t) => {
    const room = await join(t);
    setStatus(room, OTHER, 'A2');
    setStatus(room, WALL, 'A1');
    for (let count = 0; count < 2; count++) state().undo(room.modelId);
    room.peer(theirs(room, OTHER, 'Status'));
    state().redo(room.modelId);
    assert.deepEqual(statuses(room), ['New', 'Theirs']);
    assert.match(String(state().collabGeometryNotice), /can no longer be redone/);
    state().redo(room.modelId);
    assert.deepEqual(statuses(room), ['A1', 'Theirs']);
  });

  it('another value, then Redo: brings the edits back in their order', async (t) => {
    const room = await join(t);
    setStatus(room, OTHER, 'A2');
    setStatus(room, WALL, 'A1');
    for (let count = 0; count < 2; count++) state().undo(room.modelId);
    room.peer(theirs(room, OTHER, 'Mark'));
    state().redo(room.modelId);
    assert.deepEqual(statuses(room), ['New', 'A2']);
    state().redo(room.modelId);
    assert.deepEqual(statuses(room), ['A1', 'A2']);
    assert.equal(property(room, 'Pset_Own', 'Mark', OTHER), 'Theirs');
  });

  /** The quantities of a set that the room gave, one of which is deleted here. */
  const area = (room: Room, name: string) => room.view().getQuantitiesForEntity(room.id(OTHER))
    .find((set) => set.name === 'Qto')?.quantities.find((each) => each.name === name)?.value;
  const theirArea = (room: Room, name: string, value: number) => (doc: RoomDoc) =>
    collab.setQuantityValue(doc, room.path(OTHER), 'Qto', name, value, { type: 'IfcQuantityArea' });
  const roomWithAreas = async (t: TestContext) => {
    const room = await join(t);
    room.peer((doc) => { theirArea(room, 'NetArea', 10)(doc); theirArea(room, 'GrossArea', 12)(doc); });
    assert.deepEqual([area(room, 'NetArea'), area(room, 'GrossArea')], [10, 12]);
    return room;
  };
  const deleteNetArea = (room: Room) => {
    recordRun(state, room.modelId)([room.view().deleteQuantity(room.id(OTHER), 'Qto', 'NetArea')] as Mutation[]);
    assert.deepEqual([area(room, 'NetArea'), area(room, 'GrossArea')], [undefined, 12]);
  };

  it('another quantity of the set of a deleted one, then Undo: brings back only the deleted one', async (t) => {
    const room = await roomWithAreas(t);
    setStatus(room, WALL, 'A1');
    deleteNetArea(room);
    room.peer(theirArea(room, 'GrossArea', 20));
    state().undo(room.modelId);
    assert.deepEqual([area(room, 'NetArea'), area(room, 'GrossArea')], [10, 20]);
    assert.equal(property(room, 'Pset_Own', 'Status'), 'A1');
    state().undo(room.modelId);
    assert.equal(property(room, 'Pset_Own', 'Status'), 'New');
    assert.equal(area(room, 'GrossArea'), 20);
  });

  it('another quantity of the set of a deleted one, then Redo: deletes only that one again', async (t) => {
    const room = await roomWithAreas(t);
    deleteNetArea(room);
    setStatus(room, WALL, 'A1');
    for (let count = 0; count < 2; count++) state().undo(room.modelId);
    assert.deepEqual([area(room, 'NetArea'), area(room, 'GrossArea')], [10, 12]);
    room.peer(theirArea(room, 'GrossArea', 20));
    state().redo(room.modelId);
    assert.deepEqual([area(room, 'NetArea'), area(room, 'GrossArea')], [undefined, 20]);
    assert.equal(property(room, 'Pset_Own', 'Status'), 'New');
    state().redo(room.modelId);
    assert.equal(property(room, 'Pset_Own', 'Status'), 'A1');
    assert.equal(area(room, 'GrossArea'), 20);
  });

  it('an attribute against another attribute and against a property', async (t) => {
    const room = await join(t);
    state().setAttribute(room.modelId, room.id(WALL), 'Name', 'Mine', 'Wall');
    room.peer((doc) => {
      collab.setAttribute(doc, room.path(WALL), 'bsi::ifc::prop::Description', 'Theirs');
      theirs(room, WALL, 'Status')(doc);
    });
    state().undo(room.modelId);
    assert.deepEqual([attribute(room, 'Name'), attribute(room, 'Description')], ['Wall', 'Theirs']);
    state().redo(room.modelId);
    assert.equal(attribute(room, 'Name'), 'Mine');
    room.peer((doc) => collab.setAttribute(doc, room.path(WALL), 'bsi::ifc::prop::Name', 'Theirs'));
    assert.equal(state().canUndo(room.modelId), false);
    assert.equal(attribute(room, 'Name'), 'Theirs');
  });

  it('one of two values that one step wrote on the element: neither is taken back', async (t) => {
    const room = await join(t), values = () => ['Status', 'Mark'].map((name) => property(room, 'Pset_Own', name, OTHER));
    recordRun(state, room.modelId)(['Status', 'Mark'].map((name) => room.view().setProperty(room.id(OTHER), 'Pset_Own', name, 'Bulk')) as Mutation[]);
    assert.deepEqual(values(), ['Bulk', 'Bulk']);
    room.peer(theirs(room, OTHER, 'Status'));
    assert.equal(state().canUndo(room.modelId), false);
    assert.deepEqual(values(), ['Theirs', 'Bulk']);
  });
});

describe('an undone new element among the steps to redo (#14874)', () => {
  it('keeps those that are redone before it', async (t) => {
    const room = await join(t);
    recordRun(state, room.modelId)([room.view().setQuantity(room.id(OTHER), 'Qto', 'Length', 12.5, QuantityType.Length)] as Mutation[]);
    const { editor, view } = modelEditTarget(state(), room.modelId)!, from = view.getMutationCount();
    editor.addEntity('IfcWall', ['0mine0000000000000000', null, 'Mine', null, null, null, null, null, null]);
    state().recordMutationBatch(room.modelId, view.getMutations(from));
    for (let count = 0; count < 2; count++) state().undo(room.modelId);
    assert.equal(quantity(room, OTHER), undefined);
    await room.rebuild();
    state().redo(room.modelId);
    assert.equal(quantity(room, OTHER), 12.5);
    state().redo(room.modelId);
    assert.match(String(state().collabGeometryNotice), /can no longer be redone/, 'the new element itself is not offered');
    assert.equal(state().canRedo(room.modelId), false);
    assert.deepEqual(room.view().getNewEntities(), []);
  });
});

it('the message about dropped edits names five and gives the full number (#14866)', () => {
  assert.match(droppedEditsNotice(['a', 'b', 'c', 'd', 'e', 'f', 'g']), /^7 changes .*: a, b, c, d, e, …$/);
  assert.match(droppedEditsNotice(['a']), /^1 change .*: a$/);
});

describe('a whole property set in a room (#14867)', () => {
  const shared = (room: Room, set: string, name: string) => collab.getPropertyValue(room.doc, room.path(WALL), set, name)?.value;

  it('reaches the others when it is made, and so do its undo and redo', async (t) => {
    const room = await join(t);
    state().createPropertySet(room.modelId, room.id(WALL), 'Pset_New', [{ name: 'x', value: 5, type: PropertyValueType.Real }]);
    assert.equal(shared(room, 'Pset_New', 'x'), 5);
    state().undo(room.modelId);
    assert.equal(shared(room, 'Pset_New', 'x'), undefined);
    state().redo(room.modelId);
    assert.equal(shared(room, 'Pset_New', 'x'), 5);
    await room.rebuild();
    assert.equal(property(room, 'Pset_New', 'x'), 5);
  });

  it('holds only the new properties after it was removed and made again, also in the model another person builds', async (t) => {
    const room = await join(t);
    state().deletePropertySet(room.modelId, room.id(WALL), 'Pset_Own');
    state().createPropertySet(room.modelId, room.id(WALL), 'Pset_Own', [{ name: 'Mark', value: 'M1', type: PropertyValueType.Label }]);
    const peer = joiner(room.doc, new collab.MemoryBlobStore(), 'peer');
    await peer.reconstructor.reconstruct();
    const [model] = peer.store.get().models.values();
    const wall = localIdOf(model, room.path(WALL));
    const sets = model.ifcDataStore!.properties.getForEntity(wall).filter(({ name }) => name === 'Pset_Own');
    assert.deepEqual(sets.flatMap(({ properties }) => properties.map(({ name, value }) => [name, value])), [['Mark', 'M1']]);
  });

  it('gives the room the type of a property too when only that changed', async (t) => {
    const room = await join(t), there = () => collab.getPropertyValue(room.doc, room.path(WALL), 'Pset_Count', 'n');
    for (const [type, name] of [[PropertyValueType.Integer, 'IfcInteger'], [PropertyValueType.Real, 'IfcReal']] as const) {
      state().createPropertySet(room.modelId, room.id(WALL), 'Pset_Count', [{ name: 'n', value: 1, type }]);
      assert.deepEqual([there()?.value, there()?.type], [1, name]);
    }
  });

  it('has no property left there once an undo empties it, and an empty one writes nothing', async (t) => {
    const room = await join(t), left = () => unsentEdits(room.view(), revertedMutationIds(useViewerStore, room.modelId)).length;
    const before = JSON.stringify(room.doc.getMap('entities').toJSON());
    state().createPropertySet(room.modelId, room.id(WALL), 'Pset_New', []);
    assert.equal(JSON.stringify(room.doc.getMap('entities').toJSON()), before);
    assert.equal(left(), 1);
    state().createPropertySet(room.modelId, room.id(WALL), 'Pset_New', [{ name: 'x', value: 5, type: PropertyValueType.Real }]);
    assert.equal(shared(room, 'Pset_New', 'x'), 5);
    state().undo(room.modelId);
    assert.equal(shared(room, 'Pset_New', 'x'), undefined);
  });

  it('takes the earlier edits of its properties along, and not those of another set', async (t) => {
    const room = await join(t), wall = room.id(WALL);
    const left = () => unsentEdits(room.view(), revertedMutationIds(useViewerStore, room.modelId)).map(({ psetName }) => psetName);
    recordRun(state, room.modelId)([room.view().setProperty(wall, 'Pset_Own', 'Status', 'Bulk'), room.view().setProperty(wall, 'Bulk', 'b', 'x')] as Mutation[]);
    assert.deepEqual(left(), ['Pset_Own', 'Bulk']);
    state().createPropertySet(room.modelId, wall, 'Pset_Own', [{ name: 'Status', value: 'Made', type: PropertyValueType.Label }]);
    assert.deepEqual(left(), ['Bulk']);
  });

  it('is gone for the others when it is removed, and an undo returns it', async (t) => {
    const room = await join(t);
    assert.equal(shared(room, 'Pset_Own', 'Status'), 'New');
    state().deletePropertySet(room.modelId, room.id(WALL), 'Pset_Own');
    assert.equal(shared(room, 'Pset_Own', 'Status'), undefined);
    state().undo(room.modelId);
    assert.equal(shared(room, 'Pset_Own', 'Status'), 'New');
  });
});

describe('quantities in a room (#14866)', () => {
  const shared = (room: Room, name: string) => collab.getQuantityValue(room.doc, room.path(WALL), 'Qto', name);
  const length = (value: number) => ({ name: 'Length', value, quantityType: QuantityType.Length });
  const width = { name: 'Width', value: 2, quantityType: QuantityType.Length };

  it('a quantity reaches the others when it is written, and so do its undo and redo', async (t) => {
    const room = await join(t), write = (value: number) =>
      assert.ok(state().setQuantity(room.modelId, room.id(WALL), 'Qto', 'Length', value, QuantityType.Length));
    write(12.5);
    assert.equal(shared(room, 'Length'), 12.5);
    write(13);
    assert.equal(shared(room, 'Length'), 13);
    state().undo(room.modelId);
    assert.equal(shared(room, 'Length'), 12.5);
    state().undo(room.modelId);
    assert.equal(shared(room, 'Length'), undefined);
    state().redo(room.modelId);
    assert.equal(shared(room, 'Length'), 12.5);
    await room.rebuild();
    assert.equal(quantity(room), 12.5);
  });

  it('a set replaces the one before it there, and so do its undo and redo', async (t) => {
    const room = await join(t), there = () => [shared(room, 'Length'), shared(room, 'Width')];
    const create = (rows: Array<ReturnType<typeof length>>) => assert.ok(state().createQuantitySet(room.modelId, room.id(WALL), 'Qto', rows));
    create([length(7), width]);
    assert.deepEqual(there(), [7, 2]);
    create([length(8)]);
    assert.deepEqual(there(), [8, undefined]);
    state().undo(room.modelId);
    assert.deepEqual(there(), [7, 2]);
    state().redo(room.modelId);
    assert.deepEqual(there(), [8, undefined]);
    state().undo(room.modelId);
    state().undo(room.modelId);
    assert.deepEqual(there(), [undefined, undefined]);
  });

  it('someone who joins later gets the value and what it measures, also where the name suggests another type', async (t) => {
    const room = await join(t);
    state().setQuantity(room.modelId, room.id(WALL), 'Qto', 'Length', 12.5, QuantityType.Length);
    state().setQuantity(room.modelId, room.id(WALL), 'Qto', 'Fill', 3, QuantityType.Volume);
    const peer = joiner(room.doc, new collab.MemoryBlobStore(), 'peer');
    await peer.reconstructor.reconstruct();
    const [model] = peer.store.get().models.values();
    const sets = model.ifcDataStore!.quantities.getForEntity(localIdOf(model, room.path(WALL))).filter(({ name }) => name === 'Qto');
    const got = sets.flatMap(({ quantities }) => quantities.map(({ name, value, type }) => [name, value, type]));
    assert.deepEqual(got.sort(([a], [b]) => String(a).localeCompare(String(b))),
      [['Fill', 3, QuantityType.Volume], ['Length', 12.5, QuantityType.Length]]);
  });

  it('the room holds it: a later value of someone else is not hidden by it', async (t) => {
    const room = await join(t);
    state().setQuantity(room.modelId, room.id(WALL), 'Qto', 'Length', 12.5, QuantityType.Length);
    await room.rebuild((doc) => collab.setQuantityValue(doc, room.path(WALL), 'Qto', 'Length', 20, { type: 'IfcQuantityLength' }));
    assert.equal(quantity(room), 20);
    assert.deepEqual(room.view().getMutations(), []);
  });

  it('an edit sends only what it wrote itself, not an earlier one the room does not have', async (t) => {
    const room = await join(t);
    recordRun(state, room.modelId)([room.view().setQuantity(room.id(WALL), 'Qto', 'Width', 2, QuantityType.Length)]);
    state().setQuantity(room.modelId, room.id(WALL), 'Qto', 'Length', 12.5, QuantityType.Length);
    assert.deepEqual([shared(room, 'Length'), shared(room, 'Width')], [12.5, undefined]);
    assert.deepEqual(unsentEdits(room.view(), revertedMutationIds(useViewerStore, room.modelId)).map(({ propName }) => propName), ['Width']);
  });

  it('a set the room takes only in part is taken back there, stays here and is named as not shared', async (t) => {
    const room = await join(t);
    t.mock.method(console, 'error', () => {});
    t.after(() => { bindRoomPropertyApi(collab); });
    bindRoomPropertyApi({ ...collab, setQuantityValue: (...args: Parameters<typeof collab.setQuantityValue>) => {
      if (args[3] === 'Width') throw new Error('offline');
      collab.setQuantityValue(...args);
    } });
    useViewerStore.setState({ collabGeometryNotice: null });
    assert.ok(state().createQuantitySet(room.modelId, room.id(WALL), 'Qto', [length(7), width]));
    assert.deepEqual([shared(room, 'Length'), shared(room, 'Width')], [undefined, undefined]);
    assert.match(String(state().collabGeometryNotice), /could not be shared with the room/);
    assert.equal(unsentEdits(room.view(), revertedMutationIds(useViewerStore, room.modelId)).length, 1);
    bindRoomPropertyApi(collab);
    await room.rebuild();
    assert.equal(quantity(room), 7);
  });
});

describe('the message about edits the others do not see (#14866)', () => {
  for (const { kind, edit } of UNSENT) {
    it(`comes for ${kind}`, async (t) => {
      const room = await join(t);
      edit(room);
      await settled();
      assert.equal(room.said.length, 1);
    });
  }

  it('comes once, at the first of them', async (t) => {
    const room = await join(t);
    state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Status', 'Mine', PropertyValueType.Label);
    state().setAttribute(room.modelId, room.id(WALL), 'Name', 'Renamed');
    state().createPropertySet(room.modelId, room.id(WALL), 'Pset_New', [{ name: 'x', value: 5, type: PropertyValueType.Real }]);
    await settled();
    state().setQuantity(room.modelId, room.id(WALL), 'Qto', 'Width', 1, QuantityType.Length);
    state().createQuantitySet(room.modelId, room.id(WALL), 'Qto_New', [{ name: 'Length', value: 1, quantityType: QuantityType.Length }]);
    await settled();
    assert.deepEqual(room.said, [], 'all of these are shared');
    unsentQuantity(room, WALL, 1);
    await settled();
    assert.equal(room.said.length, 1);
    assert.match(room.said[0], /only on this device/);
    unsentQuantity(room, WALL, 2);
    await settled();
    assert.equal(room.said.length, 1);
  });
});

describe('a rebuild that fails or is overtaken (#14866)', () => {
  /** The viewer store rebuilding from a room document, with a parse the test controls. */
  async function controlled(parse: { next: () => Promise<void> }) {
    const doc = await ownersRoom();
    useViewerStore.setState({ collabRoomId: 'controlled', editEnabled: true });
    const { reconstructor } = joiner(doc, new collab.MemoryBlobStore(), 'controlled', {
      beforeParse: () => parse.next(),
      store: { get: () => state() as unknown as RoomTestState },
    });
    return { reconstructor, doc };
  }
  const modelId = () => [...state().models.keys()].find((id) => id.includes('controlled'))!;
  const wall = () => entityForPath(state().models.get(modelId())!.ifcDataStore!, roomSlotPath(SLOT, WALL))!;
  const edit = (name: string, value: number) => state().setQuantity(modelId(), wall(), 'Qto', name, value, QuantityType.Length);
  const values = () => state().getMutationView(modelId())!.getQuantitiesForEntity(wall())
    .flatMap(({ quantities }) => quantities.map(({ name, value }) => [name, value]));

  it('keeps the edits when a rebuild fails, and has each once after the next', async (t) => {
    t.mock.method(console, 'error', () => {});
    const parse = { next: async () => {} };
    const { reconstructor, doc } = await controlled(parse);
    // The first build fails, as in #14858; the next one gives the model.
    parse.next = () => Promise.reject(new Error('unreadable'));
    await reconstructor.reconstruct().catch(() => {});
    parse.next = async () => {};
    await reconstructor.reconstruct();
    modelEditTarget(state(), modelId());
    edit('Length', 5);
    collab.deleteEntity(doc, roomSlotPath(SLOT, OTHER));
    parse.next = () => Promise.reject(new Error('unreadable'));
    await reconstructor.reconstruct().catch(() => {});
    assert.deepEqual(values(), [['Length', 5]]);
    parse.next = async () => {};
    await reconstructor.reconstruct();
    assert.deepEqual(values(), [['Length', 5]]);
    assert.equal(state().getMutationView(modelId())!.getMutationCount(), 1);
    assert.equal(state().undoStacks.get(modelId())?.length, 1);
    reconstructor.teardown();
  });

  it('keeps an edit made while a rebuild runs, also when another one follows at once', async () => {
    const parse = { next: async () => {} };
    const { reconstructor } = await controlled(parse);
    await reconstructor.reconstruct();
    modelEditTarget(state(), modelId());
    edit('Length', 5);
    let go = () => {}, reached = () => {};
    const parsing = new Promise<void>((resolve) => { reached = resolve; });
    parse.next = () => { reached(); return new Promise<void>((resolve) => { go = resolve; }); };
    const first = reconstructor.reconstruct();
    await parsing;
    edit('Height', 3);
    const second = reconstructor.reconstruct();
    parse.next = async () => {};
    go();
    await Promise.all([first, second]);
    assert.deepEqual(values(), [['Length', 5], ['Height', 3]]);
    assert.equal(state().getMutationView(modelId())!.getMutationCount(), 2);
    assert.equal(state().undoStacks.get(modelId())?.length, 2);
    reconstructor.teardown();
  });
});

describe('what the other tools write in a room (#14866)', () => {
  let mesher: ReturnType<typeof installScriptedMesher>;
  beforeEach(() => { mesher = installScriptedMesher(); });
  afterEach(async () => { await settleRemesh(); mesher.restore(); });
  const unsentOf = (view: MutablePropertyView, model: string) =>
    unsentEdits(view, revertedMutationIds(useViewerStore, model)).map(({ type, psetName }) => psetName ?? type);
  const unsent = (room: Room) => unsentOf(room.view(), room.modelId);

  it('the owner\'s new wall, its copy, a move, a turn and a scanned column\'s set are sent; the column\'s class is not', async (t) => {
    const said: string[] = [];
    t.mock.method(toast, 'info', (message: string) => { said.push(message); });
    await seedRectangleWall(WALL_UNITS[0].unit, 1);
    const { ifcDataStore: store, geometryResult, idOffset } = state().models.get(WALL_MODEL)!;
    await state().startCollab({ roomId: `unsent-${++rooms}`, role: 'admin', seed: { models: [{
      modelId: WALL_MODEL, name: 'fixture.ifc', store: store!, isIfcx: false, meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
    }] } });
    const left = () => unsentOf(state().getMutationView(WALL_MODEL)!, WALL_MODEL);
    const made = state().addWall(WALL_MODEL, store!.entityIndex.byType.get('IFCBUILDINGSTOREY')![0],
      { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 3, Name: 'Added' });
    assert.ok('expressId' in made, 'error' in made ? made.error : '');
    const wall = made.expressId;
    const copy = state().duplicateEntity(WALL_MODEL, wall, '+X');
    assert.ok('expressId' in copy, 'error' in copy ? copy.error : '');
    assert.ok(state().translateEntity(WALL_MODEL, wall, [1, 0, 0]).ok);
    assert.ok(state().rotateEntity(WALL_MODEL, wall, 0.5).ok);
    state().createPropertySet(WALL_MODEL, wall, 'Scan', [{ name: 'Run', value: 'x', type: PropertyValueType.Label }]);
    assert.deepEqual(left(), []);
    await settled();
    assert.deepEqual(said, []);
    state().setEntityType(WALL_MODEL, wall, 'IFCCOLUMN', null);
    assert.deepEqual(left(), ['UPDATE_ENTITY_TYPE']);
  });

  it('zones write sets straight into the view: both are kept', async (t) => {
    const room = await join(t);
    room.view().createPropertySet(room.id(WALL), 'Zones', [{ name: 'Zone', value: 'A', type: PropertyValueType.Label }]);
    room.view().createQuantitySet(room.id(WALL), 'Qto', [{ name: 'Length', value: 4, quantityType: QuantityType.Length }]);
    state().markModelsDirty([room.modelId]);
    await room.rebuild();
    assert.equal(property(room, 'Zones', 'Zone'), 'A');
    assert.equal(quantity(room), 4);
  });

  it('a modelling command that also measures: its quantities and attributes are sent, while unsent edits are kept', async (t) => {
    const room = await join(t);
    recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      draft.setPositionalAttribute(room.id(WALL), 3, 'Measured');
      draft.getMutationView().setQuantity(room.id(WALL), 'Qto', 'Length', 9, QuantityType.Length);
      draft.getMutationView().setEntityType(room.id(WALL), 'IFCCOLUMN', null);
    });
    assert.deepEqual(unsent(room), ['UPDATE_ENTITY_TYPE']);
    await room.rebuild();
    assert.equal(quantity(room), 9);
    assert.equal(room.view().getMutationCount(), 1);
    assert.equal(room.view().getEntityTypeMutation(room.id(WALL))?.newType, 'IFCCOLUMN');
  });
});
