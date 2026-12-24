/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14822: an attribute edited by name in a shared room went into the document under a name nobody reads, so everyone
 * who built the model afterwards saw the old value.
 *
 * Real parts throughout: the viewer store joins through its own `startCollab` and edits through its own actions, and
 * someone else builds the model from the document. Only the transport is replaced.
 */

import 'fake-indexeddb/auto';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import type { RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath as path, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { entityForPath, pathForEntity } from './entity-paths.js';
import { roomStepExportSource } from './room-step-export.js';

const WALL = '0wall00000000000000000', STOREY = '0storey000000000000000';
const STEP = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));', '#20=IFCLOCALPLACEMENT($,#6);',
  `#30=IFCBUILDINGSTOREY('${STOREY}',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);`,
  `#50=IFCWALL('${WALL}',$,'Wall','As drawn','Type A',$,$,$,$);`,
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50),#30);",
]);
const state = () => useViewerStore.getState();
const names = ['Name', 'Description', 'ObjectType'] as const;

async function join(options?: { owner?: boolean }) {
  const room = await joinRoom(STEP, options);
  return {
    ...room,
    edit: (name: string, value: string, before?: string, guid = WALL) => state().setAttribute(room.modelId, room.id(guid), name, value, before),
    /** What someone who joins now has as their model. */
    async late() {
      const model = await room.late();
      return {
        model,
        /** Name, Description and ObjectType, in the table and in the full record. */
        wall: () => {
          const id = entityForPath(model, path(WALL))!, { entities } = model;
          const shown = [entities.getName(id), entities.getDescription(id), entities.getObjectType(id)];
          const record = model.getEntity(id)!.attributes;
          assert.deepEqual([2, 3, 4].map((slot) => record[slot] ?? ''), shown, 'table and record agree');
          return shown;
        },
      };
    },
  };
}

const attributes = (doc: RoomDoc, guid = WALL) => collab.entityToJSON(collab.getEntity(doc, path(guid))!).attributes;

afterEach(leaveRoom);

async function exported(model: IfcDataStore): Promise<string> {
  const source = roomStepExportSource(model, undefined, 'late');
  assert.ok(source);
  const { content } = await new StepExporter(source.dataStore, source.mutationView).exportAsync({ schema: 'IFC4', applyMutations: true, includeGeometry: true });
  return typeof content === 'string' ? content : new TextDecoder().decode(content);
}

describe('attributes edited in a shared room (#14822)', () => {
  it('reach everyone who builds the model afterwards, as do undo and redo', async () => {
    const room = await join();
    const before = ['Wall', 'As drawn', 'Type A'], after = ['Renamed', 'As built', 'Type B'];
    names.forEach((name, i) => room.edit(name, after[i], before[i]));
    const { model, wall } = await room.late();
    assert.deepEqual(wall(), after);
    assert.match(await exported(model), /'Renamed','As built','Type B'/);
    for (const _ of names) state().undo(room.modelId);
    assert.deepEqual((await room.late()).wall(), before);
    for (const _ of names) state().redo(room.modelId);
    assert.deepEqual((await room.late()).wall(), after);
    assert.deepEqual(names.filter((name) => name in attributes(room.doc)), [], 'there is one value, in one place');
  });

  it('are gone for everyone when they are cleared, also from the exported file', async () => {
    const room = await join();
    room.edit('Description', '$', 'As drawn');
    const { model, wall } = await room.late();
    assert.deepEqual(wall().slice(0, 2), ['Wall', '']);
    assert.match(await exported(model), /'Wall',\$,'Type A'/);
  });

  it('stay numbers where the schema has one', async () => {
    const room = await join();
    room.edit('Elevation', '3.5', '0', STOREY);
    assert.equal(attributes(room.doc, STOREY)['bsi::ifc::prop::Elevation'], 3.5);
    room.edit('Name', '12', 'Level 0', STOREY);
    assert.equal(attributes(room.doc, STOREY)['bsi::ifc::prop::Name'], '12');
  });

  it('count in a room where an older viewer sent them, until someone writes a new value', async () => {
    const room = await join();
    // As that viewer sent them. The document has no order between these and the values of the file.
    collab.setAttribute(room.doc, path(WALL), 'Name', 'Older edit');
    collab.setAttribute(room.doc, path(WALL), 'Description', '$');
    // It also sent references, after the undo of a delete: numbers of records in its own file.
    collab.setAttribute(room.doc, path(WALL), 'ObjectPlacement', '#1');
    const { model, wall } = await room.late();
    assert.deepEqual(wall().slice(0, 2), ['Older edit', '']);
    assert.equal(model.getEntity(entityForPath(model, path(WALL))!)!.attributes[5] ?? null, null, 'no record of someone else');
    assert.match(await exported(model), /'Older edit',\$,'Type A'/);
    room.edit('Name', 'Newer edit', 'Older edit');
    assert.deepEqual((await room.late()).wall().slice(0, 2), ['Newer edit', '']);
    assert.equal('Name' in attributes(room.doc), false);
  });
});

describe('an element that was added in a shared room', () => {
  it('has its name for everyone, also after undo and redo (#14822)', async () => {
    const mesher = installScriptedMesher();
    try {
      const room = await join({ owner: true });
      const added = state().addWall(room.modelId, 30, { Start: [0, 5, 0], End: [3, 5, 0], Thickness: 0.2, Height: 3, Name: 'Added' });
      assert.ok('expressId' in added, 'error' in added ? added.error : '');
      const at = pathForEntity(room.store(), added.expressId)!;
      const name = async () => {
        const { model } = await room.late(), id = entityForPath(model, at);
        return id === null ? null : model.entities.getName(id);
      };
      assert.equal(await name(), 'Added');
      state().undo(room.modelId);
      assert.equal(await name(), null);
      state().redo(room.modelId);
      assert.equal(await name(), 'Added');
      await settleRemesh();
    } finally { mesher.restore(); }
  });
});

describe('an element of the file whose delete is undone in a shared room (#14773)', () => {
  it('is for everyone what it was, with the edits made in the room', async () => {
    const room = await join({ owner: true }), before = collab.entityToJSON(collab.getEntity(room.doc, path(WALL))!);
    room.edit('Name', 'Renamed', 'Wall');
    state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Status', 'New', PropertyValueType.Label);
    state().mirrorPlacementEdit(room.modelId, room.id(WALL), [1, 2, 0]);
    const edited = collab.entityToJSON(collab.getEntity(room.doc, path(WALL))!);
    assert.notDeepEqual(edited, before);
    assert.ok(state().removeEntity(room.modelId, room.id(WALL)));
    assert.equal(collab.hasEntity(room.doc, path(WALL)), false);
    assert.equal(entityForPath((await room.late()).model, path(WALL)), null);
    state().undo(room.modelId);
    assert.deepEqual(collab.entityToJSON(collab.getEntity(room.doc, path(WALL))!), edited);
    const { model, wall } = await room.late(), id = entityForPath(model, path(WALL))!;
    assert.equal(wall()[0], 'Renamed');
    assert.equal(model.spatialHierarchy?.elementToStorey.get(id), entityForPath(model, path(STOREY)));
    assert.equal(model.getProperties(id).find(({ name }) => name === 'Pset_Own')?.properties[0]?.value, 'New');
  });
});
