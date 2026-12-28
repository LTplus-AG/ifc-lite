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
import { collabNotice } from './collab-notices.js';
import { droppedEditsNotice } from './dropped-edits-notice.js';
import { entityForPath, registerStoreSlot } from './entity-paths.js';
import { roomSlotPath, roomSlotRef } from './model-slot-ref.js';
import { noteOrigin, noteSent, unsentEdits } from './sent-edits.js';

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

  const localTransact = (edit: (doc: RoomDoc) => void) => {
    sessionA.transact(() => edit(sessionA.doc as RoomDoc));
  };

  return {
    modelId, id, path, toasts, docA: sessionA.doc as RoomDoc, view, dataStore,
    psetNames, qsetNames, propValue, qtyValue, activeUnsent,
    localTransact, peerBTransact, peerBDeletesPset, peerBDeletesQset, rebuildFromRoom,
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
    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_New.Note)']));
  });

  it('#15110 reports an earlier unsent file member retained by a later same-name create', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);
    const view = room.view();
    view.setProperty(wall, 'Pset_Own', 'Note', 'Local');
    view.createPropertySet(wall, 'Pset_Own', [{ name: 'Status', value: 'Draft', type: PropertyValueType.Label }]);
    state().setProperty(room.modelId, wall, 'Pset_Own', 'Status', 'Shared', PropertyValueType.Label);

    assert.equal(room.propValue('Pset_Own', 'Note'), 'Local');
    assert.equal(collab.getPropertyValue(room.docA, room.path(WALL), 'Pset_Own', 'Note')?.value, 'Initial');
    assert.equal(collab.getPropertyValue(room.docA, room.path(WALL), 'Pset_Own', 'Status')?.value, 'Shared');
    room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);
    assert.equal(room.propValue('Pset_Own', 'Note'), null);
    assert.deepEqual(room.activeUnsent(), []);
    assert.equal(state().consumeCollabGeometryNotice(), droppedEditsNotice(['Wall (Pset_Own.Note)']));

    await room.rebuildFromRoom();
    assert.equal(room.psetNames().includes('Pset_Own'), false);
    assert.equal(state().collabGeometryNotice, null);
  });

  it('#15110 leaves a member already replaced in a session-only set out of the loss notice', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);
    const view = room.view();
    view.createPropertySet(wall, 'Pset_New', [{ name: 'Gone', value: 'First' }]);
    view.createPropertySet(wall, 'Pset_New', [{ name: 'Status', value: 'Draft', type: PropertyValueType.Label }]);
    state().setProperty(room.modelId, wall, 'Pset_New', 'Status', 'Shared', PropertyValueType.Label);
    assert.equal(room.propValue('Pset_New', 'Gone'), null);
    assert.equal(collab.getPropertyValue(room.docA, room.path(WALL), 'Pset_New', 'Status')?.value, 'Shared');

    room.peerBDeletesPset('Pset_New', ['Status']);
    assert.equal(room.psetNames().includes('Pset_New'), false);
    assert.doesNotMatch(state().collabGeometryNotice ?? '', /could not be kept/);
  });

  it('#15110 direct rebuild reports both retained and newly written unsent file quantities', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);
    const view = room.view();
    view.setQuantity(wall, 'Qto_Own', 'Length', 7, QuantityType.Length);
    view.createQuantitySet(wall, 'Qto_Own', [{ name: 'Width', value: 2, quantityType: QuantityType.Length }]);
    assert.equal(room.qtyValue('Qto_Own', 'Length'), 7);
    assert.equal(room.qtyValue('Qto_Own', 'Width'), 2);
    const deletion = view.deleteQuantitySet(wall, 'Qto_Own');
    noteOrigin(view, [deletion.id], 'theirs');

    const lost = state().rebuildRoomModel(room.modelId, () => {});
    assert.deepEqual(lost, ['Wall (Qto_Own.Length)', 'Wall (Qto_Own.Width)']);
    modelEditTarget(state(), room.modelId);
    assert.equal(room.qtyValue('Qto_Own', 'Length'), 5, 'direct rebuild shows the source, without the dropped edits');
    assert.equal(room.qtyValue('Qto_Own', 'Width'), 0.2);
    assert.deepEqual(room.activeUnsent(), []);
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
    recordRun(state, room.modelId)([room.view().setQuantity(wall, 'Qto_Own', 'Height', 3, QuantityType.Length)]);
    recordRun(state, room.modelId)([room.view().setQuantity(wall, 'Qto_Other', 'Area', 12, QuantityType.Area)]);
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

    recordRun(state, room.modelId)([room.view().setQuantity(wall, 'Qto_Own', 'Height', 3, QuantityType.Length)]);
    room.view().deleteEntity(wall);
    useViewerStore.setState({ collabGeometryNotice: null });

    room.peerBDeletesQset('Qto_Own', ['Length', 'Width']);

    assert.doesNotMatch(state().collabGeometryNotice ?? '', /could not be kept/);
    assert.match(state().collabGeometryNotice ?? '', /deleted/i);
    room.view().restoreFromTombstone(wall);
    assert.equal(room.qtyValue('Qto_Own', 'Height'), 3, 'refused remote qset delete did not wipe local edit');
  });

  for (const mode of ['one-txn', 'catch-up'] as const) {
    it(`ASTRA2-1a (${mode}): peer deletes and recreates Pset_Own -> drops unsent Note live and after rebuild`, async (t) => {
      const room = await joinTwoPeers(t);
      const wall1 = room.id(WALL);

      recordRun(state, room.modelId)([room.view().setProperty(wall1, 'Pset_Own', 'Note', 'OldLocal')] as Mutation[]);

      if (mode === 'one-txn') {
        room.peerBTransact((peerB) => {
          collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Status');
          collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Note');
          collab.setPropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'Reborn' });
        });
      } else {
        const peerB: RoomDoc = collab.createCollabDoc();
        roomYjs.applyUpdate(peerB, roomYjs.encodeStateAsUpdate(room.docA));
        peerB.transact(() => {
          collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Status');
          collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Note');
        });
        peerB.transact(() => {
          collab.setPropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'Reborn' });
        });
        roomYjs.applyUpdate(room.docA, roomYjs.encodeStateAsUpdate(peerB));
      }

      assert.equal(room.propValue('Pset_Own', 'Note'), null, 'live: unsent Note is dropped when Pset_Own is replaced');
      assert.equal(room.propValue('Pset_Own', 'Status'), 'Reborn', 'live: recreated Status=Reborn is visible');
      assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Own.Note)']), 'live: notice names dropped Note');
      assert.deepEqual(room.activeUnsent(), [], 'live: dropped Note is no longer counted as unshared');

      recordRun(state, room.modelId)([room.view().setProperty(wall1, 'Pset_Own', 'Fresh', 'NewLocal')] as Mutation[]);
      await room.rebuildFromRoom();
      assert.equal(room.propValue('Pset_Own', 'Note'), null, 'rebuild: old pre-replace unsent Note stays gone');
      assert.equal(room.propValue('Pset_Own', 'Status'), 'Reborn', 'rebuild: recreated Status=Reborn stays');
      assert.equal(room.propValue('Pset_Own', 'Fresh'), 'NewLocal', 'rebuild: post-replace unsent Fresh survives');
    });

    it(`ASTRA2-1b (${mode}): peer deletes and recreates Qto_Own -> drops unsent Height live and after rebuild`, async (t) => {
      const room = await joinTwoPeers(t);
      const wall = room.id(WALL);

      recordRun(state, room.modelId)([room.view().setQuantity(wall, 'Qto_Own', 'Height', 3, QuantityType.Length)]);
      assert.equal(room.qtyValue('Qto_Own', 'Height'), 3);

      if (mode === 'one-txn') {
        room.peerBTransact((peerB) => {
          collab.deleteQuantityValue(peerB, room.path(WALL), 'Qto_Own', 'Length');
          collab.deleteQuantityValue(peerB, room.path(WALL), 'Qto_Own', 'Width');
          collab.setQuantityValue(peerB, room.path(WALL), 'Qto_Own', 'Length', 9);
        });
      } else {
        const peerB: RoomDoc = collab.createCollabDoc();
        roomYjs.applyUpdate(peerB, roomYjs.encodeStateAsUpdate(room.docA));
        peerB.transact(() => {
          collab.deleteQuantityValue(peerB, room.path(WALL), 'Qto_Own', 'Length');
          collab.deleteQuantityValue(peerB, room.path(WALL), 'Qto_Own', 'Width');
        });
        peerB.transact(() => {
          collab.setQuantityValue(peerB, room.path(WALL), 'Qto_Own', 'Length', 9);
        });
        roomYjs.applyUpdate(room.docA, roomYjs.encodeStateAsUpdate(peerB));
      }

      assert.equal(room.qtyValue('Qto_Own', 'Height'), null, 'live: unsent Height is dropped when Qto_Own is replaced');
      assert.equal(room.qtyValue('Qto_Own', 'Length'), 9, 'live: recreated Length is visible immediately');
      assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Qto_Own.Height)']), 'live: notice names dropped Height');
      assert.deepEqual(room.activeUnsent(), [], 'live: dropped Height is no longer counted as unshared');

      await room.rebuildFromRoom();
      assert.equal(room.qtyValue('Qto_Own', 'Height'), null, 'rebuild: old pre-replace unsent Height stays gone');
      assert.equal(room.qtyValue('Qto_Own', 'Length'), 9, 'rebuild: recreated Length=9 stays');
    });
  }

  it('ASTRA2-1c: peer deletes and recreates Pset_Own with the SAME value as unsent edit emits no false loss notice (and names only truly lost sibling)', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);

    // Edit Note twice unsent so final value is 'Same'; peer replaces Pset_Own with Note='Same' + Status='Reborn'.
    recordRun(state, room.modelId)([room.view().setProperty(wall1, 'Pset_Own', 'Note', 'First')] as Mutation[]);
    recordRun(state, room.modelId)([room.view().setProperty(wall1, 'Pset_Own', 'Note', 'Same')] as Mutation[]);

    room.peerBTransact((peerB) => {
      collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Status');
      collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Note');
      collab.setPropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Note', { type: 'IfcLabel', value: 'Same' });
      collab.setPropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'Reborn' });
    });

    assert.equal(room.propValue('Pset_Own', 'Note'), 'Same', 'live: Note stays Same');
    assert.equal(room.propValue('Pset_Own', 'Status'), 'Reborn', 'live: Status is Reborn');
    assert.deepEqual(room.activeUnsent(), [], 'live: matched unsent edit is no longer unshared');
    assert.doesNotMatch(state().collabGeometryNotice ?? '', /could not be kept/, 'no false loss notice when replaced with same value');

    // Now make two unsent edits (Note='Kept', Extra='Gone') and replace keeping Note='Kept' only -> names ONLY Extra.
    useViewerStore.setState({ collabGeometryNotice: null });
    recordRun(state, room.modelId)([room.view().setProperty(wall1, 'Pset_Own', 'Note', 'Kept')] as Mutation[]);
    recordRun(state, room.modelId)([room.view().setProperty(wall1, 'Pset_Own', 'Extra', 'Gone')] as Mutation[]);

    room.peerBTransact((peerB) => {
      collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Status');
      collab.deletePropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Note');
      collab.setPropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Note', { type: 'IfcLabel', value: 'Kept' });
    });

    assert.equal(room.propValue('Pset_Own', 'Note'), 'Kept');
    assert.equal(room.propValue('Pset_Own', 'Extra'), null);
    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Own.Extra)']), 'only truly lost Extra is named');

    await room.rebuildFromRoom();
    assert.equal(room.propValue('Pset_Own', 'Note'), 'Kept');
    assert.equal(room.propValue('Pset_Own', 'Extra'), null);
  });

  it('ASTRA2-1d: normal peer property update inside an existing set (not a replacement) leaves unsent edits untouched', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);

    recordRun(state, room.modelId)([room.view().setProperty(wall1, 'Pset_Own', 'Note', 'MyLocal')] as Mutation[]);
    room.peerBTransact((peerB) => {
      collab.setPropertyValue(peerB, room.path(WALL), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'PeerChanged' });
    });

    assert.equal(room.propValue('Pset_Own', 'Note'), 'MyLocal', 'live: unsent Note is untouched');
    assert.equal(room.propValue('Pset_Own', 'Status'), 'PeerChanged', 'live: peer Status edit applied');
    assert.equal(room.activeUnsent().length, 1, 'live: unsent Note remains active');
    assert.doesNotMatch(state().collabGeometryNotice ?? '', /could not be kept/, 'no loss notice on normal update');

    await room.rebuildFromRoom();
    assert.equal(room.propValue('Pset_Own', 'Note'), 'MyLocal', 'rebuild: unsent Note carried over');
    assert.equal(room.propValue('Pset_Own', 'Status'), 'PeerChanged', 'rebuild: peer Status edit stays');
  });

  it('ASTRA2-2a (#15353): writing Height=4 into a peer-deleted file Qto_Own BEFORE rebuild is visible live and after rebuild', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);

    recordRun(state, room.modelId)([room.view().setQuantity(wall, 'Qto_Own', 'Height', 3, QuantityType.Length)]);
    room.peerBDeletesQset('Qto_Own', ['Length', 'Width']);
    assert.equal(room.qsetNames().includes('Qto_Own'), false, 'live: Qto_Own deleted');

    recordRun(state, room.modelId)([room.view().setQuantity(wall, 'Qto_Own', 'Height', 4, QuantityType.Length)]);
    const ownQto = () => room.view().getQuantitiesForEntity(room.id(WALL))
      .filter(({ name }) => name === 'Qto_Own')
      .map(({ quantities }) => quantities.map(({ name, value }) => [name, value]));
    assert.deepEqual(ownQto(), [[['Height', 4]]], 'live: new Qto_Own holds only Height=4 (no Length/Width/duplicate set)');

    await room.rebuildFromRoom();
    assert.deepEqual(ownQto(), [[['Height', 4]]], 'rebuild: Qto_Own still holds only Height=4');
  });

  it('ASTRA2-2b (#15353): writing Fresh into a peer-deleted file Pset_Own BEFORE rebuild is visible live and after rebuild', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);

    recordRun(state, room.modelId)([room.view().setProperty(wall, 'Pset_Own', 'Note', 'Local')] as Mutation[]);
    room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);
    assert.equal(room.psetNames().includes('Pset_Own'), false, 'live: Pset_Own deleted');

    recordRun(state, room.modelId)([room.view().setProperty(wall, 'Pset_Own', 'Fresh', 'After')] as Mutation[]);
    assert.equal(room.propValue('Pset_Own', 'Fresh'), 'After', 'live: new Fresh written after remote pset delete is visible');
    assert.equal(room.propValue('Pset_Own', 'Note'), null, 'live: old deleted Note stays gone');
    assert.equal(room.propValue('Pset_Own', 'Status'), null, 'live: old deleted Status stays gone');

    await room.rebuildFromRoom();
    assert.equal(room.propValue('Pset_Own', 'Fresh'), 'After', 'rebuild: new Fresh survives rebuild');
    assert.equal(room.propValue('Pset_Own', 'Note'), null, 'rebuild: old deleted Note stays gone');
  });
});

for (const explicit of [false, true]) {
  it(`#15110 quantity unit: replacing 4 mm with 4 ${explicit ? 'mm keeps the edit' : 'project metres reports a loss'}`, async t => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL), path = room.path(WALL), set = 'Qto_New';
    const height = () => room.view().getQuantitiesForEntity(wall)
      .find(q => q.name === set)?.quantities.find(q => q.name === 'Height');
    recordRun(state, room.modelId)([room.view().createQuantitySet(wall, set, [
      { name: 'Height', value: 4, quantityType: QuantityType.Length, unit: 'mm' },
      { name: 'Width', value: 1, quantityType: QuantityType.Length },
    ])]);
    // Only Width reached the room. Removing it lets the peer replace the whole set in one transaction.
    room.docA.transact(() => collab.setQuantityValue(room.docA, path, set, 'Width', 1, { type: 'IfcQuantityLength' }));
    noteSent(room.view, room.dataStore(), wall, { kind: 'quantity', set, name: 'Width' });
    assert.equal(height()?.value, 4);
    assert.equal(height()?.unit, 'mm');
    assert.equal(collab.getQuantityValue(room.docA, path, set, 'Width'), 1);
    assert.equal(collab.getQuantityValue(room.docA, path, set, 'Height'), undefined);

    room.peerBTransact(doc => {
      collab.deleteQuantityValue(doc, path, set, 'Width');
      collab.setQuantityValue(doc, path, set, 'Height', 4, {
        type: 'IfcQuantityLength', ...(explicit && { unit: { symbol: 'mm', siScale: 0.001 } }),
      });
    });

    const replacement = height();
    assert.equal(replacement?.type, QuantityType.Length);
    assert.equal(replacement?.value, 4);
    assert.equal(replacement?.unit, explicit ? 'mm' : undefined);
    assert.equal(room.qtyValue(set, 'Width'), null);
    assert.deepEqual(room.activeUnsent(), []);
    // Both replacements clear local undo history. Only the change from mm to metres loses the edit.
    assert.equal(state().collabGeometryNotice, explicit
      ? collabNotice.elementHistoryCleared()
      : droppedEditsNotice(['Wall (Qto_New.Height)']));
  });
}

for (const kind of ['property', 'quantity'] as const) {
  const property = kind === 'property';
  const set = property ? 'Pset_New' : 'Qto_New';
  for (const loseOne of [false, true]) it(`#15110 ${kind} replacement applies every value live with ${loseOne ? 'one lost member' : 'all unsent members kept'}`, async t => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL), view = room.view(), path = room.path(WALL);
    const value = (name: string) => property ? room.propValue(set, name) : room.qtyValue(set, name);
    const write = (doc: RoomDoc, name: string, n: number) => {
      if (property) collab.setPropertyValue(doc, path, set, name, { type: 'IfcReal', value: n });
      else collab.setQuantityValue(doc, path, set, name, n, { type: 'IfcQuantityArea' });
    };
    const remove = (doc: RoomDoc, name: string) => property
      ? collab.deletePropertyValue(doc, path, set, name) : collab.deleteQuantityValue(doc, path, set, name);
    const entries = ['Height', 'Deleted', 'First', 'Second'].map(name => ({ name, value: 1 }));
    if (loseOne) entries.push({ name: 'Lost', value: 1 });
    if (property) view.createPropertySet(wall, set, entries.map(row => ({ ...row, type: PropertyValueType.Real })));
    else view.createQuantitySet(wall, set, entries.map(row => ({ ...row, quantityType: QuantityType.Area })));
    assert.equal(value('Height'), 1);
    if (property) {
      view.setProperty(wall, set, 'Height', 3, PropertyValueType.Real);
      view.deleteProperty(wall, set, 'Deleted');
    } else {
      view.setQuantity(wall, set, 'Height', 3, QuantityType.Area);
      view.deleteQuantity(wall, set, 'Deleted');
    }
    assert.equal(value('Height'), 3);
    assert.equal(value('Deleted'), null);
    for (const name of ['First', 'Second']) {
      room.docA.transact(() => write(room.docA, name, 1));
      noteSent(room.view, room.dataStore(), wall, { kind, set, name });
      assert.equal(value(name), 1);
    }
    room.peerBTransact(doc => {
      remove(doc, 'First'); remove(doc, 'Second');
      write(doc, 'Height', 3); write(doc, 'Length', 9);
    });
    const checkReplacement = () => {
      assert.equal(value('Height'), 3);
      assert.equal(value('Length'), 9);
      for (const name of ['Deleted', 'First', 'Second', 'Lost']) assert.equal(value(name), null);
      if (!property) assert.equal(room.view().getQuantitiesForEntity(room.id(WALL))
        .find(q => q.name === set)?.quantities.find(q => q.name === 'Height')?.type, QuantityType.Area);
    };
    checkReplacement();
    assert.equal(state().collabGeometryNotice, loseOne ? droppedEditsNotice([`Wall (${set}.Lost)`]) : null);
    assert.deepEqual(room.activeUnsent(), []);
    useViewerStore.setState({ collabGeometryNotice: null });
    await room.rebuildFromRoom();
    checkReplacement();
    if (property) room.view().setProperty(room.id(WALL), set, 'Height', 4, PropertyValueType.Real);
    else room.view().setQuantity(room.id(WALL), set, 'Height', 4, QuantityType.Area);
    assert.equal(value('Height'), 4);
    room.peerBTransact(doc => { remove(doc, 'Height'); remove(doc, 'Length'); });
    assert.equal(value('Height'), null);
    assert.equal(value('Length'), null);
    const deleted = droppedEditsNotice([`Wall (${set}.Height)`]);
    assert.equal(state().collabGeometryNotice, deleted, 'the first delivery really did delete Height');
    room.peerBTransact(doc => write(doc, 'Height', 4));
    assert.equal(value('Height'), 4, 'recreated in another delivery');
    assert.equal(value('Length'), null);
    assert.equal(state().collabGeometryNotice, deleted, 'a later delivery does not retract a previous notice');
    await room.rebuildFromRoom();
    assert.equal(value('Height'), 4);
    assert.equal(value('Length'), null);
  });
}

describe('#15110 Pop A9 pre-MQ audit regressions', () => {
  it('leaves unsent edits intact and emits no drop notice when deletePropertySet throws on a predefined namesake', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);
    const view = room.view();
    view.setProperty(wall, 'Pset_Own', 'Note', 'KeepMe', PropertyValueType.Label);
    assert.equal(room.activeUnsent().length, 1);

    // Predefined namesake guard makes deletePropertySet throw.
    view.setPredefinedSetNames((id) => (id === wall ? ['Pset_Own'] : []));
    assert.throws(() => room.peerBDeletesPset('Pset_Own', ['Status', 'Note']), /predefined/i);

    assert.equal(room.propValue('Pset_Own', 'Note'), 'KeepMe');
    assert.equal(room.activeUnsent().length, 1, 'unsent edit must NOT be marked dropped when deletion threw');
    assert.equal(state().collabGeometryNotice, null, 'failed delete must not publish a dropped-edits notice');

    // Removing the predefined guard and rebuilding still carries the intact unsent edit.
    view.setPredefinedSetNames(null);
    await room.rebuildFromRoom();
    assert.equal(room.propValue('Pset_Own', 'Note'), 'KeepMe');
  });

  it('reports lost property edits when a single-update replacement changes unit or sends an invalid declaration', async (t) => {
    const room = await joinTwoPeers(t);
    const wall = room.id(WALL);
    const path = room.path(WALL);
    const view = room.view();
    view.createPropertySet(wall, 'Pset_Unit', [
      { name: 'Depth', value: 250, type: PropertyValueType.Real, dataType: 'IFCLENGTHMEASURE', unit: 'MILLIMETRE' },
      { name: 'Bad', value: 'not-a-bool', type: PropertyValueType.Label },
      { name: 'Shared', value: 'S', type: PropertyValueType.Label },
    ]);
    room.docA.transact(() => collab.setPropertyValue(room.docA, path, 'Pset_Unit', 'Shared', { type: 'IfcLabel', value: 'S' }));
    noteSent(room.view, room.dataStore(), wall, { kind: 'property', set: 'Pset_Unit', name: 'Shared' });

    // Single-update replace: Depth arrives without unit (unit mismatch), and Bad has an invalid IfcBoolean declaration.
    room.peerBTransact((doc) => {
      collab.deletePropertyValue(doc, path, 'Pset_Unit', 'Shared');
      collab.setPropertyValue(doc, path, 'Pset_Unit', 'Depth', { type: 'IfcLengthMeasure', value: 250 });
      collab.setPropertyValue(doc, path, 'Pset_Unit', 'Bad', { type: 'IfcBoolean', value: 'not-a-bool' });
    });

    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Unit.Depth)', 'Wall (Pset_Unit.Bad)']));
    assert.deepEqual(room.activeUnsent(), []);
  });

  for (const keepUnit of [false, true]) {
    it(`compares inherited file-backed property unit on single-update replacement (${keepUnit ? 'kept mm -> preserved' : 'mm -> project unit reports loss'})`, async (t) => {
      const room = await joinTwoPeers(t);
      const path = room.path(WALL);
      // Put a file-backed Depth=200 mm in the room document and rebuild so Depth is in the base store with unit 'mm'.
      room.peerBTransact((doc) => {
        collab.setPropertyValue(doc, path, 'Pset_Own', 'Depth', { type: 'IfcLengthMeasure', value: 200, unit: 'mm' });
      });
      await room.rebuildFromRoom();
      useViewerStore.setState({ collabGeometryNotice: null });

      const wall = room.id(WALL);
      const view = room.view();
      const baseDepth = view.getForEntity(wall).find((s) => s.name === 'Pset_Own')?.properties.find((p) => p.name === 'Depth');
      assert.equal(baseDepth?.unit, 'mm', 'base property carries mm unit before value-only edit');

      // Value-only edit (no explicit unit arg): inherits 'mm' in the effective view while mutation.unit is undefined.
      const edit = view.setProperty(wall, 'Pset_Own', 'Depth', 250, PropertyValueType.Real, undefined, false, 'IFCLENGTHMEASURE');
      assert.equal(edit.unit, undefined, 'value-only edit omits explicit unit on raw mutation');
      const effective = view.getForEntity(wall).find((s) => s.name === 'Pset_Own')?.properties.find((p) => p.name === 'Depth');
      assert.equal(effective?.unit, 'mm', 'effective view preserves inherited mm unit');

      // Single-update delete+recreate of Pset_Own with Depth=250 (either keeping 'mm' or dropping unit to project metres).
      room.peerBTransact((doc) => {
        for (const prop of ['Status', 'Note', 'Depth']) collab.deletePropertyValue(doc, path, 'Pset_Own', prop);
        collab.setPropertyValue(doc, path, 'Pset_Own', 'Depth', {
          type: 'IfcLengthMeasure',
          value: 250,
          ...(keepUnit && { unit: 'mm' }),
        });
      });

      assert.equal(
        state().collabGeometryNotice,
        keepUnit ? null : droppedEditsNotice(['Wall (Pset_Own.Depth)']),
      );
      assert.deepEqual(room.activeUnsent(), []);
    });
  }

  it('drops both halves of an unsent cross-set rename when source set is deleted on one owner, keeping the other owner intact on rebuild', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);
    const wall2 = room.id(WALL2);
    const view = room.view();
    view.renameProperty(
      [wall1, wall2],
      { psetName: 'Pset_Own', propName: 'Note' },
      { psetName: 'Pset_Second', propName: 'MovedNote' },
    );
    assert.equal(room.activeUnsent().length, 4, 'two paired rename records per wall');

    const warnings: unknown[][] = [];
    t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args); });

    // Peer B deletes source Pset_Own on wall1 only.
    room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);

    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Second.MovedNote)']));
    assert.deepEqual(room.activeUnsent().map((m) => m.entityId), [wall2, wall2], 'both halves on wall1 dropped; wall2 pair stays intact');
    // Live view BEFORE rebuild must already roll back wall1's dropped sibling write while preserving Tag and wall2.
    assert.equal(room.propValue('Pset_Own', 'Note'), null);
    assert.equal(room.propValue('Pset_Second', 'MovedNote'), null, 'live view drops wall1 sibling MovedNote before rebuild');
    assert.equal(room.propValue('Pset_Second', 'Tag'), 'T1', 'unrelated member in sibling set survives live');
    assert.equal(room.view().getPropertyValue(wall2, 'Pset_Second', 'MovedNote'), 'OtherInitial');

    useViewerStore.setState({ collabGeometryNotice: null });
    await room.rebuildFromRoom();

    assert.equal(
      warnings.some((args) => args.some((a) => String(a).includes('could not be kept over a rebuild'))),
      false,
      `rebuild must not reject a lone renamedPath: ${JSON.stringify(warnings)}`,
    );
    assert.equal(room.propValue('Pset_Own', 'Note'), null);
    assert.equal(room.propValue('Pset_Second', 'MovedNote'), null);
    assert.equal(room.view().getPropertyValue(room.id(WALL2), 'Pset_Second', 'MovedNote'), 'OtherInitial');
    assert.equal(room.view().getPropertyValue(room.id(WALL2), 'Pset_Own', 'Note'), null);
  });

  it('drops both halves of an unsent cross-set rename when destination set is deleted so source stays intact on rebuild', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);
    room.view().renameProperty(
      [wall1],
      { psetName: 'Pset_Own', propName: 'Note' },
      { psetName: 'Pset_Second', propName: 'MovedNote' },
    );

    const warnings: unknown[][] = [];
    t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args); });

    // Peer B deletes destination Pset_Second on wall1.
    room.peerBDeletesPset('Pset_Second', ['Tag']);

    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Second.MovedNote)']));
    assert.deepEqual(room.activeUnsent(), [], 'both halves of the cross-set rename are dropped');
    // Live view BEFORE rebuild must already restore source Pset_Own.Note when destination Pset_Second was deleted.
    assert.equal(room.propValue('Pset_Own', 'Note'), 'Initial', 'live view restores source property before rebuild');
    assert.equal(room.propValue('Pset_Second', 'MovedNote'), null);

    useViewerStore.setState({ collabGeometryNotice: null });
    await room.rebuildFromRoom();

    assert.equal(
      warnings.some((args) => args.some((a) => String(a).includes('could not be kept over a rebuild'))),
      false,
      `rebuild must not reject a lone renamedPath: ${JSON.stringify(warnings)}`,
    );
    assert.equal(room.propValue('Pset_Own', 'Note'), 'Initial', 'source property survives when destination was deleted');
    assert.equal(room.propValue('Pset_Second', 'MovedNote'), null);
  });

  it('keeps rebuild clean when a remote set delete recorded directly in the view supersedes one half of a cross-set rename', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);
    const wall2 = room.id(WALL2);
    const view = room.view();
    view.renameProperty(
      [wall1, wall2],
      { psetName: 'Pset_Own', propName: 'Note' },
      { psetName: 'Pset_Second', propName: 'MovedNote' },
    );
    // Bypass live dropSetEdits: record remote DELETE_PROPERTY_SET directly as 'theirs'.
    const from = view.getMutationCount();
    view.deletePropertySet(wall1, 'Pset_Own');
    noteOrigin(view, view.getMutations(from).map(({ id }) => id), 'theirs');

    const warnings: unknown[][] = [];
    t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args); });
    useViewerStore.setState({ collabGeometryNotice: null });
    await room.rebuildFromRoom();

    assert.equal(
      warnings.some((args) => args.some((a) => String(a).includes('could not be kept over a rebuild'))),
      false,
      `rebuild must not reject a lone renamedPath: ${JSON.stringify(warnings)}`,
    );
    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Second.MovedNote)']));
    assert.equal(room.view().getPropertyValue(room.id(WALL2), 'Pset_Second', 'MovedNote'), 'OtherInitial');
  });

  it('drops the unsent half of a partially sent cross-set rename on direct rebuild (sent source + unsent dest)', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);
    const wall2 = room.id(WALL2);
    const view = room.view();
    view.renameProperty(
      [wall1, wall2],
      { psetName: 'Pset_Own', propName: 'Note' },
      { psetName: 'Pset_Second', propName: 'MovedNote' },
    );
    // Mark ONLY wall1's source removal as sent; wall1's destination write stays unsent.
    noteSent(room.view, room.dataStore(), wall1, { kind: 'property', set: 'Pset_Own', name: 'Note' });
    const from = view.getMutationCount();
    view.deletePropertySet(wall1, 'Pset_Own');
    noteOrigin(view, view.getMutations(from).map(({ id }) => id), 'theirs');

    const warnings: unknown[][] = [];
    t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args); });
    useViewerStore.setState({ collabGeometryNotice: null });
    await room.rebuildFromRoom();

    assert.equal(
      warnings.some((args) => args.some((a) => String(a).includes('could not be kept over a rebuild'))),
      false,
      `rebuild must not reject a lone renamedPath on partial send: ${JSON.stringify(warnings)}`,
    );
    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Second.MovedNote)']));
    assert.equal(room.propValue('Pset_Second', 'MovedNote'), null);
    assert.equal(room.view().getPropertyValue(room.id(WALL2), 'Pset_Second', 'MovedNote'), 'OtherInitial');
  });

  it('drops the unsent half of a partially sent cross-set rename on direct rebuild and live delete (unsent source + sent dest)', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);
    const wall2 = room.id(WALL2);
    const view = room.view();
    view.renameProperty(
      [wall1, wall2],
      { psetName: 'Pset_Own', propName: 'Note' },
      { psetName: 'Pset_Second', propName: 'MovedNote' },
    );
    // Mark ONLY wall1's destination write as sent; wall1's source removal stays unsent.
    noteSent(room.view, room.dataStore(), wall1, { kind: 'property', set: 'Pset_Second', name: 'MovedNote' });
    const from = view.getMutationCount();
    view.deletePropertySet(wall1, 'Pset_Second');
    noteOrigin(view, view.getMutations(from).map(({ id }) => id), 'theirs');

    const warnings: unknown[][] = [];
    t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args); });
    useViewerStore.setState({ collabGeometryNotice: null });
    await room.rebuildFromRoom();

    assert.equal(
      warnings.some((args) => args.some((a) => String(a).includes('could not be kept over a rebuild'))),
      false,
      `rebuild must not reject a lone renamedPath on partial send: ${JSON.stringify(warnings)}`,
    );
    assert.equal(room.propValue('Pset_Own', 'Note'), 'Initial', 'unsent source removal dropped; source value survives');
    assert.equal(room.view().getPropertyValue(room.id(WALL2), 'Pset_Second', 'MovedNote'), 'OtherInitial');

    // Also verify the live peer deletion path rolls back the unsent source removal immediately before rebuild.
    const liveRoom = await joinTwoPeers(t);
    const lw1 = liveRoom.id(WALL);
    liveRoom.view().renameProperty(
      [lw1],
      { psetName: 'Pset_Own', propName: 'Note' },
      { psetName: 'Pset_Second', propName: 'MovedNote' },
    );
    noteSent(liveRoom.view, liveRoom.dataStore(), lw1, { kind: 'property', set: 'Pset_Second', name: 'MovedNote' });
    liveRoom.peerBDeletesPset('Pset_Second', ['Tag']);
    assert.equal(liveRoom.propValue('Pset_Own', 'Note'), 'Initial', 'live delete rolls back unsent source removal before rebuild');
    assert.deepEqual(liveRoom.activeUnsent(), []);
  });

  it('drops transitive chained renames on the deleted owner while keeping the other owner Final intact live and on rebuild', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);
    const wall2 = room.id(WALL2);
    const view = room.view();
    // Chain across both walls: Pset_Own.Note -> Pset_Second.MovedNote -> Pset_Third.Final.
    view.renameProperty(
      [wall1, wall2],
      { psetName: 'Pset_Own', propName: 'Note' },
      { psetName: 'Pset_Second', propName: 'MovedNote' },
    );
    view.renameProperty(
      [wall1, wall2],
      { psetName: 'Pset_Second', propName: 'MovedNote' },
      { psetName: 'Pset_Third', propName: 'Final' },
    );

    const warnings: unknown[][] = [];
    t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args); });

    // Peer B deletes wall1 Pset_Own only.
    room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);

    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Third.Final)']));
    assert.deepEqual(room.activeUnsent().map((m) => m.entityId), [wall2, wall2, wall2, wall2], 'all 4 wall1 chain edits dropped; wall2 chain intact');
    // Live state BEFORE rebuild must already match rebuild on both walls.
    assert.equal(room.propValue('Pset_Own', 'Note'), null);
    assert.equal(room.propValue('Pset_Second', 'MovedNote'), null);
    assert.equal(room.propValue('Pset_Second', 'Tag'), 'T1');
    assert.equal(room.propValue('Pset_Third', 'Final'), null, 'live wall1 drops chained Final before rebuild');
    assert.equal(room.view().getPropertyValue(wall2, 'Pset_Third', 'Final'), 'OtherInitial', 'live wall2 keeps Final');

    useViewerStore.setState({ collabGeometryNotice: null });
    await room.rebuildFromRoom();

    assert.equal(
      warnings.some((args) => args.some((a) => String(a).includes('could not be kept over a rebuild'))),
      false,
      `rebuild must not fail wall2 chained rename: ${JSON.stringify(warnings)}`,
    );
    assert.equal(room.propValue('Pset_Own', 'Note'), null);
    assert.equal(room.propValue('Pset_Second', 'MovedNote'), null);
    assert.equal(room.propValue('Pset_Second', 'Tag'), 'T1');
    assert.equal(room.propValue('Pset_Third', 'Final'), null);
    assert.equal(room.view().getPropertyValue(room.id(WALL2), 'Pset_Third', 'Final'), 'OtherInitial', 'wall2 Final survives rebuild');

    // Also verify the direct-view rebuild path (bypassing live dropSetEdits) for chained renames.
    const direct = await joinTwoPeers(t);
    const dw1 = direct.id(WALL);
    const dw2 = direct.id(WALL2);
    direct.view().renameProperty([dw1, dw2], { psetName: 'Pset_Own', propName: 'Note' }, { psetName: 'Pset_Second', propName: 'MovedNote' });
    direct.view().renameProperty([dw1, dw2], { psetName: 'Pset_Second', propName: 'MovedNote' }, { psetName: 'Pset_Third', propName: 'Final' });
    const from = direct.view().getMutationCount();
    direct.view().deletePropertySet(dw1, 'Pset_Own');
    noteOrigin(direct.view(), direct.view().getMutations(from).map(({ id }) => id), 'theirs');
    useViewerStore.setState({ collabGeometryNotice: null });
    await direct.rebuildFromRoom();
    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Third.Final)']));
    assert.equal(direct.propValue('Pset_Third', 'Final'), null);
    assert.equal(direct.view().getPropertyValue(direct.id(WALL2), 'Pset_Third', 'Final'), 'OtherInitial');
  });

  it('restores sibling source set and replays surviving later edits live and on rebuild when whole-set rename destination is deleted', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);
    const view = room.view();
    // Locally free Pset_Second, rename whole Pset_Own -> Pset_Second, then add Extra to Pset_Own.
    view.deletePropertySet(wall1, 'Pset_Second');
    view.renameProperty([wall1], { psetName: 'Pset_Own' }, { psetName: 'Pset_Second' });
    view.setProperty(wall1, 'Pset_Own', 'Extra', 'KeepExtra', PropertyValueType.Label);

    // Peer deletes Pset_Second (the rename destination).
    room.peerBDeletesPset('Pset_Second', ['Tag']);

    // Live BEFORE rebuild: Pset_Own must restore Status & Note AND preserve Extra.
    assert.equal(room.propValue('Pset_Own', 'Status'), 'New', 'live restores Status before rebuild');
    assert.equal(room.propValue('Pset_Own', 'Note'), 'Initial', 'live restores Note before rebuild');
    assert.equal(room.propValue('Pset_Own', 'Extra'), 'KeepExtra', 'live preserves later Extra before rebuild');
    assert.equal(room.propValue('Pset_Second', 'Status'), null);
    assert.equal(room.propValue('Pset_Second', 'Note'), null);

    useViewerStore.setState({ collabGeometryNotice: null });
    await room.rebuildFromRoom();

    // After rebuild: exact same values as live.
    assert.equal(room.propValue('Pset_Own', 'Status'), 'New', 'rebuild keeps Status');
    assert.equal(room.propValue('Pset_Own', 'Note'), 'Initial', 'rebuild keeps Note');
    assert.equal(room.propValue('Pset_Own', 'Extra'), 'KeepExtra', 'rebuild keeps Extra');
    assert.equal(room.propValue('Pset_Second', 'Status'), null);
    assert.equal(room.propValue('Pset_Second', 'Note'), null);
  });

  it('keeps a later unsent rename hop when hop 1 destination was already sent (both halves sent or dest-only sent), while still dropping when only source was sent', async (t) => {
    for (const mode of ['both-sent', 'dest-only-sent', 'source-only-sent'] as const) {
      const room = await joinTwoPeers(t);
      const wall1 = room.id(WALL);
      const view = room.view();
      view.renameProperty(
        [wall1],
        { psetName: 'Pset_Own', propName: 'Note' },
        { psetName: 'Pset_Second', propName: 'MovedNote' },
      );
      if (mode === 'both-sent' || mode === 'dest-only-sent') {
        room.localTransact((doc) => {
          collab.setPropertyValue(doc, room.path(WALL), 'Pset_Second', 'MovedNote', { type: 'IfcLabel', value: 'Initial' });
          if (mode === 'both-sent') collab.deletePropertyValue(doc, room.path(WALL), 'Pset_Own', 'Note');
        });
        noteSent(room.view, room.dataStore(), wall1, { kind: 'property', set: 'Pset_Second', name: 'MovedNote' });
        if (mode === 'both-sent') noteSent(room.view, room.dataStore(), wall1, { kind: 'property', set: 'Pset_Own', name: 'Note' });
      } else {
        room.localTransact((doc) => {
          collab.deletePropertyValue(doc, room.path(WALL), 'Pset_Own', 'Note');
        });
        noteSent(room.view, room.dataStore(), wall1, { kind: 'property', set: 'Pset_Own', name: 'Note' });
      }
      // Hop 2 is unsent in all modes.
      view.renameProperty(
        [wall1],
        { psetName: 'Pset_Second', propName: 'MovedNote' },
        { psetName: 'Pset_Third', propName: 'Final' },
      );

      const warnings: unknown[][] = [];
      t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args); });

      room.peerBDeletesPset('Pset_Own', mode === 'dest-only-sent' ? ['Status', 'Note'] : ['Status']);

      const expectedSurvives = mode !== 'source-only-sent';
      assert.equal(
        state().collabGeometryNotice,
        expectedSurvives ? null : droppedEditsNotice(['Wall (Pset_Third.Final)']),
        `${mode}: live notice`,
      );
      assert.equal(room.propValue('Pset_Third', 'Final'), expectedSurvives ? 'Initial' : null, `${mode}: live Final`);
      assert.equal(room.propValue('Pset_Second', 'MovedNote'), null, `${mode}: live MovedNote`);
      assert.equal(room.activeUnsent().length, expectedSurvives ? 2 : 0, `${mode}: active unsent count`);

      useViewerStore.setState({ collabGeometryNotice: null });
      await room.rebuildFromRoom();

      assert.equal(
        warnings.some((args) => args.some((a) => String(a).includes('could not be kept over a rebuild'))),
        false,
        `${mode}: rebuild must not warn: ${JSON.stringify(warnings)}`,
      );
      assert.equal(room.propValue('Pset_Third', 'Final'), expectedSurvives ? 'Initial' : null, `${mode}: rebuilt Final`);
      assert.equal(room.propValue('Pset_Second', 'MovedNote'), null, `${mode}: rebuilt MovedNote`);
      assert.equal(state().collabGeometryNotice, null, `${mode}: rebuild notice`);

      // Also check the direct-view rebuild path (bypassing live dropSetEdits).
      const direct = await joinTwoPeers(t);
      const dw1 = direct.id(WALL);
      direct.view().renameProperty([dw1], { psetName: 'Pset_Own', propName: 'Note' }, { psetName: 'Pset_Second', propName: 'MovedNote' });
      if (mode === 'both-sent' || mode === 'dest-only-sent') {
        direct.localTransact((doc) => {
          collab.setPropertyValue(doc, direct.path(WALL), 'Pset_Second', 'MovedNote', { type: 'IfcLabel', value: 'Initial' });
          if (mode === 'both-sent') collab.deletePropertyValue(doc, direct.path(WALL), 'Pset_Own', 'Note');
        });
        noteSent(direct.view, direct.dataStore(), dw1, { kind: 'property', set: 'Pset_Second', name: 'MovedNote' });
        if (mode === 'both-sent') noteSent(direct.view, direct.dataStore(), dw1, { kind: 'property', set: 'Pset_Own', name: 'Note' });
      } else {
        direct.localTransact((doc) => {
          collab.deletePropertyValue(doc, direct.path(WALL), 'Pset_Own', 'Note');
        });
        noteSent(direct.view, direct.dataStore(), dw1, { kind: 'property', set: 'Pset_Own', name: 'Note' });
      }
      direct.view().renameProperty([dw1], { psetName: 'Pset_Second', propName: 'MovedNote' }, { psetName: 'Pset_Third', propName: 'Final' });
      const from = direct.view().getMutationCount();
      direct.view().deletePropertySet(dw1, 'Pset_Own');
      noteOrigin(direct.view(), direct.view().getMutations(from).map(({ id }) => id), 'theirs');
      useViewerStore.setState({ collabGeometryNotice: null });
      await direct.rebuildFromRoom();
      assert.equal(
        state().collabGeometryNotice,
        expectedSurvives ? null : droppedEditsNotice(['Wall (Pset_Third.Final)']),
        `${mode}: direct rebuild notice`,
      );
      assert.equal(direct.propValue('Pset_Third', 'Final'), expectedSurvives ? 'Initial' : null, `${mode}: direct rebuilt Final`);
    }
  });

  it('drops a dependent whole-set rename after a member rename to a new set on the deleted owner while keeping wall2 Final intact', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);
    const wall2 = room.id(WALL2);
    const view = room.view();
    // Member rename into a brand-new set (recorded as CREATE_PROPERTY), then whole-set rename to Pset_Final.
    view.renameProperty([wall1, wall2], { psetName: 'Pset_Own', propName: 'Note' }, { psetName: 'Pset_New', propName: 'X' });
    view.renameProperty([wall1, wall2], { psetName: 'Pset_New' }, { psetName: 'Pset_Final' });

    const warnings: unknown[][] = [];
    t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args); });

    room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);

    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Final.X)']));
    assert.deepEqual(room.activeUnsent().map((m) => m.entityId), [wall2, wall2, wall2, wall2]);
    // Live state on wall1 and wall2 BEFORE rebuild.
    assert.equal(room.propValue('Pset_Own', 'Note'), null);
    assert.equal(room.propValue('Pset_New', 'X'), null);
    assert.equal(room.psetNames().includes('Pset_New'), false, 'live wall1 does not leave empty Pset_New behind');
    assert.equal(room.propValue('Pset_Final', 'X'), null, 'live wall1 drops Pset_Final.X before rebuild');
    assert.equal(room.psetNames().includes('Pset_Final'), false, 'live wall1 drops Pset_Final before rebuild');
    assert.equal(room.view().getPropertyValue(wall2, 'Pset_Final', 'X'), 'OtherInitial', 'live wall2 keeps Pset_Final.X');

    useViewerStore.setState({ collabGeometryNotice: null });
    await room.rebuildFromRoom();

    assert.equal(
      warnings.some((args) => args.some((a) => String(a).includes('could not be kept over a rebuild'))),
      false,
      `rebuild must not warn or poison wall2: ${JSON.stringify(warnings)}`,
    );
    assert.equal(room.propValue('Pset_New', 'X'), null);
    assert.equal(room.propValue('Pset_Final', 'X'), null);
    assert.equal(room.view().getPropertyValue(room.id(WALL2), 'Pset_New', 'X'), null);
    assert.equal(room.view().getPropertyValue(room.id(WALL2), 'Pset_Final', 'X'), 'OtherInitial', 'wall2 Final.X survives rebuild');
    assert.equal(state().collabGeometryNotice, null);

    // Direct-view rebuild path.
    const direct = await joinTwoPeers(t);
    const dw1 = direct.id(WALL);
    const dw2 = direct.id(WALL2);
    direct.view().renameProperty([dw1, dw2], { psetName: 'Pset_Own', propName: 'Note' }, { psetName: 'Pset_New', propName: 'X' });
    direct.view().renameProperty([dw1, dw2], { psetName: 'Pset_New' }, { psetName: 'Pset_Final' });
    const from = direct.view().getMutationCount();
    direct.view().deletePropertySet(dw1, 'Pset_Own');
    noteOrigin(direct.view(), direct.view().getMutations(from).map(({ id }) => id), 'theirs');
    useViewerStore.setState({ collabGeometryNotice: null });
    await direct.rebuildFromRoom();
    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Final.X)']));
    assert.equal(direct.propValue('Pset_Final', 'X'), null);
    assert.equal(direct.view().getPropertyValue(direct.id(WALL2), 'Pset_Final', 'X'), 'OtherInitial');
  });

  it('drops a dependent whole-set rename of an existing set containing a dropped member rename, preserving surviving Tag live and on rebuild', async (t) => {
    const room = await joinTwoPeers(t);
    // Give wall2 its own Pset_Second.Tag in the room so both walls participate in Pset_Second -> Pset_Final.
    room.peerBTransact((doc) => {
      collab.setPropertyValue(doc, room.path(WALL2), 'Pset_Second', 'Tag', { type: 'IfcLabel', value: 'T2' });
    });
    await room.rebuildFromRoom();
    useViewerStore.setState({ collabGeometryNotice: null });

    const wall1 = room.id(WALL);
    const wall2 = room.id(WALL2);
    const view = room.view();
    view.renameProperty([wall1, wall2], { psetName: 'Pset_Own', propName: 'Note' }, { psetName: 'Pset_Second', propName: 'MovedNote' });
    view.renameProperty([wall1, wall2], { psetName: 'Pset_Second' }, { psetName: 'Pset_Final' });

    const warnings: unknown[][] = [];
    t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args); });

    room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);

    assert.equal(
      state().collabGeometryNotice,
      droppedEditsNotice(['Wall (Pset_Final.Tag)', 'Wall (Pset_Final.MovedNote)']),
      'live notice reports dropped whole-set rename members',
    );
    // Live BEFORE rebuild: wall1 restores Pset_Second.Tag only and drops Pset_Final; wall2 keeps Pset_Final.
    assert.equal(room.propValue('Pset_Second', 'Tag'), 'T1', 'live wall1 restores surviving Tag in Pset_Second');
    assert.equal(room.propValue('Pset_Second', 'MovedNote'), null, 'live wall1 drops MovedNote');
    assert.equal(room.propValue('Pset_Final', 'Tag'), null, 'live wall1 drops Pset_Final.Tag');
    assert.equal(room.propValue('Pset_Final', 'MovedNote'), null, 'live wall1 drops Pset_Final.MovedNote');
    assert.equal(room.view().getPropertyValue(wall2, 'Pset_Final', 'Tag'), 'T2');
    assert.equal(room.view().getPropertyValue(wall2, 'Pset_Final', 'MovedNote'), 'OtherInitial');

    useViewerStore.setState({ collabGeometryNotice: null });
    await room.rebuildFromRoom();

    assert.equal(
      warnings.some((args) => args.some((a) => String(a).includes('could not be kept over a rebuild'))),
      false,
      `rebuild must not warn: ${JSON.stringify(warnings)}`,
    );
    // Rebuilt state matches live state exactly on both walls.
    assert.equal(room.propValue('Pset_Second', 'Tag'), 'T1');
    assert.equal(room.propValue('Pset_Second', 'MovedNote'), null);
    assert.equal(room.propValue('Pset_Final', 'Tag'), null);
    assert.equal(room.propValue('Pset_Final', 'MovedNote'), null);
    assert.equal(room.view().getPropertyValue(room.id(WALL2), 'Pset_Final', 'Tag'), 'T2');
    assert.equal(room.view().getPropertyValue(room.id(WALL2), 'Pset_Final', 'MovedNote'), 'OtherInitial');
    assert.equal(state().collabGeometryNotice, null);
  });

  it('does not replay an earlier peer-dropped sibling edit back live when a second peer set deletion restores the source set', async (t) => {
    const room = await joinTwoPeers(t);
    // Seed Pset_C.x on wall1 in the room so peer B can delete Pset_C, then Pset_Second.
    room.peerBTransact((doc) => {
      collab.setPropertyValue(doc, room.path(WALL), 'Pset_C', 'x', { type: 'IfcLabel', value: 'FromC' });
    });
    await room.rebuildFromRoom();
    useViewerStore.setState({ collabGeometryNotice: null });

    const wall1 = room.id(WALL);
    const view = room.view();
    // Free Pset_Second, rename whole Pset_Own -> Pset_Second (A -> B), then rename Pset_C.x -> Pset_Own.y (C.x -> A.y).
    view.deletePropertySet(wall1, 'Pset_Second');
    view.renameProperty([wall1], { psetName: 'Pset_Own' }, { psetName: 'Pset_Second' });
    view.renameProperty([wall1], { psetName: 'Pset_C', propName: 'x' }, { psetName: 'Pset_Own', propName: 'y' });
    // Also add an unrelated surviving property to Pset_Own to exercise the replay-later branch too.
    view.setProperty(wall1, 'Pset_Own', 'Extra', 'KeepExtra', PropertyValueType.Label);

    // 1st peer delete: Peer B deletes Pset_C -> C.x -> Pset_Own.y is dropped and rolled back live.
    room.peerBDeletesPset('Pset_C', ['x']);
    assert.equal(state().collabGeometryNotice, droppedEditsNotice(['Wall (Pset_Own.y)']));
    assert.equal(room.propValue('Pset_Own', 'y'), null, 'live after 1st delete: Pset_Own.y is rolled back');
    assert.equal(room.propValue('Pset_Own', 'Extra'), 'KeepExtra');

    // 2nd peer delete: Peer B deletes Pset_Second (B) -> restores Pset_Own (A) + Extra, must NOT resurrect dropped Pset_Own.y!
    useViewerStore.setState({ collabGeometryNotice: null });
    room.peerBDeletesPset('Pset_Second', ['Tag']);
    assert.equal(
      state().collabGeometryNotice,
      droppedEditsNotice(['Wall (Pset_Second.Status)', 'Wall (Pset_Second.Note)']),
      '2nd delete notice reports only Pset_Second rename members, not already-dropped Pset_Own.y',
    );
    assert.equal(room.propValue('Pset_Own', 'Status'), 'New', 'live after 2nd delete: Status restored');
    assert.equal(room.propValue('Pset_Own', 'Note'), 'Initial', 'live after 2nd delete: Note restored');
    assert.equal(room.propValue('Pset_Own', 'Extra'), 'KeepExtra', 'live after 2nd delete: surviving Extra replayed');
    assert.equal(room.propValue('Pset_Own', 'y'), null, 'live after 2nd delete: earlier dropped Pset_Own.y must NOT return');
    assert.equal(room.propValue('Pset_Second', 'Status'), null);

    // Rebuild must match live state identically.
    useViewerStore.setState({ collabGeometryNotice: null });
    await room.rebuildFromRoom();
    assert.equal(room.propValue('Pset_Own', 'Status'), 'New');
    assert.equal(room.propValue('Pset_Own', 'Note'), 'Initial');
    assert.equal(room.propValue('Pset_Own', 'Extra'), 'KeepExtra');
    assert.equal(room.propValue('Pset_Own', 'y'), null, 'rebuilt: earlier dropped Pset_Own.y stays gone');
    assert.equal(room.propValue('Pset_Second', 'Status'), null);
    assert.equal(state().collabGeometryNotice, null);
  });

  it('replays a lone carried sent rename destination as a plain write on rebuild so wall2 rename is not poisoned (live and direct rebuild)', async (t) => {
    for (const mode of ['live-delete', 'direct-rebuild'] as const) {
      const room = await joinTwoPeers(t);
      const wall1 = room.id(WALL);
      const wall2 = room.id(WALL2);
      const view = room.view();
      // 1. wall1: unsent whole-set rename Pset_Second -> Pset_Else (vacating Pset_Second).
      view.renameProperty([wall1], { psetName: 'Pset_Second' }, { psetName: 'Pset_Else' });
      // 2. wall1 & wall2: cross-set rename Pset_Own.Note -> Pset_Second.MovedNote
      //    (on wall1 this records a 1-row CREATE_PROPERTY_SET since Pset_Second was vacated).
      view.renameProperty(
        [wall1, wall2],
        { psetName: 'Pset_Own', propName: 'Note' },
        { psetName: 'Pset_Second', propName: 'MovedNote' },
      );
      // 3. User edits wall1 Pset_Second.MovedNote through the shared store:
      //    covered() marks wall1's 1-row creation as 'sent', while removal of Pset_Own.Note stays unsent.
      state().setProperty(room.modelId, wall1, 'Pset_Second', 'MovedNote', 'SharedEdit', PropertyValueType.Label);
      assert.equal(collab.getPropertyValue(room.docA, room.path(WALL), 'Pset_Second', 'MovedNote')?.value, 'SharedEdit');

      const warnings: unknown[][] = [];
      t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args); });

      // 4. Peer deletes Pset_Own on wall1, then model rebuilds.
      if (mode === 'live-delete') {
        room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);
        assert.equal(
          state().collabGeometryNotice,
          collabNotice.elementHistoryCleared(),
          `${mode}: only history-cleared notice, no false loss notice for already-sent MovedNote`,
        );
        assert.equal(room.propValue('Pset_Second', 'MovedNote'), 'SharedEdit', `${mode}: live wall1 keeps SharedEdit`);
        assert.equal(room.view().getPropertyValue(wall2, 'Pset_Second', 'MovedNote'), 'OtherInitial', `${mode}: live wall2 keeps MovedNote`);
      } else {
        const from = view.getMutationCount();
        view.deletePropertySet(wall1, 'Pset_Own');
        noteOrigin(view, view.getMutations(from).map(({ id }) => id), 'theirs');
      }

      useViewerStore.setState({ collabGeometryNotice: null });
      await room.rebuildFromRoom();

      assert.equal(
        warnings.some((args) => args.some((a) => String(a).includes('could not be kept over a rebuild'))),
        false,
        `${mode}: rebuild must not fail wall2 rename with incomplete rename history: ${JSON.stringify(warnings)}`,
      );
      assert.equal(state().collabGeometryNotice, null, `${mode}: rebuild notice stays null`);
      assert.equal(room.propValue('Pset_Second', 'MovedNote'), 'SharedEdit', `${mode}: rebuilt wall1 keeps SharedEdit`);
      assert.equal(
        room.view().getPropertyValue(room.id(WALL2), 'Pset_Second', 'MovedNote'),
        'OtherInitial',
        `${mode}: rebuilt wall2 keeps MovedNote`,
      );
      assert.equal(
        room.view().getPropertyValue(room.id(WALL2), 'Pset_Own', 'Note'),
        null,
        `${mode}: rebuilt wall2 source Note moved away`,
      );
    }
  });

  it('still publishes the dropped-edit notice on remote whole-set delete after an undone DETACH_PROPERTY_SET (#discussion_r5072218404)', async (t) => {
    const room = await joinTwoPeers(t);
    const wall1 = room.id(WALL);
    const view = room.view();
    // Record a DETACH_PROPERTY_SET and undo it so raw mutationHistory is longer than live getMutations().
    const beforeDetach = view.getMutationCount();
    view.applyMutations([{
      id: 'detach-pset-second',
      type: 'DETACH_PROPERTY_SET',
      timestamp: Date.now(),
      modelId: room.modelId,
      entityId: wall1,
      psetName: 'Pset_Second',
      setGlobalId: '0pset20000000000000000',
    }]);
    const detach = view.getMutations(beforeDetach)[0];
    assert.ok(detach?.setOverlay?.before, 'detach recorded overlay snapshot');
    view.restoreSetOverlay(detach.setOverlay.before);
    assert.ok(
      view.getMutationCount() > view.getMutations().length,
      'precondition: undone detach leaves raw mutationHistory longer than live getMutations()',
    );

    view.setProperty(wall1, 'Pset_Own', 'Note', 'AfterUndoneDetach', PropertyValueType.Label);
    room.peerBDeletesPset('Pset_Own', ['Status', 'Note']);

    assert.equal(
      state().collabGeometryNotice,
      droppedEditsNotice(['Wall (Pset_Own.Note)']),
      'live notice must not be skipped when an undone detach precedes the remote delete',
    );
    assert.equal(room.propValue('Pset_Own', 'Note'), null);
    assert.deepEqual(room.activeUnsent(), []);

    useViewerStore.setState({ collabGeometryNotice: null });
    await room.rebuildFromRoom();
    assert.equal(room.propValue('Pset_Own', 'Note'), null);
    assert.equal(state().collabGeometryNotice, null);
  });

  it('matches rebuild when rolling back a dropped whole-set rename followed by CREATE_PROPERTY_SET on session-only, masked, and base source sets', async (t) => {
    // 1. Session-only source set: CREATE_PROPERTY_SET replaces prior in-session member A with only B live and on rebuild.
    {
      const room = await joinTwoPeers(t);
      const wall1 = room.id(WALL);
      const view = room.view();
      view.createPropertySet(wall1, 'Pset_Src', [{ name: 'A', value: '1', type: PropertyValueType.Label }]);
      view.deletePropertySet(wall1, 'Pset_Second');
      view.renameProperty([wall1], { psetName: 'Pset_Src' }, { psetName: 'Pset_Second' });
      view.createPropertySet(wall1, 'Pset_Src', [{ name: 'B', value: '2', type: PropertyValueType.Label }]);

      room.peerBDeletesPset('Pset_Second', ['Tag']);
      assert.equal(room.propValue('Pset_Src', 'A'), null, 'session-only live: prior member A is replaced');
      assert.equal(room.propValue('Pset_Src', 'B'), '2', 'session-only live: new member B stays');

      useViewerStore.setState({ collabGeometryNotice: null });
      await room.rebuildFromRoom();
      assert.equal(room.propValue('Pset_Src', 'A'), null, 'session-only rebuild: prior member A stays gone');
      assert.equal(room.propValue('Pset_Src', 'B'), '2', 'session-only rebuild: new member B stays');
    }

    // 2. Base set already masked locally before rename: CREATE_PROPERTY_SET replaces prior in-session A with only B live and on rebuild.
    {
      const room = await joinTwoPeers(t);
      const wall1 = room.id(WALL);
      const view = room.view();
      view.deletePropertySet(wall1, 'Pset_Own');
      view.createPropertySet(wall1, 'Pset_Own', [{ name: 'A', value: '1', type: PropertyValueType.Label }]);
      view.deletePropertySet(wall1, 'Pset_Second');
      view.renameProperty([wall1], { psetName: 'Pset_Own' }, { psetName: 'Pset_Second' });
      view.createPropertySet(wall1, 'Pset_Own', [{ name: 'B', value: '2', type: PropertyValueType.Label }]);

      room.peerBDeletesPset('Pset_Second', ['Tag']);
      assert.equal(room.propValue('Pset_Own', 'Status'), null, 'masked-base live: base Status stays masked');
      assert.equal(room.propValue('Pset_Own', 'Note'), null, 'masked-base live: base Note stays masked');
      assert.equal(room.propValue('Pset_Own', 'A'), null, 'masked-base live: prior in-session A is replaced');
      assert.equal(room.propValue('Pset_Own', 'B'), '2', 'masked-base live: new member B stays');

      useViewerStore.setState({ collabGeometryNotice: null });
      await room.rebuildFromRoom();
      assert.equal(room.propValue('Pset_Own', 'Status'), null, 'masked-base rebuild: base Status stays masked');
      assert.equal(room.propValue('Pset_Own', 'Note'), null, 'masked-base rebuild: base Note stays masked');
      assert.equal(room.propValue('Pset_Own', 'A'), null, 'masked-base rebuild: prior in-session A stays gone');
      assert.equal(room.propValue('Pset_Own', 'B'), '2', 'masked-base rebuild: new member B stays');
    }

    // 3. Unmasked base source set: rolling back the dropped rename restores unmasked base members beside the later CREATE_PROPERTY_SET, matching rebuild.
    {
      const room = await joinTwoPeers(t);
      const wall1 = room.id(WALL);
      const view = room.view();
      view.deletePropertySet(wall1, 'Pset_Second');
      view.renameProperty([wall1], { psetName: 'Pset_Own' }, { psetName: 'Pset_Second' });
      view.createPropertySet(wall1, 'Pset_Own', [{ name: 'NewProp', value: 'V1', type: PropertyValueType.Label }]);

      room.peerBDeletesPset('Pset_Second', ['Tag']);
      assert.equal(room.propValue('Pset_Own', 'Status'), 'New', 'unmasked-base live: restored base Status matches rebuild');
      assert.equal(room.propValue('Pset_Own', 'Note'), 'Initial', 'unmasked-base live: restored base Note matches rebuild');
      assert.equal(room.propValue('Pset_Own', 'NewProp'), 'V1', 'unmasked-base live: new member stays');

      useViewerStore.setState({ collabGeometryNotice: null });
      await room.rebuildFromRoom();
      assert.equal(room.propValue('Pset_Own', 'Status'), 'New', 'unmasked-base rebuild: base Status stays');
      assert.equal(room.propValue('Pset_Own', 'Note'), 'Initial', 'unmasked-base rebuild: base Note stays');
      assert.equal(room.propValue('Pset_Own', 'NewProp'), 'V1', 'unmasked-base rebuild: new member stays');
    }
  });

  it('counts dropped unsent edits separately for two distinct walls with the same name (live and rebuild)', async (t) => {
    const room = await joinTwoPeers(t);
    // Give both walls the exact same display name 'Wall' via the room document so rebuild sees it too.
    room.peerBTransact((doc) => {
      collab.setAttribute(doc, room.path(WALL2), 'bsi::ifc::prop::Name', 'Wall');
    });
    await room.rebuildFromRoom();
    useViewerStore.setState({ collabGeometryNotice: null });

    const wall1 = room.id(WALL);
    const wall2 = room.id(WALL2);
    assert.equal(room.dataStore().entities.getName(wall1), 'Wall');
    assert.equal(room.dataStore().entities.getName(wall2), 'Wall');

    room.view().setProperty(wall1, 'Pset_Own', 'Note', 'Edit1', PropertyValueType.Label);
    room.view().setProperty(wall2, 'Pset_Own', 'Note', 'Edit2', PropertyValueType.Label);

    room.peerBTransact((doc) => {
      for (const guid of [WALL, WALL2]) {
        for (const prop of ['Status', 'Note']) collab.deletePropertyValue(doc, room.path(guid), 'Pset_Own', prop);
      }
    });

    assert.equal(
      state().collabGeometryNotice,
      droppedEditsNotice(['Wall (Pset_Own.Note)', 'Wall (Pset_Own.Note)']),
      'live notice must count both same-named walls as 2 dropped edits, not 1',
    );
    assert.deepEqual(room.activeUnsent(), []);

    // Also verify the rebuild path when remote set deletes are recorded directly without dropSetEdits.
    room.peerBTransact((doc) => {
      for (const guid of [WALL, WALL2]) {
        collab.setPropertyValue(doc, room.path(guid), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'Back' });
      }
    });
    useViewerStore.setState({ collabGeometryNotice: null });
    room.view().setProperty(wall1, 'Pset_Own', 'Note', 'Rebuild1', PropertyValueType.Label);
    room.view().setProperty(wall2, 'Pset_Own', 'Note', 'Rebuild2', PropertyValueType.Label);
    const from = room.view().getMutationCount();
    room.view().deletePropertySet(wall1, 'Pset_Own');
    room.view().deletePropertySet(wall2, 'Pset_Own');
    noteOrigin(room.view(), room.view().getMutations(from).map(({ id }) => id), 'theirs');
    await room.rebuildFromRoom();
    assert.equal(
      state().collabGeometryNotice,
      droppedEditsNotice(['Wall (Pset_Own.Note)', 'Wall (Pset_Own.Note)']),
      'rebuild notice must also count both same-named walls as 2 dropped edits, not 1',
    );
  });
});
