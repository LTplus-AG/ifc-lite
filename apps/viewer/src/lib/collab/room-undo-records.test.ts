/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14874: an undo or redo of a step from before a rebuild, for those who go by the records of the edit view: the STEP
 * export, the list of changes, and the question before leaving the room.
 */

import 'fake-indexeddb/auto';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { PropertyValueType, QuantityType, type Quantity } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import type { Mutation } from '@ifc-lite/mutations';
import { activeChangesJsonMutations } from '@/components/viewer/export-changes-json.js';
import { snapshotPropertyOverlay } from '@/lib/ids/property-overlay-snapshot.js';
import { recordRun } from '@/lib/model-placement/history.js';
import { useViewerStore } from '@/store';
import { revertedMutationIds } from '@/store/slices/mutation-inverse-registry.js';
import { recordModellingEdit } from '@/store/slices/mutation-modelling-records.js';
import { rememberPublishedEdit } from '@/store/slices/mutation-room-history.js';
import { leavingLosesEdits } from '@/store/slices/unsent-edit-leave.js';
import { leaveRoom, parseStep, roomPath as path } from '@/test/room-viewer-harness.js';
import { OTHER, WALL, joinWalls, theirName, type Room } from '@/test/room-undo-harness.js';
import { roomStepExportSource } from './room-step-export.js';
import { noteOrigin, unsentEdits } from './sent-edits.js';

const state = () => useViewerStore.getState();
const view = ({ modelId }: Room) => state().getMutationView(modelId)!;
const topStep = ({ modelId }: Room): Mutation => state().undoStacks.get(modelId)!.at(-1)!;

/** Nothing sends quantities yet. This is what sending the last edit leaves behind here. */
function asSent(room: Room): void {
  rememberPublishedEdit(topStep(room), state().collabSession!);
  noteOrigin(view(room), [topStep(room).id], 'sent');
}

/** What the STEP file has on the first wall, exported as things stand now. */
async function exported(room: Room) {
  const source = roomStepExportSource(room.store(), view(room), room.modelId);
  assert.ok(source, 'the room can be exported as STEP');
  const { content } = await new StepExporter(source.dataStore, source.mutationView).exportAsync({ schema: 'IFC4', applyMutations: true, includeGeometry: true });
  const text = typeof content === 'string' ? content : new TextDecoder().decode(content), file = await parseStep(text);
  const wall = [...file.entityIndex.byType.get('IFCWALL') ?? []].find((id) => file.entities.getGlobalId(id) === WALL)!;
  return {
    // As written: the table of a file does not have every description.
    record: text.split('\n').find((line) => line.startsWith(`#${wall}=`)),
    properties: file.getProperties(wall).flatMap((set) => set.properties.map(({ name, value }) => [set.name, name, value])).sort(),
    quantities: file.getQuantities(wall).flatMap((set) => set.quantities.map(({ name, value }) => [set.name, name, value])).sort(),
  };
}

afterEach(leaveRoom);

describe('the STEP export right after an undo or redo of a step from before a rebuild (#14874)', () => {
  const EDITS: Array<{ kind: string; edit: (room: Room) => unknown }> = [
    { kind: 'a property', edit: ({ setStatus }) => setStatus(WALL, 'Mine') },
    { kind: 'a new property', edit: ({ modelId, id }) => state().setProperty(modelId, id(WALL), 'Pset_Own', 'Mark', 'M1', PropertyValueType.Label) },
    { kind: 'a deleted property', edit: ({ modelId, id }) => state().deleteProperty(modelId, id(WALL), 'Pset_Own', 'Status') },
    { kind: 'a new property set', edit: ({ modelId, id }) =>
      state().createPropertySet(modelId, id(WALL), 'Pset_New', [{ name: 'x', value: 5, type: PropertyValueType.Real }]) },
    { kind: 'a deleted property set', edit: ({ modelId, id }) => state().deletePropertySet(modelId, id(WALL), 'Pset_Own') },
    { kind: 'the name', edit: ({ modelId, id }) => state().setAttribute(modelId, id(WALL), 'Name', 'Mine', 'Wall') },
    { kind: 'a description where there was none', edit: ({ modelId, id }) => state().setAttribute(modelId, id(WALL), 'Description', 'Mine', null) },
    { kind: 'a place in the record', edit: ({ modelId, id }) => recordModellingEdit(useViewerStore, modelId, (_methods, draft) => {
      draft.setPositionalAttribute(id(WALL), 3, 'Measured');
    }) },
    { kind: 'a quantity, once those are sent', edit: (room) => {
      state().setQuantity(room.modelId, room.id(WALL), 'Qto', 'Length', 4, QuantityType.Length);
      asSent(room);
      collab.setQuantityValue(room.doc, path(WALL), 'Qto', 'Length', 4);
    } },
  ];
  for (const { kind, edit } of EDITS) {
    it(`${kind}: has what the undo left, and what the redo left`, async (t) => {
      const room = await joinWalls(t), before = await exported(room);
      await room.rebuilt(() => edit(room));
      const after = await exported(room);
      assert.notDeepEqual(after, before);
      room.undo();
      assert.deepEqual(await exported(room), before);
      room.redo();
      assert.deepEqual(await exported(room), after);
    });
  }

  // What the export reads has a record of each of them (#14874).
  for (const { kind, edit } of EDITS.filter(({ kind }) => ['a property', 'the name', 'a quantity, once those are sent'].includes(kind))) {
    it(`${kind}: after several undos and redos only the last one counts`, async (t) => {
      const room = await joinWalls(t), before = await exported(room);
      await room.rebuilt(() => edit(room));
      const after = await exported(room);
      assert.notDeepEqual(after, before);
      for (const step of [room.undo, room.redo, room.undo]) step();
      assert.deepEqual(await exported(room), before);
      for (const step of [room.redo, room.undo, room.redo]) step();
      assert.deepEqual(await exported(room), after);
    });
  }

  it('an unsent quantity that was undone before the rebuild and redone after it is in the file', async (t) => {
    const room = await joinWalls(t);
    state().setQuantity(room.modelId, room.id(WALL), 'Qto', 'Length', 4, QuantityType.Length);
    room.undo();
    await room.others(theirName(OTHER));
    room.redo();
    assert.deepEqual((await exported(room)).quantities, [['Qto', 'Length', 4]]);
    assert.ok(leavingLosesEdits(useViewerStore), 'leaving the room asks first');
    room.undo();
    assert.deepEqual((await exported(room)).quantities, []);
    assert.equal(leavingLosesEdits(useViewerStore), false);
  });
});

describe('an undo and a redo of a step from before a rebuild are no edits of their own (#14874)', () => {
  it('each goes to the room once, and is no change, no unsent edit and no step', async (t) => {
    const room = await joinWalls(t);
    await room.rebuilt(() => room.setStatus(WALL, 'Mine'));
    let updates = 0;
    room.doc.on('update', () => { updates += 1; });
    const steps = () => [state().undoStacks.get(room.modelId)?.length ?? 0, state().redoStacks.get(room.modelId)?.length ?? 0];
    for (const [replay, value, expected] of [[room.undo, 'New', [0, 1]], [room.redo, 'Mine', [1, 0]]] as const) {
      const sent = updates;
      replay();
      assert.equal(updates, sent + 1);
      assert.deepEqual(steps(), expected);
      assert.deepEqual(unsentEdits(view(room), revertedMutationIds(useViewerStore, room.modelId)), []);
      assert.deepEqual(activeChangesJsonMutations(room.modelId, view(room).getMutations(), useViewerStore), []);
      assert.equal(leavingLosesEdits(useViewerStore), false);
      // The IDS check in the worker finds the elements to look at by the records.
      assert.match(JSON.stringify(snapshotPropertyOverlay(view(room))), new RegExp(`"${value}"`));
    }
    await room.others(theirName(OTHER));
    assert.deepEqual(view(room).getMutations(), [], 'nothing of it is carried over the next rebuild');
    assert.deepEqual(room.status(), ['Mine', 'New']);
  });
});

describe('a deleted quantity set with a unit of its own, undone after a rebuild (#14874)', () => {
  /** The wall has 3 m in a file of another length unit, as the reader of a file gives it. */
  const deleteSet = async (room: Room, unit: Partial<Quantity>) => {
    const wall = room.id(WALL);
    view(room).setQuantityExtractor((id) => id !== wall ? []
      : [{ name: 'Qto', quantities: [{ name: 'Length', type: QuantityType.Length, value: 3, ...unit }] }]);
    recordRun(state, room.modelId)([view(room).deleteQuantitySet(wall, 'Qto')]);
    asSent(room);
    await room.others(theirName(OTHER));
  };
  const lengths = (room: Room) => view(room).getQuantitiesForEntity(room.id(WALL)).flatMap(({ quantities }) => quantities.map(({ value, unit }) => [value, unit]));

  it('comes back with its value and unit, also after a redo', async (t) => {
    const room = await joinWalls(t);
    await deleteSet(room, { explicitUnit: 'm', explicitUnitSiScale: 1 });
    room.undo();
    assert.deepEqual(lengths(room), [[3, 'm']]);
    room.redo();
    assert.deepEqual(lengths(room), []);
    room.undo();
    assert.deepEqual(lengths(room), [[3, 'm']]);
  });

  it('does not come back as a bare number when its unit is not known, and that is said', async (t) => {
    const room = await joinWalls(t);
    await deleteSet(room, { explicitUnitUnresolved: true });
    assert.equal(room.canUndo(), false);
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
  });
});
