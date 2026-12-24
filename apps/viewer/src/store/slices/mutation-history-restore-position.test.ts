/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14449: undoing a delete used to append the restored records after every
 * other added record, which also reordered the lines of the exported file.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StepExporter } from '@ifc-lite/export';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { activeChangesJsonMutations, changedEntityIds } from '@/components/viewer/export-changes-json';
import { changeOperations } from '@/lib/changes/change-operations';
import { revertChangeOperation } from '@/lib/changes/revert-change-operation';
import { encodeRoomAttributeEdit } from '@/lib/collab/entity-reference-wire';
import { entityForPath, pathForEntity, pathForGuid, registerEntityPath, registerStoreSlot } from '@/lib/collab/entity-paths';
import { useViewerStore } from '@/store';
import { inverseMutationTargets } from '@/store/slices/mutation-inverse-registry';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { fixtureStep, MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { pathForGuid, registerEntityPath, registerStoreSlot } from '@/lib/collab/entity-paths';

const store = () => useViewerStore.getState();

describe('undo of a delete keeps the order of added records (#14449)', () => {
  let mesher: ReturnType<typeof installScriptedMesher>;
  let view: MutablePropertyView;
  let walls: number[];

  beforeEach(async () => {
    mesher = installScriptedMesher();
    view = await seedModelingSession();
    walls = [0, 1, 2, 3].map(i => {
      const wall = store().addWall(MODEL_ID, STOREY, { Start: [0, i, 0], End: [5, i, 0], Thickness: 0.25, Height: 2.8 });
      assert.ok('expressId' in wall, 'error' in wall ? wall.error : '');
      return wall.expressId;
    });
    await settleRemesh();
  });
  afterEach(() => mesher.restore());

  const records = () => view.getNewEntities().map(row => row.expressId);
  /** Ids of the data lines, in file order. */
  const exportedLines = () => {
    const dataStore = store().models.get(MODEL_ID)!.ifcDataStore!;
    const { content } = new StepExporter(dataStore, view).export({ schema: 'IFC4', applyMutations: true });
    const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
    return [...text.matchAll(/^#(\d+)\s*=/gm)].map(match => Number(match[1]));
  };
  const snapshot = () => ({
    records: records(),
    lines: exportedLines(),
    walls: Array.from(view.getNewEntitiesOfType('IfcWall'), row => row.expressId),
    creationOrder: records().sort((a, b) => view.getNewEntityCreationOrder(a)! - view.getNewEntityCreationOrder(b)!),
  });

  /** Delete the walls as one undo step, the way a batch command records them. */
  function removeInOneStep(ids: readonly number[]): void {
    const before = store().undoStacks.get(MODEL_ID)?.length ?? 0;
    for (const id of ids) assert.equal(store().removeEntity(MODEL_ID, id), true);
    const written = (store().undoStacks.get(MODEL_ID) ?? []).slice(before);
    store().tagMutationBatch(written.map(mutation => mutation.id), 'delete-walls');
  }

  for (const [name, picks] of [
    ['the first wall', [0]],
    ['a wall in the middle', [2]],
    ['neighbouring walls in one step', [0, 1, 2]],
    ['walls in one step, last one first', [3, 1, 0]],
  ] as const) {
    it(`restores ${name} in place, through undo, redo and undo`, () => {
      const before = snapshot();
      assert.deepEqual(before.creationOrder, before.records);
      assert.deepEqual(before.walls, walls);

      removeInOneStep(picks.map(i => walls[i]));
      const deleted = snapshot();
      assert.deepEqual(deleted.walls, walls.filter((_, i) => !(picks as readonly number[]).includes(i)));

      store().undo(MODEL_ID);
      assert.deepEqual(snapshot(), before, 'after undo');
      store().redo(MODEL_ID);
      assert.deepEqual(snapshot(), deleted, 'after redo');
      store().undo(MODEL_ID);
      assert.deepEqual(snapshot(), before, 'after the second undo');
    });
  }

  it('redoing creations rebuilds the original order', () => {
    const before = snapshot();
    let steps = 0;
    while (store().canUndo(MODEL_ID)) { store().undo(MODEL_ID); steps++; }
    assert.equal(steps, walls.length);
    assert.deepEqual(records(), [], 'the placements and shapes of the walls are gone as well (#14743)');
    for (let i = 0; i < steps; i++) store().redo(MODEL_ID);
    assert.deepEqual(snapshot(), before);
  });
});

// #14743: undoing an added element takes back every record that was made for it.

const Position: [number, number, number] = [1, 1, 0];
type Added = { expressId: number } | { error: string };
const adds: Record<string, () => Added> = {
  column: () => store().addColumn(MODEL_ID, STOREY, { Position, Width: 0.3, Depth: 0.4, Height: 3 }),
  wall: () => store().addWall(MODEL_ID, STOREY, { Start: [0, 0, 0], End: [5, 0, 0], Thickness: 0.25, Height: 2.8 }),
  door: () => store().addDoor(MODEL_ID, STOREY, { Position, Width: 0.9, Height: 2.1 }),
  window: () => store().addWindow(MODEL_ID, STOREY, { Position, Width: 1.2, Height: 1.2 }),
};

describe('undo of an added element (#14743)', () => {
  let mesher: ReturnType<typeof installScriptedMesher>;
  let view: MutablePropertyView;
  beforeEach(async () => { mesher = installScriptedMesher(); view = await seedModelingSession(); });
  afterEach(() => mesher.restore());

  const add = (make: () => Added): number => {
    const added = make();
    assert.ok('expressId' in added, JSON.stringify(added));
    return added.expressId;
  };
  const session = () => ({
    records: view.getNewEntities().map(({ expressId, type, attributes }) => ({ expressId, type, attributes })),
    pending: view.hasPendingChanges(),
    effective: view.getEffectiveChanges(),
  });
  /** What the two changes-only exports count as changed. */
  const changes = () => ({
    json: activeChangesJsonMutations(MODEL_ID, view.getMutations(), useViewerStore).length,
    ifcx: changedEntityIds(MODEL_ID, view, useViewerStore).size,
  });
  const saved = () => {
    const { content } = new StepExporter(store().models.get(MODEL_ID)!.ifcDataStore!, view).export({ schema: 'IFC4', applyMutations: true });
    const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
    return text.split('\n').filter(line => /^#\d+\s*=/.test(line));
  };
  const count = (type: string) => view.getNewEntities().filter(row => row.type.toUpperCase() === type).length;

  /** Undo, redo and undo `make`; each time the session and the saved file must be as before or after it. */
  async function roundTrip(make: () => void): Promise<void> {
    const start = session(), file = saved();
    assert.deepEqual(changes(), { json: 0, ifcx: 0 });
    make();
    await settleRemesh();
    const added = session(), addedFile = saved();
    assert.ok(changes().json > 0 && changes().ifcx > 0);
    for (const [direction, state, lines] of [['undo', start, file], ['redo', added, addedFile], ['undo', start, file]] as const) {
      store()[direction](MODEL_ID);
      await settleRemesh();
      assert.deepEqual(session(), state, `the session after ${direction}`);
      assert.deepEqual(saved(), lines, `the saved file after ${direction}`);
      if (direction === 'undo') assert.deepEqual(changes(), { json: 0, ifcx: 0 }, 'no pending changes');
    }
    assert.equal(store().canUndo(MODEL_ID), false, 'the add was one step');
  }

  for (const [kind, make] of Object.entries(adds)) it(`removes the placement, shape and containment of a ${kind}`, () => roundTrip(() => {
    add(make);
    assert.equal(count('IFCRELCONTAINEDINSPATIALSTRUCTURE'), 1);
    assert.ok(count('IFCPRODUCTDEFINITIONSHAPE') === 1 && count('IFCLOCALPLACEMENT') >= 1);
  }));

  it('removes a door in a wall with its opening', async () => {
    const wall = add(adds.wall);
    await settleRemesh();
    const before = session();
    const door = store().addHostedFill(MODEL_ID, wall, { kind: 'door', params: { Offset: 1, Width: 0.9, Height: 2.1 } });
    assert.ok('expressId' in door, JSON.stringify(door));
    assert.equal(count('IFCOPENINGELEMENT'), 1);
    const after = session();
    store().undo(MODEL_ID);
    assert.deepEqual(session(), before);
    store().redo(MODEL_ID);
    assert.deepEqual(session(), after);
  });

  it('removes the placement made for a storey that had none', async () => {
    view = await seedModelingSession({ step: fixtureStep({}).replace("'L0',$,$,#41,", "'L0',$,$,$,") });
    await roundTrip(() => {
      add(adds.column);
      assert.match(String(view.getPositionalMutationsForEntity(STOREY)?.get(5)), /^#\d+$/);
    });
    assert.equal(view.getPositionalMutationsForEntity(STOREY), null);
  });

  it('leaves no reference to a removed placement in a shared room', async () => {
    view = await seedModelingSession({ step: fixtureStep({}).replace("'L0',$,$,#41,", "'L0',$,$,$,") });
    const { collabRoomId, collabSession, collabRoomModels, mirrorEntityCreate, mirrorEntityRemove, mirrorEntityGeometry, mirrorAttributeEdit } = store();
    const dataStore = store().models.get(MODEL_ID)!.ifcDataStore!, slot = { slotId: 'm0', pathPrefix: '/m0' };
    registerStoreSlot(dataStore, slot);
    const storey = pathForEntity(dataStore, STOREY)!;
    /** The room's records by path, with plain attribute names. */
    const room = new Map<string, Record<string, unknown>>([[storey, {}]]);
    const plain = (name: string) => name.replace('bsi::ifc::prop::', '');
    useViewerStore.setState({
      collabRoomId: 'room-a', collabSession: { roomId: 'room-a', transact: (run: () => unknown) => run() } as never, collabRoomModels: new Map([[MODEL_ID, slot]]),
      mirrorEntityCreate: (_model, id, _type, guid) => {
        const path = pathForEntity(dataStore, id) ?? (guid ? pathForGuid(dataStore, guid) : null);
        if (path) { registerEntityPath(dataStore, id, path); room.set(path, {}); }
      },
      mirrorEntityRemove: (_model, id) => { room.delete(pathForEntity(dataStore, id) ?? ''); },
      mirrorEntityGeometry: () => {},
      mirrorAttributeEdit: (_model, id, name, value) => {
        const record = room.get(pathForEntity(dataStore, id) ?? '');
        if (record) record[plain(name)] = encodeRoomAttributeEdit(dataStore, id, name, value);
      },
    });
    /** Paths of records that the file does not have. */
    const added = (paths: Iterable<string>) => [...paths].filter(path => !dataStore.getEntity?.(entityForPath(dataStore, path) ?? -1));
    /** Every added record that a room record names. */
    const named = () => added(Array.from(JSON.stringify([...room.values()]).matchAll(/"ifc-lite::entityPath":"([^"]+)"/g), match => match[1]));
    const placement = () => (room.get(storey)!.ObjectPlacement as Record<string, string> | null)?.['ifc-lite::entityPath'];
    try {
      add(adds.column);
      await settleRemesh();
      const path = placement();
      assert.ok(path && room.has(path), 'the room has the placement made for the storey');
      for (const direction of ['undo', 'redo', 'undo'] as const) {
        store()[direction](MODEL_ID);
        await settleRemesh();
        assert.equal(placement(), direction === 'redo' ? path : undefined, `the storey after ${direction}`);
        assert.deepEqual(named().filter(name => !room.has(name)), [], `no missing record after ${direction}`);
        assert.equal(room.has(path), direction === 'redo');
      }
      assert.deepEqual(added(room.keys()), []);
    } finally {
      useViewerStore.setState({ collabRoomId, collabSession, collabRoomModels, mirrorEntityCreate, mirrorEntityRemove, mirrorEntityGeometry, mirrorAttributeEdit });
    }
  });

  it('writes nothing when generating spaces fails halfway (#14829)', () => {
    const corners: [number, number, number][] = [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]];
    corners.forEach((Start, i) => add(() => store().addWall(MODEL_ID, STOREY, { Start, End: corners[(i + 1) % 4], Thickness: 0.2, Height: 3 })));
    const before = session(), steps = store().undoStacks.get(MODEL_ID)!.length;
    let calls = 0;
    // One GlobalId takes 16 numbers: the space is written, its first relationship is not.
    const guidRandom = () => { if (++calls > 16) throw new Error('no more numbers'); return 0.5; };
    assert.ok('error' in store().generateSpacesFromWalls(MODEL_ID, STOREY, { guidRandom }));
    assert.equal(calls, 17, 'a space had been written');
    assert.deepEqual(session(), before);
    assert.equal(store().undoStacks.get(MODEL_ID)!.length, steps);
  });

  it('removes only the last of two elements', () => {
    add(adds.wall);
    const first = session();
    add(adds.column);
    store().undo(MODEL_ID);
    assert.deepEqual(session(), first);
  });

  it('keeps a shape that something else uses by then, and keeps it a change', () => {
    const column = add(adds.column);
    const shape = String(view.getNewEntity(column)!.attributes[6]);
    // Written past the undo history, as a script does.
    const other = view.createEntity('IFCCOLUMN', ['0aaaaaaaaaaaaaaaaaaaaa', null, 'copy', null, null, null, shape, null, null]).expressId;
    const added = session();
    store().undo(MODEL_ID);
    const left = view.getNewEntities().map(({ expressId }) => expressId);
    assert.ok(!left.includes(column) && left.includes(other) && left.includes(Number(shape.slice(1))));
    assert.equal(count('IFCEXTRUDEDAREASOLID'), 1, 'and what the shape is made of');
    assert.equal(count('IFCRELCONTAINEDINSPATIALSTRUCTURE'), 0);
    for (const line of saved()) for (const [, id] of line.slice(line.indexOf('=')).matchAll(/#(\d+)/g)) {
      assert.ok(saved().some(row => row.startsWith(`#${id}=`)), `#${id} of ${line} exists`);
    }
    assert.ok(activeChangesJsonMutations(MODEL_ID, view.getMutations(), useViewerStore).some(({ entityId }) => entityId === Number(shape.slice(1))));
    assert.ok(changedEntityIds(MODEL_ID, view, useViewerStore).has(Number(shape.slice(1))), 'in the changes-only IFCX file as well');
    store().redo(MODEL_ID);
    assert.deepEqual(session(), added);
  });

  it('exports the storey placement that a second element still uses after the first was reverted', async () => {
    view = await seedModelingSession({ step: fixtureStep({}).replace("'L0',$,$,#41,", "'L0',$,$,$,") });
    const first = add(adds.column);
    const placement = Number(String(view.getPositionalMutationsForEntity(STOREY)?.get(5)).slice(1));
    const second = add(adds.column);
    await settleRemesh();
    const before = session();
    const exported = () => [activeChangesJsonMutations(MODEL_ID, view.getMutations(), useViewerStore).map(({ entityId }) => entityId),
      [...changedEntityIds(MODEL_ID, view, useViewerStore)]];
    const operation = changeOperations(store().undoStacks, store().mutationBatchTags, inverseMutationTargets(useViewerStore))
      .find(({ mutations }) => mutations.some(({ entityId }) => entityId === first));
    assert.deepEqual(revertChangeOperation(useViewerStore, operation!), { ok: true, mode: 'inverse' });
    assert.ok(!view.hasNewEntity(first) && view.hasNewEntity(second) && view.hasNewEntity(placement));
    for (const ids of exported()) assert.ok(!ids.includes(first) && ids.includes(second) && ids.includes(placement));
    store().undo(MODEL_ID);
    assert.deepEqual(session(), before);
    for (const ids of exported()) assert.ok(ids.includes(first) && ids.includes(second) && ids.includes(placement));
  });
});

/**
 * #14829: detecting rooms recorded only the IfcSpace records, so an undo left
 * their placements, shapes, properties and relationships in the model, and a
 * shared room was sent nothing.
 */
describe('spaces generated from walls (#14829)', () => {
  const s = () => useViewerStore.getState();
  const initial = s();
  const view = () => s().getMutationView(MODEL_ID)!;
  const records = () => view().getNewEntities().map(({ expressId, type }) => `${expressId} ${type}`).sort();
  const sets = (id: number) => [...view().getForEntity(id), ...view().getQuantitiesForEntity(id)].map(set => set.name).sort();

  /** Four walls around one 4 x 3 m room. */
  function addWalls(): void {
    const corners: [number, number, number][] = [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]];
    corners.forEach((Start, i) => {
      const wall = s().addWall(MODEL_ID, STOREY, { Start, End: corners[(i + 1) % 4], Thickness: 0.2, Height: 3 });
      assert.ok('expressId' in wall, 'error' in wall ? wall.error : '');
    });
  }

  function generate(): number {
    const result = s().generateSpacesFromWalls(MODEL_ID, STOREY);
    assert.ok('emitted' in result, 'error' in result ? result.error : '');
    assert.equal(result.emitted.length, 1);
    return result.emitted[0].result.spaceId;
  }

  beforeEach(async () => {
    await seedModelingSession();
    useViewerStore.setState({ collabRoomId: null, collabSession: null, collabRoomModels: new Map(), canCollabEdit: () => true });
  });
  afterEach(() => useViewerStore.setState(initial));

  it('one undo removes the spaces with everything written for them, and one redo brings it back', () => {
    addWalls();
    const before = records();
    const space = generate();
    const after = records(), named = sets(space);
    assert.ok(after.some(record => record.endsWith('IfcRelSpaceBoundary')) && after.some(record => record.endsWith('IfcExtrudedAreaSolid')));
    assert.ok(named.includes('Pset_SpaceCommon') && named.includes('Qto_SpaceBaseQuantities'));
    s().undo(MODEL_ID);
    assert.deepEqual(records(), before);
    s().redo(MODEL_ID);
    assert.deepEqual(records(), after);
    assert.deepEqual(sets(space), named);
  });

  it('a shared room gets the space with its shape, placement and relationships', () => {
    addWalls();
    const dataStore = s().models.get(MODEL_ID)!.ifcDataStore!;
    const slot = { slotId: 'm0', pathPrefix: '/m0' };
    registerStoreSlot(dataStore, slot);
    const sent: string[] = [];
    useViewerStore.setState({
      collabRoomId: 'room', collabRoomModels: new Map([[MODEL_ID, slot]]),
      collabSession: { roomId: 'room', transact: (run: () => void) => run() } as never,
      mirrorEntityCreate: (_model, id, type, key) => { sent.push(type.toUpperCase()); if (key) registerEntityPath(dataStore, id, pathForGuid(dataStore, key)); },
      mirrorAttributeEdit: () => {}, mirrorEntityRemove: () => {}, mirrorEntityGeometry: () => {},
    });
    generate();
    for (const type of ['IFCSPACE', 'IFCLOCALPLACEMENT', 'IFCEXTRUDEDAREASOLID', 'IFCRELAGGREGATES', 'IFCRELSPACEBOUNDARY']) {
      assert.ok(sent.includes(type), `${type} was sent`);
    }
  });
});
