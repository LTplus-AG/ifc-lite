/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14874: someone else changes the georeferencing after this user did. Undo and Redo say that the user's own change is
 * gone before they go on with an older edit.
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
import { decodeRoomSpatialContext } from './room-spatial-context.js';

const WALL = '0wall00000000000000000';
const STEP = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));', '#20=IFCLOCALPLACEMENT($,#6);',
  "#10=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#8);", '#11=IFCMAPCONVERSION(#7,#10,2600000.,1200000.,430.,1.,0.,1.);',
  "#30=IFCBUILDINGSTOREY('0storey000000000000000',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);",
  `#50=IFCWALL('${WALL}',$,'Wall',$,$,$,$,$,$);`,
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50),#30);",
  "#60=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('New'),$);",
  "#61=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_Own',$,(#60));",
  "#62=IFCRELDEFINESBYPROPERTIES('0relps0000000000000000',$,$,$,(#50),#61);",
]);
const OWN = [2600100, 1200000], THEIRS = [2600000, 1200500];
const state = () => useViewerStore.getState();

type Slot = Record<string, unknown>;
const slots = (doc: RoomDoc) => doc.getMap<Slot>('models');

async function join() {
  const { doc, modelId } = await joinRoom(STEP);
  const dataStore = () => state().models.get(modelId)!.ifcDataStore!;
  const slotId = state().collabRoomModels.get(modelId)!.slotId;
  /** Someone else makes `change`. */
  const theirs = (change: (doc: RoomDoc) => void) => {
    const other: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(other, roomYjs.encodeStateAsUpdate(doc));
    change(other);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(other));
  };
  const step = (direction: 'undo' | 'redo') => {
    useViewerStore.setState({ collabGeometryNotice: null });
    state()[direction](modelId);
  };
  return {
    setEastings: (value: number) => assert.equal(state().setGeorefField(modelId, 'mapConversion', 'eastings', value), null),
    setStatus: (value: string) =>
      state().setProperty(modelId, entityForPath(dataStore(), roomPath(WALL))!, 'Pset_Own', 'Status', value, PropertyValueType.Label),
    /** What the room has: the status of the wall, and where the model is on the map. */
    shared: () => {
      const map = decodeRoomSpatialContext(slots(doc).get(slotId)?.spatialContext)?.georeferencing?.mapConversion;
      return [collab.getPropertyValue(doc, roomPath(WALL), 'Pset_Own', 'Status')?.value, map?.eastings, map?.northings];
    },
    /** Someone else moves the model on the map. */
    theyMoveTheModel: () => theirs((other) => {
      const slot = structuredClone(slots(other).get(slotId)!);
      const { mapConversion } = (slot.spatialContext as { georeferencing: { mapConversion: Record<string, number> } }).georeferencing;
      [mapConversion.eastings, mapConversion.northings] = THEIRS;
      slots(other).set(slotId, slot);
    }),
    /** Someone else adds an element, and this model is built again. */
    rebuild: async () => {
      const before = dataStore();
      theirs((other) => { collab.createEntity(other, roomPath('new-wall'), { ifcClass: 'IfcWall' }); });
      for (const end = Date.now() + 30_000; dataStore() === before;) {
        assert.ok(Date.now() < end, 'the model was not built again');
        await new Promise((next) => setTimeout(next, 20));
      }
      modelEditTarget(state(), modelId);
    },
    undo: () => step('undo'),
    redo: () => step('redo'),
  };
}

let mesher: ReturnType<typeof installScriptedMesher>;
beforeEach(() => { mesher = installScriptedMesher(); });
afterEach(async () => { await settleRemesh(); mesher.restore(); leaveRoom(); });

describe('someone else changed the georeferencing since (#14874)', () => {
  for (const rebuilt of [false, true]) {
    const when = rebuilt ? ', also after the model was built again' : '';

    it(`undo says so and leaves the older property edit alone${when}`, async () => {
      const room = await join();
      room.setStatus('Mine');
      room.setEastings(OWN[0]);
      assert.deepEqual(room.shared(), ['Mine', ...OWN]);
      room.theyMoveTheModel();
      if (rebuilt) await room.rebuild();
      room.undo();
      assert.deepEqual(room.shared(), ['Mine', ...THEIRS]);
      assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
      room.undo();
      assert.deepEqual(room.shared(), ['New', ...THEIRS], 'the next undo takes back the older edit');
    });

    it(`redo says so and does not bring back the property edit after it${when}`, async () => {
      const room = await join();
      room.setEastings(OWN[0]);
      room.setStatus('Mine');
      room.undo();
      room.undo();
      assert.deepEqual(room.shared(), ['New', 2600000, 1200000]);
      room.theyMoveTheModel();
      if (rebuilt) await room.rebuild();
      room.redo();
      assert.deepEqual(room.shared(), ['New', ...THEIRS]);
      assert.match(String(state().collabGeometryNotice), /can no longer be redone/);
      room.redo();
      assert.deepEqual(room.shared(), ['Mine', ...THEIRS], 'the next redo brings back the edit after it');
    });
  }
});
