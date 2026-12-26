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
import { commitStoreyOp } from '@/store/slices/mutation-storey.js';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { dismiss, getToasts, toast } from '@/components/ui/toast-store';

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
  const { content } = await new StepExporter(model, mutationViews.get(modelId) ?? null)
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
  moveWall(first.modelId, TOP);
  const top = roomYjs.encodeStateAsUpdate(first.doc);
  leaveRoom();

  const second = await joinRoom(STEP, { owner: true, seededRoom });
  moveWall(second.modelId, UPPER);
  roomYjs.applyUpdate(second.doc, top);
  roomYjs.applyUpdate(second.doc, top);
  const messages = getToasts().filter(({ message }) => message.startsWith('You and a collaborator'));
  assert.deepEqual(messages.map(({ message, count }) => [message, count]), [
    ['You and a collaborator changed the storey of “A” at the same time. Check its placement.', 1],
  ]);
  assert.deepEqual(roomLocations(second.doc, 'A'), { held: ['Level 1', 'Level 2'], records: ['Level 1', 'Level 2'] });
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

    for (const undoLocally of [true, false]) {
      const sender = await joinRoom(STEP, { owner: true, seededRoom });
      apply(sender.modelId, !undoLocally);
      const update = roomYjs.encodeStateAsUpdate(sender.doc);
      leaveRoom();

      const receiver = await joinRoom(STEP, { owner: true, seededRoom });
      apply(receiver.modelId, undoLocally);
      roomYjs.applyUpdate(receiver.doc, update);
      roomYjs.applyUpdate(receiver.doc, update);
      await Promise.resolve();

      assert.deepEqual(roomLocations(receiver.doc, 'A').held, ['Level 0', storey]);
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

it('#14789 the notice leaves room and STEP containment of reused relationship #41 alone', async () => {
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
  roomYjs.applyUpdate(receiver.doc, movedA);
  roomYjs.applyUpdate(receiver.doc, roomYjs.encodeStateAsUpdate(legacy));
  legacy.destroy();
  await Promise.resolve();
  assert.ok(collab.getEntity(receiver.doc, RECORD), 'competing moves leave reused relationship #41 in place');
  roomYjs.applyUpdate(receiver.doc, joinedB);
  await Promise.resolve();
  assert.deepEqual(roomLocations(receiver.doc, 'B'), { held: ['Level 2'], records: ['Level 2'] });
  assert.deepEqual(await stepContainment(receiver.modelId, 'B'), [
    { id: 41, globalId: '0relcon000000000000000', storey: 'Level 2' },
  ]);
  leaveRoom();

  const stale = await joinRoom(solo, { owner: true });
  moveWall(stale.modelId, UPPER);
  const relation = collab.getEntity(stale.doc, RECORD);
  assert.ok(relation);
  const peer = collab.createCollabDoc();
  roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(stale.doc));
  collab.setAttribute(peer, RECORD, 'bsi::ifc::prop::RelatingStructure',
    { 'ifc-lite::entityPath': roomPath(STOREY_GUID[LOWER]) });
  roomYjs.applyUpdate(stale.doc, roomYjs.encodeStateAsUpdate(peer));
  peer.destroy();
  await Promise.resolve();
  assert.equal(collab.getEntity(stale.doc, RECORD), relation);
  assert.deepEqual(roomLocations(stale.doc, 'A'), { held: ['Level 1'], records: ['Level 0'] });
  assert.deepEqual(await stepContainment(stale.modelId, 'A'), [
    { id: 41, globalId: '0relcon000000000000000', storey: 'Level 0' },
  ]);
});
