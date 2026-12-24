/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14866, #14867: which edits a shared room holds, and what its people are told about the others.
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
import { useViewerStore } from '@/store';
import { revertedMutationIds } from '@/store/slices/mutation-inverse-registry.js';
import { modelEditTarget, recordModellingEdit } from '@/store/slices/mutation-modelling-records.js';
import { joiner, localIdOf, ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { entityForPath, registerStoreSlot } from './entity-paths.js';
import { roomSlotPath, roomSlotRef } from './model-slot-ref.js';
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

const property = (room: Room, set: string, name: string, guid = WALL) => room.view().getPropertyValue(room.id(guid), set, name);
const settled = () => new Promise((next) => setTimeout(next, 0));

/** Every kind of edit that nobody sends. */
const UNSENT: Array<{ kind: string; edit: (room: Room) => unknown }> = [
  { kind: 'a quantity', edit: ({ modelId, id }) => state().setQuantity(modelId, id(WALL), 'Qto', 'Length', 12.5, QuantityType.Length) },
  { kind: 'a quantity set', edit: ({ modelId, id }) =>
    state().createQuantitySet(modelId, id(WALL), 'Qto', [{ name: 'Length', value: 7, quantityType: QuantityType.Length }]) },
  { kind: 'another class', edit: ({ modelId, id }) => state().setEntityType(modelId, id(WALL), 'IfcBeam') },
  { kind: 'a raw value', edit: ({ modelId, id }) => state().setPositionalAttribute(modelId, id(WALL), 4, 'raw') },
  { kind: 'a bulk edit', edit: ({ modelId, id, view }) =>
    recordRun(state, modelId)([view().setProperty(id(WALL), 'Bulk', 'b', 'x')] as Mutation[]) },
];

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

  it('is gone for the others when it is removed, and an undo returns it', async (t) => {
    const room = await join(t);
    assert.equal(shared(room, 'Pset_Own', 'Status'), 'New');
    state().deletePropertySet(room.modelId, room.id(WALL), 'Pset_Own');
    assert.equal(shared(room, 'Pset_Own', 'Status'), undefined);
    state().undo(room.modelId);
    assert.equal(shared(room, 'Pset_Own', 'Status'), 'New');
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
    assert.deepEqual(room.said, [], 'all of these are shared');
    state().setQuantity(room.modelId, room.id(WALL), 'Qto', 'Length', 1, QuantityType.Length);
    await settled();
    assert.equal(room.said.length, 1);
    assert.match(room.said[0], /only on this device/);
    state().setQuantity(room.modelId, room.id(WALL), 'Qto', 'Length', 2, QuantityType.Length);
    await settled();
    assert.equal(room.said.length, 1);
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

  it('a modelling command that also measures: its quantities are not sent, its other edits are', async (t) => {
    const room = await join(t);
    recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      draft.setPositionalAttribute(room.id(WALL), 3, 'Measured');
      draft.getMutationView().setQuantity(room.id(WALL), 'Qto', 'Length', 9, QuantityType.Length);
    });
    assert.deepEqual(unsent(room), ['Qto']);
  });
});
