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
import { useViewerStore } from '@/store';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import { runMirrorEntityCreate } from '@/store/slices/collabSlice.mirrors.js';
import type { AuthoredElement } from '@/store/slices/authoredElement.js';
import { fakeSession, joiner, localIdOf, ownerShare, type RoomDoc } from '@/test/collab-room-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { pathForEntity, registerStoreSlot } from './entity-paths.js';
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
