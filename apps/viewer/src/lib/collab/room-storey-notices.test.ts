/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import 'fake-indexeddb/auto';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { reassignElementsToStoreyInStore } from '@ifc-lite/create';
import { IfcTypeEnum } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { IfcParser } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import { commitStoreyOp } from '@/store/slices/mutation-storey.js';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { dismiss, getToasts, toast } from '@/components/ui/toast-store';
import { entityForPath, pathForEntity } from './entity-paths.js';
import * as runtime from './collab-session-runtime.js';

const LOWER = 30, UPPER = 31, TOP = 32, FOURTH = 33;
const STOREYS: Record<string, string> = {
  'Level 0': '0storey000000000000000',
  'Level 1': '1storey000000000000000',
  'Level 2': '2storey000000000000000',
  'Level 3': '3storey000000000000000',
};
const STOREY_GUID: Readonly<Record<number, string>> = {
  [LOWER]: STOREYS['Level 0'], [UPPER]: STOREYS['Level 1'], [TOP]: STOREYS['Level 2'], [FOURTH]: STOREYS['Level 3'],
};
const WALLS: Record<string, string> = { A: '0wall00000000000000000', B: '1wall00000000000000000', C: '2wall00000000000000000' };
const IDS = { A: 50, B: 51, C: 52 };
const STEP = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  '#10=IFCCARTESIANPOINT((0.,0.,3.));', '#11=IFCAXIS2PLACEMENT3D(#10,$,$);',
  '#12=IFCCARTESIANPOINT((0.,0.,6.));', '#13=IFCAXIS2PLACEMENT3D(#12,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));',
  '#20=IFCLOCALPLACEMENT($,#6);', '#21=IFCLOCALPLACEMENT($,#11);', '#22=IFCLOCALPLACEMENT($,#13);',
  `#30=IFCBUILDINGSTOREY('${STOREYS['Level 0']}',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);`,
  `#31=IFCBUILDINGSTOREY('${STOREYS['Level 1']}',$,'Level 1',$,$,#21,$,$,.ELEMENT.,3.);`,
  `#32=IFCBUILDINGSTOREY('${STOREYS['Level 2']}',$,'Level 2',$,$,#22,$,$,.ELEMENT.,6.);`,
  `#33=IFCBUILDINGSTOREY('${STOREYS['Level 3']}',$,'Level 3',$,$,#22,$,$,.ELEMENT.,6.);`,
  '#60=IFCLOCALPLACEMENT(#20,#6);', '#61=IFCLOCALPLACEMENT(#20,#6);', '#62=IFCLOCALPLACEMENT(#20,#6);',
  ...Object.entries(WALLS).map(([name, guid], i) => `#${50 + i}=IFCWALL('${guid}',$,'${name}',$,$,#${60 + i},$,$,$);`),
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30,#31,#32,#33));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#51,#52),#30);",
]);
const state = () => useViewerStore.getState();

afterEach(() => {
  leaveRoom();
  for (const { id } of getToasts()) dismiss(id);
});

const RECORD = roomPath('ifc-lite-ref-41'), LISTED = 'bsi::ifc::prop::RelatedElements';

function olderMove(doc: RoomDoc) {
  const wall = roomPath(WALLS.A), from = roomPath(STOREY_GUID[LOWER]);
  const source = collab.getEntity(doc, from);
  const held = source && Object.entries(collab.entityToJSON(source).children).find(([, child]) => child === wall);
  doc.transact(() => {
    collab.setChild(doc, roomPath(STOREY_GUID[UPPER]), wall, wall);
    if (held) collab.removeChild(doc, from, held[0]);
  });
}

function moveWall(modelId: string, to: number, from = LOWER) {
  return recordModellingCommit(useViewerStore, modelId,
    (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], from, to));
}

function containmentRecords(doc: RoomDoc, wallName = 'A'): unknown[] {
  const wall = { 'ifc-lite::entityPath': roomPath(WALLS[wallName]) };
  return [...collab.iterEntities(doc)].flatMap(([, entity]) => {
    const { attributes } = collab.entityToJSON(entity);
    const list = attributes[LISTED];
    return Array.isArray(list) && list.some((member: unknown) => JSON.stringify(member) === JSON.stringify(wall))
      ? [attributes['bsi::ifc::prop::RelatingStructure']] : [];
  });
}

async function nativeStep(modelId: string) {
  const { models, mutationViews } = state();
  const model = models.get(modelId)?.ifcDataStore;
  assert.ok(model);
  const { content } = await new StepExporter(model, mutationViews.get(modelId))
    .exportAsync({ schema: 'IFC4', applyMutations: true });
  return typeof content === 'string' ? content : new TextDecoder().decode(content);
}

async function stepContainment(modelId: string, wallName = 'A') {
  const text = await nativeStep(modelId);
  const exported = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const wall = exported.entities.getByType(IfcTypeEnum.IfcWall).find(id => exported.entities.getGlobalId(id) === WALLS[wallName]);
  assert.ok(wall, `wall ${wallName} stays in the STEP export`);
  return exported.entities.getByType(IfcTypeEnum.IfcRelContainedInSpatialStructure).flatMap(id => {
    const attributes = exported.getEntity(id)?.attributes;
    const list = attributes?.[4], parent = Number(String(attributes?.[5]).replace(/^#/, ''));
    return Array.isArray(list) && list.some(member => Number(String(member).replace(/^#/, '')) === wall)
      ? [{ id, globalId: attributes?.[0], storey: exported.entities.getName(parent) }] : [];
  });
}


function roomLocations(doc: RoomDoc, wallName: string) {
  const held = Object.entries(STOREYS).flatMap(([name, guid]) => {
    const entity = collab.getEntity(doc, roomPath(guid));
    return entity && Object.values(collab.entityToJSON(entity).children).includes(roomPath(WALLS[wallName])) ? [name] : [];
  });
  const names = new Map(Object.entries(STOREYS).map(([name, guid]) => [roomPath(guid), name]));
  const records = containmentRecords(doc, wallName)
    .map(value => names.get((value as { 'ifc-lite::entityPath': string })['ifc-lite::entityPath'])).sort();
  return { held, records };
}

it('#14789 independently moving the same wall reports a single notice', async () => {
  const first = await joinRoom(STEP, { owner: true });
  const seededRoom = { update: roomYjs.encodeStateAsUpdate(first.doc), blobs: first.blobs };
  first.doc.clientID = 100;
  moveWall(first.modelId, TOP);
  const top = roomYjs.encodeStateAsUpdate(first.doc);
  leaveRoom();

  const second = await joinRoom(STEP, { owner: true, seededRoom });
  second.doc.clientID = 200; // Its copy of #41 wins. Both say the same.
  moveWall(second.modelId, UPPER);
  roomYjs.applyUpdate(second.doc, top);
  roomYjs.applyUpdate(second.doc, top);
  const messages = getToasts().filter(({ message }) => message.startsWith('You and a collaborator'));
  assert.deepEqual(messages.map(({ message, count }) => [message, count]), [
    ['You and a collaborator changed the storey of “A” at the same time. Check its placement.', 1],
  ]);
  assert.deepEqual(roomLocations(second.doc, 'A'), { held: ['Level 1'], records: ['Level 1'] });
  toast.info('Unrelated notice');
  leaveRoom();
  assert.ok(getToasts().some(({ message }) => message === 'Unrelated notice'));
  assert.ok(getToasts().every(({ message }) => !message.startsWith('You and a collaborator')));
});

const UNDONE_EDITS = [
  {
    name: 'a storey move', destination: UPPER, storey: 'Level 1',
    edit(modelId: string) { moveWall(modelId, TOP); },
  },
  {
    name: 'a storey deletion', destination: TOP, storey: 'Level 2',
    edit(modelId: string) {
      const outcome = commitStoreyOp(useViewerStore, modelId, {
        kind: 'delete', storeyId: LOWER, mode: { kind: 'move', targetStoreyId: UPPER },
      });
      assert.ok(outcome.ok, outcome.ok ? '' : outcome.reason);
    },
  },
];

for (const { name, destination, storey, edit } of UNDONE_EDITS) {
  it(`#14789 undoing ${name} warns both editors when the restored edge competes`, async () => {
    const seed = await joinRoom(STEP, { owner: true });
    const seededRoom = { update: roomYjs.encodeStateAsUpdate(seed.doc), blobs: seed.blobs };
    leaveRoom();

    function apply(modelId: string, undo: boolean): void {
      if (undo) {
        edit(modelId);
        state().undo(modelId);
      } else {
        moveWall(modelId, destination);
      }
    }

    for (const [undoLocally, undoneWins] of [[true, true], [true, false], [false, true], [false, false]]) {
      const idOf = (undoes: boolean) => (undoes ? (undoneWins ? 300 : 100) : 200);
      const sender = await joinRoom(STEP, { owner: true, seededRoom });
      sender.doc.clientID = idOf(!undoLocally);
      apply(sender.modelId, !undoLocally);
      const update = roomYjs.encodeStateAsUpdate(sender.doc);
      leaveRoom();

      const receiver = await joinRoom(STEP, { owner: true, seededRoom });
      receiver.doc.clientID = idOf(undoLocally);
      apply(receiver.modelId, undoLocally);
      roomYjs.applyUpdate(receiver.doc, update);
      roomYjs.applyUpdate(receiver.doc, update);
      await Promise.resolve();

      // Only the copy of relationship #41 of who undid lists A.
      const place = undoneWins ? 'Level 0' : storey;
      assert.deepEqual(roomLocations(receiver.doc, 'A'), { held: [place], records: [place] });
      const messages = getToasts().filter(({ message }) => message.includes('changed the storey of “A”'));
      assert.deepEqual(messages.map(({ count }) => count), [1], undoLocally ? 'editor who undid' : 'editor who moved');
      leaveRoom();
    }
  });
}

it('#14789 redoing a storey deletion still reports a concurrent move out of that storey', async () => {
  const first = await joinRoom(STEP, { owner: true });
  const seededRoom = { update: roomYjs.encodeStateAsUpdate(first.doc), blobs: first.blobs };
  const outcome = commitStoreyOp(useViewerStore, first.modelId, {
    kind: 'delete', storeyId: LOWER, mode: { kind: 'move', targetStoreyId: UPPER },
  });
  assert.ok(outcome.ok, outcome.ok ? '' : outcome.reason);
  state().undo(first.modelId);
  state().redo(first.modelId);
  assert.deepEqual(roomLocations(first.doc, 'A'), { held: ['Level 1'], records: ['Level 1'] });
  const redone = roomYjs.encodeStateAsUpdate(first.doc);
  leaveRoom();

  const second = await joinRoom(STEP, { owner: true, seededRoom });
  moveWall(second.modelId, TOP);
  roomYjs.applyUpdate(second.doc, redone);
  assert.ok(getToasts().some(({ message }) => message.startsWith('You and a collaborator')
    && message.includes('“A”')));
});

it('#14789 competing moves of what relationship #41 is reused for leave the room and STEP with one containment', async () => {
  const solo = STEP.replace('(#50,#51,#52),#30);', "(#50),#30);\n#42=IFCRELCONTAINEDINSPATIALSTRUCTURE('2relcon000000000000000',$,$,$,(#51,#52),#30);")
    .replace('#61=IFCLOCALPLACEMENT(#20,#6);', '#61=IFCLOCALPLACEMENT(#22,#6);');
  const author = await joinRoom(solo, { owner: true });
  const seed = { update: roomYjs.encodeStateAsUpdate(author.doc), blobs: author.blobs };
  const legacy = collab.createCollabDoc();
  roomYjs.applyUpdate(legacy, seed.update);
  olderMove(legacy);
  collab.createEntity(legacy, roomPath('1relcon000000000000000'), {
    ifcClass: 'IfcRelContainedInSpatialStructure',
    attributes: {
      [LISTED]: [{ 'ifc-lite::entityPath': roomPath(WALLS.A) }],
      'bsi::ifc::prop::RelatingStructure': { 'ifc-lite::entityPath': roomPath(STOREY_GUID[UPPER]) },
    },
  });
  author.doc.clientID = 200;
  moveWall(author.modelId, TOP);
  const movedA = roomYjs.encodeStateAsUpdate(author.doc);
  assert.ok(collab.getEntity(author.doc, RECORD), 'the move reused file relationship #41');
  recordModellingCommit(useViewerStore, author.modelId, editor => editor.runAtomic(draft => {
    draft.setPositionalAttribute(42, 4, [`#${IDS.C}`]);
    draft.setPositionalAttribute(41, 4, [`#${IDS.A}`, `#${IDS.B}`]);
  }));
  const joinedB = roomYjs.encodeStateAsUpdate(author.doc);
  leaveRoom();

  const receiver = await joinRoom(solo, { owner: true, seededRoom: seed });
  receiver.doc.clientID = 100;
  roomYjs.applyUpdate(receiver.doc, movedA);
  roomYjs.applyUpdate(receiver.doc, roomYjs.encodeStateAsUpdate(legacy));
  legacy.destroy();
  await Promise.resolve();
  assert.deepEqual(roomLocations(receiver.doc, 'A'), { held: ['Level 1'], records: ['Level 1'] });
  assert.equal(collab.getEntity(receiver.doc, RECORD), undefined, 'a relationship that nothing is left in goes');
  roomYjs.applyUpdate(receiver.doc, joinedB);
  await Promise.resolve();
  assert.deepEqual(roomLocations(receiver.doc, 'B'), { held: ['Level 2'], records: ['Level 2'] });
  assert.deepEqual((await stepContainment(receiver.modelId, 'B')).map(({ storey }) => storey), ['Level 2']);
  const [[replacement, members], ...others] = [...collab.iterEntities(receiver.doc)].map(([path, entity]) =>
    [path, collab.entityToJSON(entity).attributes[LISTED]]).filter(([, listed]) => JSON.stringify(listed ?? []).includes(roomPath(WALLS.B)));
  assert.match(String(replacement), /^\/m0\/[0-3][0-9A-Za-z_$]{21}$/, 'a relationship of its own, not #41 again');
  assert.deepEqual([members, others], [[{ 'ifc-lite::entityPath': roomPath(WALLS.B) }], []]);
  leaveRoom();

  const stale = await joinRoom(solo, { owner: true });
  moveWall(stale.modelId, UPPER);
  assert.ok(collab.getEntity(stale.doc, RECORD));
  const peer = collab.createCollabDoc();
  roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(stale.doc));
  collab.setAttribute(peer, RECORD, 'bsi::ifc::prop::RelatingStructure',
    { 'ifc-lite::entityPath': roomPath(STOREY_GUID[LOWER]) });
  roomYjs.applyUpdate(stale.doc, roomYjs.encodeStateAsUpdate(peer));
  peer.destroy();
  await Promise.resolve();
  // Someone whose viewer writes no edges moved it on, after the move they had received: no conflict, so the tree follows.
  assert.deepEqual(roomLocations(stale.doc, 'A'), { held: ['Level 0'], records: ['Level 0'] });
  assert.deepEqual(collab.entityToJSON(collab.getEntity(stale.doc, RECORD)!).attributes[LISTED], [{ 'ifc-lite::entityPath': roomPath(WALLS.A) }]);
  assert.deepEqual((await stepContainment(stale.modelId, 'A')).map(({ storey }) => storey), ['Level 0']);
});

it('#14789 concurrently moving a session-added wall warns both its creator and another editor', async () => {
  const mesher = installScriptedMesher();
  try {
    const host = await joinRoom(STEP, { owner: true });
    const adapter = createStoreAdapter(useViewerStore);
    const added = adapter.addWall(host.modelId, LOWER, {
      Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 3, Name: 'Added wall',
    });
    const hostStore = state().models.get(host.modelId)?.ifcDataStore;
    const hostView = state().mutationViews.get(host.modelId);
    assert.ok(hostStore && hostView);
    assert.ok(hostView.getNewEntity(added.expressId), 'wall stays in view.getNewEntity after addWall');
    assert.equal(host.doc.getMap('ifclite::storeyMoveNotices').size, 0, 'adding a wall writes no move notice');
    const wallPath = pathForEntity(hostStore, added.expressId);
    const relEntity = hostView.getNewEntities().find(
      entity => entity.type.toUpperCase() === 'IFCRELCONTAINEDINSPATIALSTRUCTURE',
    );
    assert.ok(wallPath && relEntity);
    const relPath = pathForEntity(hostStore, relEntity.expressId);
    assert.ok(relPath);
    const seededRoom = { update: roomYjs.encodeStateAsUpdate(host.doc), blobs: host.blobs };

    // Creator moves the session-added wall to Level 2 (must emit an advisory note without adding a tree edge).
    recordModellingCommit(useViewerStore, host.modelId,
      (editor, store) => reassignElementsToStoreyInStore(store, editor, [added.expressId], LOWER, TOP));
    const topEntity = collab.getEntity(host.doc, roomPath(STOREY_GUID[TOP]));
    assert.ok(topEntity && !Object.values(collab.entityToJSON(topEntity).children).includes(wallPath),
      'session-added wall stays edge-free in the room tree');
    assert.equal(host.doc.getMap('ifclite::storeyMoveNotices').size, 1, 'creator recorded an advisory note');
    const creatorMove = roomYjs.encodeStateAsUpdate(host.doc);

    // Direction 1: creator (still holding view.getNewEntity) receives a concurrent peer move to Level 1.
    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, seededRoom.update);
    const peerWatcher = runtime.watchRoomStoreyNotices?.(peerDoc, {
      isStorey: path => Object.values(STOREY_GUID).some(guid => roomPath(guid) === path),
      notify: () => {},
    });
    assert.ok(peerWatcher);
    peerDoc.transact(() => {
      peerWatcher.record([{
        child: wallPath, from: roomPath(STOREY_GUID[LOWER]), to: roomPath(STOREY_GUID[UPPER]),
      }]);
    });
    roomYjs.applyUpdate(host.doc, roomYjs.encodeStateAsUpdate(peerDoc));
    peerWatcher.detach();
    peerDoc.destroy();
    assert.ok(
      getToasts().some(({ message }) => message === 'You and a collaborator changed the storey of “Added wall” at the same time. Check its placement.'),
      'creator sees the named warning for the session-added wall',
    );
    leaveRoom();
    for (const { id } of getToasts()) dismiss(id);

    // Direction 2: a joined editor moves the same added wall via setPositionalAttribute and receives the creator move.
    const guest = await joinRoom(STEP, { seededRoom });
    const guestStore = state().models.get(guest.modelId)?.ifcDataStore;
    assert.ok(guestStore);
    const guestRel = entityForPath(guestStore, relPath);
    const guestUpper = entityForPath(guestStore, roomPath(STOREY_GUID[UPPER]));
    assert.ok(guestRel && guestUpper);
    createStoreAdapter(useViewerStore).setPositionalAttribute?.(
      { modelId: guest.modelId, expressId: guestRel }, 5, `#${guestUpper}`,
    );
    roomYjs.applyUpdate(guest.doc, creatorMove);
    assert.ok(
      getToasts().some(({ message }) => message === 'You and a collaborator changed the storey of “Added wall” at the same time. Check its placement.'),
      'joined editor sees the named warning for the session-added wall',
    );
    leaveRoom();
    for (const { id } of getToasts()) dismiss(id);

    // Overflow trace through the viewer store raises the overflow toast and clears on leave.
    const editorA = await joinRoom(STEP, { owner: true });
    moveWall(editorA.modelId, TOP);
    const overflowPeer = collab.createCollabDoc();
    overflowPeer.transact(() => {
      overflowPeer.getMap<unknown>('ifclite::storeyMoveNotices').set(`\0overflow\n${overflowPeer.clientID}`, {
        s: 10, n: 1, b: [{ t: { [String(overflowPeer.clientID)]: 10 }, w: {} }],
      });
    });
    roomYjs.applyUpdate(editorA.doc, roomYjs.encodeStateAsUpdate(overflowPeer));
    overflowPeer.destroy();
    assert.ok(
      getToasts().some(({ message }) => message.includes('too many storey changes in this room to compare them all')),
      'viewer store displays the overflow toast',
    );
    leaveRoom();
    assert.ok(
      getToasts().every(({ message }) => !message.includes('too many storey changes in this room to compare them all')),
      'leaving the room dismisses the overflow toast',
    );
  } finally {
    await settleRemesh();
    mesher.restore();
  }
});
