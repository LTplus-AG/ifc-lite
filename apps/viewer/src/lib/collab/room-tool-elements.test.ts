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
import { noticesDe as de } from '@/i18n/locales/de/notices.js';
import { registerLocale, setLocale } from '@/i18n/registry.js';
import { toast } from '@/components/ui/toast';
import { useViewerStore } from '@/store';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import { runMirrorEntityCreate } from '@/store/slices/collabSlice.mirrors.js';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import type { AuthoredElement } from '@/store/slices/authoredElement.js';
import { fakeSession, joiner, localIdOf, ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { entityForPath, pathForEntity, registerStoreSlot } from './entity-paths.js';
import { referencedExpressIds } from './entity-reference-wire.js';
import { bindFileRecords } from './file-records.js';
import { roomSlotRef } from './model-slot-ref.js';
import { applyRemoteAttribute, attachRemoteApply, mirrorAttribute, mirrorEntityDelete } from './mutation-bridge.js';
import { createRemoteOverlayEntity } from './remote-entity-create.js';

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
      assert.match(String(messages.mock.calls[0]?.arguments[0]), /^Could not redo this change\. Nothing was changed\.$/);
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

describe('undoing an add (#14700)', () => {
  it('stores the records it takes back in one update, not one per record', async () => {
    await sharedRoom();
    const state = () => useViewerStore.getState();
    added(add(state(), ELEMENTS[0]));
    await settleRemesh();
    let updates = 0;
    const stop = useViewerStore.subscribe((now, before) => { if (now.removedNewEntities !== before.removedNewEntities) updates++; });
    state().undo(MODEL);
    stop();
    assert.ok(state().removedNewEntities.size > 5, 'the add wrote several records');
    assert.equal(updates, 1);
  });

  it('takes nothing back when it fails part-way, and works once it can', async (t) => {
    t.mock.method(console, 'error', () => {});
    t.mock.method(toast, 'error', () => {});
    const room = await sharedRoom();
    const state = () => useViewerStore.getState();
    added(add(state(), ELEMENTS[0], 31));
    await settleRemesh();
    const ids = () => state().mutationViews.get(MODEL)!.getNewEntities().map((entity) => entity.expressId).sort((a, b) => a - b);
    const before = { ids: ids(), room: records(room, 'added'), undo: state().undoStacks.get(MODEL) };
    const remove = state().mirrorEntityRemove;
    let removals = 0;
    useViewerStore.setState({ mirrorEntityRemove: (...args) => { if (++removals === 5) throw new Error('offline'); remove(...args); } });
    state().undo(MODEL);
    await settleRemesh();
    assert.equal(removals, 5);
    assert.deepEqual({ ids: ids(), room: records(room, 'added'), undo: state().undoStacks.get(MODEL) }, before);
    useViewerStore.setState({ mirrorEntityRemove: remove });
    state().undo(MODEL);
    assert.deepEqual(ids(), []);
  });
});

describe('undo and redo of an add on a storey without a placement (#14700)', () => {
  it('says in the chosen language that it failed', async (t) => {
    t.mock.method(console, 'error', () => {});
    const messages = t.mock.method(toast, 'error', () => {});
    await sharedRoom();
    added(add(useViewerStore.getState(), ELEMENTS[0]));
    await settleRemesh();
    useViewerStore.setState({ mirrorEntityRemove: () => { throw new Error('offline'); } });
    registerLocale('de', de);
    setLocale('de');
    try { useViewerStore.getState().undo(MODEL); } finally { setLocale('en'); }
    assert.deepEqual(messages.mock.calls.map(({ arguments: [text] }) => text),
      ['Diese Änderung konnte nicht rückgängig gemacht werden. Es wurde nichts geändert.']);
  });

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
    state().undo(MODEL);
    assert.equal(placement(), undefined);
    assert.equal(collab.hasEntity(room.doc, given!), false);
    assert.deepEqual(await joins(room), []);
  });

  it('writes nothing in the room when the person can no longer edit', async () => {
    const room = await sharedRoom(), state = () => useViewerStore.getState();
    const placement = () => refersTo(room.doc, pathForEntity(room.store, 31)!, 'ObjectPlacement');
    added(add(state(), ELEMENTS[0], 31));
    const given = placement();
    assert.ok(given);
    // As the store has it: only the attribute send does not look at the role itself.
    useViewerStore.setState({ canCollabEdit: () => false, mirrorEntityRemove: () => {} });
    const before = JSON.stringify(collab.entityToJSON(room.doc.getMap('entities').get(pathForEntity(room.store, 31)!) as never));
    for (const direction of ['undo', 'redo'] as const) {
      state()[direction](MODEL);
      assert.equal(placement(), given, direction);
      assert.equal(JSON.stringify(collab.entityToJSON(room.doc.getMap('entities').get(pathForEntity(room.store, 31)!) as never)), before, direction);
    }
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
  /** The first undo says that the newer step is gone, and only the second goes on to the older one (#14874). */
  const undoOlderStep = () => {
    const depth = state().undoStacks.get(MODEL)?.length;
    state().undo(MODEL);
    if (state().undoStacks.get(MODEL)?.length === depth) state().undo(MODEL);
  };

  it('the undo step goes as a whole, never leaving the element without its placement', async () => {
    const room = await sharedRoom();
    added(add(state(), ELEMENTS[1]));
    const wall = added(add(state(), ELEMENTS[0]));
    const after = records(room, 'added');
    peerRenames(wall);
    undoOlderStep();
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
    undoOlderStep();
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

describe('someone who can no longer edit, with a step from before the model was shared (#14700)', () => {
  it('undoes a delete and redoes an add here only', async (t) => {
    const errors = t.mock.method(console, 'error', () => {});
    const room = await sharedRoom(), state = () => useViewerStore.getState();
    const { collabRoomId, collabSession, collabRoomModels } = state(), there = () => JSON.stringify(room.doc.getMap('entities').toJSON());
    useViewerStore.setState({ collabRoomId: null, collabSession: null, collabRoomModels: new Map() });
    const wall = added(add(state(), ELEMENTS[0]));
    state().removeEntity(MODEL, wall);
    const before = there(), exists = () => !!state().mutationViews.get(MODEL)!.getNewEntity(wall);
    // As the store has it: only the attribute send does not look at the role itself.
    useViewerStore.setState({ collabRoomId, collabSession, collabRoomModels, canCollabEdit: () => false, mirrorEntityCreate: () => {}, mirrorEntityRemove: () => {} });
    state().undo(MODEL);
    assert.ok(exists(), 'the delete is undone');
    state().undo(MODEL);
    assert.ok(!exists(), 'the add is undone');
    state().redo(MODEL);
    assert.ok(exists(), 'the add is redone');
    assert.equal(there(), before);
    assert.equal(errors.mock.callCount(), 0);
  });
});

describe('a long polyline outside a room (#14700)', () => {
  it('can be undone and redone', async (t) => {
    const messages = t.mock.method(toast, 'error', () => {});
    await sharedRoom();
    useViewerStore.setState({ collabRoomId: null, collabSession: null, collabRoomModels: new Map() });
    const state = () => useViewerStore.getState();
    const points = () => Array.from({ length: 10_000 }, (_, i) => `#${i % 2 ? 5 : 1}`);
    const id = recordModellingCommit(useViewerStore, MODEL, (editor) => editor.addEntity('IFCPOLYLINE', [points()]).expressId);
    state().undo(MODEL);
    assert.equal(state().mutationViews.get(MODEL)!.getNewEntity(id), null);
    state().redo(MODEL);
    assert.deepEqual(state().mutationViews.get(MODEL)!.getNewEntity(id)?.attributes[0], points());
    assert.equal(messages.mock.callCount(), 0);
  });
});

describe('an undo that cannot go through (#14700)', () => {
  const state = () => useViewerStore.getState();
  const picture = (room: Room) => {
    const model = state().models.get(MODEL)!;
    return structuredClone({
      ids: state().mutationViews.get(MODEL)!.getNewEntities().map(({ expressId }) => expressId).sort((a, b) => a - b),
      room: records(room, 'added'), undo: state().undoStacks.get(MODEL)?.length, redo: state().redoStacks.get(MODEL)?.length ?? 0,
      meshes: model.geometryResult?.meshes.map(({ expressId }) => expressId), storey: model.ifcDataStore!.spatialHierarchy?.byStorey.get(STOREY),
    });
  };
  const said = (messages: { mock: { calls: Array<{ arguments: unknown[] }> } }) => messages.mock.calls.map((call) => String(call.arguments[0]));

  it('leaves an element that is in a group someone else has changed since, and says why', async (t) => {
    t.mock.method(console, 'error', () => {});
    const messages = t.mock.method(toast, 'error', () => {});
    const room = await sharedRoom(), wall = added(add(state(), ELEMENTS[0]));
    const group = recordModellingCommit(useViewerStore, MODEL, (editor) => {
      const { expressId } = editor.addEntity('IFCGROUP', ['0group0000000000000000', null, 'Mine', null, null]);
      editor.addEntity('IFCRELASSIGNSTOGROUP', ['0groupr000000000000000', null, null, null, [`#${wall}`], null, `#${expressId}`]);
      return expressId;
    });
    await settleRemesh();
    state().mutationViews.get(MODEL)!.setAttribute(group, 'Name', 'Theirs');
    state().invalidateHistoryForEntity(MODEL, group);
    const before = picture(room);
    // On its own, the first undo says that the newer step is gone (#14874).
    for (let press = 0; press < 2; press++) state().undo(MODEL);
    await settleRemesh();
    assert.deepEqual(picture(room), before);
    assert.match(said(messages).join(), /still uses the element.*Nothing was changed/);
  });

  for (const direction of ['undo', 'redo'] as const) {
    it(`puts the ${direction} back here in full when the room fails twice, and does not say that nothing was changed`, async (t) => {
      t.mock.method(console, 'error', () => {});
      const messages = t.mock.method(toast, 'error', () => {});
      const room = await sharedRoom();
      added(add(state(), ELEMENTS[0]));
      await settleRemesh();
      if (direction === 'redo') { state().undo(MODEL); await settleRemesh(); }
      const { room: _, ...before } = picture(room);
      let calls = 0;
      const { mirrorEntityCreate, mirrorEntityRemove } = state();
      const failing = <A extends unknown[]>(mirror: (...args: A) => void) => (...args: A) => { if (++calls > 5) throw new Error('offline'); mirror(...args); };
      useViewerStore.setState({ mirrorEntityCreate: failing(mirrorEntityCreate), mirrorEntityRemove: failing(mirrorEntityRemove) });
      state()[direction](MODEL);
      await settleRemesh();
      const { room: __, ...after } = picture(room);
      assert.deepEqual(after, before);
      assert.equal(said(messages).length, 1);
      assert.match(said(messages)[0], /part of it could not be put back in the shared room/);
      assert.doesNotMatch(said(messages)[0], /Nothing was changed/);
    });
  }

  it('brings back the members of the step that had already gone to the other stack', async (t) => {
    t.mock.method(console, 'error', () => {});
    t.mock.method(toast, 'error', () => {});
    const room = await sharedRoom();
    added(add(state(), ELEMENTS[0]));
    const batch = state().mutationBatchTags.get(state().undoStacks.get(MODEL)!.at(-1)!.id)!;
    state().recordMutationBatch(MODEL, [{ id: 'georef', type: 'UPDATE_ATTRIBUTE', timestamp: 0, modelId: MODEL, entityId: 0,
      attributeName: 'georef.mapConversion.Eastings', oldValue: null, newValue: 5 }], batch);
    useViewerStore.setState({ georefMutations: new Map([[MODEL, { mapConversion: { Eastings: 5 } }]]) as never });
    await settleRemesh();
    const before = picture(room), remove = state().mirrorEntityRemove;
    let removals = 0;
    useViewerStore.setState({ mirrorEntityRemove: (...args) => { if (++removals === 5) throw new Error('offline'); remove(...args); } });
    state().undo(MODEL);
    await settleRemesh();
    assert.deepEqual(picture(room), before);
    assert.deepEqual(state().georefMutations.get(MODEL), { mapConversion: { Eastings: 5 } });
    state().undo(MODEL);
    assert.deepEqual(state().undoStacks.get(MODEL), []);
  });
});

describe('a batch of which part went to the other stack, and the room fails for good (#14700)', () => {
  it('says so once, and not that nothing was changed', async (t) => {
    t.mock.method(console, 'error', () => {});
    const messages = t.mock.method(toast, 'error', () => {});
    const room = await sharedRoom(), state = () => useViewerStore.getState();
    added(add(state(), ELEMENTS[0]));
    const undoStack = () => state().undoStacks.get(MODEL)!, batch = state().mutationBatchTags.get(undoStack().at(-1)!.id)!;
    state().recordMutationBatch(MODEL, [{ id: 'georef', type: 'UPDATE_ATTRIBUTE', timestamp: 0, modelId: MODEL, entityId: 0,
      attributeName: 'georef.mapConversion.Eastings', oldValue: null, newValue: 5 }], batch);
    recordModellingCommit(useViewerStore, MODEL, (editor) => { editor.addEntity('IFCCARTESIANPOINT', [[1, 2, 3]]); }, batch);
    await settleRemesh();
    const count = undoStack().length, published = records(room);
    const { mirrorEntityCreate, mirrorEntityRemove } = state();
    let failing = false;
    // The added point leaves the room; the next record cannot, and from then on nothing reaches the room.
    const breaking = <A extends unknown[]>(mirror: (...args: A) => void, last: boolean) => (...args: A) => {
      if (failing) throw new Error('offline');
      mirror(...args);
      failing ||= last;
    };
    useViewerStore.setState({ mirrorEntityCreate: breaking(mirrorEntityCreate, false), mirrorEntityRemove: breaking(mirrorEntityRemove, true) });
    state().undo(MODEL);
    await settleRemesh();
    const said = messages.mock.calls.map(({ arguments: [text] }) => String(text));
    assert.equal(said.length, 1);
    assert.doesNotMatch(said[0], /Nothing was changed/);
    assert.match(said[0], /part of it could not be put back/);
    // Nothing is lost: what is on neither stack could never be undone or redone again.
    assert.equal(undoStack().length + (state().redoStacks.get(MODEL)?.length ?? 0), count);
    useViewerStore.setState({ mirrorEntityCreate, mirrorEntityRemove });
    if (state().redoStacks.get(MODEL)?.length) state().redo(MODEL);
    assert.equal(undoStack().length, count);
    assert.deepEqual(records(room), published);
  });
});

for (const [how, clearThenSet] of [
  ['one slot', () => { for (const value of [null, '#20']) useViewerStore.getState().setPositionalAttribute(MODEL, STOREY, 5, value); }],
  ['a batch', () => { for (const value of [null, '#20']) useViewerStore.getState().setPositionalAttributesBatch(MODEL, [{ entityId: STOREY, index: 5, value }]); }],
] as const) {
  it(`a slot that was cleared and then set through ${how} is cleared again after an undo (#14700)`, async () => {
    await sharedRoom();
    const state = () => useViewerStore.getState();
    const slots = () => state().mutationViews.get(MODEL)!.getPositionalMutationsForEntity(STOREY);
    clearThenSet();
    assert.equal(slots()!.get(5), '#20');
    state().undo(MODEL);
    assert.deepEqual([...slots() ?? []], [[5, null]]);
    state().undo(MODEL);
    assert.deepEqual([...slots() ?? []], []);
  });
}

describe('someone who is already in the room (#14700)', () => {
  it('gets the second of two new elements whole when the first one fails', () => {
    for (const failsAt of ['create', 'write']) {
      const doc = collab.createCollabDoc(), sender = collab.createCollabDoc(), written: string[] = [], refused: string[] = [];
      const detach = attachRemoteApply(docApi, fakeSession(doc), () => ({ modelId: MODEL, store: {} as IfcDataStore }), {
        isLocallyDeleted: () => false, onRejectedWrite: (reason) => refused.push(reason),
        onProperty: () => {}, onPropertyDelete: () => {}, onAttribute: () => {},
        onEntityCreate: (_target, path) => {
          if (path === 'first' && failsAt === 'create') throw new Error('broken');
          return () => { if (path === 'first') throw new Error('broken'); written.push(path); };
        },
      });
      sender.transact(() => { for (const path of ['first', 'second']) collab.createEntity(sender, path, { ifcClass: 'IfcWall', attributes: {} }); });
      roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(sender));
      detach();
      assert.deepEqual(written, ['second'], failsAt);
      assert.equal(refused.length, 1);
      assert.match(refused[0], /first.*broken/);
    }
  });

  it('gets every reference of an added element, whatever the order the records arrive in', async () => {
    const room = await sharedRoom();
    const bytes = new TextEncoder().encode(STEP);
    const store: IfcDataStore = await new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
    registerStoreSlot(store, SLOT);
    const view = new MutablePropertyView(store.properties, 'theirs'), doc = collab.createCollabDoc(), refused: string[] = [];
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(room.doc));
    // As the viewer does for whoever has the file: the room holds some of its records already (#14903).
    bindFileRecords(doc, collab, SLOT, store, undefined);
    const detach = attachRemoteApply(docApi, fakeSession(doc), () => ({ modelId: MODEL, store }), {
      isLocallyDeleted: () => false, onRejectedWrite: (reason) => refused.push(reason),
      onProperty: () => {}, onPropertyDelete: () => {},
      onAttribute: (_model, id, name, value) => { const reason = applyRemoteAttribute(view, store, id, name, value); if (reason) refused.push(reason); },
      onEntityCreate: (target, path, ifcClass, attributes, source) =>
        createRemoteOverlayEntity(target.store, view, path, ifcClass, attributes, (reason) => refused.push(reason), source),
    });
    // On a storey without a placement, so that a record of the file is given a reference too.
    const wall = added(add(useViewerStore.getState(), ELEMENTS[0], 31));
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(room.doc));
    detach();
    assert.deepEqual(refused, []);
    const theirs = entityForPath(store, pathForEntity(room.store, wall)!)!;
    const slots = view.getPositionalMutationsForEntity(theirs)!;
    for (const slot of [5, 6]) assert.ok(view.getNewEntity(Number(String(slots.get(slot)).slice(1))), `slot ${slot} refers to a record`);
    assert.ok(view.getNewEntity(Number(String(view.getPositionalMutationsForEntity(31)!.get(5)).slice(1))));
  });
});

describe('a slot edit that reaches the room and then fails (#14700)', () => {
  it('is taken back there too', async (t) => {
    t.mock.method(console, 'error', () => {});
    const room = await sharedRoom(), state = () => useViewerStore.getState();
    const path = pathForEntity(room.store, 31)!, before = prop(room.doc, path, 'LongName') ?? null, mirror = state().mirrorAttributeEdit;
    useViewerStore.setState({ mirrorAttributeEdit: (model, id, name, value) => { mirror(model, id, name, value); if (value === 'Long') throw new Error('late'); } });
    assert.throws(() => recordModellingCommit(useViewerStore, MODEL, (editor) => editor.setPositionalAttribute(31, 7, 'Long')));
    assert.equal(prop(room.doc, path, 'LongName') ?? null, before);
  });

  it('leaves out what the room never had, and not the number the file has for it', async (t) => {
    t.mock.method(console, 'error', () => {});
    const room = await sharedRoom(), state = () => useViewerStore.getState(), mirror = state().mirrorAttributeEdit;
    // `#1` (IfcProject) holds `UnitsInContext = #9` in the file, which the room does not seed.
    const project = () => collab.entityToJSON(room.doc.getMap('entities').get(pathForEntity(room.store, 1)!) as never).attributes;
    const before = structuredClone(project());
    assert.ok(!('bsi::ifc::prop::UnitsInContext' in before));
    for (const late of [false, true]) {
      useViewerStore.setState({ mirrorAttributeEdit: (...args) => { if (late) mirror(...args); throw new Error('offline'); } });
      assert.throws(() => recordModellingCommit(useViewerStore, MODEL, (editor) => editor.setPositionalAttribute(1, 8, null)));
      assert.deepEqual(project(), before, late ? 'sent and then failed' : 'never sent');
    }
  });
});

describe('a storey whose placement was taken away on purpose (#14700)', () => {
  it('has none again after an undo of the add that gave it one', async () => {
    const room = await sharedRoom(), state = () => useViewerStore.getState();
    recordModellingCommit(useViewerStore, MODEL, (editor) => editor.setPositionalAttribute(STOREY, 5, null));
    added(add(state(), ELEMENTS[0]));
    const slot = () => state().mutationViews.get(MODEL)!.getPositionalMutationsForEntity(STOREY)?.get(5);
    assert.match(String(slot()), /^#\d+$/);
    state().undo(MODEL);
    assert.equal(slot(), null);
    assert.equal(prop(room.doc, pathForEntity(room.store, STOREY)!, 'ObjectPlacement') ?? null, null);
  });
});

describe('undoing an element of many parts (#14700)', () => {
  it('does not search the other elements once for each of them', async (t) => {
    await sharedRoom();
    useViewerStore.setState({ collabRoomId: null, collabSession: null, collabRoomModels: new Map() });
    const state = () => useViewerStore.getState(), view = state().mutationViews.get(MODEL)!;
    recordModellingCommit(useViewerStore, MODEL, (editor) => { for (let i = 0; i < 100; i++) editor.addEntity('IFCWALL', [`other ${i}`]); });
    // Whoever holds the values of a record could change them, so the view's index reads it again each time it is asked.
    const others = view.getNewEntities().map(({ attributes }) => attributes);
    recordModellingCommit(useViewerStore, MODEL, (editor) => {
      const points = Array.from({ length: 500 }, (_, i) => `#${editor.addEntity('IFCCARTESIANPOINT', [[i, 0, 0]]).expressId}`);
      editor.addEntity('IFCPOLYLINE', [points]);
    });
    const searches = [t.mock.method(view, 'getNewEntitiesReferencing'), t.mock.method(view, 'readNewEntities')];
    state().undo(MODEL);
    assert.equal(view.getNewEntityCount(), others.length);
    assert.ok(searches.reduce((sum, { mock }) => sum + mock.callCount(), 0) <= 2);
  });
});

describe('spaces generated from walls (#14829)', () => {
  it('reach the room with shape, placement and relationships, and an undo takes them all back', async () => {
    const room = await sharedRoom(), state = () => useViewerStore.getState();
    const corners: [number, number, number][] = [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]];
    corners.forEach((Start, i) => added(add(state(), { kind: 'wall', params: { Start, End: corners[(i + 1) % 4], Thickness: 0.2, Height: 3 } })));
    const walls = records(room, 'added');
    const result = state().generateSpacesFromWalls(MODEL, STOREY);
    assert.ok('emitted' in result && result.emitted.length === 1, JSON.stringify(result));
    const space = pathForEntity(room.store, result.emitted[0].result.spaceId)!;
    for (const name of ['ObjectPlacement', 'Representation']) assert.ok(collab.hasEntity(room.doc, refersTo(room.doc, space, name)!), name);
    const all = state().mutationViews.get(MODEL)!.getNewEntities().map(({ expressId }) => pathForEntity(room.store, expressId));
    assert.ok(all.every((path) => path !== null && collab.hasEntity(room.doc, path)), 'the room has every record');
    assert.deepEqual(await joins(room), []);
    const published = records(room, 'added');
    state().undo(MODEL);
    assert.deepEqual(records(room, 'added'), walls);
    state().redo(MODEL);
    assert.deepEqual(records(room, 'added'), published);
  });
});
