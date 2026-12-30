/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14874: closing cases for shared-room undo and redo after a model rebuild —
 * tree moves of existing elements, incoming peer relationship guard on storey
 * redo, mixed element + metadata actions, property unit add/remove, whole-set
 * edits over panel edits, and held hosted creation restoration without a stale
 * gap notice.
 */

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { PropertyValueType } from '@ifc-lite/data';
import { recordRun } from '@/lib/model-placement/history.js';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import { useViewerStore } from '@/store';
import { modelEditTarget, recordModellingCommit, recordModellingEdit } from '@/store/slices/mutation-modelling-records.js';
import { holdHostedCreation, restoreHeldCreations } from '@/store/slices/mutation-held-hosted.js';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { entityForPath } from './entity-paths.js';

const STOREY = '0storey000000000000000';
const UPPER = '1storey000000000000000';
const TOP = '2storey000000000000000';
const WALL = '0wall00000000000000000';
const OTHER = '1wall00000000000000000';
const MINE = '2wall00000000000000000';
const PEER_WALL = '3wall00000000000000000';
const REL_UP = '0relup0000000000000000';
const REL_TOP = '1reltop000000000000000';
const REL_PEER = '2relpeer00000000000000';
const NEIGHBOUR = 'someone-new-';

const STEP = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));', '#20=IFCLOCALPLACEMENT($,#6);',
  `#30=IFCBUILDINGSTOREY('${STOREY}',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);`,
  `#31=IFCBUILDINGSTOREY('${UPPER}',$,'Level 1',$,$,#20,$,$,.ELEMENT.,3.);`,
  `#32=IFCBUILDINGSTOREY('${TOP}',$,'Level 2',$,$,#20,$,$,.ELEMENT.,6.);`,
  `#50=IFCWALL('${WALL}',$,'Wall',$,$,$,$,$,$);`,
  `#51=IFCWALL('${OTHER}',$,'Other wall',$,$,$,$,$,$);`,
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30,#31,#32));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#51),#30);",
  "#60=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('New'),$);",
  "#61=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_Own',$,(#60));",
  "#62=IFCRELDEFINESBYPROPERTIES('0relps0000000000000000',$,$,$,(#50,#51),#61);",
]);

const state = () => useViewerStore.getState();
const reference = (guid: string) => ({ 'ifc-lite::entityPath': roomPath(guid) });

async function join() {
  const joined = await joinRoom(STEP), { doc, modelId } = joined;
  const dataStore = () => state().models.get(modelId)!.ifcDataStore!;
  const id = (guid: string) => entityForPath(dataStore(), roomPath(guid))!;
  const peer = (change: (doc: RoomDoc) => void) => {
    const other: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(other, roomYjs.encodeStateAsUpdate(doc));
    change(other);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(other));
  };
  const holdersOf = (guid: string): string[] => {
    const target = roomPath(guid), out: string[] = [];
    const all = doc.getMap('entities').toJSON() as Record<string, { children?: Record<string, string> }>;
    for (const [holder, entity] of Object.entries(all)) {
      if (Object.values(entity.children ?? {}).includes(target)) out.push(holder);
    }
    return out.sort();
  };
  const propsOf = (guid: string): Record<string, { type: string; value: unknown; unit: unknown }> => {
    const entity = collab.entityToJSON(collab.getEntity(doc, roomPath(guid))!);
    const out: Record<string, { type: string; value: unknown; unit: unknown }> = {};
    for (const [set, props] of Object.entries(entity.psets)) {
      for (const [name, { type, value, unit }] of Object.entries(props)) {
        out[`${set}.${name}`] = { type: type.toUpperCase(), value, unit };
      }
    }
    return out;
  };
  return {
    ...joined, id, peer, holdersOf, propsOf,
    has: (guid: string) => collab.hasEntity(doc, roomPath(guid)),
    held: () => Object.fromEntries(
      Object.entries(structuredClone(doc.getMap('entities').toJSON())).filter(([path]) => !path.includes(NEIGHBOUR)),
    ),
    rebuild: async (change: (doc: RoomDoc) => void = () => {}) => {
      const before = dataStore();
      peer((other) => {
        collab.createEntity(other, roomPath(`${NEIGHBOUR}${Math.random()}`), { ifcClass: 'IfcWall' });
        change(other);
      });
      for (const end = Date.now() + 30_000; dataStore() === before;) {
        assert.ok(Date.now() < end, 'the model was not built again');
        await new Promise((next) => setTimeout(next, 20));
      }
      modelEditTarget(state(), modelId);
    },
    undo: () => { useViewerStore.setState({ collabGeometryNotice: null }); state().undo(modelId); },
    redo: () => { useViewerStore.setState({ collabGeometryNotice: null }); state().redo(modelId); },
    canUndo: () => state().canUndo(modelId),
  };
}
type Room = Awaited<ReturnType<typeof join>>;

let mesher: ReturnType<typeof installScriptedMesher>;
beforeEach(() => { mesher = installScriptedMesher(() => []); });
afterEach(async () => { await settleRemesh(); mesher.restore(); leaveRoom(); });

describe('tree moves of existing elements after a rebuild (#14874)', () => {
  const moveWallTo = (room: Room, relGuid: string, storeyGuid: string) =>
    recordModellingCommit(useViewerStore, room.modelId, (editor) =>
      editor.addEntity('IfcRelContainedInSpatialStructure', [relGuid, null, null, null, [`#${room.id(WALL)}`], `#${room.id(storeyGuid)}`]).expressId);

  function movePair(room: Room) {
    for (const [wall, rel, storey] of [[WALL, REL_UP, UPPER], [OTHER, REL_TOP, TOP]]) {
      recordModellingCommit(useViewerStore, room.modelId, (editor) => {
        editor.addEntity('IfcRelContainedInSpatialStructure', [rel, null, null, null, [`#${room.id(wall)}`], `#${room.id(storey)}`]);
      }, 'move-pair');
    }
    assert.deepEqual(room.holdersOf(WALL), [roomPath(UPPER)]);
    assert.deepEqual(room.holdersOf(OTHER), [roomPath(TOP)]);
  }

  it('undoes and redoes both walls moved in separate commits of one batch', async () => {
    const room = await join();
    movePair(room);
    await room.rebuild();
    room.undo();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)]);
    assert.deepEqual(room.holdersOf(OTHER), [roomPath(STOREY)]);
    assert.equal(room.has(REL_UP), false);
    assert.equal(room.has(REL_TOP), false);
    await room.rebuild();
    room.redo();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(UPPER)]);
    assert.deepEqual(room.holdersOf(OTHER), [roomPath(TOP)]);
    assert.equal(room.has(REL_UP), true);
    assert.equal(room.has(REL_TOP), true);
  });

  it('refuses the entire batch when a peer moved the first wall after both commits', async () => {
    const room = await join();
    movePair(room);
    await room.rebuild((doc) => {
      collab.setChild(doc, roomPath(TOP), roomPath(WALL), roomPath(WALL));
      collab.removeChild(doc, roomPath(UPPER), roomPath(WALL));
    });
    const before = room.held();
    room.undo();
    assert.deepEqual(room.held(), before);
    assert.deepEqual(room.holdersOf(WALL), [roomPath(TOP)]);
    assert.deepEqual(room.holdersOf(OTHER), [roomPath(TOP)]);
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
  });

  for (const mode of ['immediate', 'rebuilt', 'peer edit']) {
    it(`checks both ends of a batch split by a rebuild (${mode})`, async () => {
      const room = await join();
      const move = (rel: string, parent: string) => recordModellingCommit(useViewerStore, room.modelId, editor => {
        if (rel === REL_TOP) assert.ok(editor.getMutationView().deleteEntity(room.id(REL_UP)));
        editor.addEntity('IfcRelContainedInSpatialStructure', [rel, null, null, null, [`#${room.id(WALL)}`], `#${room.id(parent)}`]);
      }, 'continued');
      move(REL_UP, UPPER);
      await room.rebuild();
      move(REL_TOP, TOP);
      assert.deepEqual(room.holdersOf(WALL), [roomPath(TOP)]);
      if (mode === 'peer edit') {
        room.peer(doc => {
          collab.setChild(doc, roomPath(UPPER), roomPath(WALL), roomPath(WALL));
          collab.removeChild(doc, roomPath(TOP), roomPath(WALL));
        });
        const before = room.held();
        room.undo();
        assert.deepEqual(room.held(), before);
        assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
        return;
      }
      if (mode === 'rebuilt') await room.rebuild();
      room.undo();
      assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)]);
      assert.equal(room.has(REL_UP) || room.has(REL_TOP), false);
      await room.rebuild();
      room.redo();
      assert.deepEqual(room.holdersOf(WALL), [roomPath(TOP)]);
      assert.equal(room.has(REL_UP), false);
      assert.equal(room.has(REL_TOP), true);
    });
  }

  it('restores a moved wall before undoing its move and deletes it again on redo', async () => {
    const room = await join();
    recordModellingCommit(useViewerStore, room.modelId, editor => {
      editor.addEntity('IfcRelContainedInSpatialStructure', [REL_UP, null, null, null, [`#${room.id(WALL)}`], `#${room.id(UPPER)}`]);
    }, 'move-delete');
    assert.deepEqual(room.holdersOf(WALL), [roomPath(UPPER)]);
    recordModellingCommit(useViewerStore, room.modelId, editor => {
      assert.ok(editor.getMutationView().deleteEntity(room.id(WALL)));
    }, 'move-delete');
    assert.equal(room.has(WALL), false);
    await room.rebuild();
    room.undo();
    assert.equal(room.has(WALL), true);
    assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)]);
    assert.equal(room.has(REL_UP), false);
    await room.rebuild();
    room.redo();
    assert.equal(room.has(WALL), false);
    assert.equal(state().collabGeometryNotice, null);
    room.undo();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)]);
  });

  function moveTwice(room: Room, destination: string) {
    const first = recordModellingCommit(useViewerStore, room.modelId, (editor) =>
      editor.addEntity('IfcRelContainedInSpatialStructure', [REL_UP, null, null, null, [`#${room.id(WALL)}`], `#${room.id(UPPER)}`]).expressId, 'move-twice');
    recordModellingCommit(useViewerStore, room.modelId, (editor) => {
      assert.ok(editor.removeEntity(first));
      editor.addEntity('IfcRelContainedInSpatialStructure', [REL_TOP, null, null, null, [`#${room.id(WALL)}`], `#${room.id(destination)}`]);
    }, 'move-twice');
    assert.deepEqual(room.holdersOf(WALL), [roomPath(destination)]);
  }

  for (const [destination, label] of [[TOP, 'a third storey'], [STOREY, 'the original storey']]) {
    it(`replays consecutive moves of one wall in a batch ending at ${label}`, async () => {
      const room = await join();
      moveTwice(room, destination);
      await room.rebuild();
      room.undo();
      assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)]);
      assert.equal(room.has(REL_UP), false);
      assert.equal(room.has(REL_TOP), false);
      await room.rebuild();
      room.redo();
      assert.deepEqual(room.holdersOf(WALL), [roomPath(destination)]);
      assert.equal(room.has(REL_UP), false);
      assert.equal(room.has(REL_TOP), true);
    });
  }

  it('checks peer changes even when a batch returned the wall to its original storey', async () => {
    const room = await join();
    moveTwice(room, STOREY);
    await room.rebuild((doc) => {
      collab.setChild(doc, roomPath(TOP), roomPath(WALL), roomPath(WALL));
      collab.removeChild(doc, roomPath(STOREY), roomPath(WALL));
    });
    const before = room.held();
    room.undo();
    assert.deepEqual(room.held(), before);
    assert.deepEqual(room.holdersOf(WALL), [roomPath(TOP)]);
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
  });

  it('moves an existing wall between storeys back and forward across rebuilds', async () => {
    const room = await join();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)]);
    moveWallTo(room, REL_UP, UPPER);
    assert.deepEqual(room.holdersOf(WALL), [roomPath(UPPER)]);
    await room.rebuild();
    room.undo();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)]);
    assert.equal(room.has(REL_UP), false);
    await room.rebuild();
    room.redo();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(UPPER)]);
    assert.equal(room.has(REL_UP), true);
  });

  it('undoes two consecutive storey moves of one wall one at a time after a rebuild', async () => {
    const room = await join();
    const relUpId = moveWallTo(room, REL_UP, UPPER);
    recordModellingCommit(useViewerStore, room.modelId, (editor) => {
      assert.ok(editor.removeEntity(relUpId));
      editor.addEntity('IfcRelContainedInSpatialStructure', [REL_TOP, null, null, null, [`#${room.id(WALL)}`], `#${room.id(TOP)}`]);
    });
    assert.deepEqual(room.holdersOf(WALL), [roomPath(TOP)]);
    await room.rebuild();
    room.undo();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(UPPER)]);
    assert.equal(room.has(REL_TOP), false);
    assert.equal(room.has(REL_UP), true);
    room.undo();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)]);
    assert.equal(room.has(REL_UP), false);
    await room.rebuild();
    room.redo();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(UPPER)]);
    room.redo();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(TOP)]);
  });

  it('refuses undo when someone else moved the wall to another storey since', async () => {
    const room = await join();
    moveWallTo(room, REL_UP, UPPER);
    await room.rebuild((doc) => {
      collab.setChild(doc, roomPath(TOP), roomPath(WALL), roomPath(WALL));
      collab.removeChild(doc, roomPath(UPPER), roomPath(WALL));
    });
    const now = room.held();
    room.undo();
    assert.deepEqual(room.held(), now);
    assert.deepEqual(room.holdersOf(WALL), [roomPath(TOP)]);
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
  });

  for (const rebuilt of [false, true]) {
    it(`refuses undo without dropping the relationship when a peer deleted the original storey${rebuilt ? ' before another rebuild' : ''}`, async () => {
      const room = await join();
      moveWallTo(room, REL_UP, UPPER);
      await room.rebuild();
      const deleteStorey = (doc: RoomDoc) => { collab.deleteEntity(doc, roomPath(STOREY)); };
      if (rebuilt) await room.rebuild(deleteStorey);
      else room.peer(deleteStorey);
      const now = room.held();
      room.undo();
      assert.deepEqual(room.held(), now);
      assert.equal(room.has(REL_UP), true);
      assert.deepEqual(room.holdersOf(WALL), [roomPath(UPPER)]);
      assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
    });

    it(`refuses redo without restoring the relationship when a peer deleted the target storey${rebuilt ? ' before another rebuild' : ''}`, async () => {
      const room = await join();
      moveWallTo(room, REL_UP, UPPER);
      await room.rebuild();
      room.undo();
      assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)]);
      assert.equal(room.has(REL_UP), false);
      const deleteUpper = (doc: RoomDoc) => { collab.deleteEntity(doc, roomPath(UPPER)); };
      if (rebuilt) await room.rebuild(deleteUpper);
      else room.peer(deleteUpper);
      const now = room.held();
      room.redo();
      assert.deepEqual(room.held(), now);
      assert.equal(room.has(REL_UP), false);
      assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)]);
      assert.match(String(state().collabGeometryNotice), /can no longer be redone/);
    });
  }

  it('allows redo when the move target storey is restored by the same step', async () => {
    const ADDED_STOREY = '3storey000000000000000';
    const room = await join();
    recordModellingCommit(useViewerStore, room.modelId, (editor) => {
      const added = editor.addEntity('IfcBuildingStorey', [ADDED_STOREY, null, 'Level 3', null, null, null, null, null, '.ELEMENT.', 9]).expressId;
      editor.addEntity('IfcRelContainedInSpatialStructure', [REL_UP, null, null, null, [`#${room.id(WALL)}`], `#${added}`]);
    });
    assert.equal(room.has(ADDED_STOREY), true);
    assert.deepEqual(room.holdersOf(WALL), [roomPath(ADDED_STOREY)]);
    await room.rebuild();
    room.undo();
    assert.equal(room.has(ADDED_STOREY), false);
    assert.equal(room.has(REL_UP), false);
    assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)]);
    await room.rebuild();
    room.redo();
    assert.equal(room.has(ADDED_STOREY), true);
    assert.equal(room.has(REL_UP), true);
    assert.deepEqual(room.holdersOf(WALL), [roomPath(ADDED_STOREY)]);
  });

  it('undoes a pure slot tree move on an existing room relationship back to its prior storey', async () => {
    const room = await join();
    recordModellingCommit(useViewerStore, room.modelId, (editor) => {
      const mine = editor.addEntity('IfcWall', [MINE, null, 'Mine', null, null, null, null, null, null]).expressId;
      editor.addEntity('IfcRelContainedInSpatialStructure', [REL_UP, null, null, null, [`#${mine}`], `#${room.id(UPPER)}`]);
    });
    await room.rebuild();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)]);
    recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      draft.setPositionalAttribute(room.id(REL_UP), 4, [`#${room.id(MINE)}`, `#${room.id(WALL)}`]);
    });
    assert.deepEqual(room.holdersOf(WALL), [roomPath(UPPER)]);
    await room.rebuild();
    room.undo();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)], 'returns to its original storey rather than becoming orphaned');
    await room.rebuild();
    room.redo();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(UPPER)]);
  });

  it('keeps a deleted storey when a peer added a new element to it via a relationship before redo', async () => {
    for (const rebuilt of [false, true]) {
      const room = await join();
      assert.ok(createStoreAdapter(useViewerStore).removeEntity({ modelId: room.modelId, expressId: room.id(UPPER) }));
      await room.rebuild();
      room.undo();
      assert.equal(room.has(UPPER), true);
      const addPeerChild = (doc: RoomDoc) => {
        collab.createEntity(doc, roomPath(PEER_WALL), { ifcClass: 'IfcWall' });
        collab.createEntity(doc, roomPath(REL_PEER), {
          ifcClass: 'IfcRelContainedInSpatialStructure',
          attributes: {
            'bsi::ifc::prop::RelatedElements': [reference(PEER_WALL)],
            'bsi::ifc::prop::RelatingStructure': reference(UPPER),
          },
        });
      };
      if (rebuilt) await room.rebuild(addPeerChild);
      else room.peer(addPeerChild);
      const now = room.held();
      room.redo();
      assert.deepEqual(room.held(), now);
      assert.equal(room.has(UPPER), true, `storey stays when peer added a child via relationship (rebuilt=${rebuilt})`);
      assert.match(String(state().collabGeometryNotice), /can no longer be redone/);
      leaveRoom();
    }
  });

  it('indexes room relations and tree holders once per rebuild across many additions and moves', async () => {
    const room = await join();
    const wallGuid = (i: number) => `3wall000000000000000${String(i).padStart(2, '0')}`;
    const countRebuildScans = async () => {
      const entities = room.doc.getMap('entities');
      const origKeys = entities.keys.bind(entities);
      const origEntries = entities.entries.bind(entities);
      const origForEach = entities.forEach.bind(entities);
      let scans = 0;
      entities.keys = () => { scans++; return origKeys(); };
      entities.entries = () => { scans++; return origEntries(); };
      entities.forEach = (...args: Parameters<typeof entities.forEach>) => { scans++; return origForEach(...args); };
      try {
        await room.rebuild();
      } finally {
        Reflect.deleteProperty(entities, 'keys');
        Reflect.deleteProperty(entities, 'entries');
        Reflect.deleteProperty(entities, 'forEach');
      }
      return scans;
    };

    recordModellingCommit(useViewerStore, room.modelId, (editor) => {
      editor.addEntity('IfcWall', [wallGuid(1), null, 'Added 1', null, null, null, null, null, null]);
    });
    moveWallTo(room, REL_UP, UPPER);
    const baseline = await countRebuildScans();

    for (let i = 2; i <= 11; i++) {
      recordModellingCommit(useViewerStore, room.modelId, (editor) => {
        editor.addEntity('IfcWall', [wallGuid(i), null, `Added ${i}`, null, null, null, null, null, null]);
      });
    }
    recordModellingCommit(useViewerStore, room.modelId, (editor) => {
      editor.addEntity('IfcRelContainedInSpatialStructure', [REL_TOP, null, null, null, [`#${room.id(OTHER)}`], `#${room.id(TOP)}`]);
    });
    const many = await countRebuildScans();

    assert.equal(many, baseline, 'full entity-map scans during rebuild stay constant as independent steps grow');
    room.undo();
    assert.deepEqual(room.holdersOf(OTHER), [roomPath(STOREY)]);
    for (let i = 11; i >= 2; i--) {
      room.undo();
      assert.equal(room.has(wallGuid(i)), false);
    }
    room.undo();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)]);
    room.undo();
    assert.equal(room.has(wallGuid(1)), false);
  });

  it('keeps stacked storey creation and consecutive moves replayable in both directions across rebuilds', async () => {
    const ADDED_STOREY = '4storey000000000000000';
    const room = await join();
    const relUpId = recordModellingCommit(useViewerStore, room.modelId, (editor) => {
      const added = editor.addEntity('IfcBuildingStorey', [ADDED_STOREY, null, 'Level 4', null, null, null, null, null, '.ELEMENT.', 12]).expressId;
      return editor.addEntity('IfcRelContainedInSpatialStructure', [REL_UP, null, null, null, [`#${room.id(WALL)}`], `#${added}`]).expressId;
    });
    recordModellingCommit(useViewerStore, room.modelId, (editor) => {
      assert.ok(editor.removeEntity(relUpId));
      editor.addEntity('IfcRelContainedInSpatialStructure', [REL_TOP, null, null, null, [`#${room.id(WALL)}`], `#${room.id(UPPER)}`]);
    });
    assert.deepEqual(room.holdersOf(WALL), [roomPath(UPPER)]);

    await room.rebuild();
    room.undo();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(ADDED_STOREY)]);
    assert.equal(room.has(REL_TOP), false);
    assert.equal(room.has(REL_UP), true);
    room.undo();
    assert.deepEqual(room.holdersOf(WALL), [roomPath(STOREY)]);
    assert.equal(room.has(ADDED_STOREY), false);
    assert.equal(room.has(REL_UP), false);

    await room.rebuild();
    room.redo();
    assert.equal(room.has(ADDED_STOREY), true);
    assert.equal(room.has(REL_UP), true);
    assert.deepEqual(room.holdersOf(WALL), [roomPath(ADDED_STOREY)]);
    room.redo();
    assert.equal(room.has(REL_UP), false);
    assert.equal(room.has(REL_TOP), true);
    assert.deepEqual(room.holdersOf(WALL), [roomPath(UPPER)]);
  });

  it('updates the relation index in place when a simulated undo restores a relationship holding a peer wall', async () => {
    const ADDED_STOREY = '5storey000000000000000';
    const room = await join();
    recordModellingCommit(useViewerStore, room.modelId, (editor) => {
      editor.addEntity('IfcBuildingStorey', [ADDED_STOREY, null, 'Level 5', null, null, null, null, null, '.ELEMENT.', 15]);
      editor.addEntity('IfcWall', [MINE, null, 'Mine', null, null, null, null, null, null]);
    });
    await room.rebuild((doc) => {
      collab.createEntity(doc, roomPath(PEER_WALL), { ifcClass: 'IfcWall' });
      collab.createEntity(doc, roomPath(REL_PEER), {
        ifcClass: 'IfcRelContainedInSpatialStructure',
        attributes: {
          'bsi::ifc::prop::RelatedElements': [reference(MINE)],
          'bsi::ifc::prop::RelatingStructure': reference(ADDED_STOREY),
        },
      });
    });
    assert.equal(state().undoStacks.get(room.modelId)?.length, 1, 'step 1 survives rebuild 1');
    room.peer((doc) => {
      collab.setAttribute(doc, roomPath(REL_PEER), 'bsi::ifc::prop::RelatedElements', [reference(MINE), reference(PEER_WALL)]);
    });
    recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      assert.ok(draft.getMutationView().deleteEntity(room.id(REL_PEER)));
    });
    assert.equal(room.has(REL_PEER), false);

    await room.rebuild();
    assert.equal(state().undoStacks.get(room.modelId)?.length, 1, 'step 1 retired by simulated-restored relationship');
    room.undo();
    assert.equal(room.has(REL_PEER), true, 'deleting the peer relationship undoes first');
    const now = room.held();
    room.undo();
    assert.deepEqual(room.held(), now);
    assert.equal(room.has(ADDED_STOREY), true, 'storey stays because restored peer relationship holds peer wall');
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
  });

  it('fails closed without rescanning when room indexing throws before a later peer holder', async () => {
    const ADDED_STOREY = '6storey000000000000000';
    const BAD_REL = '3relbad000000000000000';
    const room = await join();
    const countRebuildScans = async (change?: (doc: RoomDoc) => void) => {
      const entities = room.doc.getMap('entities');
      const origKeys = entities.keys.bind(entities);
      const origEntries = entities.entries.bind(entities);
      const origForEach = entities.forEach.bind(entities);
      let scans = 0;
      entities.keys = () => { scans++; return origKeys(); };
      entities.entries = () => { scans++; return origEntries(); };
      entities.forEach = (...args: Parameters<typeof entities.forEach>) => { scans++; return origForEach(...args); };
      try {
        await room.rebuild(change);
      } finally {
        Reflect.deleteProperty(entities, 'keys');
        Reflect.deleteProperty(entities, 'entries');
        Reflect.deleteProperty(entities, 'forEach');
      }
      return scans;
    };

    recordModellingCommit(useViewerStore, room.modelId, (editor) => {
      editor.addEntity('IfcBuildingStorey', [ADDED_STOREY, null, 'Level 6', null, null, null, null, null, '.ELEMENT.', 18]);
    });
    const baseline = await countRebuildScans();
    assert.equal(state().undoStacks.get(room.modelId)?.length, 1, 'container step survives a clean rebuild');

    recordModellingCommit(useViewerStore, room.modelId, (editor) => {
      editor.addEntity('IfcWall', [MINE, null, 'Mine', null, null, null, null, null, null]);
    });
    assert.equal(state().undoStacks.get(room.modelId)?.length, 2, 'two element steps queued before failing rebuild');

    const overBudget = Array.from({ length: 10_001 }, () => ({}));
    const failing = await countRebuildScans((doc) => {
      collab.createEntity(doc, roomPath(BAD_REL), {
        ifcClass: 'IfcRelContainedInSpatialStructure',
        attributes: { 'bsi::ifc::prop::RelatingStructure': overBudget },
      });
      collab.createEntity(doc, roomPath(PEER_WALL), { ifcClass: 'IfcWall' });
      collab.createEntity(doc, roomPath(REL_PEER), {
        ifcClass: 'IfcRelContainedInSpatialStructure',
        attributes: {
          'bsi::ifc::prop::RelatedElements': [reference(PEER_WALL)],
          'bsi::ifc::prop::RelatingStructure': reference(ADDED_STOREY),
        },
      });
    });

    const order = [...room.doc.getMap('entities').keys()];
    assert.ok(
      order.indexOf(roomPath(BAD_REL)) >= 0 && order.indexOf(roomPath(BAD_REL)) < order.indexOf(roomPath(REL_PEER)),
      'malformed relationship precedes peer holder in room iteration',
    );
    assert.equal(failing, baseline, 'failed index is cached and not rescanned for older steps');
    assert.equal(state().undoStacks.get(room.modelId)?.length, 0, 'older container step fails closed instead of trusting a partial index');
    room.undo();
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
    assert.equal(room.canUndo(), false);
    assert.equal(room.has(ADDED_STOREY), true);
  });
});

describe('mixed actions combining new elements with metadata after a rebuild (#14874)', () => {
  it('undoes and redoes a new wall and a property edit on an existing wall as one step across rebuilds', async () => {
    const room = await join();
    const beforeProps = room.propsOf(WALL);
    recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      draft.addEntity('IfcWall', [MINE, null, 'Mine', null, null, null, null, null, null]);
      draft.getMutationView().setProperty(room.id(WALL), 'Pset_Own', 'Status', 'Mixed', PropertyValueType.Label);
    });
    assert.equal(room.has(MINE), true);
    assert.equal(room.propsOf(WALL)['Pset_Own.Status']?.value, 'Mixed');
    await room.rebuild();
    await room.rebuild();
    room.undo();
    assert.equal(room.has(MINE), false);
    assert.deepEqual(room.propsOf(WALL), beforeProps);
    await room.rebuild();
    room.redo();
    assert.equal(room.has(MINE), true);
    assert.equal(room.propsOf(WALL)['Pset_Own.Status']?.value, 'Mixed');
  });

  it('refuses both halves of a mixed action when someone else changed the existing wall property', async () => {
    const room = await join();
    recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      draft.addEntity('IfcWall', [MINE, null, 'Mine', null, null, null, null, null, null]);
      draft.getMutationView().setProperty(room.id(WALL), 'Pset_Own', 'Status', 'Mixed', PropertyValueType.Label);
    });
    await room.rebuild((doc) => {
      collab.setPropertyValue(doc, roomPath(WALL), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'Theirs' });
    });
    const now = room.held();
    room.undo();
    assert.deepEqual(room.held(), now);
    assert.equal(room.has(MINE), true);
    assert.equal(room.propsOf(WALL)['Pset_Own.Status']?.value, 'Theirs');
  });

  it('refuses both halves of a mixed tree-move action when a peer deleted the original storey', async () => {
    const room = await join();
    recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      draft.addEntity('IfcRelContainedInSpatialStructure', [REL_UP, null, null, null, [`#${room.id(WALL)}`], `#${room.id(UPPER)}`]);
      draft.getMutationView().setProperty(room.id(OTHER), 'Pset_Own', 'Status', 'Moved', PropertyValueType.Label);
    });
    assert.deepEqual(room.holdersOf(WALL), [roomPath(UPPER)]);
    assert.equal(room.propsOf(OTHER)['Pset_Own.Status']?.value, 'Moved');
    await room.rebuild();
    room.peer((doc) => { collab.deleteEntity(doc, roomPath(STOREY)); });
    const now = room.held();
    room.undo();
    assert.deepEqual(room.held(), now);
    assert.equal(room.has(REL_UP), true);
    assert.deepEqual(room.holdersOf(WALL), [roomPath(UPPER)]);
    assert.equal(room.propsOf(OTHER)['Pset_Own.Status']?.value, 'Moved');
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
  });
});

describe('property unit changes and panel + whole-set mixes after a rebuild (#14874)', () => {
  it('keeps a peer sibling visible when undo removes the first property created with a unit', async () => {
    const room = await join();
    recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      draft.getMutationView().setProperty(room.id(WALL), 'Pset_Span', 'Span', 2, PropertyValueType.Real, 'm', false, 'IfcLengthMeasure');
    });
    await room.rebuild();
    room.peer(doc => {
      collab.setPropertyValue(doc, roomPath(WALL), 'Pset_Span', 'Width', { type: 'IfcLengthMeasure', value: 3 });
    });
    const check = (hasSpan: boolean) => {
      const view = state().getMutationView(room.modelId)!;
      const visible = view.getForEntity(room.id(WALL)).find(set => set.name === 'Pset_Span')?.properties;
      const shared = room.propsOf(WALL);
      assert.equal(visible?.find(p => p.name === 'Width')?.value, 3);
      assert.equal(shared['Pset_Span.Width']?.value, 3);
      const span = visible?.find(p => p.name === 'Span');
      if (hasSpan) {
        assert.equal(span?.value, 2);
        assert.deepEqual(shared['Pset_Span.Span'], { type: 'IFCLENGTHMEASURE', value: 2, unit: 'm' });
      } else {
        assert.equal(span, undefined);
        assert.equal(shared['Pset_Span.Span'], undefined);
      }
    };
    check(true);
    room.undo();
    check(false);
    room.redo();
    check(true);
    room.undo();
    await room.rebuild();
    check(false);
    room.redo();
    await room.rebuild();
    check(true);
  });

  for (const local of [true, false]) it(`keeps a ${local ? 'carried' : 'peer'} sibling through unit undo and redo`, async () => {
    const room = await join();
    await room.rebuild(doc => {
      collab.setPropertyValue(doc, roomPath(WALL), 'Pset_Span', 'Span', { type: 'IfcLengthMeasure', value: 2 });
      collab.setPropertyValue(doc, roomPath(WALL), 'Pset_Span', 'Width', { type: 'IfcLengthMeasure', value: 1 });
    });
    const view = () => state().getMutationView(room.modelId)!;
    const width = () => view().getForEntity(room.id(WALL)).find(set => set.name === 'Pset_Span')?.properties.find(p => p.name === 'Width')?.value;
    if (local) recordRun(state, room.modelId)([view().setProperty(room.id(WALL), 'Pset_Span', 'Width', 3, PropertyValueType.Real)]);
    recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      draft.getMutationView().setProperty(room.id(WALL), 'Pset_Span', 'Span', 2, PropertyValueType.Real, 'm', false, 'IfcLengthMeasure');
    });
    const check = (unit: string | undefined) => {
      assert.equal(width(), 3);
      assert.equal(room.propsOf(WALL)['Pset_Span.Width'].value, local ? 1 : 3);
      assert.equal(room.propsOf(WALL)['Pset_Span.Span'].unit, unit);
    };
    await room.rebuild();
    if (!local) room.peer(doc => {
      collab.setPropertyValue(doc, roomPath(WALL), 'Pset_Span', 'Width', { type: 'IfcLengthMeasure', value: 3 });
    });
    check('m');
    room.undo();
    check(undefined);
    room.redo();
    check('m');
    room.undo();
    check(undefined);
    await room.rebuild();
    room.redo();
    check('m');
  });

  it('undoes and redoes adding a unit on a property after rebuilds in both directions', async () => {
    const room = await join();
    await room.rebuild((doc) => {
      collab.setPropertyValue(doc, roomPath(WALL), 'Pset_Span', 'Span', { type: 'IfcLengthMeasure', value: 2 });
      collab.setPropertyValue(doc, roomPath(WALL), 'Pset_Span', 'Width', { type: 'IfcLengthMeasure', value: 1 });
    });
    const unitless = room.propsOf(WALL);
    assert.equal(unitless['Pset_Span.Span']?.unit, undefined);

    recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      draft.getMutationView().setProperty(room.id(WALL), 'Pset_Span', 'Span', 2, PropertyValueType.Real, 'm', false, 'IfcLengthMeasure');
    });
    const withUnit = room.propsOf(WALL);
    assert.equal(withUnit['Pset_Span.Span']?.unit, 'm');

    await room.rebuild();
    room.undo();
    assert.deepEqual(room.propsOf(WALL), unitless);
    await room.rebuild();
    room.redo();
    assert.deepEqual(room.propsOf(WALL), withUnit);
  });

  it('undoes and redoes a whole-set deletion above a panel edit whose room type differs from the file', async () => {
    const room = await join();
    const initial = room.propsOf(WALL);
    state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Status', 'One', PropertyValueType.Text);
    const edited = room.propsOf(WALL);
    assert.deepEqual(edited['Pset_Own.Status'], { type: 'IFCTEXT', value: 'One', unit: undefined });
    state().deletePropertySet(room.modelId, room.id(WALL), 'Pset_Own');
    assert.equal(room.propsOf(WALL)['Pset_Own.Status'], undefined);

    await room.rebuild();
    room.undo();
    assert.deepEqual(room.propsOf(WALL), edited);
    room.undo();
    assert.deepEqual(room.propsOf(WALL), initial);
    await room.rebuild();
    room.redo();
    assert.deepEqual(room.propsOf(WALL), edited);
    room.redo();
    assert.equal(room.propsOf(WALL)['Pset_Own.Status'], undefined);
  });

  it('keeps redo of a whole-set deletion undone before a rebuild above a panel edit', async () => {
    const room = await join();
    state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Status', 'One', PropertyValueType.Text);
    const edited = room.propsOf(WALL);
    assert.equal(edited['Pset_Own.Status']?.type, 'IFCTEXT');
    state().deletePropertySet(room.modelId, room.id(WALL), 'Pset_Own');
    room.undo();
    assert.deepEqual(room.propsOf(WALL), edited);
    await room.rebuild();
    room.redo();
    assert.equal(room.propsOf(WALL)['Pset_Own.Status'], undefined);
    room.undo();
    assert.deepEqual(room.propsOf(WALL), edited);
  });

  it('keeps a peer declaration change on the same value when a set deletion is on redo', async () => {
    const room = await join();
    state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Code', 'A', PropertyValueType.String, 'IfcIdentifier');
    state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Status', 'One', PropertyValueType.Text);
    const edited = room.propsOf(WALL);
    assert.equal(edited['Pset_Own.Code']?.type, 'IFCIDENTIFIER');
    assert.equal(edited['Pset_Own.Status']?.type, 'IFCTEXT');
    state().deletePropertySet(room.modelId, room.id(WALL), 'Pset_Own');
    room.undo();
    assert.deepEqual(room.propsOf(WALL), edited);
    await room.rebuild((doc) => {
      collab.setPropertyValue(doc, roomPath(WALL), 'Pset_Own', 'Status', { type: 'IfcIdentifier', value: 'One' });
    });
    room.redo();
    assert.deepEqual(room.propsOf(WALL)['Pset_Own.Status'], { type: 'IFCIDENTIFIER', value: 'One', unit: undefined });
  });
});

describe('restored hosted creations clear their stale gap notice (#14874)', () => {
  for (const missing of [false, true]) it(`clears only the restored hosted creation notice (older step missing: ${missing})`, async () => {
    const room = await join();
    state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Status', 'Older', PropertyValueType.Label);
    if (missing) state().setProperty(room.modelId, room.id(OTHER), 'Pset_Own', 'Status', 'Newer', PropertyValueType.Label);
    recordModellingCommit(useViewerStore, room.modelId, (editor) => {
      editor.addEntity('IfcWindow', [MINE, null, 'Win', null, null, null, null, null, null]);
    });
    const session = state().collabSession!;
    const winId = room.id(MINE);
    const row = session.doc.getMap('entities').get(roomPath(MINE)) as { get(key: string): unknown } | undefined;
    const meta = row?.get('meta') as { set(key: string, value: unknown): void } | undefined;
    assert.ok(meta, 'created window row has room metadata map');
    meta.set('ifc-lite::wallHost', {
      wall: roomPath(WALL), placement: roomPath(WALL), body: roomPath(WALL), product: roomPath(MINE), name: 'Win',
    });
    holdHostedCreation(state(), session, room.modelId, winId);
    state().invalidateHistoryForEntity(room.modelId, winId);
    if (missing) state().invalidateHistoryForEntity(room.modelId, room.id(OTHER));
    assert.equal(state().undoStacks.get(room.modelId)?.length, 1, 'hosted creation held off undo stack');
    restoreHeldCreations(useViewerStore, room.modelId);
    assert.equal(state().undoStacks.get(room.modelId)?.length, 2, 'hosted creation restored to undo stack');
    room.undo();
    assert.equal(state().undoStacks.get(room.modelId)?.length, 1, 'restored creation undone');
    room.undo();
    if (missing) {
      assert.ok(state().collabGeometryNotice);
      assert.equal(room.propsOf(WALL)['Pset_Own.Status']?.value, 'Older');
      room.undo();
    }
    assert.equal(state().collabGeometryNotice, null, 'no spurious step-gone notice on the older edit');
    assert.equal(room.propsOf(WALL)['Pset_Own.Status']?.value, 'New');
  });
});
