/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Undo and Redo of a move between storey lists after someone else in the room edited one of the lists (#15350). */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it, type TestContext } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { MutablePropertyView, type StoreEditor } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { exportModelStep } from '@/lib/export/model-step-export.js';
import { useViewerStore } from '@/store';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import { fakeSession, roomYjs } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { entityForPath, pathForEntity, registerEntityPath, registerStoreSlot } from './entity-paths.js';
import { roomSlotRef } from './model-slot-ref.js';
import { applyRemoteAttribute, attachRemoteApply } from './mutation-bridge.js';
import { treeBefore } from './tree-relations.js';

const STOREYS = ['0storey000000000000000', '1storey000000000000000', '2storey000000000000000'];
const guidOf = (wall: number) => `${wall}wall00000000000000000`;
const FILE = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));', '#20=IFCLOCALPLACEMENT($,#6);',
  ...STOREYS.map((guid, i) => `#${30 + i}=IFCBUILDINGSTOREY('${guid}',$,'S${i}',$,$,#20,$,$,.ELEMENT.,${i}.);`),
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30,#31,#32));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#51,#52),#30);",
  "#42=IFCRELCONTAINEDINSPATIALSTRUCTURE('1relcon000000000000000',$,$,$,(#53),#31);",
  "#43=IFCRELCONTAINEDINSPATIALSTRUCTURE('2relcon000000000000000',$,$,$,(#54),#32);",
  ...[0, 1, 2, 3, 4].map((wall) => `#${50 + wall}=IFCWALL('${guidOf(wall)}',$,'W${wall}',$,$,#20,$,$,$);`),
]);
/** The walls (0 to 4) in each relationship: those of the file, then those a test adds. One that is not there has none. */
type Lists = number[][];
const START: Lists = [[0, 1, 2], [3], [4]];

afterEach(leaveRoom);

async function editor() {
  const walls = START.flat().map((wall) => roomPath(guidOf(wall)));
  const paths = START.map((_, i) => roomPath(`ifc-lite-ref-${41 + i}`));
  const { doc, modelId } = await joinRoom(FILE, {
    beforeJoin(room) {
      START.forEach((list, i) => collab.createEntity(room, paths[i], {
        ifcClass: 'IfcRelContainedInSpatialStructure',
        attributes: {
          'bsi::ifc::class': { code: 'IfcRelContainedInSpatialStructure' },
          'bsi::ifc::prop::RelatingStructure': { 'ifc-lite::entityPath': roomPath(STOREYS[i]) },
          'bsi::ifc::prop::RelatedElements': list.map((wall) => ({ 'ifc-lite::entityPath': walls[wall] })),
        },
      }));
    },
  });
  const state = () => useViewerStore.getState();
  const store = state().models.get(modelId)?.ifcDataStore;
  assert.ok(store);
  const idOf = (path: string) => {
    const id = entityForPath(store, path);
    assert.ok(id, path);
    return id;
  };
  const lists = paths.map(idOf), ids = walls.map(idOf);
  const view = () => {
    const current = state().mutationViews.get(modelId);
    assert.ok(current);
    return current;
  };
  const here = (): Lists => {
    const { relations } = treeBefore(store, view(), lists);
    return lists.map((id) => [...relations.get(id)?.children ?? []].map((child) => ids.indexOf(child)).sort());
  };
  const inRoom = (): Lists => lists.map((id) => {
    const path = pathForEntity(store, id);
    if (!path || !collab.hasEntity(doc, path)) return [];
    const members = collab.getAttribute(doc, path, 'bsi::ifc::prop::RelatedElements');
    assert.ok(Array.isArray(members), path);
    return members.map((member: Record<string, string>) => walls.indexOf(member['ifc-lite::entityPath'])).sort();
  });
  const refs = (list: readonly number[]) => list.map((each) => `#${ids[each]}`);
  const commit = (write: (draft: StoreEditor) => void) => recordModellingCommit(useViewerStore, modelId, write);
  return {
    lists, refs, commit, doc, paths, inRoom,
    named(list: number, members: number[]) {
      const text = (indices: number[]) => `(${refs(indices).join(',')})`;
      const edit = state().setAttribute(modelId, lists[list], 'RelatedElements', text(members), text(inRoom()[list]));
      assert.equal(edit?.type, 'UPDATE_ATTRIBUTE');
    },
    /** Put a wall of the first list in a new relationship, which becomes the fourth. */
    moveToNew(wall: number) {
      const rest = here()[0].filter((each) => each !== wall);
      commit((draft) => {
        draft.setPositionalAttribute(lists[0], 4, refs(rest));
        lists.push(draft.addEntity('IfcRelContainedInSpatialStructure',
          ['3relcon000000000000000', null, null, null, refs([wall]), `#${idOf(roomPath(STOREYS[2]))}`]).expressId);
      });
    },
    /** The editor and the room agree on where every wall is. */
    expect(lists: Lists, stage: string) {
      assert.deepEqual({ here: here(), room: inRoom() }, { here: lists, room: lists }, stage);
    },
    /** Move a wall by writing the two existing lists; no record is added. */
    move(wall: number, from: number, to: number, now = here()) {
      commit((draft) => {
        draft.setPositionalAttribute(lists[from], 4, refs(now[from].filter((each) => each !== wall)));
        draft.setPositionalAttribute(lists[to], 4, refs([...now[to], wall]));
      });
    },
    /** Someone else renames the relationship, and the edit arrives here. */
    peerRenames(list: number) {
      const theirs = collab.createCollabDoc();
      roomYjs.applyUpdate(theirs, roomYjs.encodeStateAsUpdate(doc));
      collab.setAttribute(theirs, paths[list], 'bsi::ifc::prop::Name', 'Theirs');
      roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(theirs));
      theirs.destroy();
      assert.equal(view().getMutationsForEntity(lists[list]).at(-1)?.newValue, 'Theirs', 'the edit was accepted');
    },
    undo: () => state().undo(modelId),
    redo: () => state().redo(modelId),
    can: () => ({ undo: state().canUndo(modelId), redo: state().canRedo(modelId) }),
  };
}

/** Observe the joined editor through a separate STEP owner's room document and downloaded file. */
async function editorWithOwner(t: TestContext) {
  const room = await editor();
  const parse = (file: string | Uint8Array) => new IfcParser().parseColumnar(
    (typeof file === 'string' ? new TextEncoder().encode(file) : Uint8Array.from(file)).buffer,
    { disableWorkerScan: true },
  );
  const source = await parse(FILE);
  registerStoreSlot(source, roomSlotRef(0));
  room.paths.forEach((path, i) => registerEntityPath(source, 41 + i, path));
  const view = new MutablePropertyView(source.properties, 'owner');
  const peer = collab.createCollabDoc();
  const sync = () => roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(room.doc));
  sync();
  const rejected: string[] = [];
  const detach = attachRemoteApply(
    { ...collab, XFORMOP_KEY: collab.USD_XFORMOP, placementFromXformOp: () => null },
    fakeSession(peer),
    () => ({ modelId: 'owner', store: source }),
    {
      isLocallyDeleted: (_, id) => view.isDeleted(id),
      onRejectedWrite: reason => rejected.push(reason),
      onProperty: () => {},
      onPropertyDelete: () => {},
      onAttribute: (_, id, name, value) => {
        const reason = applyRemoteAttribute(view, source, id, name, value);
        if (reason) rejected.push(reason);
      },
    },
  );
  t.after(() => { detach(); peer.destroy(); });
  const check = async (expected: Lists, stage: string) => {
    sync();
    assert.deepEqual(rejected, []);
    const file = await exportModelStep({
      dataStore: source, modelId: 'owner', mutationView: view, options: { schema: 'IFC4', applyMutations: true }, scheduleState: null,
    });
    const saved = await parse(file.content);
    const owner = START.map((_, i) => {
      const members = saved.getEntity(41 + i)?.attributes[4];
      assert.ok(Array.isArray(members));
      return members.map(id => {
        assert.ok(typeof id === 'number');
        return id - 50;
      }).sort();
    });
    assert.deepEqual({ room: room.inRoom(), owner }, { room: expected, owner: expected }, stage);
  };
  return { ...room, check };
}

it('#15350 Undo cannot restore a named source list after a peer ends a positional move', async (t) => {
  const room = await editorWithOwner(t);
  room.named(0, [0, 1]);
  await room.check([[0, 1], [3], [4]], 'named source');
  room.move(0, 0, 1, room.inRoom());
  const moved = [[1], [0, 3], [4]];
  await room.check(moved, 'positional move');
  room.peerRenames(1);
  // Restoring the older source would put wall 0 on both storeys.
  room.undo();
  await room.check(moved, 'undo');
  room.expect(moved, 'editor after undo');
  assert.deepEqual(room.can(), { undo: false, redo: false });
});

it('#15350 Redo cannot reapply a named destination list after a peer ends a positional move', async (t) => {
  const room = await editorWithOwner(t);
  room.move(0, 0, 1);
  room.named(1, [0]);
  await room.check([[1, 2], [0], [4]], 'named destination');
  room.undo();
  await room.check([[1, 2], [0, 3], [4]], 'undo named destination');
  room.undo();
  await room.check(START, 'undo move');
  room.peerRenames(0);
  // Replaying the destination alone would duplicate wall 0 and lose wall 3.
  room.redo();
  await room.check(START, 'redo');
  room.expect(START, 'editor after redo');
  assert.deepEqual(room.can(), { undo: false, redo: false });
});

for (const [list, name] of ['the list the wall left', 'the list the wall joined'].entries()) {
  it(`#15350 Undo leaves a move whole after a peer edits ${name}`, async () => {
    const room = await editor(), moved = [[1, 2], [0, 3], [4]];
    room.expect(START, 'before');
    room.move(0, 0, 1);
    room.expect(moved, 'move');
    room.peerRenames(list);
    room.undo();
    room.expect(moved, 'undo');
    assert.deepEqual(room.can(), { undo: false, redo: false });
  });

  it(`#15350 Redo leaves an undone move undone after a peer edits ${name}`, async () => {
    const room = await editor();
    room.move(0, 0, 1);
    room.undo();
    room.expect(START, 'undo');
    room.peerRenames(list);
    room.redo();
    room.expect(START, 'redo');
    assert.deepEqual(room.can(), { undo: false, redo: false });
  });
}

it('#15350 Undo does not bring back a list from before a move that a peer edit took out of the history', async () => {
  const room = await editor(), moved = [[2], [0, 3], [1, 4]];
  room.move(1, 0, 2);
  room.move(0, 0, 1);
  room.expect(moved, 'moves');
  room.peerRenames(1);
  // The first move's list still has wall 0, which is on another storey by now.
  room.undo();
  room.expect(moved, 'undo');
});

it('#15350 Redo does not write a list from after a move that a peer edit took out of the history', async () => {
  const room = await editor();
  room.move(1, 0, 2);
  room.move(0, 0, 1);
  room.undo();
  room.undo();
  room.expect(START, 'undone');
  room.peerRenames(2);
  // The second move's list lacks wall 1, which never left.
  room.redo();
  room.expect(START, 'redo');
});

it('#15350 a later move of the same storey can still be undone after a peer edit ends an earlier one', async () => {
  const room = await editor();
  room.move(0, 0, 1);
  room.move(1, 0, 2);
  room.peerRenames(1);
  room.undo();
  room.expect([[1, 2], [0, 3], [4]], 'undo');
  assert.equal(room.can().undo, false, 'the earlier move is gone as a whole');
  room.redo();
  room.expect([[2], [0, 3], [1, 4]], 'redo');
});

it('#15350 Undo does not run an older move after a peer edit ends the step that deleted its relationship', async () => {
  const room = await editor(), moved = [[2], [3], [0, 1, 4], []];
  room.moveToNew(0);
  room.move(1, 0, 3);
  room.commit((draft) => {
    assert.ok(draft.removeEntity(room.lists[3]));
    draft.setPositionalAttribute(room.lists[2], 4, room.refs([4, 0, 1]));
  });
  room.expect(moved, 'moves');
  room.peerRenames(2);
  room.undo();
  room.expect(moved, 'undo');
  assert.equal(room.can().undo, false);
});

const LATER: Array<[name: string, lists: Lists]> = [
  ['deletes', [[1, 2], [0, 3], [4], []]],
  ['swaps a wall in', [[1, 2], [0], [4], [3]]],
];
for (const [name, later] of LATER) {
  it(`#15350 Redo does not run a later step that ${name} a relationship whose adding a peer edit ended`, async () => {
    const room = await editor(), before = [...START, []];
    room.moveToNew(0);
    room.commit((draft) => {
      if (name === 'deletes') {
        assert.ok(draft.removeEntity(room.lists[3]));
        draft.setPositionalAttribute(room.lists[1], 4, room.refs([3, 0]));
      } else {
        draft.setPositionalAttribute(room.lists[1], 4, room.refs([0]));
        draft.setPositionalAttribute(room.lists[3], 4, room.refs([3]));
      }
    });
    room.expect(later, 'steps');
    room.undo();
    room.undo();
    room.expect(before, 'undone');
    room.peerRenames(0);
    room.redo();
    room.expect(before, 'redo');
    assert.equal(room.can().redo, false);
  });
}
