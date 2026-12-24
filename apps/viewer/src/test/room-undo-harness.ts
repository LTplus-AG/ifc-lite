/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Two walls in a shared room, for tests of undo and redo after the model was built again (#14874). */

import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { PropertyValueType } from '@ifc-lite/data';
import { toast } from '@/components/ui/toast';
import { useViewerStore } from '@/store';
import { modelEditTarget } from '@/store/slices/mutation-modelling-records.js';
import { entityForPath } from '@/lib/collab/entity-paths.js';
import { roomYjs, type RoomDoc } from './collab-room-harness.js';
import { joinRoom, roomPath as path, stepFile } from './room-viewer-harness.js';

export const WALL = '0wall00000000000000000', OTHER = '0wall00000000000000001', STOREY = '0storey000000000000000', UPPER = '1storey000000000000000';
/** This one has no placement in the file. */
export const BARE = '2storey000000000000000';
const STEP = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));', '#20=IFCLOCALPLACEMENT($,#6);', '#21=IFCLOCALPLACEMENT(#20,#6);',
  `#30=IFCBUILDINGSTOREY('${STOREY}',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);`,
  `#31=IFCBUILDINGSTOREY('${UPPER}',$,'Level 1',$,$,#20,$,$,.ELEMENT.,3.);`,
  `#32=IFCBUILDINGSTOREY('${BARE}',$,'Level 2',$,$,$,$,$,.ELEMENT.,6.);`,
  `#50=IFCWALL('${WALL}',$,'Wall',$,$,#21,$,$,$);`, `#51=IFCWALL('${OTHER}',$,'Other wall',$,$,$,$,$,$);`,
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30,#31,#32));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#51),#30);",
  "#60=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('New'),$);",
  "#61=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_Own',$,(#60));",
  "#62=IFCRELDEFINESBYPROPERTIES('0relps0000000000000000',$,$,$,(#50),#61);",
  "#63=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('New'),$);",
  "#64=IFCPROPERTYSET('0pset00000000000000001',$,'Pset_Own',$,(#63));",
  "#65=IFCRELDEFINESBYPROPERTIES('0relps0000000000000001',$,$,$,(#51),#64);",
]);
const state = () => useViewerStore.getState();

/** The viewer store in that room, and what someone does and sees there. */
export async function joinWalls(t: TestContext, owner = false) {
  const said: string[] = [];
  t.mock.method(toast, 'info', (message: string) => { said.push(message); });
  const room = await joinRoom(STEP, { owner }), { modelId, id, doc } = room;
  /** Run `change`, and wait until the model was built again after it. The owner has the file, which stays. */
  const rebuilt = async <T>(change: () => T): Promise<T> => {
    const before = room.store(), result = change();
    if (owner) { await new Promise((next) => setTimeout(next, 0)); return result; }
    for (const end = Date.now() + 30_000; room.store() === before;) {
      assert.ok(Date.now() < end, 'the model was not built again');
      await new Promise((next) => setTimeout(next, 20));
    }
    modelEditTarget(state(), modelId);
    return result;
  };
  const property = (guid: string, set = 'Pset_Own', name = 'Status') => collab.getPropertyValue(doc, path(guid), set, name)?.value;
  return {
    ...room, rebuilt,
    /** What was said about steps that are gone. */
    said: () => said.filter((message) => /undone|redone/.test(message)),
    setStatus: (guid: string, value: string) => state().setProperty(modelId, id(guid), 'Pset_Own', 'Status', value, PropertyValueType.Label),
    undo: () => state().undo(modelId),
    redo: () => state().redo(modelId),
    canUndo: () => state().canUndo(modelId),
    canRedo: () => state().canRedo(modelId),
    /** Someone else changes the document. */
    others: (change: (doc: RoomDoc) => void) => rebuilt(() => {
      const copy: RoomDoc = collab.createCollabDoc();
      roomYjs.applyUpdate(copy, roomYjs.encodeStateAsUpdate(doc));
      change(copy);
      roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(copy));
    }),
    property,
    /** The Status of both walls: in the room, which must agree with what is shown here. */
    status: () => [WALL, OTHER].map((guid) => {
      const shared = property(guid);
      assert.equal(state().getMutationView(modelId)!.getPropertyValue(id(guid), 'Pset_Own', 'Status'), shared, 'here as in the room');
      return shared;
    }),
    /** What someone who joins now reads on a wall. */
    async seen(guid: string) {
      const model = await room.late(), entity = entityForPath(model, path(guid))!;
      return {
        status: model.getProperties(entity).find(({ name }) => name === 'Pset_Own')?.properties.find(({ name }) => name === 'Status')?.value,
        name: model.entities.getName(entity), description: model.entities.getDescription(entity),
      };
    },
  };
}
export type Room = Awaited<ReturnType<typeof joinWalls>>;

/** What someone else changes. */
export const elsewhere = (doc: RoomDoc) => { collab.createEntity(doc, path(`new-${Math.random()}`), { ifcClass: 'IfcWall' }); };
export const theirStatus = (guid: string) => (doc: RoomDoc) => { collab.setPropertyValue(doc, path(guid), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'Theirs' }); };
export const theirName = (guid: string) => (doc: RoomDoc) => { collab.setAttribute(doc, path(guid), 'bsi::ifc::prop::Name', 'Theirs'); };
