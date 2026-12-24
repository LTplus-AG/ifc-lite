/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14789: an element of the original file that was moved to another storey stayed where it was for everyone else in
 * the room, and in every file they downloaded.
 */

import 'fake-indexeddb/auto';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { reassignElementsToStoreyInStore } from '@ifc-lite/create';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import { commitStoreyOp } from '@/store/slices/mutation-storey.js';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import { download, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { entityForPath } from './entity-paths.js';

const LOWER = 30, UPPER = 31;
const STOREYS: Record<string, string> = { 'Level 0': '0storey000000000000000', 'Level 1': '1storey000000000000000' };
const WALLS: Record<string, string> = { A: '0wall00000000000000000', B: '1wall00000000000000000', C: '2wall00000000000000000' };
const IDS = { A: 50, B: 51, C: 52 };
const STEP = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);', '#10=IFCCARTESIANPOINT((0.,0.,3.));', '#11=IFCAXIS2PLACEMENT3D(#10,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));',
  '#20=IFCLOCALPLACEMENT($,#6);', '#21=IFCLOCALPLACEMENT($,#11);',
  `#30=IFCBUILDINGSTOREY('${STOREYS['Level 0']}',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);`,
  `#31=IFCBUILDINGSTOREY('${STOREYS['Level 1']}',$,'Level 1',$,$,#21,$,$,.ELEMENT.,3.);`,
  '#60=IFCLOCALPLACEMENT(#20,#6);', '#61=IFCLOCALPLACEMENT(#20,#6);', '#62=IFCLOCALPLACEMENT(#20,#6);',
  ...Object.entries(WALLS).map(([name, guid], i) => `#${50 + i}=IFCWALL('${guid}',$,'${name}',$,$,#${60 + i},$,$,$);`),
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30,#31));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#51,#52),#30);",
]);
const state = () => useViewerStore.getState();

/** The storey of A, B and C in someone's model, in the tree and in the file they download. */
function storeys(model: IfcDataStore): string {
  const file = download(model);
  return Object.entries(WALLS).map(([name, guid]) => {
    const storey = model.spatialHierarchy?.elementToStorey.get(entityForPath(model, roomPath(guid))!);
    const shown = storey === undefined ? 'nowhere' : model.entities.getName(storey);
    assert.equal(file.get(name), shown, `the download has ${name} where the tree does`);
    return shown.at(-1);
  }).join('');
}

/** What a viewer from before this change composes its tree from: the edges of the document and nothing else. */
function olderViewer(doc: RoomDoc): string {
  // Later nodes of a path change its edges, up to the `null` that removes one.
  const edges = new Map<string, Record<string, string | null>>(), gone = new Set<string>();
  for (const { path, children, attributes } of collab.snapshotToIfcx(doc).data) {
    edges.set(path, { ...edges.get(path), ...children });
    if (attributes?.['ifclite::deleted'] === true) gone.add(path);
  }
  const held = [...edges].filter(([path]) => !gone.has(path)).flatMap(([holder, children]) => Object.values(children).map((child) => ({ child, holder })));
  return Object.values(WALLS).map((guid) => {
    const holders = held.filter(({ child }) => child === roomPath(guid)).map(({ holder }) => holder);
    assert.equal(holders.length, 1, 'it is in one place');
    return Object.entries(STOREYS).find(([, storey]) => roomPath(storey) === holders[0])?.[0].at(-1);
  }).join('');
}

afterEach(leaveRoom);

/** The file's owner in a room, and a check of where A, B and C are for everyone else in it. */
async function sharedRoom(shared = STEP) {
  const room = await joinRoom(STEP, { owner: true, shared }), present = room.person();
  const everyone = async (expected: string, when: string) => {
    assert.equal(storeys(await present.now()), expected, `${when}: already in the room`);
    assert.equal(storeys(await room.late()), expected, `${when}: late joiner`);
    assert.equal(olderViewer(room.doc), expected, `${when}: older viewer`);
  };
  return { room, everyone, script: createStoreAdapter(useViewerStore) };
}

describe('elements of the file that move to another storey in a shared room (#14789)', () => {
  it('move for everyone, with an older viewer too, as do undo and redo', async () => {
    const { room, everyone } = await sharedRoom();
    const move = (names: Array<keyof typeof IDS>, from: number, to: number) => recordModellingCommit(useViewerStore, room.modelId,
      (editor, store) => reassignElementsToStoreyInStore(store, editor, names.map((name) => IDS[name]), from, to));
    await everyone('000', 'before');
    move(['A'], LOWER, UPPER); // its record keeps the others, so it gets one of its own
    await everyone('100', 'one of three');
    move(['B', 'C'], LOWER, UPPER); // the record is left with these, and goes along
    await everyone('111', 'the rest');
    state().undo(room.modelId);
    await everyone('100', 'undo');
    state().undo(room.modelId);
    await everyone('000', 'undo of both');
    state().redo(room.modelId);
    await everyone('100', 'redo');
    move(['A'], UPPER, LOWER);
    await everyone('000', 'moved back');
  });

  it('keep a place when their storey is deleted and they move to another, as in undo and redo', async () => {
    const { room, everyone } = await sharedRoom();
    const outcome = commitStoreyOp(useViewerStore, room.modelId, { kind: 'delete', storeyId: LOWER, mode: { kind: 'move', targetStoreyId: UPPER } });
    assert.ok(outcome.ok, outcome.ok ? '' : outcome.reason);
    await everyone('111', 'delete');
    state().undo(room.modelId);
    await everyone('000', 'undo');
    state().redo(room.modelId);
    await everyone('111', 'redo');
  });

  it('keep a place, and the edits are taken back, when deleting their storey fails after it is gone', async () => {
    const { room } = await sharedRoom(), { mirrorEntityRemove, mirrorAttributeEdit } = state(), sent: string[] = [];
    useViewerStore.setState({
      mirrorEntityRemove: (modelId, id) => {
        mirrorEntityRemove(modelId, id);
        if (id === LOWER) throw new Error('the room refused');
      },
      mirrorAttributeEdit: (modelId, id, name, value) => {
        sent.push(`${id} ${name}`);
        return mirrorAttributeEdit(modelId, id, name, value);
      },
    });
    const outcome = commitStoreyOp(useViewerStore, room.modelId, { kind: 'delete', storeyId: LOWER, mode: { kind: 'move', targetStoreyId: UPPER } });
    assert.equal(outcome.ok, false);
    assert.equal(olderViewer(room.doc), '111');
    const edits = sent.slice(0, sent.length / 2);
    assert.ok(edits.length > 0);
    assert.deepEqual(sent.slice(edits.length), edits.reverse(), 'each edit is taken back');
  });

  it('come back to their storey, and move, when a delete from before the share is undone', async () => {
    const { room, everyone } = await sharedRoom(STEP.split('\n').filter((line) => !line.startsWith('#50=')).join('\n').replace('(#50,#51,#52)', '(#51,#52)'));
    const { mirrorEntityRemove } = state();
    assert.equal(collab.getEntity(room.doc, roomPath(WALLS.A)), undefined);
    useViewerStore.setState({ mirrorEntityRemove: () => {} }); // no room yet
    state().removeEntity(room.modelId, IDS.A);
    useViewerStore.setState({ mirrorEntityRemove });
    // The room has the record of the storey since this move, without the wall it does not know.
    recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.B], LOWER, UPPER));
    state().undo(room.modelId);
    state().undo(room.modelId);
    assert.ok(collab.entityToJSON(collab.getEntity(room.doc, roomPath(WALLS.A))!).meta?.createdAt, 'the room has it as new');
    await everyone('000', 'back');
    recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, UPPER));
    await everyone('100', 'moved');
  });

  it('move when a script writes the records itself', async () => {
    const { room, everyone, script } = await sharedRoom();
    script.setPositionalAttribute({ modelId: room.modelId, expressId: 41 }, 5, `#${UPPER}`);
    await everyone('111', 'the record names another storey');
    script.setPositionalAttribute({ modelId: room.modelId, expressId: 41 }, 4, ['#50', '#51']);
    script.addEntity(room.modelId, { type: 'IfcRelContainedInSpatialStructure', attributes: ['1relcon000000000000000', null, null, null, ['#52'], `#${LOWER}`] });
    await everyone('110', 'a record of its own');
  });

  it('are not looked for when an element is added, which has no place to leave', async () => {
    const { room, everyone, script } = await sharedRoom(), entities = room.doc.getMap('entities');
    const each = entities.forEach.bind(entities);
    let scans = 0;
    entities.forEach = (visit) => { scans += 1; each(visit); };
    const mesher = installScriptedMesher();
    try {
      script.addWall(room.modelId, UPPER, { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 3, Name: 'Added' });
      assert.equal(scans, 0);
      await settleRemesh();
    } finally {
      mesher.restore();
      entities.forEach = each;
    }
    await everyone('000', 'the others stay');
  });
});
