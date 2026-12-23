/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14700: an element added with a modelling tool must reach a shared room as completely as one a script adds.
 * The tool only published the element's class: no name, tag, placement or shape, so nobody else saw them.
 *
 * Real parts throughout: the viewer store's own `add*` actions and undo/redo, the outbound mirrors, a Yjs
 * document per person, and `createRoomReconstructor` for the recipient's model.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { toast } from '@/components/ui/toast';
import { useViewerStore } from '@/store';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import { runMirrorEntityCreate } from '@/store/slices/collabSlice.mirrors.js';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import type { AuthoredElement } from '@/store/slices/authoredElement.js';
import { fakeSession, joiner, localIdOf, ownerShare, type RoomDoc } from '@/test/collab-room-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { pathForEntity, registerStoreSlot } from './entity-paths.js';
import { referencedExpressIds } from './entity-reference-wire.js';
import { roomSlotRef } from './model-slot-ref.js';
import { mirrorAttribute, mirrorEntityDelete } from './mutation-bridge.js';

const MODEL = 'owner-model';
const STOREY = 30;
const SLOT = roomSlotRef(0);
const docApi = collab as unknown as Parameters<typeof mirrorAttribute>[0];

/** `#30` has a placement; `#31` has none, so an add writes one for it first. */
const STEP = [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('storey.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj000000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));',
  '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#9=IFCUNITASSIGNMENT((#91));',
  '#91=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#20=IFCLOCALPLACEMENT($,#6);',
  "#30=IFCBUILDINGSTOREY('0storey0000000000000000',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);",
  "#31=IFCBUILDINGSTOREY('0storey0000000000000001',$,'Level 1',$,$,$,$,$,.ELEMENT.,3.);",
  "#40=IFCRELAGGREGATES('0relagg0000000000000000',$,$,$,#1,(#30,#31));",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

const text = { Name: 'Tool 12', Description: 'Made with a tool', ObjectType: 'Type A' };
const tagged = { ...text, Tag: 'T1' };
const line = { Start: [0, 0, 0] as [number, number, number], End: [4, 0, 0] as [number, number, number] };
const ELEMENTS: AuthoredElement[] = [
  { kind: 'wall', params: { ...tagged, ...line, Thickness: 0.2, Height: 3 } },
  { kind: 'column', params: { ...tagged, Position: [0, 0, 0], Width: 0.3, Depth: 0.3, Height: 3 } },
  { kind: 'slab', params: { ...tagged, Position: [0, 0, 0], Width: 4, Depth: 3, Thickness: 0.2 } },
  { kind: 'beam', params: { ...tagged, ...line, Width: 0.2, Height: 0.4 } },
  { kind: 'member', params: { ...tagged, ...line, Width: 0.1, Height: 0.1 } },
  { kind: 'plate', params: { ...tagged, Position: [0, 0, 0], Width: 1, Depth: 1, Thickness: 0.02 } },
  { kind: 'door', params: { ...tagged, Position: [0, 0, 0], Width: 0.9, Height: 2.1 } },
  { kind: 'window', params: { ...tagged, Position: [0, 0, 1], Width: 1.2, Height: 1.2 } },
  { kind: 'space', params: { ...text, Position: [0, 0, 0], Width: 4, Depth: 3, Height: 3 } },
];

type Added = { expressId: number } | { error: string };
const actionOf = (kind: string) => `add${kind[0].toUpperCase()}${kind.slice(1)}`;
/** The same call on the viewer store (a tool) or on the `bim.store` adapter (a script). */
function add(target: object, element: AuthoredElement, storey = STOREY): Added {
  const action = Reflect.get(target, actionOf(element.kind)) as (m: string, s: number, p: unknown) => Added;
  return action.call(target, MODEL, storey, element.params);
}
function added(result: Added): number {
  assert.ok('expressId' in result, 'error' in result ? result.error : '');
  return result.expressId;
}

/** The viewer store holding a shared model, wired to a real room document. */
async function sharedRoom() {
  const bytes = new TextEncoder().encode(STEP);
  const store: IfcDataStore = await new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
  registerStoreSlot(store, SLOT);
  const doc = collab.createCollabDoc();
  const blobs = new collab.MemoryBlobStore();
  await ownerShare(doc, blobs, [{
    modelId: MODEL, name: 'storey.ifc', store, isIfcx: false, meshes: [], idOffset: 0,
    schemaVersion: 'IFC4', fileName: 'storey.ifc', portableStepSource: bytes,
  }], new Map([[MODEL, SLOT]]));
  const session = fakeSession(doc);
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel(MODEL), ifcDataStore: store, geometryResult: null }),
    editEnabled: true, collabRoomId: 'tools', collabSession: session, collabRoomModels: new Map([[MODEL, SLOT]]),
    canCollabEdit: () => true,
    mutationViews: new Map([[MODEL, new MutablePropertyView(store.properties, MODEL)]]),
    storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(),
    removedNewEntities: new Map(), removedMeshes: new Map(), mutationVersion: 0,
    mirrorEntityCreate: (_model, entityId, ifcType, guid, _mesh, initialAttributes, sourceExpressId) => runMirrorEntityCreate({
      session, store, apis: { doc: docApi, placement: collab, geom: collab }, entityId, ifcType, guid, mesh: null,
      initialAttributes, sourceExpressId,
    } as unknown as Parameters<typeof runMirrorEntityCreate>[0]),
    mirrorAttributeEdit: (_model, entityId, name, value) => mirrorAttribute(docApi, session, store, entityId, name, value),
    mirrorEntityRemove: (_model, entityId) => mirrorEntityDelete(docApi, session, store, entityId),
    mirrorEntityGeometry: () => {},
  });
  return { store, doc, blobs, seeded: new Set([...collab.iterEntities(doc)].map(([path]) => path)) };
}
type Room = Awaited<ReturnType<typeof sharedRoom>>;

/**
 * Every record the room gained, its own identities replaced so two rooms can be compared. `added` leaves out what
 * the file itself holds (its storey placement, its context), which the room keeps once something has referred to it.
 */
function records({ doc, seeded }: Room, which: 'all' | 'added' = 'all'): string[] {
  const own = [...collab.iterEntities(doc)].filter(([path, entity]) => !seeded.has(path)
    && (which === 'all' || !('ifc-lite::sourceExpressId' in collab.entityToJSON(entity).meta)));
  const paths = new Set(own.map(([path]) => path));
  return own.map(([, entity]) => JSON.stringify(collab.entityToJSON(entity), (key, value) =>
    typeof value === 'string' && paths.has(value) ? '<new record>' : key === 'updatedAt' || key === 'createdAt' ? undefined : value)).sort();
}

const prop = (doc: RoomDoc, path: string, name: string) => collab.getAttribute(doc, path, `bsi::ifc::prop::${name}`);
/** The record an attribute refers to, by its room path. */
const refersTo = (doc: RoomDoc, path: string, name: string) =>
  (prop(doc, path, name) as { 'ifc-lite::entityPath'?: string } | null)?.['ifc-lite::entityPath'];

let mesher: ReturnType<typeof installScriptedMesher>;
const initial = useViewerStore.getState();
beforeEach(() => { mesher = installScriptedMesher(); });
afterEach(async () => { await settleRemesh(); mesher.restore(); useViewerStore.setState(initial, true); });

for (const element of ELEMENTS) {
  describe(`${actionOf(element.kind)} in a shared room (#14700)`, () => {
    it('gives the room the same records as the script call', async () => {
      const byScript = await sharedRoom();
      added(add(createStoreAdapter(useViewerStore), element));
      const expected = records(byScript);
      assert.ok(expected.length > 5, 'the script publishes the whole graph');

      const byTool = await sharedRoom();
      added(add(useViewerStore.getState(), element));
      assert.deepEqual(records(byTool), expected);
    });

    it('shows its name and tag to another person', async () => {
      const room = await sharedRoom();
      const path = pathForEntity(room.store, added(add(useViewerStore.getState(), element)));
      assert.ok(path);
      const peer = joiner(room.doc, room.blobs, 'tools');
      await peer.reconstructor.reconstruct();
      const [model] = peer.store.get().models.values();
      const entities = model.ifcDataStore!.entities, id = localIdOf(model, path);
      assert.equal(entities.getName(id), text.Name);
      assert.equal(entities.getDescription(id), text.Description);
      assert.equal(entities.getObjectType(id), text.ObjectType);
      if ('Tag' in element.params) assert.equal(prop(room.doc, path, 'Tag'), 'T1');
      assert.ok(collab.hasEntity(room.doc, refersTo(room.doc, path, 'ObjectPlacement')!));
      assert.ok(collab.hasEntity(room.doc, refersTo(room.doc, path, 'Representation')!));
    });

    it('is one undo step, which takes every record back out of the room, and a redo returns them', async () => {
      const room = await sharedRoom();
      const id = added(add(useViewerStore.getState(), element));
      const path = pathForEntity(room.store, id)!;
      const published = records(room, 'added');
      useViewerStore.getState().undo(MODEL);
      assert.deepEqual(records(room, 'added'), []);
      assert.equal(useViewerStore.getState().undoStacks.get(MODEL)?.length ?? 0, 0);
      assert.deepEqual(useViewerStore.getState().mutationViews.get(MODEL)!.getNewEntities(), []);
      useViewerStore.getState().redo(MODEL);
      assert.deepEqual(records(room, 'added'), published);
      assert.ok(collab.hasEntity(room.doc, path));
    });
  });
}

describe('an add the room cannot take (#14700)', () => {
  it('is refused with a reason and leaves the model, its history, the view and the room as they were', async (t) => {
    t.mock.method(console, 'error', () => {});
    const room = await sharedRoom();
    const state = () => useViewerStore.getState();
    // One add to undo and one to redo, both drawn.
    added(add(state(), ELEMENTS[1]));
    added(add(state(), ELEMENTS[2]));
    await settleRemesh();
    state().undo(MODEL);
    await settleRemesh();
    const picture = () => ({
      records: state().mutationViews.get(MODEL)!.getNewEntities(), room: records(room),
      undo: state().undoStacks.get(MODEL), redo: state().redoStacks.get(MODEL),
      meshes: state().models.get(MODEL)!.geometryResult?.meshes, storey: state().models.get(MODEL)!.ifcDataStore!.spatialHierarchy?.byStorey.get(STOREY),
    });
    const before = structuredClone(picture());
    assert.ok(before.undo?.length && before.redo?.length && before.meshes?.length);
    let edits = 0;
    const mirror = state().mirrorAttributeEdit;
    useViewerStore.setState({ mirrorAttributeEdit: (...args) => { if (++edits === 5) throw new Error('offline'); mirror(...args); } });
    const requests = mesher.requests.length;
    const result = add(state(), ELEMENTS[0]);
    assert.ok('error' in result && /could not be published to the room/.test(result.error));
    await settleRemesh();
    assert.deepEqual(picture(), before);
    assert.equal(mesher.requests.length, requests);
    useViewerStore.setState({ mirrorAttributeEdit: mirror });
    state().redo(MODEL);
    assert.equal(state().redoStacks.get(MODEL)?.length, 0);
  });
});

describe('a storey without a placement (#14700)', () => {
  it('has the placement the add gave it in the room too', async () => {
    const room = await sharedRoom();
    added(add(useViewerStore.getState(), ELEMENTS[0], 31));
    assert.ok(collab.hasEntity(room.doc, refersTo(room.doc, pathForEntity(room.store, 31)!, 'ObjectPlacement')!));
  });
});

describe('a redo the room cannot take (#14700)', () => {
  /** An add that was undone, all of whose records a redo has to bring back; `picture` is what a refused one leaves alone. */
  async function undone() {
    const room = await sharedRoom();
    const state = () => useViewerStore.getState();
    const id = added(add(state(), ELEMENTS[0], 31));
    await settleRemesh();
    const published = records(room, 'added');
    state().undo(MODEL);
    await settleRemesh();
    const picture = () => ({
      records: state().mutationViews.get(MODEL)!.getNewEntities(), room: records(room, 'added'),
      undo: state().undoStacks.get(MODEL), redo: state().redoStacks.get(MODEL), meshes: state().models.get(MODEL)!.geometryResult?.meshes,
    });
    return { room, state, id, published, picture, before: structuredClone(picture()) };
  }

  for (const [when, breakIt] of [
    ['a value cannot be sent', () => {
      const mirror = useViewerStore.getState().mirrorAttributeEdit;
      let edits = 0;
      useViewerStore.setState({ mirrorAttributeEdit: (...args) => { if (++edits === 12) throw new Error('offline'); mirror(...args); } });
      return () => useViewerStore.setState({ mirrorAttributeEdit: mirror });
    }],
    ['a reference cannot be written for the room', () => {
      const [key, record] = [...useViewerStore.getState().removedNewEntities].find(([, entity]) => entity.type.toUpperCase() === 'IFCSHAPEREPRESENTATION')!;
      let deep: unknown = '#5';
      for (let i = 0; i < 2_000; i++) deep = [deep];
      const put = (entity: typeof record) => useViewerStore.setState((s) => ({ removedNewEntities: new Map(s.removedNewEntities).set(key, entity) }));
      put({ ...record, attributes: record.attributes.map((value, index) => index === 3 ? deep as typeof value : value) });
      return () => put(record);
    }],
  ] as const) {
    it(`brings nothing back when ${when}, says so, and works once it can`, async (t) => {
      t.mock.method(console, 'error', () => {});
      const messages = t.mock.method(toast, 'error', () => {});
      const { room, state, id, published, picture, before } = await undone();
      const repair = breakIt();
      state().redo(MODEL);
      await settleRemesh();
      assert.deepEqual(picture(), before);
      assert.match(String(messages.mock.calls[0]?.arguments[0]), /^Could not redo this change: .*Nothing was changed\.$/);
      repair();
      state().redo(MODEL);
      await settleRemesh();
      assert.deepEqual(records(room, 'added'), published);
      assert.ok(state().models.get(MODEL)!.geometryResult?.meshes.some((mesh) => mesh.expressId === id));
    });
  }
});

/** What another person who joins now gets, and whether anything in the room refers to a record that is gone. */
async function joins(room: Room) {
  const peer = joiner(room.doc, room.blobs, 'tools');
  await peer.reconstructor.reconstruct();
  return peer.notices;
}

describe('undo and redo of an add on a storey without a placement (#14700)', () => {
  it('takes the storey back too, and gives it its placement again', async () => {
    const room = await sharedRoom(), state = () => useViewerStore.getState();
    const placement = () => refersTo(room.doc, pathForEntity(room.store, 31)!, 'ObjectPlacement');
    added(add(state(), ELEMENTS[0], 31));
    const given = placement();
    state().undo(MODEL);
    assert.equal(placement(), undefined);
    assert.deepEqual(await joins(room), []);
    state().redo(MODEL);
    assert.equal(placement(), given);
    assert.ok(collab.hasEntity(room.doc, given!));
    assert.deepEqual(await joins(room), []);
  });

  it('gives a file record its own value back, not an empty one', async () => {
    const room = await sharedRoom(), state = () => useViewerStore.getState();
    const storey = pathForEntity(room.store, STOREY)!, placement = () => refersTo(room.doc, storey, 'ObjectPlacement')!;
    // An element on the storey first, so that the room holds the file's own placement.
    added(add(state(), ELEMENTS[1]));
    const own = pathForEntity(room.store, 20);
    recordModellingCommit(useViewerStore, MODEL, (editor) => {
      const { expressId } = editor.addEntity('IFCLOCALPLACEMENT', [null, '#6']);
      editor.setPositionalAttribute(STOREY, 5, `#${expressId}`);
    });
    const given = placement();
    assert.notEqual(given, own);
    state().undo(MODEL);
    assert.equal(placement(), own);
    assert.equal(collab.hasEntity(room.doc, given), false);
    state().redo(MODEL);
    assert.equal(placement(), given);
    assert.deepEqual(await joins(room), []);
  });
});

describe('someone else edits part of an add (#14700)', () => {
  const state = () => useViewerStore.getState();
  /** The peer's edit as `collabSlice` applies it. */
  const peerRenames = (id: number) => {
    state().mutationViews.get(MODEL)!.setAttribute(id, 'Name', 'Theirs');
    state().invalidateHistoryForEntity(MODEL, id);
  };

  it('the undo step goes as a whole, never leaving the element without its placement', async () => {
    const room = await sharedRoom();
    added(add(state(), ELEMENTS[1]));
    const wall = added(add(state(), ELEMENTS[0]));
    const after = records(room, 'added');
    peerRenames(wall);
    state().undo(MODEL);
    // The next undo is the column before it: the wall and all its parts are still there.
    const left = records(room, 'added');
    assert.ok(collab.hasEntity(room.doc, pathForEntity(room.store, wall)!));
    assert.ok(collab.hasEntity(room.doc, refersTo(room.doc, pathForEntity(room.store, wall)!, 'ObjectPlacement')!));
    assert.ok(left.length > 5 && left.length < after.length);
    assert.equal(state().undoStacks.get(MODEL)?.length, 0);
    assert.deepEqual(await joins(room), []);
  });

  it('undoing the original leaves the shape a copy still uses', async () => {
    const room = await sharedRoom();
    const wall = added(add(state(), ELEMENTS[0]));
    const copy = added(state().duplicateEntity(MODEL, wall) as Added);
    const shape = refersTo(room.doc, pathForEntity(room.store, copy)!, 'Representation')!;
    const published = records(room, 'added');
    peerRenames(copy);
    state().undo(MODEL);
    const view = state().mutationViews.get(MODEL)!;
    assert.equal(view.getNewEntity(wall), null);
    assert.ok(view.getNewEntity(copy));
    assert.ok(collab.hasEntity(room.doc, shape));
    const held = new Set(view.getNewEntities().map(({ expressId }) => expressId));
    for (const { attributes } of view.getNewEntities()) {
      for (const id of referencedExpressIds(attributes, true)) assert.ok(held.has(id) || room.store.entityIndex.byId.has(id), `#${id} is there`);
    }
    assert.deepEqual(await joins(room), []);
    state().redo(MODEL);
    assert.deepEqual(records(room, 'added'), published);
  });
});

describe('a refused slot edit (#14700)', () => {
  it('leaves nothing of the step in the room', async (t) => {
    t.mock.method(console, 'error', () => {});
    const room = await sharedRoom(), state = () => useViewerStore.getState();
    const path = pathForEntity(room.store, 31)!, before = { room: records(room), storey: prop(room.doc, path, 'Elevation') ?? null, name: prop(room.doc, path, 'LongName') ?? null };
    const mirror = state().mirrorAttributeEdit;
    useViewerStore.setState({ mirrorAttributeEdit: (model, id, name, value) => {
      if (id === 31 && name.endsWith('LongName') && value === 'Long') throw new Error('offline');
      mirror(model, id, name, value);
    } });
    assert.throws(() => recordModellingCommit(useViewerStore, MODEL, (editor) => {
      editor.addEntity('IFCCARTESIANPOINT', [[1, 2, 3]]);
      editor.setPositionalAttribute(31, 9, 7);
      editor.setPositionalAttribute(31, 7, 'Long');
    }));
    assert.deepEqual(records(room), before.room);
    assert.equal(prop(room.doc, path, 'Elevation') ?? null, before.storey ?? 3);
    assert.equal(prop(room.doc, path, 'LongName') ?? null, before.name);
    assert.deepEqual(state().mutationViews.get(MODEL)!.getNewEntities(), []);
  });
});

describe('a step from before the model was shared (#14700)', () => {
  it('reaches the room whole when it is redone there', async () => {
    const reference = await sharedRoom();
    added(add(useViewerStore.getState(), ELEMENTS[0]));
    const expected = records(reference, 'added');

    const room = await sharedRoom(), state = () => useViewerStore.getState();
    const shared = { collabRoomId: state().collabRoomId, collabSession: state().collabSession, collabRoomModels: state().collabRoomModels };
    useViewerStore.setState({ collabRoomId: null, collabSession: null, collabRoomModels: new Map() });
    const wall = added(add(state(), ELEMENTS[0]));
    state().undo(MODEL);
    useViewerStore.setState(shared);
    state().redo(MODEL);
    assert.ok(state().mutationViews.get(MODEL)!.getNewEntity(wall));
    assert.deepEqual(records(room, 'added'), expected);
    assert.deepEqual(await joins(room), []);
  });
});

describe('a long polyline outside a room (#14700)', () => {
  it('can be undone and redone', async (t) => {
    const messages = t.mock.method(toast, 'error', () => {});
    await sharedRoom();
    useViewerStore.setState({ collabRoomId: null, collabSession: null, collabRoomModels: new Map() });
    const state = () => useViewerStore.getState();
    const id = recordModellingCommit(useViewerStore, MODEL, (editor) => editor.addEntity('IFCPOLYLINE',
      [Array.from({ length: 10_000 }, (_, i) => `#${i % 2 ? 5 : 5}`)]).expressId);
    state().undo(MODEL);
    assert.equal(state().mutationViews.get(MODEL)!.getNewEntity(id), null);
    state().redo(MODEL);
    assert.ok(state().mutationViews.get(MODEL)!.getNewEntity(id));
    assert.equal(messages.mock.callCount(), 0);
  });
});
