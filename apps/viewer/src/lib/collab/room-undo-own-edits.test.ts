/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14874: undo and redo of one's own edits in a shared room. A rebuild of the model took the steps of the edits the
 * room had, and an undo whose step was gone took an older edit back in its place.
 *
 * Real parts throughout: the viewer store joins through its own `startCollab`, edits through its own actions, and
 * rebuilds its model when the document changes. Only the transport is replaced.
 */

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { readStoreyInventory, reassignElementsToStoreyInStore } from '@ifc-lite/create';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { useViewerStore } from '@/store';
import { recordModellingCommit, recordModellingEdit } from '@/store/slices/mutation-modelling-records.js';
import { rememberPublishedEdit } from '@/store/slices/mutation-room-history.js';
import { leaveRoom, roomPath as path } from '@/test/room-viewer-harness.js';
import { BARE, OTHER, STOREY, UPPER, WALL, elsewhere, joinWalls, theirName, theirStatus, type Room } from '@/test/room-undo-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { entityForPath, pathForEntity } from './entity-paths.js';
import { noteOrigin } from './sent-edits.js';

const state = () => useViewerStore.getState();
let mesher: ReturnType<typeof installScriptedMesher>;
beforeEach(() => { mesher = installScriptedMesher(); });
afterEach(async () => { await settleRemesh(); leaveRoom(); mesher.restore(); });

describe('undo and redo of an own edit after the model was built again (#14874)', () => {
  /** Each kind of edit, and how the room shows it. */
  const EDITS: Array<{ kind: string; edit: (room: Room) => unknown; shown: (room: Room) => unknown }> = [
    { kind: 'a property', edit: ({ setStatus }) => setStatus(WALL, 'Mine'), shown: ({ property }) => property(WALL) },
    { kind: 'a new property', shown: ({ property }) => property(WALL, 'Pset_Own', 'Mark'),
      edit: ({ modelId, id }) => state().setProperty(modelId, id(WALL), 'Pset_Own', 'Mark', 'M1', PropertyValueType.Label) },
    { kind: 'a deleted property', edit: ({ modelId, id }) => state().deleteProperty(modelId, id(WALL), 'Pset_Own', 'Status'), shown: ({ property }) => property(WALL) },
    { kind: 'a new property set', shown: ({ property }) => property(WALL, 'Pset_New', 'x'),
      edit: ({ modelId, id }) => state().createPropertySet(modelId, id(WALL), 'Pset_New', [{ name: 'x', value: 5, type: PropertyValueType.Real }]) },
    { kind: 'a deleted property set', edit: ({ modelId, id }) => state().deletePropertySet(modelId, id(WALL), 'Pset_Own'), shown: ({ property }) => property(WALL) },
  ];
  for (const { kind, edit, shown } of EDITS) {
    it(`${kind}: after the own edit, and after someone else's elsewhere`, async (t) => {
      const room = await joinWalls(t), before = shown(room);
      await room.rebuilt(() => edit(room));
      const after = shown(room);
      assert.notDeepEqual(after, before);
      assert.ok(room.canUndo());
      await room.rebuilt(room.undo);
      assert.deepEqual(shown(room), before);
      await room.others(elsewhere);
      assert.deepEqual(shown(room), before);
      assert.ok(room.canRedo());
      await room.rebuilt(room.redo);
      assert.deepEqual(shown(room), after);
      await room.others(elsewhere);
      room.undo();
      assert.deepEqual(shown(room), before);
      assert.deepEqual(room.said(), []);
    });
  }

  for (const { name, before, field } of [{ name: 'Name', before: 'Wall', field: 'name' }, { name: 'Description', before: '', field: 'description' }] as const) {
    it(`the attribute ${name}${before ? '' : ', which had no value'}: the others see the undo and the redo`, async (t) => {
      const room = await joinWalls(t);
      await room.rebuilt(() => state().setAttribute(room.modelId, room.id(WALL), name, 'Mine', before || null));
      await room.others(elsewhere);
      await room.rebuilt(room.undo);
      assert.equal((await room.seen(WALL))[field], before);
      await room.rebuilt(room.redo);
      assert.equal((await room.seen(WALL))[field], 'Mine');
    });
  }

  it('someone who was there all along sees each step', async (t) => {
    const room = await joinWalls(t), person = room.person();
    const status = async () => {
      const model = await person.now();
      return model.getProperties(entityForPath(model, path(WALL))!).find(({ name }) => name === 'Pset_Own')?.properties[0]?.value;
    };
    await room.rebuilt(() => room.setStatus(WALL, 'Mine'));
    assert.equal(await status(), 'Mine');
    await room.rebuilt(room.undo);
    assert.equal(await status(), 'New');
    await room.rebuilt(room.redo);
    assert.equal(await status(), 'Mine');
  });

  it('several edits, each with a rebuild after it, go back one by one to what was there before each', async (t) => {
    const room = await joinWalls(t);
    for (const value of ['A', 'B', 'C']) await room.rebuilt(() => room.setStatus(WALL, value));
    for (const value of ['B', 'A', 'New']) { await room.rebuilt(room.undo); assert.deepEqual(room.status(), [value, 'New']); }
    assert.equal(room.canUndo(), false);
    for (const value of ['A', 'B', 'C']) { await room.rebuilt(room.redo); assert.deepEqual(room.status(), [value, 'New']); }
    assert.equal(room.canRedo(), false);
  });

  it('one command that wrote on two walls is one step', async (t) => {
    const room = await joinWalls(t), read = async () => [(await room.seen(WALL)).description, (await room.seen(OTHER)).description];
    await room.rebuilt(() => recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => {
      for (const guid of [WALL, OTHER]) draft.setPositionalAttribute(room.id(guid), 3, 'Both');
    }));
    assert.deepEqual(await read(), ['Both', 'Both']);
    await room.rebuilt(room.undo);
    assert.deepEqual(await read(), ['', '']);
    assert.equal(room.canUndo(), false);
    await room.rebuilt(room.redo);
    assert.deepEqual(await read(), ['Both', 'Both']);
  });

  it('a quantity the room took keeps its number, type and unit on both sides', async (t) => {
    const room = await joinWalls(t), set = (value: number) => state().setQuantity(room.modelId, room.id(WALL), 'Qto', 'Length', value, QuantityType.Length, 'm');
    set(3);
    set(4);
    const step = state().undoStacks.get(room.modelId)!.at(-1)!;
    // Nothing sends quantities yet. This is what sending one leaves behind.
    rememberPublishedEdit(step, state().collabSession!);
    noteOrigin(state().getMutationView(room.modelId)!, [step.id], 'sent');
    await room.others(elsewhere);
    const next = state().undoStacks.get(room.modelId)!.at(-1)!;
    // An unsent edit lies below it, so both were written again, under a new number.
    assert.deepEqual({ ...next, id: '', entityId: 0 }, { ...step, id: '', entityId: 0 });
    assert.deepEqual([next.oldValue, next.newValue, next.unit], [3, 4, 'm']);
  });

  it('an unsent quantity that was undone, came over a rebuild and was redone is kept over the next one', async (t) => {
    const room = await joinWalls(t);
    const length = () => state().getMutationView(room.modelId)!.getQuantitiesForEntity(room.id(WALL)).flatMap(({ quantities }) => quantities);
    state().setQuantity(room.modelId, room.id(WALL), 'Qto', 'Length', 3, QuantityType.Length, 'm');
    const [made] = length();
    room.undo();
    await room.others(elsewhere);
    room.redo();
    await room.others(elsewhere);
    assert.deepEqual(length(), [made]);
    room.undo();
    assert.deepEqual(length(), []);
  });
});

describe('adding and deleting an element, undone after the model was built again (#14874)', () => {
  it('an added wall goes for everyone with all its parts, also the placement it gave its storey, and comes back', async (t) => {
    const room = await joinWalls(t), records = () => [...room.doc.getMap('entities').keys()].sort(), before = records();
    const placement = () => collab.entityToJSON(collab.getEntity(room.doc, path(BARE))!).attributes['bsi::ifc::prop::ObjectPlacement'] ?? null;
    assert.equal(placement(), null);
    const wall = await room.rebuilt(() => {
      const id = recordModellingCommit(useViewerStore, room.modelId, (editor) => {
        const place = (parent: number | null) => {
          const point = editor.addEntity('IFCCARTESIANPOINT', [[0, 0, 0]]).expressId;
          const axes = editor.addEntity('IFCAXIS2PLACEMENT3D', [`#${point}`, null, null]).expressId;
          return editor.addEntity('IFCLOCALPLACEMENT', [parent && `#${parent}`, `#${axes}`]).expressId;
        };
        const storey = place(null);
        editor.setPositionalAttribute(room.id(BARE), 5, `#${storey}`);
        return editor.addEntity('IFCWALL', ['0added0000000000000000', null, 'Added', null, null, `#${place(storey)}`, null, null, null]).expressId;
      });
      return pathForEntity(room.store(), id)!;
    });
    const added = records(), given = placement();
    assert.equal(added.length, before.length + 7);
    assert.notEqual(given, null);
    assert.ok(entityForPath(room.store(), wall));
    assert.ok(room.canUndo());
    await room.rebuilt(room.undo);
    assert.deepEqual(records(), before, 'nothing of it stays');
    assert.equal(placement(), null);
    assert.equal(entityForPath(await room.late(), wall), null);
    assert.equal(entityForPath(room.store(), wall), null);
    await room.rebuilt(room.redo);
    assert.deepEqual([records(), placement()], [added, given]);
    const model = await room.late();
    assert.equal(model.entities.getName(entityForPath(model, wall)!), 'Added');
    await room.rebuilt(room.undo);
    assert.deepEqual([records(), placement()], [before, null]);
    assert.deepEqual(room.said(), []);
  });

  it('a deleted wall comes back as it was, and goes again', async (t) => {
    const room = await joinWalls(t), before = collab.entityToJSON(collab.getEntity(room.doc, path(WALL))!);
    // As a record: the tool finds no elements of the file in the model someone who joined has (#14903).
    await room.rebuilt(() => recordModellingCommit(useViewerStore, room.modelId, (editor) => editor.getMutationView().deleteEntity(room.id(WALL))));
    assert.equal(entityForPath(room.store(), path(WALL)), null);
    await room.others(elsewhere);
    await room.rebuilt(room.undo);
    assert.deepEqual(collab.entityToJSON(collab.getEntity(room.doc, path(WALL))!), before);
    assert.equal((await room.seen(WALL)).status, 'New');
    assert.ok(room.id(WALL));
    await room.rebuilt(room.redo);
    assert.equal(collab.hasEntity(room.doc, path(WALL)), false);
  });
});

it('the owner moves a wall to another storey: undo takes back that and not the older edit, also after a change of someone else (#14874)', async (t) => {
  // Someone who joined cannot move a wall yet: the tool refuses the model they have (#14903).
  const room = await joinWalls(t, true);
  const storey = () => {
    const { outgoing } = readStoreyInventory(room.store(), state().getMutationView(room.modelId)!);
    return [STOREY, UPPER].filter((guid) => outgoing.get(room.id(guid))?.some(({ children }) => children.includes(room.id(WALL))));
  };
  await room.rebuilt(() => room.setStatus(WALL, 'Mine'));
  await room.rebuilt(() => recordModellingCommit(useViewerStore, room.modelId,
    (editor, store) => reassignElementsToStoreyInStore(store, editor, [room.id(WALL)], room.id(STOREY), room.id(UPPER))));
  assert.deepEqual(storey(), [UPPER]);
  await room.others(theirName(OTHER));
  room.undo();
  assert.deepEqual([storey(), room.status()], [[STOREY], ['Mine', 'New']], 'the older edit stays');
  room.redo();
  assert.deepEqual([storey(), room.status()], [[UPPER], ['Mine', 'New']]);
  room.undo();
  room.undo();
  assert.deepEqual([storey(), room.status()], [[STOREY], ['New', 'New']]);
  assert.deepEqual(room.said(), []);
});

for (const owner of [false, true]) {
  describe(`${owner ? 'the owner' : 'someone who joined'} edits wall 1, then wall 2, and someone else changes wall 2 (#14874)`, () => {
    const start = async (t: TestContext) => {
      const room = await joinWalls(t, owner);
      for (const guid of [WALL, OTHER]) await room.rebuilt(() => room.setStatus(guid, 'Mine'));
      return room;
    };

    it('the same value: undo says why and leaves wall 1 alone; the next one takes wall 1 back', async (t) => {
      const room = await start(t);
      await room.others(theirStatus(OTHER));
      room.undo();
      assert.deepEqual(room.status(), ['Mine', 'Theirs']);
      assert.equal(room.said().length, 1);
      assert.match(room.said()[0], /cannot be undone: someone else has changed the same value/);
      assert.equal(room.canRedo(), false);
      await room.rebuilt(room.undo);
      assert.deepEqual(room.status(), ['New', 'Theirs']);
      assert.equal(room.said().length, 1, 'said once');
      assert.equal(room.canUndo(), false);
      await room.rebuilt(room.redo);
      assert.deepEqual(room.status(), ['Mine', 'Theirs']);
      assert.equal(room.canRedo(), false);
    });

    it('another value: undo and redo work on wall 2, and leave the other value', async (t) => {
      const room = await start(t);
      await room.others(theirName(OTHER));
      await room.rebuilt(room.undo);
      assert.deepEqual(room.status(), ['Mine', 'New']);
      await room.rebuilt(room.redo);
      assert.deepEqual(room.status(), ['Mine', 'Mine']);
      assert.equal((await room.seen(OTHER)).name, 'Theirs');
      assert.deepEqual(room.said(), []);
    });

    it('the same value while both are undone: redo says why and does not bring the later edit back in its place', async (t) => {
      const room = await start(t);
      for (let step = 0; step < 2; step++) await room.rebuilt(room.undo);
      await room.others(theirStatus(WALL));
      room.redo();
      assert.deepEqual(room.status(), ['Theirs', 'New']);
      assert.match(room.said().join(), /^This change cannot be redone: someone else has changed the same value/);
      await room.rebuilt(room.redo);
      assert.deepEqual(room.status(), ['Theirs', 'Mine']);
      assert.equal(room.canRedo(), false);
    });

    it('wall 2 removed: undo says so and leaves wall 1 alone', async (t) => {
      const room = await start(t);
      await room.others((doc) => { collab.deleteEntity(doc, path(OTHER)); });
      room.undo();
      assert.equal(room.property(WALL), 'Mine');
      assert.match(room.said().join(), /^Your last change cannot be undone: someone else has removed the element/);
      await room.rebuilt(room.undo);
      assert.equal(room.property(WALL), 'New');
      assert.equal(collab.hasEntity(room.doc, path(OTHER)), false);
    });
  });

  it(`${owner ? 'the owner' : 'someone who joined'} is not offered an undo when no step is left, and is told why (#14874)`, async (t) => {
    const room = await joinWalls(t, owner);
    await room.rebuilt(() => room.setStatus(WALL, 'Mine'));
    await room.others(theirStatus(WALL));
    assert.equal(room.canUndo(), false);
    assert.match(String(state().collabGeometryNotice), /Someone else has changed a value or element that you had changed too/);
    room.undo();
    assert.deepEqual(room.status(), ['Theirs', 'New']);
  });
}
