/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14874: someone who joined a room moves or turns an element of the original file, and can undo and redo that.
 *
 * Real parts throughout: the viewer store joins, edits and rebuilds through its own actions, on a real room document.
 */

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { PropertyValueType } from '@ifc-lite/data';
import { useViewerStore } from '@/store';
import { modelEditTarget } from '@/store/slices/mutation-modelling-records.js';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { entityForPath } from './entity-paths.js';

const WALL = '0wall00000000000000000', OTHER = '1wall00000000000000000';
const STEP = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));', '#20=IFCLOCALPLACEMENT($,#6);',
  "#30=IFCBUILDINGSTOREY('0storey000000000000000',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);",
  '#21=IFCCARTESIANPOINT((2.,3.,0.));', '#24=IFCDIRECTION((0.,0.,1.));', '#25=IFCDIRECTION((1.,0.,0.));',
  '#22=IFCAXIS2PLACEMENT3D(#21,#24,#25);', '#23=IFCLOCALPLACEMENT(#20,#22);',
  `#50=IFCWALL('${WALL}',$,'Wall',$,$,#23,$,$,$);`, `#51=IFCWALL('${OTHER}',$,'Other wall',$,$,$,$,$,$);`,
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#51),#30);",
  "#60=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('New'),$);",
  "#61=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_Own',$,(#60));",
  "#62=IFCRELDEFINESBYPROPERTIES('0relps0000000000000000',$,$,$,(#50,#51),#61);",
]);
const state = () => useViewerStore.getState();

const placementIn = (doc: RoomDoc): collab.LocalPlacement => collab.getEntityPlacement(doc, roomPath(WALL))
  ?? collab.getPlacementBaseline(doc, roomPath(WALL)) ?? { location: [0, 0, 0] };
/** Where the room has the wall: x, y, z and its turn. */
function place(doc: RoomDoc): number[] {
  const { location, refDirection: [x, y] = [1, 0] } = placementIn(doc);
  return [...location, Math.atan2(y, x)].map((value) => Math.round(value * 1e6) / 1e6 + 0);
}
const by = ([x, y, z, turn]: number[], [dx, dy, dz, dTurn]: number[]) => [x + dx, y + dy, z + dz, turn + dTurn];

async function join(owner = false, beforeJoin?: (doc: RoomDoc) => void) {
  const { doc, modelId } = await joinRoom(STEP, { owner, beforeJoin });
  const dataStore = () => state().models.get(modelId)!.ifcDataStore!;
  const id = (guid: string) => entityForPath(dataStore(), roomPath(guid))!;
  assert.ok(id(WALL));
  /** Someone else makes `change`. */
  const theirs = (change: (doc: RoomDoc) => void) => {
    const other: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(other, roomYjs.encodeStateAsUpdate(doc));
    change(other);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(other));
  };
  return {
    doc, modelId, theirs,
    place: () => place(doc),
    /** Someone else adds an element and makes `change`, and this model is built again. */
    rebuild: async (change: (doc: RoomDoc) => void = () => {}) => {
      const before = dataStore();
      theirs((other) => {
        collab.createEntity(other, roomPath(`new-${Math.random()}`), { ifcClass: 'IfcWall' });
        change(other);
      });
      for (const end = Date.now() + 30_000; dataStore() === before;) {
        assert.ok(Date.now() < end, 'the model was not built again');
        await new Promise((next) => setTimeout(next, 20));
      }
      modelEditTarget(state(), modelId);
    },
    move: (delta: [number, number, number], batchId?: string) =>
      assert.ok(state().translateEntity(modelId, id(WALL), delta, batchId).ok),
    moveTo: (position: [number, number, number]) => assert.ok(state().setEntityPosition(modelId, id(WALL), position).ok),
    turn: (angle: number) => assert.ok(state().rotateEntity(modelId, id(WALL), angle).ok),
    /** An edit of the other wall. */
    setStatus: (value: string) =>
      state().setProperty(modelId, id(OTHER), 'Pset_Own', 'Status', value, PropertyValueType.Label),
    status: () => collab.getPropertyValue(doc, roomPath(OTHER), 'Pset_Own', 'Status')?.value,
    undo: () => { useViewerStore.setState({ collabGeometryNotice: null }); state().undo(modelId); },
    redo: () => state().redo(modelId),
    canUndo: () => state().canUndo(modelId),
    canRedo: () => state().canRedo(modelId),
  };
}
type Room = Awaited<ReturnType<typeof join>>;

let mesher: ReturnType<typeof installScriptedMesher>;
beforeEach(() => { mesher = installScriptedMesher(); });
afterEach(async () => { await settleRemesh(); mesher.restore(); leaveRoom(); });

const EDITS: Array<{ kind: string; edit: (room: Room) => void; change: number[] }> = [
  { kind: 'a move', edit: (room) => room.move([1, 2, 0]), change: [1, 2, 0, 0] },
  { kind: 'a new position', change: [0, 0, 4, 0], edit: (room) => {
    const [x, y, z] = placementIn(room.doc).location;
    room.moveTo([x, y, z + 4]);
  } },
  { kind: 'a turn', edit: (room) => room.turn(0.5), change: [0, 0, 0, 0.5] },
];

describe('someone who joined moves an element of the file (#14874)', () => {
  for (const { kind, edit, change } of EDITS) {
    it(`${kind} is one step: undo and redo reach the room once, and the older edit stays`, async () => {
      const room = await join(), start = room.place();
      room.setStatus('Mine');
      edit(room);
      const moved = room.place();
      assert.deepEqual(moved, by(start, change));
      room.undo();
      assert.deepEqual([room.place(), room.status()], [start, 'Mine']);
      room.redo();
      assert.deepEqual([room.place(), room.status()], [moved, 'Mine']);
      room.undo();
      room.undo();
      assert.deepEqual([room.place(), room.status()], [start, 'New'], 'then the older edit');
    });
  }

  it('moves and turns go back and forward one at a time, also after the model was built again', async () => {
    const room = await join(), places = [room.place()];
    room.move([1, 0, 0]);
    places.push(room.place());
    room.turn(0.5);
    places.push(room.place());
    await room.rebuild();
    assert.deepEqual(room.place(), places[2]);
    room.undo();
    assert.deepEqual(room.place(), places[1]);
    await room.rebuild();
    room.undo();
    assert.deepEqual(room.place(), places[0]);
    assert.equal(room.canUndo(), false);
    await room.rebuild();
    room.redo();
    assert.deepEqual(room.place(), places[1]);
    room.redo();
    assert.deepEqual(room.place(), places[2]);
  });

  it('turns of a tilted element give it back exactly the placement it had', async () => {
    const room = await join(false, (doc) => collab.setEntityPlacement(doc, roomPath(WALL),
      { location: [2, 3, 1], axis: [0.36, 0.48, 0.8], refDirection: [0.6, 0, -0.27] }));
    const at = () => structuredClone(placementIn(room.doc)), places = [at()];
    for (const angle of [0.5, 0.9]) {
      room.turn(angle);
      places.push(at());
    }
    const expectAt = (index: number) => {
      const now = at(), expected = places[index];
      for (const key of ['location', 'axis', 'refDirection'] as const) {
        assert.ok(now[key]?.every((value, i) => Math.abs(value - expected[key]![i]) < 1e-9),
          `${key} of place ${index}: ${now[key]} instead of ${expected[key]}`);
      }
      assert.equal(state().collabGeometryNotice, null);
    };
    assert.ok(Math.abs(places[0].axis![0] - 0.36) < 1e-9, 'the room has it tilted');
    assert.notDeepEqual(places[1], places[0]);
    for (const index of [1, 0]) { room.undo(); expectAt(index); }
    for (const index of [1, 2]) { room.redo(); expectAt(index); }
    await room.rebuild();
    for (const index of [1, 0]) { room.undo(); expectAt(index); }
  });

  it('the moves of one action are one step', async () => {
    const room = await join(), start = room.place();
    room.move([1, 0, 0], 'one-action');
    room.move([0, 1, 0], 'one-action');
    assert.deepEqual(room.place(), by(start, [1, 1, 0, 0]));
    assert.equal(room.canUndo(), true);
    room.undo();
    assert.deepEqual(room.place(), start);
    assert.equal(room.canUndo(), false);
    assert.equal(room.canRedo(), true);
    room.redo();
    assert.deepEqual(room.place(), by(start, [1, 1, 0, 0]));
    assert.equal(room.canRedo(), false);
    assert.equal(state().collabGeometryNotice, null);
  });

  it('a move that goes nowhere is no step', async () => {
    const room = await join(), start = room.place();
    room.move([0, 0, 0]);
    room.turn(0);
    assert.deepEqual(room.place(), start);
    assert.equal(room.canUndo(), false);
  });

  it('a 1 mm move at large coordinates (x = 5,000,000 m) is recorded, undone, and redone', async () => {
    const startX = 5_000_000, movedX = 5_000_000.001;
    const room = await join(false, (doc) => collab.setEntityPlacement(doc, roomPath(WALL), { location: [startX, 0, 0] }));
    const expectX = (expected: number) => {
      assert.ok(Math.abs(placementIn(room.doc).location[0] - expected) < 1e-9,
        `expected x=${expected}, got ${placementIn(room.doc).location[0]}`);
    };
    room.move([0.001, 0, 0]);
    assert.equal(room.canUndo(), true);
    expectX(movedX);
    room.undo();
    expectX(startX);
    assert.equal(state().collabGeometryNotice, null);
    room.redo();
    expectX(movedX);
    assert.equal(state().collabGeometryNotice, null);
    await room.rebuild();
    room.undo();
    expectX(startX);
    assert.equal(state().collabGeometryNotice, null);
  });

  it('a 1 um move at large coordinates (x = 5,000,000 m) is undone and redone instead of skipped as already at target', async () => {
    const startX = 5_000_000, movedX = 5_000_000.000001;
    const room = await join(false, (doc) => collab.setEntityPlacement(doc, roomPath(WALL), { location: [startX, 0, 0] }));
    const expectX = (expected: number) => {
      assert.ok(Math.abs(placementIn(room.doc).location[0] - expected) < 1e-8,
        `expected x=${expected}, got ${placementIn(room.doc).location[0]}`);
    };
    room.move([0.000001, 0, 0]);
    assert.equal(room.canUndo(), true);
    expectX(movedX);
    room.undo();
    expectX(startX);
    assert.equal(state().collabGeometryNotice, null);
    room.redo();
    expectX(movedX);
    assert.equal(state().collabGeometryNotice, null);
    await room.rebuild();
    room.undo();
    expectX(startX);
    assert.equal(state().collabGeometryNotice, null);
  });
});

const THEIRS: Array<{ kind: string; change: (doc: RoomDoc) => void }> = [
  { kind: 'moved', change: (doc) => collab.setEntityPlacement(doc, roomPath(WALL), { ...placementIn(doc), location: [9, 0, 0] }) },
  { kind: 'turned', change: (doc) => collab.setEntityPlacement(doc, roomPath(WALL), { ...placementIn(doc), refDirection: [0, 1, 0] }) },
  { kind: 'deleted', change: (doc) => { assert.ok(collab.deleteEntity(doc, roomPath(WALL))); } },
];

describe('someone else changed the element since (#14874)', () => {
  for (const { kind, change } of THEIRS) {
    for (const rebuilt of [false, true]) {
      it(`${kind}${rebuilt ? ', and the model was built again' : ''}: undo says so and changes nothing`, async () => {
        const room = await join();
        room.setStatus('Mine');
        room.move([1, 0, 0]);
        if (rebuilt) await room.rebuild(change);
        else room.theirs(change);
        const now = room.place(), there = collab.hasEntity(room.doc, roomPath(WALL));
        assert.equal(there, kind !== 'deleted');
        room.undo();
        assert.deepEqual([room.place(), collab.hasEntity(room.doc, roomPath(WALL)), room.status()], [now, there, 'Mine']);
        assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
        assert.equal(room.canRedo(), false, 'a conflicted move leaves no stale redo');
        if (rebuilt) return;
        room.undo();
        assert.deepEqual([room.place(), room.status()], [now, 'New'], 'the next undo takes back the older edit');
      });
    }
  }

  it('a batched move A->B->C after a peer moves C->B does not write B->A over theirs or leave a stale redo', async () => {
    const room = await join();
    room.setStatus('Mine');
    room.move([1, 0, 0], 'one-action');
    const atB = structuredClone(placementIn(room.doc)), placeB = room.place();
    room.move([0, 1, 0], 'one-action');
    room.theirs((doc) => collab.setEntityPlacement(doc, roomPath(WALL), atB));
    room.undo();
    assert.deepEqual([room.place(), room.status()], [placeB, 'Mine']);
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
    assert.equal(room.canRedo(), false, 'no stale redo after batched move conflict');
    room.undo();
    assert.deepEqual([room.place(), room.status()], [placeB, 'New']);
    room.redo();
    assert.deepEqual([room.place(), room.status()], [placeB, 'Mine']);
    assert.equal(room.canRedo(), false);
  });

  it('a batched move A->B->C alone after a peer moves C->B clears undo and redo without overwriting B', async () => {
    const room = await join();
    room.move([1, 0, 0], 'one-action');
    const atB = structuredClone(placementIn(room.doc)), placeB = room.place();
    room.move([0, 1, 0], 'one-action');
    room.theirs((doc) => collab.setEntityPlacement(doc, roomPath(WALL), atB));
    assert.equal(room.canUndo(), false);
    assert.equal(room.canRedo(), false);
    room.undo();
    assert.deepEqual(room.place(), placeB);
    assert.equal(room.canRedo(), false);
  });

  it('a move made after theirs goes back to where they put it, and no further', async () => {
    const room = await join();
    room.setStatus('Mine');
    room.move([1, 0, 0]);
    room.theirs(THEIRS[0].change);
    const now = room.place();
    room.move([0, 5, 0]);
    room.undo();
    assert.deepEqual([room.place(), room.status()], [now, 'Mine']);
    room.undo();
    assert.deepEqual([room.place(), room.status()], [now, 'Mine']);
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
    room.undo();
    assert.deepEqual([room.place(), room.status()], [now, 'New']);
  });

  it('another name for the element leaves the move undoable', async () => {
    const room = await join(), start = room.place();
    room.move([1, 0, 0]);
    room.theirs((doc) => collab.setAttribute(doc, roomPath(WALL), 'bsi::ifc::prop::Name', 'Theirs'));
    room.undo();
    assert.deepEqual(room.place(), start);
    assert.equal(collab.getAttribute(room.doc, roomPath(WALL), 'bsi::ifc::prop::Name'), 'Theirs');
  });
});

it('a move by the owner reaches the room once, and so do its undo and redo (#14874)', async () => {
  const room = await join(true), start = room.place();
  room.move([1, 2, 0]);
  const moved = room.place();
  assert.deepEqual(moved, by(start, [1, 2, 0, 0]));
  room.undo();
  assert.deepEqual(room.place(), start);
  room.redo();
  assert.deepEqual(room.place(), moved);
});
