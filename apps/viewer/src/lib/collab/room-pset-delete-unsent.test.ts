/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15110: in a shared room, when another person deletes a property set or
 * quantity set, the whole set goes as they intended, live and after the next
 * rebuild alike, and a notice names any unshared own edits in that set.
 */

import 'fake-indexeddb/auto';
import { register } from 'node:module';
import { afterEach, describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';

register('../../test/collab-session-race-hook.mjs', import.meta.url);

import * as collab from '@ifc-lite/collab';
import type { CollabSession } from '@ifc-lite/collab';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { IfcParser } from '@ifc-lite/parser';
import type { Mutation } from '@ifc-lite/mutations';
import { toast } from '@/components/ui/toast';
import { recordRun } from '@/lib/model-placement/history.js';
import { useViewerStore } from '@/store';
import { revertedMutationIds } from '@/store/slices/mutation-inverse-registry.js';
import { modelEditTarget } from '@/store/slices/mutation-modelling-records.js';
import { ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { droppedEditsNotice } from './dropped-edits-notice.js';
import { entityForPath, registerStoreSlot } from './entity-paths.js';
import { roomSlotPath, roomSlotRef } from './model-slot-ref.js';
import { noteOrigin, unsentEdits } from './sent-edits.js';

const SLOT = roomSlotRef(0);
const WALL = '0wall00000000000000000';
const WALL2 = '0wall20000000000000000';
const STEP = [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('walls.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj000000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));', '#20=IFCLOCALPLACEMENT($,#6);',
  "#30=IFCBUILDINGSTOREY('0storey0000000000000000',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);",
  `#50=IFCWALL('${WALL}',$,'Wall',$,$,$,$,$,$);`,
  `#51=IFCWALL('${WALL2}',$,'Other wall',$,$,$,$,$,$);`,
  "#40=IFCRELAGGREGATES('0relagg0000000000000000',$,$,$,#1,(#30));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon0000000000000000',$,$,$,(#50,#51),#30);",
  "#60=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('New'),$);",
  "#63=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('Initial'),$);",
  "#61=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_Own',$,(#60,#63));",
  "#62=IFCRELDEFINESBYPROPERTIES('0relps0000000000000000',$,$,$,(#50),#61);",
  "#64=IFCPROPERTYSINGLEVALUE('Tag',$,IFCLABEL('T1'),$);",
  "#65=IFCPROPERTYSET('0pset20000000000000000',$,'Pset_Second',$,(#64));",
  "#66=IFCRELDEFINESBYPROPERTIES('0relps2000000000000000',$,$,$,(#50),#65);",
  "#67=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('New'),$);",
  "#68=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('OtherInitial'),$);",
  "#69=IFCPROPERTYSET('0psetw2000000000000000',$,'Pset_Own',$,(#67,#68));",
  "#74=IFCRELDEFINESBYPROPERTIES('0relpsw200000000000000',$,$,$,(#51),#69);",
  "#70=IFCQUANTITYLENGTH('Length',$,$,5.,$);",
  "#71=IFCQUANTITYLENGTH('Width',$,$,0.2,$);",
  "#72=IFCELEMENTQUANTITY('0qto000000000000000000',$,'Qto_Own',$,$,(#70,#71));",
  "#73=IFCRELDEFINESBYPROPERTIES('0relqt0000000000000000',$,$,$,(#50),#72);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

interface Hook { __collabSessionCreated?: (session: CollabSession) => void }
const hook = globalThis as Hook;
const initial = useViewerStore.getState();
const state = () => useViewerStore.getState();
let rooms = 0;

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

async function joinTwoPeers(t: TestContext) {
  const toasts: string[] = [];
  t.mock.method(toast, 'info', (message: string) => { toasts.push(message); });
  const seedDoc = await ownersRoom();
  let sessionA!: CollabSession;
  hook.__collabSessionCreated = (created) => {
    sessionA = created;
    roomYjs.applyUpdate(created.doc as RoomDoc, roomYjs.encodeStateAsUpdate(seedDoc));
  };
  await state().startCollab({ roomId: `pset-del-${++rooms}`, role: 'editor' });
  const modelId = [...state().collabRoomModels.keys()][0];
  assert.ok(modelId, 'peer A joined');
  const dataStore = () => state().models.get(modelId)!.ifcDataStore!;
  const path = (guid: string) => roomSlotPath(SLOT, guid);
  const id = (guid: string) => entityForPath(dataStore(), path(guid))!;
  assert.ok(id(WALL));
  modelEditTarget(state(), modelId);
  useViewerStore.setState({ editEnabled: true });

  const peerBTransact = (edit: (peerB: RoomDoc) => void) => {
    const peerB: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerB, roomYjs.encodeStateAsUpdate(sessionA.doc as RoomDoc));
    peerB.transact(() => edit(peerB));
    roomYjs.applyUpdate(sessionA.doc as RoomDoc, roomYjs.encodeStateAsUpdate(peerB));
  };

  /** Peer B deletes a whole property set in the shared room and syncs the live update to A. */
  const peerBDeletesPset = (psetName: string, propNames: readonly string[]) => {
    peerBTransact((peerB) => {
      for (const prop of propNames) collab.deletePropertyValue(peerB, path(WALL), psetName, prop);
    });
  };

  /** Peer B deletes a whole quantity set in the shared room and syncs the live update to A. */
  const peerBDeletesQset = (qsetName: string, qtyNames: readonly string[]) => {
    peerBTransact((peerB) => {
      for (const qty of qtyNames) collab.deleteQuantityValue(peerB, path(WALL), qsetName, qty);
    });
  };

  /** Peer B adds a wall so A rebuilds from the room document. */
  const rebuildFromRoom = async () => {
    const before = dataStore();
    peerBTransact((peerB) => {
      collab.createEntity(peerB, path(`new-${Math.random()}`), { ifcClass: 'IfcWall' });
    });
    for (const end = Date.now() + 30_000; dataStore() === before;) {
      assert.ok(Date.now() < end, 'the model was not built again');
      await new Promise((next) => setTimeout(next, 20));
    }
    modelEditTarget(state(), modelId);
  };

  const view = () => state().getMutationView(modelId)!;
  const psetNames = () => view().getForEntity(id(WALL)).map(({ name }) => name);
  const qsetNames = () => view().getQuantitiesForEntity(id(WALL)).map(({ name }) => name);
  const propValue = (set: string, prop: string) => view().getPropertyValue(id(WALL), set, prop);
  const qtyValue = (set: string, qty: string) => view().getQuantitiesForEntity(id(WALL))
    .find(({ name }) => name === set)?.quantities.find(({ name }) => name === qty)?.value ?? null;
  const activeUnsent = () => unsentEdits(view(), revertedMutationIds(useViewerStore, modelId));

  return {
    modelId, id, path, toasts, docA: sessionA.doc as RoomDoc, view, dataStore,
    psetNames, qsetNames, propValue, qtyValue, activeUnsent,
    peerBTransact, peerBDeletesPset, peerBDeletesQset, rebuildFromRoom,
  };
}

afterEach(() => {
  state().stopCollab();
  delete hook.__collabSessionCreated;
  useViewerStore.setState(initial, true);
});

describe('#15110 remote property-set deletion with unsent edits in the set', () => {
  it('live: A edits Note (unsent) and Status (sent), then B deletes Pset_Own -> whole set goes and message names Note', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);

    recordRun(state, room.modelId)([room.view().setProperty(wall, 'Pset_Own', 'Note', 'Local')] as Mutation[]);
    state().setProperty(room.modelId, wall, 'Pset_Own', 'Status', 'Shared', PropertyValueType.Label);

    assert.equal(collab.getPropertyValue(room.docA, room.path(WALL), 'Pset_Own', 'Status')?.value, 'Shared');
    assert.equal(collab.getPropertyValue(room.docA, room.path(WALL), 'Pset_Own', 'Note')?.value, 'Initial');

    room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);

    assert.equal(room.psetNames().includes('Pset_Own'), false, 'live: whole set Pset_Own is removed');
    assert.equal(room.propValue('Pset_Own', 'Note'), null, 'live: unsent Note is gone with the set');
    assert.deepEqual(room.activeUnsent(), [], 'dropped edit is no longer counted as unshared');
    assert.equal(
      state().collabGeometryNotice,
      droppedEditsNotice(['Wall (Pset_Own.Note)']),
      'live: message names the unsent edit dropped with the deleted set',
    );
  });

  it('after rebuild: A edits Note (unsent) and Status (sent), then B deletes Pset_Own -> whole set stays gone and message names Note once', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);

    recordRun(state, room.modelId)([room.view().setProperty(wall, 'Pset_Own', 'Note', 'Local')] as Mutation[]);
    state().setProperty(room.modelId, wall, 'Pset_Own', 'Status', 'Shared', PropertyValueType.Label);

    room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);
    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Own.Note)']));
    // Simulate the layout consuming the live toast before the later rebuild: no duplicate toast.
    assert.equal(state().consumeCollabGeometryNotice(), droppedEditsNotice(['Wall (Pset_Own.Note)']));

    await room.rebuildFromRoom();

    assert.equal(room.psetNames().includes('Pset_Own'), false, 'after rebuild: whole set Pset_Own stays gone');
    assert.equal(room.propValue('Pset_Own', 'Note'), null, 'after rebuild: unsent Note does not resurrect');
    assert.equal(state().collabGeometryNotice, null, 'already-reported dropped edit is not toasted twice on rebuild');
  });

  it('after rebuild when an unsent whole-set create is followed by a sent edit on Status and then B deletes Pset_New: set goes, message names unsent edit', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);

    room.view().createPropertySet(wall, 'Pset_New', [
      { name: 'Note', value: 'Local', type: PropertyValueType.Label },
      { name: 'Status', value: 'Draft', type: PropertyValueType.Label },
    ]);
    state().setProperty(room.modelId, wall, 'Pset_New', 'Status', 'Shared', PropertyValueType.Label);

    room.peerBDeletesPset('Pset_New', ['Status']);
    await room.rebuildFromRoom();

    assert.equal(room.psetNames().includes('Pset_New'), false, 'after rebuild: whole set Pset_New stays gone');
    assert.equal(room.propValue('Pset_New', 'Note'), null, 'after rebuild: unsent Note is gone');
    assert.deepEqual(room.view().getMutations(), [], 'no dead replay mutations left in rebuilt view');
    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_New)']));
  });

  it('after rebuild when Status (sent) precedes Note (unsent), then B deletes Pset_Own', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);

    state().setProperty(room.modelId, wall, 'Pset_Own', 'Status', 'Shared', PropertyValueType.Label);
    recordRun(state, room.modelId)([room.view().setProperty(wall, 'Pset_Own', 'Note', 'Local')] as Mutation[]);

    room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);
    await room.rebuildFromRoom();

    assert.equal(room.psetNames().includes('Pset_Own'), false, 'after rebuild: whole set Pset_Own stays gone');
    assert.equal(room.propValue('Pset_Own', 'Note'), null, 'after rebuild: unsent Note does not resurrect');
    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Own.Note)']));
  });

  it('keeps unsent edits in sibling sets and edits made after the remote set deletion', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);

    recordRun(state, room.modelId)([
      room.view().setProperty(wall, 'Pset_Own', 'Note', 'Dropped'),
      room.view().setProperty(wall, 'Pset_Other', 'Keep', 'StillHere'),
    ] as Mutation[]);
    state().setProperty(room.modelId, wall, 'Pset_Own', 'Status', 'Shared', PropertyValueType.Label);

    room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);
    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Own.Note)']));

    // A later unsent edit in Pset_Own made AFTER B's deletion must survive the next rebuild.
    recordRun(state, room.modelId)([room.view().setProperty(wall, 'Pset_Own', 'After', 'Fresh')] as Mutation[]);

    await room.rebuildFromRoom();

    assert.equal(room.propValue('Pset_Own', 'Note'), null, 'pre-delete unsent Note stays gone');
    assert.equal(room.propValue('Pset_Own', 'After'), 'Fresh', 'post-delete unsent After survives rebuild');
    assert.equal(room.propValue('Pset_Other', 'Keep'), 'StillHere', 'sibling set edit survives rebuild');
  });

  it('merges dropped-edit names when a peer deletes two sets in one transaction', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);

    recordRun(state, room.modelId)([
      room.view().setProperty(wall, 'Pset_Own', 'Note', 'Local1'),
      room.view().setProperty(wall, 'Pset_Second', 'Extra', 'Local2'),
    ] as Mutation[]);

    room.peerBTransact((peerB) => {
      collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Status');
      collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Note');
      collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Second', 'Tag');
    });

    assert.equal(room.psetNames().includes('Pset_Own'), false);
    assert.equal(room.psetNames().includes('Pset_Second'), false);
    assert.equal(
      state().collabGeometryNotice,
      droppedEditsNotice(['Wall (Pset_Own.Note)', 'Wall (Pset_Second.Extra)']),
    );
  });

  it('no false dropped-edits notice for undone, locally deleted, or sent-only edits', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);

    // Undone unsent edit in Pset_Own.
    recordRun(state, room.modelId)([room.view().setProperty(wall, 'Pset_Own', 'Note', 'Undone')] as Mutation[]);
    state().undo(room.modelId);
    // Locally deleted unsent edit in Pset_Second.
    recordRun(state, room.modelId)([
      room.view().setProperty(wall, 'Pset_Second', 'Extra', 'Temp'),
      room.view().deleteProperty(wall, 'Pset_Second', 'Extra'),
    ] as Mutation[]);

    useViewerStore.setState({ collabGeometryNotice: null });
    room.peerBTransact((peerB) => {
      collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Status');
      collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Note');
      collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Second', 'Tag');
    });

    assert.equal(room.psetNames().includes('Pset_Own'), false);
    assert.equal(room.psetNames().includes('Pset_Second'), false);
    assert.doesNotMatch(state().collabGeometryNotice ?? '', /could not be kept/);

    await room.rebuildFromRoom();
    assert.equal(room.psetNames().includes('Pset_Own'), false);
    assert.equal(room.psetNames().includes('Pset_Second'), false);
  });

  it('direct rebuild fallback drops and reports unsent edits before a remote DELETE_PROPERTY_SET without live dropSetEdits', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);

    recordRun(state, room.modelId)([
      room.view().setProperty(wall, 'Pset_Own', 'Note', 'Local'),
      room.view().setProperty(wall, 'Pset_Other', 'Keep', 'StillHere'),
    ] as Mutation[]);
    // Record a remote whole-set deletion directly in the view (bypassing live createRemoteSetDeleter).
    const deletion = room.view().deletePropertySet(wall, 'Pset_Own');
    noteOrigin(room.view(), [deletion.id], 'theirs');

    const lost = state().rebuildRoomModel(room.modelId, () => {});
    assert.deepEqual(lost, ['Wall (Pset_Own.Note)']);
    assert.equal(room.propValue('Pset_Own', 'Note'), 'Initial', 'unsent Note was not carried onto rebuilt view');
    assert.equal(room.propValue('Pset_Other', 'Keep'), 'StillHere', 'sibling set edit was carried');
  });

  it('keeps the dropped-edits notice when another element with local history is edited in the same catch-up update', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);
    const wall2 = room.id(WALL2);

    recordRun(state, room.modelId)([room.view().setProperty(wall1, 'Pset_Own', 'Note', 'Local1')] as Mutation[]);
    state().setProperty(room.modelId, wall2, 'Pset_Own', 'Status', 'Mine2', PropertyValueType.Label);

    // Peer edits Wall 2 first, then deletes Pset_Own on Wall 1 as a separate edit; both arrive as one catch-up update.
    // Yjs delivers shorter path [W1, 'psets'] before [W2, 'psets', 'Pset_Own'], so W2's history-cleared notice runs second.
    const peerB: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerB, roomYjs.encodeStateAsUpdate(room.docA));
    peerB.transact(() => {
      collab.setPropertyValue(peerB, room.path(WALL2), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'Peer2' });
    });
    peerB.transact(() => {
      collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Status');
      collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Note');
    });
    roomYjs.applyUpdate(room.docA, roomYjs.encodeStateAsUpdate(peerB));

    assert.equal(room.psetNames().includes('Pset_Own'), false);
    assert.equal(
      state().collabGeometryNotice,
      droppedEditsNotice(['Wall (Pset_Own.Note)']),
      'generic history-cleared notice on Wall 2 must not overwrite the dropped-edits notice for Wall 1',
    );
  });

  it('keeps both sets named when another element edit with history arrives between two set deletions before consumption', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);
    const wall2 = room.id(WALL2);

    recordRun(state, room.modelId)([
      room.view().setProperty(wall1, 'Pset_Own', 'Note', 'Local1'),
      room.view().setProperty(wall1, 'Pset_Second', 'Extra', 'Local2'),
    ] as Mutation[]);
    state().setProperty(room.modelId, wall2, 'Pset_Own', 'Status', 'Mine2', PropertyValueType.Label);

    // Three remote updates arrive before the UI consumes collabGeometryNotice.
    room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);
    room.peerBTransact((peerB) => {
      collab.setPropertyValue(peerB, room.path(WALL2), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'Peer2' });
    });
    room.peerBDeletesPset('Pset_Second', ['Tag']);

    assert.equal(
      state().collabGeometryNotice,
      droppedEditsNotice(['Wall (Pset_Own.Note)', 'Wall (Pset_Second.Extra)']),
      'both dropped sets stay merged across the intervening generic history-cleared notice',
    );
  });

  it('reports both the dropped edits and a rejected write in the same update', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);
    const wall2 = room.id(WALL2);

    recordRun(state, room.modelId)([room.view().setProperty(wall1, 'Pset_Own', 'Note', 'Local1')] as Mutation[]);
    room.view().deleteEntity(wall2); // Tombstone Wall 2 so peer edit to Wall 2 is rejected.
    useViewerStore.setState({ collabGeometryNotice: null });

    room.peerBTransact((peerB) => {
      collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Status');
      collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Note');
      collab.setPropertyValue(peerB, room.path(WALL2), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'Peer2' });
    });

    const notice = state().collabGeometryNotice ?? '';
    assert.ok(notice.includes(droppedEditsNotice(['Wall (Pset_Own.Note)'])), `dropped edit must be named: ${notice}`);
    assert.match(notice, /could not be applied.*deleted/i, `rejection must not be lost either: ${notice}`);
  });

  it('keeps the same set name on a second element untouched live and after rebuild', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);
    const wall2 = room.id(WALL2);

    recordRun(state, room.modelId)([
      room.view().setProperty(wall1, 'Pset_Own', 'Note', 'DropW1'),
      room.view().setProperty(wall2, 'Pset_Own', 'Note', 'KeepW2'),
    ] as Mutation[]);

    room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);

    assert.equal(room.propValue('Pset_Own', 'Note'), null);
    assert.equal(room.view().getPropertyValue(wall2, 'Pset_Own', 'Note'), 'KeepW2');
    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Own.Note)']));

    await room.rebuildFromRoom();
    assert.equal(room.propValue('Pset_Own', 'Note'), null);
    assert.equal(room.view().getPropertyValue(room.id(WALL2), 'Pset_Own', 'Note'), 'KeepW2');
  });

  it('keeps peer re-created set values and later unsent edits after peer deletes then re-creates the set', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);

    recordRun(state, room.modelId)([room.view().setProperty(wall1, 'Pset_Own', 'Note', 'OldLocal')] as Mutation[]);
    room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);
    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Own.Note)']));

    // Peer creates Pset_Own again with a new property, and A makes a new unsent edit inside it.
    room.peerBTransact((peerB) => {
      collab.setPropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'Reborn' });
    });
    recordRun(state, room.modelId)([room.view().setProperty(wall1, 'Pset_Own', 'Fresh', 'NewLocal')] as Mutation[]);

    await room.rebuildFromRoom();
    assert.equal(room.propValue('Pset_Own', 'Note'), null, 'old pre-delete unsent Note stays gone');
    assert.equal(room.propValue('Pset_Own', 'Status'), 'Reborn', 'peer re-created property stays');
    assert.equal(room.propValue('Pset_Own', 'Fresh'), 'NewLocal', 'post-recreate unsent edit survives rebuild');
  });
});

describe('#15110 remote quantity-set deletion with unsent edits in the set', () => {
  it('live and after rebuild: A edits Qto_Own.Height (unsent), then B deletes Qto_Own -> whole set goes and message names Height', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);

    assert.equal(room.qtyValue('Qto_Own', 'Length'), 5);
    state().setQuantity(room.modelId, wall, 'Qto_Own', 'Height', 3, QuantityType.Length);
    state().setQuantity(room.modelId, wall, 'Qto_Other', 'Area', 12, QuantityType.Area);
    assert.equal(room.qtyValue('Qto_Own', 'Height'), 3);

    room.peerBDeletesQset('Qto_Own', ['Length', 'Width']);

    assert.equal(room.qsetNames().includes('Qto_Own'), false, 'live: whole Qto_Own is removed');
    assert.equal(room.qtyValue('Qto_Own', 'Height'), null, 'live: unsent Height is gone with Qto_Own');
    assert.equal(room.qtyValue('Qto_Other', 'Area'), 12, 'live: sibling Qto_Other stays');
    assert.equal(
      state().collabGeometryNotice,
      droppedEditsNotice(['Wall (Qto_Own.Height)']),
      'live: message names the unsent quantity edit dropped with Qto_Own',
    );

    await room.rebuildFromRoom();

    assert.equal(room.qsetNames().includes('Qto_Own'), false, 'after rebuild: Qto_Own stays gone');
    assert.equal(room.qtyValue('Qto_Own', 'Height'), null, 'after rebuild: unsent Height does not resurrect');
    assert.equal(room.qtyValue('Qto_Other', 'Area'), 12, 'after rebuild: sibling Qto_Other survives');
    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Qto_Own.Height)']));
  });

  it('refuses remote Qto_Own delete on a locally tombstoned element (#5187 guard)', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);

    state().setQuantity(room.modelId, wall, 'Qto_Own', 'Height', 3, QuantityType.Length);
    room.view().deleteEntity(wall);
    useViewerStore.setState({ collabGeometryNotice: null });

    room.peerBDeletesQset('Qto_Own', ['Length', 'Width']);

    assert.doesNotMatch(state().collabGeometryNotice ?? '', /could not be kept/);
    assert.match(state().collabGeometryNotice ?? '', /deleted/i);
    room.view().restoreFromTombstone(wall);
    assert.equal(room.qtyValue('Qto_Own', 'Height'), 3, 'refused remote qset delete did not wipe local edit');
  });
});
