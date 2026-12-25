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
import { download, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { entityForPath } from './entity-paths.js';
import { liveCollabAttempt } from './session-attempt.js';

const LOWER = 30, UPPER = 31, TOP = 32;
const STOREYS: Record<string, string> = {
  'Level 0': '0storey000000000000000',
  'Level 1': '1storey000000000000000',
  'Level 2': '2storey000000000000000',
};
const STOREY_GUID: Readonly<Record<number, string>> = { [LOWER]: STOREYS['Level 0'], [UPPER]: STOREYS['Level 1'], [TOP]: STOREYS['Level 2'] };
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
  '#60=IFCLOCALPLACEMENT(#20,#6);', '#61=IFCLOCALPLACEMENT(#20,#6);', '#62=IFCLOCALPLACEMENT(#20,#6);',
  ...Object.entries(WALLS).map(([name, guid], i) => `#${50 + i}=IFCWALL('${guid}',$,'${name}',$,$,#${60 + i},$,$,$);`),
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30,#31,#32));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#51,#52),#30);",
]);
const state = () => useViewerStore.getState();

/** The storey of A, B and C in someone's model, in the tree and in the file they download; `-` for one that has none. */
function storeys(model: IfcDataStore): string {
  const file = download(model), everything = download(model, { everything: true });
  return Object.entries(WALLS).map(([name, guid]) => {
    const id = entityForPath(model, roomPath(guid));
    assert.ok(id !== null && file.has(name) && everything.has(name), `${name} is in the model`);
    const storey = model.spatialHierarchy?.elementToStorey.get(id), shown = storey === undefined ? undefined : model.entities.getName(storey);
    assert.equal(file.get(name), shown, `the download has ${name} where the tree does`);
    return shown?.at(-1) ?? '-';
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
    assert.ok(edges.has(roomPath(guid)) && !gone.has(roomPath(guid)), 'it is in the model');
    assert.ok(holders.length < 2, 'it is in one place at most');
    if (holders.length === 0) return '-';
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

const RECORD = roomPath('ifc-lite-ref-41'), LISTED = 'bsi::ifc::prop::RelatedElements';

/**
 * Someone else moves a wall to another storey, in their own copy of the room; `withRecord`: with the list of
 * the record it leaves, as the viewer does.
 */
function peerMoves(doc: RoomDoc, name: string, { from = LOWER, to = UPPER, withRecord = false } = {}): void {
  const theirs: RoomDoc = collab.createCollabDoc(), wall = roomPath(WALLS[name]);
  const fromPath = roomPath(STOREY_GUID[from]), toPath = roomPath(STOREY_GUID[to]);
  roomYjs.applyUpdate(theirs, roomYjs.encodeStateAsUpdate(doc));
  const storey = collab.getEntity(theirs, fromPath);
  const held = Object.entries((storey && collab.entityToJSON(storey).children) ?? {}).find(([, child]) => child === wall);
  theirs.transact(() => {
    collab.setChild(theirs, toPath, wall, wall);
    if (held) collab.removeChild(theirs, fromPath, held[0]);
    if (!withRecord) return;
    const listed = collab.entityToJSON(collab.getEntity(theirs, RECORD)!).attributes?.[LISTED] as unknown[];
    const left = listed.filter((item) => !JSON.stringify(item).includes(wall));
    assert.equal(left.length, listed.length - 1, 'the record of the lower storey had it');
    collab.setAttribute(theirs, RECORD, LISTED, left);
  });
  roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(theirs));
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

  it('stay, and what was sent is taken back, when deleting their storey fails after it is gone', async () => {
    const { room, everyone } = await sharedRoom(), { mirrorEntityRemove } = state();
    const inRoom = () => [...Object.values(STOREYS), ...Object.values(WALLS)].map((guid) => collab.entityToJSON(collab.getEntity(room.doc, roomPath(guid))!));
    const before = inRoom();
    let refused = 0;
    useViewerStore.setState({
      mirrorEntityRemove: (modelId, id) => {
        mirrorEntityRemove(modelId, id);
        if (id === LOWER) { refused += 1; throw new Error('the room refused'); }
      },
    });
    const outcome = commitStoreyOp(useViewerStore, room.modelId, { kind: 'delete', storeyId: LOWER, mode: { kind: 'move', targetStoreyId: UPPER } });
    useViewerStore.setState({ mirrorEntityRemove });
    assert.equal(outcome.ok, false);
    assert.equal(refused, 1, 'the room refused removing the storey');
    await everyone('000', 'as before');
    assert.deepEqual(inRoom(), before);
    assert.equal(collab.getEntity(room.doc, RECORD), undefined, 'the record came with the edit, and leaves with it');
    const view = state().mutationViews.get(room.modelId)!;
    assert.equal(view.isDeleted(LOWER), false);
    assert.equal(view.getPositionalMutationsForEntity(41)?.size ?? 0, 0, 'the file of the owner is as before');
  });

  it('stay, and nothing is brought back, when deleting their storey fails before anything is gone', async () => {
    const { room, everyone } = await sharedRoom(), { mirrorAttributeEdit, mirrorEntityRestore } = state(), restored: number[] = [];
    // The room has the record of the storey since this move, so the delete sends an edit of it.
    recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, UPPER));
    state().undo(room.modelId);
    let refused = 0;
    useViewerStore.setState({
      mirrorAttributeEdit: (modelId, id, name, value) => {
        if (id === 41) { refused += 1; return false; }
        return mirrorAttributeEdit(modelId, id, name, value);
      },
      mirrorEntityRestore: (modelId, id, meshes) => { restored.push(id); return mirrorEntityRestore(modelId, id, meshes); },
    });
    const outcome = commitStoreyOp(useViewerStore, room.modelId, { kind: 'delete', storeyId: LOWER, mode: { kind: 'move', targetStoreyId: UPPER } });
    useViewerStore.setState({ mirrorAttributeEdit, mirrorEntityRestore });
    assert.equal(outcome.ok, false);
    assert.equal(refused, 1, 'the room refused the edit');
    assert.deepEqual(restored, []);
    await everyone('000', 'as before');
  });

  it('stay where they are when an undo fails and is taken back, and move with the next one', async () => {
    const { room, everyone } = await sharedRoom(), { mirrorEntityRestore } = state();
    const outcome = commitStoreyOp(useViewerStore, room.modelId, { kind: 'delete', storeyId: LOWER, mode: { kind: 'move', targetStoreyId: UPPER } });
    assert.ok(outcome.ok, outcome.ok ? '' : outcome.reason);
    let refused = 0;
    useViewerStore.setState({ mirrorEntityRestore: () => { refused += 1; throw new Error('the room refused'); } });
    state().undo(room.modelId);
    useViewerStore.setState({ mirrorEntityRestore });
    assert.ok(refused > 0, 'the undo failed');
    assert.ok(state().canUndo(room.modelId), 'it is there to try again');
    await everyone('111', 'as before the undo');
    state().undo(room.modelId);
    await everyone('000', 'undo');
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

  it('stay where someone else put them when an earlier edit is undone', async () => {
    const { room, everyone } = await sharedRoom();
    recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, UPPER));
    peerMoves(room.doc, 'B');
    await everyone('110', 'both moved');
    state().undo(room.modelId);
    await everyone('010', 'undo');
    state().redo(room.modelId);
    await everyone('110', 'redo');
    peerMoves(room.doc, 'A', { from: UPPER, to: TOP });
    await everyone('210', 'peer moved A further');
    state().undo(room.modelId);
    await everyone('210', 'undo leaves A where peer put it');
    state().redo(room.modelId);
    await everyone('210', 'redo leaves A where peer put it');
  });

  it('stay where someone else put them, with the record of the storey they left', async () => {
    const { room, everyone } = await sharedRoom();
    recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, UPPER));
    peerMoves(room.doc, 'B', { withRecord: true });
    await everyone('110', 'both moved');
    // The step wrote the record that they changed since, so it is not there to undo (#14700).
    state().undo(room.modelId);
    await everyone('110', 'undo');
  });

  it('are in one place when someone else moved one while its storey was deleted', async () => {
    const { room, everyone, script } = await sharedRoom();
    assert.ok(script.removeEntity({ modelId: room.modelId, expressId: LOWER }));
    peerMoves(room.doc, 'B');
    state().undo(room.modelId);
    await everyone('010', 'the storey is back');
  });

  it('stay where someone else put them when a delete from before the share is undone', async () => {
    const { room, everyone } = await sharedRoom(STEP.split('\n').filter((line) => !line.startsWith('#50=')).join('\n').replace('(#50,#51,#52)', '(#51,#52)'));
    const { mirrorEntityRemove } = state();
    useViewerStore.setState({ mirrorEntityRemove: () => {} }); // no room yet
    state().removeEntity(room.modelId, IDS.A);
    useViewerStore.setState({ mirrorEntityRemove });
    peerMoves(room.doc, 'B');
    state().undo(room.modelId);
    await everyone('010', 'back');
  });

  it('are in no storey, and in the model, between two edits that move one', async () => {
    const { room, everyone } = await sharedRoom();
    recordModellingCommit(useViewerStore, room.modelId, (editor) => editor.setPositionalAttribute(41, 4, ['#50', '#51']));
    await everyone('00-', 'taken off its record');
    recordModellingCommit(useViewerStore, room.modelId, (editor) =>
      editor.addEntity('IfcRelContainedInSpatialStructure', ['1relcon000000000000000', null, null, null, ['#52'], `#${UPPER}`]));
    await everyone('001', 'on a new one');
    state().undo(room.modelId);
    await everyone('00-', 'undo');
    state().undo(room.modelId);
    await everyone('000', 'undo of both');
    state().redo(room.modelId);
    state().redo(room.modelId);
    await everyone('001', 'redo of both');
  });

  it('leave their storey when a script removes the record', async () => {
    const { room, everyone, script } = await sharedRoom();
    assert.ok(script.removeEntity({ modelId: room.modelId, expressId: 41 }));
    await everyone('---', 'removed');
    state().undo(room.modelId);
    await everyone('000', 'undo');
  });

  it('move when a script writes the records itself', async () => {
    const { room, everyone, script } = await sharedRoom();
    script.setPositionalAttribute({ modelId: room.modelId, expressId: 41 }, 5, `#${UPPER}`);
    await everyone('111', 'the record names another storey');
    script.setPositionalAttribute({ modelId: room.modelId, expressId: 41 }, 4, ['#50', '#51']);
    script.addEntity(room.modelId, { type: 'IfcRelContainedInSpatialStructure', attributes: ['1relcon000000000000000', null, null, null, ['#52'], `#${LOWER}`] });
    await everyone('110', 'a record of its own');
  });

  it('stay where they are when an undo fails while moving edges, and move with the next one', async () => {
    const { room, everyone } = await sharedRoom();
    recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, UPPER));
    await everyone('100', 'moved');
    const tree = liveCollabAttempt()?.apis?.tree;
    assert.ok(tree, 'room tree API is available');
    const { setChild } = tree;
    let refused = 0;
    tree.setChild = (...args) => {
      if (refused === 0) { refused += 1; throw new Error('the room refused the edge'); }
      return setChild(...args);
    };
    try { state().undo(room.modelId); }
    finally { tree.setChild = setChild; }
    assert.equal(refused, 1, 'moving the edge failed');
    assert.equal(state().canUndo(room.modelId), true, 'the undo step is still there');
    await everyone('100', 'as before the failed undo');
    const listed = collab.entityToJSON(collab.getEntity(room.doc, RECORD)!).attributes?.[LISTED] as unknown[];
    assert.ok(!JSON.stringify(listed).includes(roomPath(WALLS.A)), 'the record in the room still leaves A out');
    assert.deepEqual(state().mutationViews.get(room.modelId)!.getPositionalMutationsForEntity(41)?.get(4), ['#51', '#52']);
    state().undo(room.modelId);
    await everyone('000', 'next undo moves A back');
  });

  it('stay in their storeys when an undo sees two holders, and a new move repairs the double place', async () => {
    const { room, everyone } = await sharedRoom();
    recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, UPPER));
    // Simulate a concurrent move that also hung A on Level 2.
    collab.setChild(room.doc, roomPath(STOREYS['Level 2']), roomPath(WALLS.A), roomPath(WALLS.A));
    state().undo(room.modelId);
    const hasA = (storey: string) => Object.values(collab.entityToJSON(collab.getEntity(room.doc, roomPath(storey))!).children).includes(roomPath(WALLS.A));
    assert.equal(hasA(STOREYS['Level 0']), false, 'undo holds back instead of adding a third edge or leaving only one');
    assert.equal(hasA(STOREYS['Level 1']), true);
    assert.equal(hasA(STOREYS['Level 2']), true);
    // A new move by a user repairs the double place, removing every other holder.
    recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, TOP));
    await everyone('200', 'repaired by a new move');
  });

  it('write the target edge anew on a move, surviving a concurrent removal of the older edge in both orders', async () => {
    const { room } = await sharedRoom();
    recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, UPPER));
    collab.setChild(room.doc, roomPath(STOREYS['Level 2']), roomPath(WALLS.A), roomPath(WALLS.A));
    const cleaner: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(cleaner, roomYjs.encodeStateAsUpdate(room.doc));
    collab.removeChild(cleaner, roomPath(STOREYS['Level 2']), roomPath(WALLS.A));
    recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], UPPER, TOP));
    const moveUpdate = roomYjs.encodeStateAsUpdate(room.doc), cleanUpdate = roomYjs.encodeStateAsUpdate(cleaner);
    for (const [label, updates] of [['move then clean', [moveUpdate, cleanUpdate]], ['clean then move', [cleanUpdate, moveUpdate]]] as const) {
      const merged: RoomDoc = collab.createCollabDoc();
      for (const update of updates) roomYjs.applyUpdate(merged, update);
      assert.equal(olderViewer(merged), '200', label);
    }
  });

  it('leave nothing moved when a script attribute edit is refused by the room', async () => {
    const { room, everyone, script } = await sharedRoom(), { mirrorAttributeEdit } = state();
    // Materialize #41 in the room, then undo back to Level 0.
    recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, UPPER));
    state().undo(room.modelId);
    let refused = 0;
    useViewerStore.setState({
      mirrorAttributeEdit: (modelId, id, name, value) => {
        if (id === 41) { refused += 1; return false; }
        return mirrorAttributeEdit(modelId, id, name, value);
      },
    });
    try {
      assert.throws(() => script.setPositionalAttribute({ modelId: room.modelId, expressId: 41 }, 5, `#${UPPER}`));
    } finally {
      useViewerStore.setState({ mirrorAttributeEdit });
    }
    assert.equal(refused, 1, 'the room refused the record edit');
    await everyone('000', 'edges stayed on Level 0');
    assert.deepEqual(collab.entityToJSON(collab.getEntity(room.doc, RECORD)!).attributes?.['bsi::ifc::prop::RelatingStructure'],
      { 'ifc-lite::entityPath': roomPath(STOREYS['Level 0']) });
    assert.equal(state().mutationViews.get(room.modelId)!.getPositionalMutationsForEntity(41)?.get(5), undefined, 'local overlay rolled back');
    // Same atomicity when the attribute write succeeds and moving the edge throws.
    const tree = liveCollabAttempt()?.apis?.tree;
    assert.ok(tree, 'room tree API is available');
    const { setChild } = tree;
    let edgeFailed = 0;
    tree.setChild = (...args) => {
      if (edgeFailed === 0) { edgeFailed += 1; throw new Error('the room refused the edge'); }
      return setChild(...args);
    };
    try {
      assert.throws(() => script.setPositionalAttribute({ modelId: room.modelId, expressId: 41 }, 5, `#${UPPER}`));
    } finally {
      tree.setChild = setChild;
    }
    assert.equal(edgeFailed, 1);
    await everyone('000', 'rolled back after edge throw');
    assert.deepEqual(collab.entityToJSON(collab.getEntity(room.doc, RECORD)!).attributes?.['bsi::ifc::prop::RelatingStructure'],
      { 'ifc-lite::entityPath': roomPath(STOREYS['Level 0']) });
    assert.equal(state().mutationViews.get(room.modelId)!.getPositionalMutationsForEntity(41)?.get(5), undefined);
  });

  it('roll back the local overlay on a script preflight error or first-materialization refusal', async () => {
    const { room, everyone, script } = await sharedRoom(), { mirrorAttributeEdit } = state();
    assert.throws(() => script.setPositionalAttribute({ modelId: room.modelId, expressId: 41 }, 5, '#999'), /refers to #999/);
    const view = state().mutationViews.get(room.modelId)!;
    assert.equal(view.getPositionalMutationsForEntity(41)?.get(5), undefined, 'preflight refusal leaves no local slot');
    assert.equal(view.getMutations().length, 0, 'preflight refusal leaves no local mutation');
    assert.equal(collab.getEntity(room.doc, RECORD), undefined);
    await everyone('000', 'after preflight error');
    // Refuse #41.RelatingStructure on its very first materialization.
    let refused = 0;
    useViewerStore.setState({
      mirrorAttributeEdit: (modelId, id, name, value) => {
        if (id === 41 && name === 'bsi::ifc::prop::RelatingStructure') { refused += 1; return false; }
        return mirrorAttributeEdit(modelId, id, name, value);
      },
    });
    try {
      assert.throws(() => script.setPositionalAttribute({ modelId: room.modelId, expressId: 41 }, 5, `#${UPPER}`));
    } finally {
      useViewerStore.setState({ mirrorAttributeEdit });
    }
    assert.equal(refused, 1, 'first materialization was refused');
    assert.equal(collab.getEntity(room.doc, RECORD), undefined, 'no shell left behind');
    assert.equal(view.getPositionalMutationsForEntity(41)?.get(5), undefined, 'local overlay rolled back');
    await everyone('000', 'after first-materialization refusal');
  });

  it('keep unplaced elements in the model and download when restoring them fails midway', async () => {
    const { room, everyone, script } = await sharedRoom();
    script.setPositionalAttribute({ modelId: room.modelId, expressId: 41 }, 4, ['#50']);
    await everyone('0--', 'B and C unplaced');
    const tree = liveCollabAttempt()?.apis?.tree;
    assert.ok(tree, 'room tree API is available');
    const { setChild } = tree;
    let calls = 0;
    tree.setChild = (...args) => {
      if (++calls === 2) throw new Error('the room refused the second edge');
      return setChild(...args);
    };
    try {
      assert.throws(() => script.setPositionalAttribute({ modelId: room.modelId, expressId: 41 }, 4, ['#50', '#51', '#52']));
    } finally {
      tree.setChild = setChild;
    }
    assert.ok(calls >= 3, 'placed first, failed second, displaced first on rollback');
    assert.deepEqual(state().mutationViews.get(room.modelId)!.getPositionalMutationsForEntity(41)?.get(4), ['#50']);
    await everyone('0--', 'B and C stay unplaced, in the model and in every download');
  });

  it('roll back a failed script addEntity when mirrorEntityCreate registers then throws', async () => {
    const { room, everyone, script } = await sharedRoom(), { mirrorEntityCreate } = state();
    script.setPositionalAttribute({ modelId: room.modelId, expressId: 41 }, 4, ['#50', '#51']);
    await everyone('00-', 'C unplaced');
    const newGuid = '1relcon000000000000000';
    let refused = 0;
    useViewerStore.setState({
      mirrorEntityCreate: (...args) => {
        mirrorEntityCreate(...args);
        refused += 1;
        throw new Error('the room refused create');
      },
    });
    try {
      assert.throws(() => script.addEntity(room.modelId, {
        type: 'IfcRelContainedInSpatialStructure',
        attributes: [newGuid, null, null, null, ['#52'], `#${UPPER}`],
      }));
    } finally {
      useViewerStore.setState({ mirrorEntityCreate });
    }
    assert.equal(refused, 1);
    assert.equal(collab.getEntity(room.doc, roomPath(newGuid)), undefined, 'room record removed');
    assert.equal(entityForPath(state().models.get(room.modelId)!.ifcDataStore!, roomPath(newGuid)), null, 'path unregistered');
    assert.equal(state().mutationViews.get(room.modelId)!.getNewEntities().length, 0, 'local entity rolled back');
    await everyone('00-', 'edges untouched');
  });

  it('roll back a joined viewer removing a reconstructed base record on tree or remove failure', async () => {
    const room = await joinRoom(STEP, {
      beforeJoin: (doc) => collab.createEntity(doc, RECORD, {
        ifcClass: 'IfcRelContainedInSpatialStructure',
        attributes: {
          'bsi::ifc::class': { code: 'IfcRelContainedInSpatialStructure' },
          'bsi::ifc::prop::RelatedElements': Object.values(WALLS).map((guid) => ({ 'ifc-lite::entityPath': roomPath(guid) })),
          'bsi::ifc::prop::RelatingStructure': { 'ifc-lite::entityPath': roomPath(STOREYS['Level 0']) },
        },
      }),
    });
    const present = room.person(), script = createStoreAdapter(useViewerStore);
    const everyone = async (expected: string, when: string) => {
      assert.equal(storeys(await present.now()), expected, `${when}: already in the room`);
      assert.equal(storeys(await room.late()), expected, `${when}: late joiner`);
      assert.equal(olderViewer(room.doc), expected, `${when}: older viewer`);
    };
    const modelStore = state().models.get(room.modelId)!.ifcDataStore!;
    const relId = entityForPath(modelStore, RECORD);
    assert.ok(relId !== null, 'reconstructed base record has a local id');
    const view = state().mutationViews.get(room.modelId)!;
    const { mirrorEntityRemove } = state(), tree = liveCollabAttempt()?.apis?.tree;
    assert.ok(tree, 'room tree API is available');
    const { setChild } = tree;

    // 1. Tree move throws before mirrorEntityRemove.
    let treeFailed = 0;
    tree.setChild = (...args) => {
      if (treeFailed === 0) { treeFailed += 1; throw new Error('tree refused'); }
      return setChild(...args);
    };
    try { assert.throws(() => script.removeEntity({ modelId: room.modelId, expressId: relId })); }
    finally { tree.setChild = setChild; }
    assert.equal(treeFailed, 1);
    assert.equal(view.isDeleted(relId), false, 'local tombstone rolled back after tree throw');
    assert.equal(state().canUndo(room.modelId), false, 'no undo history recorded after tree throw');
    assert.ok(collab.getEntity(room.doc, RECORD), 'room record still live');
    await everyone('000', 'after tree throw');

    // 2. mirrorEntityRemove throws before deleting the room record.
    let preFailed = 0;
    useViewerStore.setState({ mirrorEntityRemove: () => { preFailed += 1; throw new Error('remove refused before delete'); } });
    try { assert.throws(() => script.removeEntity({ modelId: room.modelId, expressId: relId })); }
    finally { useViewerStore.setState({ mirrorEntityRemove }); }
    assert.equal(preFailed, 1);
    assert.equal(view.isDeleted(relId), false, 'local tombstone rolled back after pre-delete throw');
    assert.equal(state().canUndo(room.modelId), false, 'no undo history recorded after pre-delete throw');
    assert.ok(collab.getEntity(room.doc, RECORD), 'room record still live');
    await everyone('000', 'after pre-delete throw');

    // 3. mirrorEntityRemove deletes the room record, then throws.
    let postFailed = 0;
    useViewerStore.setState({
      mirrorEntityRemove: (modelId, id) => {
        mirrorEntityRemove(modelId, id);
        postFailed += 1;
        throw new Error('remove refused after delete');
      },
    });
    try { assert.throws(() => script.removeEntity({ modelId: room.modelId, expressId: relId })); }
    finally { useViewerStore.setState({ mirrorEntityRemove }); }
    assert.equal(postFailed, 1);
    assert.equal(view.isDeleted(relId), false, 'local tombstone rolled back after post-delete throw');
    assert.equal(state().canUndo(room.modelId), false, 'no undo history recorded after post-delete throw');
    assert.ok(collab.getEntity(room.doc, RECORD), 'room record restored');
    await everyone('000', 'after post-delete throw');

    // 4. Clean removal succeeds.
    assert.equal(script.removeEntity({ modelId: room.modelId, expressId: relId }), true);
    assert.equal(collab.getEntity(room.doc, RECORD), undefined);
    await everyone('---', 'removed cleanly');
  });

  it('keep walls in their storey when a joined participant adds, removes, undoes or redoes an assembly or nesting', async () => {
    const room = await joinRoom(STEP);
    const present = room.person(), script = createStoreAdapter(useViewerStore);
    const everyone = async (expected: string, when: string) => {
      assert.equal(storeys(await present.now()), expected, `${when}: already in the room`);
      assert.equal(storeys(await room.late()), expected, `${when}: late joiner`);
      assert.equal(olderViewer(room.doc), expected, `${when}: older viewer`);
    };
    const modelStore = state().models.get(room.modelId)!.ifcDataStore!;
    const wallA = entityForPath(modelStore, roomPath(WALLS.A))!;
    const wallB = entityForPath(modelStore, roomPath(WALLS.B))!;
    const assemGuid = '0assem000000000000000';
    const assembly = script.addEntity(room.modelId, {
      type: 'IfcElementAssembly',
      attributes: [assemGuid, null, 'Assembly', null, null, null, null, null, null, '.USERDEFINED.'],
    });
    const agg = script.addEntity(room.modelId, {
      type: 'IfcRelAggregates',
      attributes: ['0relassem0000000000000', null, null, null, `#${assembly.expressId}`, [`#${wallA}`]],
    });
    await everyone('000', 'assembly around A keeps A in its storey');

    const nestId = recordModellingCommit(useViewerStore, room.modelId, (editor) => editor.addEntity('IfcRelNests', [
      '0relnest00000000000000', null, null, null, `#${assembly.expressId}`, [`#${wallB}`],
    ]).expressId);
    await everyone('000', 'nesting around B keeps B in its storey');

    assert.equal(state().canUndo(room.modelId), true);
    state().undo(room.modelId);
    await everyone('000', 'undoing nesting keeps B in its storey');
    assert.equal(state().canRedo(room.modelId), true);
    state().redo(room.modelId);
    await everyone('000', 'redoing nesting keeps B in its storey');

    assert.equal(script.removeEntity(agg), true);
    await everyone('000', 'removing assembly keeps A in its storey');
    assert.equal(state().canUndo(room.modelId), true);
    state().undo(room.modelId);
    await everyone('000', 'undoing assembly removal keeps A in its storey');
    assert.equal(state().canRedo(room.modelId), true);
    state().redo(room.modelId);
    await everyone('000', 'redoing assembly removal keeps A in its storey');

    assert.equal(script.removeEntity({ modelId: room.modelId, expressId: nestId }), true);
    await everyone('000', 'removing nesting keeps B in its storey');
  });

  it('read hydrated room containment records through getEntitiesByType and respect view edits', async () => {
    const room = await joinRoom(STEP, {
      beforeJoin: (doc) => collab.createEntity(doc, RECORD, {
        ifcClass: 'IfcRelContainedInSpatialStructure',
        attributes: {
          'bsi::ifc::class': { code: 'IfcRelContainedInSpatialStructure' },
          'bsi::ifc::prop::RelatedElements': Object.values(WALLS).map((guid) => ({ 'ifc-lite::entityPath': roomPath(guid) })),
          'bsi::ifc::prop::RelatingStructure': { 'ifc-lite::entityPath': roomPath(STOREYS['Level 0']) },
        },
      }),
    });
    const present = room.person(), script = createStoreAdapter(useViewerStore);
    const everyone = async (expected: string, when: string) => {
      assert.equal(storeys(await present.now()), expected, `${when}: already in the room`);
      assert.equal(storeys(await room.late()), expected, `${when}: late joiner`);
      assert.equal(olderViewer(room.doc), expected, `${when}: older viewer`);
    };
    const modelStore = state().models.get(room.modelId)!.ifcDataStore!;
    const relId = entityForPath(modelStore, RECORD)!;
    const wallA = entityForPath(modelStore, roomPath(WALLS.A))!;
    const wallB = entityForPath(modelStore, roomPath(WALLS.B))!;
    const wallC = entityForPath(modelStore, roomPath(WALLS.C))!;
    const assemGuid = '1assem000000000000000';
    const assembly = script.addEntity(room.modelId, {
      type: 'IfcElementAssembly',
      attributes: [assemGuid, null, 'Assembly', null, null, null, null, null, null, '.USERDEFINED.'],
    });
    const agg = script.addEntity(room.modelId, {
      type: 'IfcRelAggregates',
      attributes: ['1relassem0000000000000', null, null, null, `#${assembly.expressId}`, [`#${wallA}`]],
    });
    await everyone('000', 'hydrated containment record keeps A in its storey');
    assert.equal(script.removeEntity(agg), true);
    await everyone('000', 'removing assembly still keeps A in its storey');

    // Editing the hydrated containment record to drop A removes A's containment in the view;
    // adding an assembly afterwards moves the now-unplaced A under the assembly.
    script.setPositionalAttribute({ modelId: room.modelId, expressId: relId }, 4, [`#${wallB}`, `#${wallC}`]);
    await everyone('-00', 'editing hydrated containment record unplaces A');
    script.addEntity(room.modelId, {
      type: 'IfcRelAggregates',
      attributes: ['2relassem0000000000000', null, null, null, `#${assembly.expressId}`, [`#${wallA}`]],
    });
    const assemChildren = collab.entityToJSON(collab.getEntity(room.doc, roomPath(assemGuid))!).children ?? {};
    assert.ok(Object.values(assemChildren).includes(roomPath(WALLS.A)), 'unplaced A moves under the assembly once containment was edited away');
  });

  for (const kind of ['IfcRelAggregates', 'IfcRelNests'] as const) {
    it(`reparent, drop, delete, undo and redo a hydrated ${kind} from a storey to a wall`, async () => {
      const unplacedA = STEP.replace('(#50,#51,#52)', '(#51,#52)');
      const relPath = roomPath(`ifc-lite-ref-${kind.toLowerCase()}`);
      const room = await joinRoom(unplacedA, {
        beforeJoin: (doc) => {
          collab.setChild(doc, roomPath(STOREYS['Level 0']), roomPath(WALLS.A), roomPath(WALLS.A));
          collab.createEntity(doc, relPath, {
            ifcClass: kind,
            attributes: {
              'bsi::ifc::class': { code: kind },
              'bsi::ifc::prop::RelatingObject': { 'ifc-lite::entityPath': roomPath(STOREYS['Level 0']) },
              'bsi::ifc::prop::RelatedObjects': [{ 'ifc-lite::entityPath': roomPath(WALLS.A) }],
            },
          });
        },
      });
      const present = room.person(), script = createStoreAdapter(useViewerStore);
      const everyone = async (expected: string, when: string) => {
        assert.equal(storeys(await present.now()), expected, `${when}: already in the room`);
        assert.equal(storeys(await room.late()), expected, `${when}: late joiner`);
        assert.equal(olderViewer(room.doc), expected, `${when}: older viewer`);
      };
      const modelStore = state().models.get(room.modelId)!.ifcDataStore!;
      const relId = entityForPath(modelStore, relPath)!;
      const level0Id = entityForPath(modelStore, roomPath(STOREYS['Level 0']))!;
      const level1Id = entityForPath(modelStore, roomPath(STOREYS['Level 1']))!;
      await everyone('000', `${kind}: initial`);

      // Reparent RelatingObject (slot 4) from Level 0 to Level 1, then back, with undo/redo.
      script.setPositionalAttribute({ modelId: room.modelId, expressId: relId }, 4, `#${level1Id}`);
      await everyone('100', `${kind}: reparented to Level 1`);
      recordModellingCommit(useViewerStore, room.modelId, (editor) => editor.setPositionalAttribute(relId, 4, `#${level0Id}`));
      await everyone('000', `${kind}: reparented back to Level 0`);
      assert.equal(state().canUndo(room.modelId), true);
      state().undo(room.modelId);
      await everyone('100', `${kind}: undo reparent`);
      assert.equal(state().canRedo(room.modelId), true);
      state().redo(room.modelId);
      await everyone('000', `${kind}: redo reparent`);

      // Drop A from RelatedObjects (slot 5), with undo/redo.
      recordModellingCommit(useViewerStore, room.modelId, (editor) => editor.setPositionalAttribute(relId, 5, []));
      await everyone('-00', `${kind}: dropped A`);
      assert.equal(state().canUndo(room.modelId), true);
      state().undo(room.modelId);
      await everyone('000', `${kind}: undo drop`);
      assert.equal(state().canRedo(room.modelId), true);
      state().redo(room.modelId);
      await everyone('-00', `${kind}: redo drop`);
      assert.equal(state().canUndo(room.modelId), true);
      state().undo(room.modelId);
      await everyone('000', `${kind}: restored before delete`);

      // Delete the hydrated base relation, with undo/redo.
      assert.equal(script.removeEntity({ modelId: room.modelId, expressId: relId }), true);
      await everyone('-00', `${kind}: deleted`);
      assert.equal(state().canUndo(room.modelId), true);
      state().undo(room.modelId);
      await everyone('000', `${kind}: undo delete`);
      assert.equal(state().canRedo(room.modelId), true);
      state().redo(room.modelId);
      await everyone('-00', `${kind}: redo delete`);
    });
  }

  it('place an element on a new user move even when a peer already removed its old edge', async () => {
    const { room, everyone } = await sharedRoom();
    const lowerPath = roomPath(STOREYS['Level 0']), wallC = roomPath(WALLS.C);
    const held = Object.entries(collab.entityToJSON(collab.getEntity(room.doc, lowerPath)!).children ?? {})
      .find(([, child]) => child === wallC);
    assert.ok(held, 'C starts under Level 0');
    room.doc.transact(() => {
      collab.setChild(room.doc, lowerPath, held[0], lowerPath);
      collab.removeChild(room.doc, lowerPath, held[0]);
    });
    await everyone('00-', 'peer unplaced C');

    recordModellingCommit(useViewerStore, room.modelId,
      (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.C], LOWER, UPPER));
    await everyone('001', 'new move places C on Level 1');
  });

  it('mirror leftover view placement when rollback after a failed undo tree move is only partial', async () => {
    const { room, everyone } = await sharedRoom();
    recordModellingCommit(useViewerStore, room.modelId,
      (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, UPPER));
    await everyone('100', 'A moved to Level 1');

    const tree = liveCollabAttempt()?.apis?.tree;
    assert.ok(tree, 'room tree API is available');
    const view = state().mutationViews.get(room.modelId)!;
    const rel = view.getNewEntities().find((entity) => entity.type.toUpperCase() === 'IFCRELCONTAINEDINSPATIALSTRUCTURE');
    assert.ok(rel, 'move created a containment relation');
    const { setChild } = tree, restoreNewEntity = view.restoreNewEntity.bind(view);
    let edgeFails = 0, restoreFails = 0;
    tree.setChild = (...args) => {
      if (edgeFails === 0) { edgeFails += 1; throw new Error('tree refused once'); }
      return setChild(...args);
    };
    view.restoreNewEntity = (entity) => {
      if (entity.expressId === rel.expressId && restoreFails === 0) { restoreFails += 1; throw new Error('cannot restore new relation'); }
      return restoreNewEntity(entity);
    };
    try {
      state().undo(room.modelId);
    } finally {
      tree.setChild = setChild;
      view.restoreNewEntity = restoreNewEntity;
    }
    assert.equal(edgeFails, 1);
    assert.equal(restoreFails, 1);
    assert.equal(view.getNewEntity(rel.expressId), null, 'the new relation stayed deleted in the view');
    await everyone('-00', 'room reconciles with the unplaced A left in the view');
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
