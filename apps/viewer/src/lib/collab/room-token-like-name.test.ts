/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14568: a wall named and tagged `#12` in a shared room. The builders hold such text as `{ literal }` so the
 * STEP writer quotes it, and the room carries that marker. Everyone in the room must still read plain `#12`.
 *
 * Real parts throughout: the `bim.store` adapter authors, `runMirrorEntityCreate`/`mirrorAttribute` publish,
 * Yjs updates travel between separate documents, `attachRemoteApply` applies them, and
 * `createRoomReconstructor` rebuilds a recipient's model (live after an edit, and for a late joiner).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from 'zustand/vanilla';
import * as arrow from 'apache-arrow';
import { readParquet } from 'parquet-wasm';
import * as collab from '@ifc-lite/collab';
import { addWallToStore, resolveSpatialAnchor } from '@ifc-lite/create';
import { Ifc5Exporter, ParquetExporter, StepExporter } from '@ifc-lite/export';
import { IfcxWriter, type IfcxFile } from '@ifc-lite/ifcx';
import type { ModelSlotRef } from '@ifc-lite/collab';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { splitElementInStore } from '../../../../../packages/create/src/in-store/element-split.js';
import type { FederatedModel, ViewerState } from '@/store';
import { collectAuthoredProducts } from '@/components/viewer/hierarchy/authoredProducts.js';
import { effectiveTreeEntityName } from '@/components/viewer/hierarchy/effectiveTypeEntities.js';
import { exportModelStep } from '@/lib/export/model-step-export.js';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import { runMirrorEntityCreate } from '@/store/slices/collabSlice.mirrors.js';
import { mirrorSourceEntityRestore } from '@/store/slices/mutation-cost-undo.js';
import { recordMutationBatch } from '@/store/slices/mutation-history-replay.js';
import { fakeSession, joiner, localIdOf, ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { entityForPath, pathForEntity, registerEntityPath, registerStoreSlot } from './entity-paths.js';
import { roomSlotRef } from './model-slot-ref.js';
import { applyRemoteAttribute, attachRemoteApply, mirrorAttribute } from './mutation-bridge.js';
import { createRemoteOverlayEntity } from './remote-entity-create.js';

const OWNER_MODEL = 'owner-model';
const ROOM = 'token-like-name';
const STOREY_GUID = '0storey0000000000000000';
const SLOT: ModelSlotRef = roomSlotRef(0);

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
  `#30=IFCBUILDINGSTOREY('${STOREY_GUID}',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);`,
  "#40=IFCRELAGGREGATES('0relagg0000000000000000',$,$,$,#1,(#30));",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

const parseStep = (text: string | Uint8Array): Promise<IfcDataStore> => {
  const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  return new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
};

/** One person's client: a document of their own, a model, and the real outbound and inbound bridges on it. */
function client(doc: RoomDoc, modelId: string, store: IfcDataStore) {
  const session = fakeSession(doc);
  const view = new MutablePropertyView(store.properties, modelId);
  const rejected: string[] = [];
  const apis = { doc: collab, placement: collab, geom: collab };
  const state = {
    models: new Map([[modelId, { id: modelId, ifcDataStore: store }]]),
    activeModelId: modelId,
    ifcDataStore: store,
    collabRoomId: ROOM,
    collabSession: session,
    collabRoomModels: new Map([[modelId, SLOT]]),
    mutationViews: new Map([[modelId, view]]),
    getMutationView: (id: string) => (id === modelId ? view : null),
    canCollabEdit: () => true,
    editEnabled: true,
    mirrorEntityCreate: (_id: string, entityId: number, ifcType: string, guid: string | null, _mesh: null,
      initialAttributes?: Record<string, unknown>, sourceExpressId?: number) => runMirrorEntityCreate({
      session, store, apis, entityId, ifcType, guid, mesh: null, initialAttributes, sourceExpressId,
    } as unknown as Parameters<typeof runMirrorEntityCreate>[0]),
    mirrorEntityRemove: () => assert.fail('publishing a new wall must not fall back to removing it'),
    mirrorEntityRestore: () => false,
    mirrorEntityGeometry: () => false,
    mirrorAttributeEdit: (_id: string, entityId: number, name: string, value: unknown) =>
      mirrorAttribute(collab as unknown as Parameters<typeof mirrorAttribute>[0], session, store, entityId, name, value),
  } as unknown as ViewerState;
  const viewer = createStore<ViewerState>((set) => ({
    ...state,
    undoStacks: new Map(), redoStacks: new Map(), dirtyModels: new Set(),
    mutationBatchTags: new Map(), mutationVersion: 0, changeSets: new Map(), activeChangeSetId: null,
    recordMutationBatch: (id, mutations, batchId) => recordMutationBatch(set, id, mutations, batchId),
  }));
  attachRemoteApply(collab as unknown as Parameters<typeof attachRemoteApply>[0], session, () => ({ modelId, store }), {
    isLocallyDeleted: (_modelId, entityId) => view.isDeleted(entityId),
    onRejectedWrite: (reason) => { rejected.push(reason); },
    onProperty: () => {},
    onPropertyDelete: () => {},
    onAttribute: (_modelId, entityId, attrName, value) => {
      const reason = applyRemoteAttribute(view, store, entityId, attrName, value);
      if (reason) rejected.push(reason);
    },
    onEntityCreate: (_target, path, ifcClass, attributes, sourceExpressId) =>
      createRemoteOverlayEntity(store, view, path, ifcClass, attributes, (reason) => rejected.push(reason), sourceExpressId),
  });
  return { store, view, rejected, viewer, adapter: createStoreAdapter(viewer) };
}

const copyOf = (doc: RoomDoc): RoomDoc => {
  const next = collab.createCollabDoc();
  roomYjs.applyUpdate(next, roomYjs.encodeStateAsUpdate(doc));
  return next;
};

/** A shared model, its owner, and one recipient who joined before anything was added. */
async function sharedRoom() {
  const blobs = new collab.MemoryBlobStore();
  const ownerDoc = collab.createCollabDoc();
  const store = await parseStep(STEP);
  registerStoreSlot(store, SLOT);
  await ownerShare(ownerDoc, blobs, [{
    modelId: OWNER_MODEL, name: 'storey.ifc', store, isIfcx: false, meshes: [], idOffset: 0,
    schemaVersion: 'IFC4', fileName: 'storey.ifc', portableStepSource: new TextEncoder().encode(STEP),
  }], new Map([[OWNER_MODEL, SLOT]]));
  const peerDoc = copyOf(ownerDoc);
  const peer = joiner(peerDoc, blobs, ROOM);
  await peer.reconstructor.reconstruct();
  const before = roomModel(peer);
  assert.match(await exportStep(before.id, before.ifcDataStore!), /IFCBUILDINGSTOREY/, 'a recipient can save the untouched room');
  return { blobs, ownerDoc, peerDoc, peer, owner: client(ownerDoc, OWNER_MODEL, store) };
}

const roomModel = (person: ReturnType<typeof joiner>): FederatedModel => {
  const model = [...person.store.get().models.values()][0];
  assert.ok(model, 'the recipient holds the shared model');
  return model;
};

const addWall = (adapter: ReturnType<typeof client>['adapter'], modelId: string, storeyId: number, text: string) =>
  adapter.addWall(modelId, storeyId, {
    Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 3, Name: text, Tag: text, Description: text, ObjectType: text,
  });

async function exportStep(modelId: string, dataStore: IfcDataStore, mutationView?: MutablePropertyView): Promise<string> {
  const { content } = await exportModelStep({
    modelId, dataStore, mutationView, options: { schema: 'IFC4', applyMutations: true }, scheduleState: null,
  });
  return typeof content === 'string' ? content : new TextDecoder().decode(content);
}

/** The wall's Name, Description, ObjectType and Tag must all be quoted text. */
function assertQuoted(file: string, text: string) {
  const wall = file.split('\n').find((line) => line.includes('=IFCWALL('));
  assert.match(wall ?? '', new RegExp(`^#\\d+=IFCWALL\\('[^']{22}',[^,]*,'${text}','${text}','${text}',(?:#\\d+|\\$),(?:#\\d+|\\$),'${text}',`));
}

/**
 * What a recipient's own model, tree label and IFCX file say about the wall. The rebuilt model does not place an
 * added wall under its storey, whatever it is called, so the file is written without the tree filter.
 */
async function assertRecipientReads(person: ReturnType<typeof joiner>, path: string, text: string) {
  const model = roomModel(person);
  const store = model.ifcDataStore!;
  const id = localIdOf(model, path);
  assert.equal(store.entities.getName(id), text, 'model table');
  assert.equal(store.entities.getDescription(id), text);
  assert.equal(store.entities.getObjectType(id), text);
  assert.equal(effectiveTreeEntityName(store, undefined, id), text, 'tree');
  const { content } = new Ifc5Exporter(store, null).export({ onlyTreeEntities: false });
  const file = JSON.parse(content) as { data: { attributes?: Record<string, unknown> }[] };
  const walls = file.data.filter((node) => (node.attributes?.['bsi::ifc::class'] as { code?: string })?.code === 'IfcWall');
  assert.equal(walls.length, 1);
  assert.equal(walls[0].attributes?.['bsi::ifc::prop::Name'], text, 'exported IFCX file');
  assert.ok(!content.includes('"literal"'), 'the marker is internal and must not reach a file');
  // The shared file has no such wall, so a recipient can no longer save STEP, whatever the wall is called (#10045).
  await assert.rejects(exportStep(model.id, store), { name: 'StepRecordsUnavailableError', reason: 'roomMoved' });
}

// The second text is ordinary: it pins what a room did before the marker existed.
for (const text of ['#12', 'Wall 12']) {
  describe(`a wall named and tagged ${text} in a shared room (#14568)`, () => {
    it('reads the same for a peer already in the room and for a late joiner', async () => {
      const { blobs, ownerDoc, peerDoc, peer, owner } = await sharedRoom();
      const { expressId } = addWall(owner.adapter, OWNER_MODEL, 30, text);
      const path = pathForEntity(owner.store, expressId);
      assert.ok(path);

      roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(ownerDoc));
      await peer.reconstructor.reconstruct(); // what `attachLive` runs after its debounce
      await assertRecipientReads(peer, path, text);

      const late = joiner(copyOf(ownerDoc), blobs, ROOM);
      await late.reconstructor.reconstruct();
      await assertRecipientReads(late, path, text);
    });

    it('shows in the owner\'s tree and is quoted in their file when a peer adds it', async () => {
      const { ownerDoc, peerDoc, peer, owner } = await sharedRoom();
      const model = roomModel(peer);
      const author = client(peerDoc, model.id, model.ifcDataStore!);
      // A recipient's rebuilt model has no geometry context for the wall builder, so scripts there add the record.
      const held = text.startsWith('#') ? { literal: text } : text;
      const { expressId } = author.adapter.addEntity(model.id, {
        type: 'IfcWall', attributes: ['0peerwall0000000000000', null, held, held, held, null, null, held, null],
      });
      const path = pathForEntity(author.store, expressId);
      assert.ok(path);

      roomYjs.applyUpdate(ownerDoc, roomYjs.encodeStateAsUpdate(peerDoc));
      assert.deepEqual(owner.rejected, []);
      const id = entityForPath(owner.store, path);
      assert.ok(id !== null);
      assert.equal(effectiveTreeEntityName(owner.store, owner.view, id), text, 'spatial tree');
      const [byClass] = collectAuthoredProducts(new Map([[OWNER_MODEL, owner.view]]), new Map(), owner.store, new Set([id]));
      assert.equal(byClass.name, text, 'class tree');
      assertQuoted(await exportStep(OWNER_MODEL, owner.store, owner.view), text);
    });

    it('shows in the author\'s own class tree and is quoted in their file', async () => {
      const { owner } = await sharedRoom();
      const { expressId } = addWall(owner.adapter, OWNER_MODEL, 30, text);
      const [byClass] = collectAuthoredProducts(new Map([[OWNER_MODEL, owner.view]]), new Map(), owner.store, new Set([expressId]));
      assert.equal(byClass.name, text);
      assert.equal(effectiveTreeEntityName(owner.store, owner.view, expressId), text);
      assertQuoted(await exportStep(OWNER_MODEL, owner.store, owner.view), text);
    });
  });
}

describe('flattened IFCX overlay plain token-like text applied to a STEP room owner (#14568)', () => {
  it('quotes declared STRING slots on STEP export while keeping enum and null slots intact', async () => {
    const { ownerDoc, peerDoc, owner } = await sharedRoom();
    const { expressId } = addWall(owner.adapter, OWNER_MODEL, 30, 'Initial');
    const path = pathForEntity(owner.store, expressId);
    assert.ok(path);
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(ownerDoc));

    // Flattened IFCX file carries plain strings without { literal }.
    const layer = collab.snapshotToIfcx(peerDoc);
    const node = layer.data.find((entry) => entry.path === path);
    assert.ok(node?.attributes);
    node.attributes['bsi::ifc::prop::Name'] = '#12';
    node.attributes['bsi::ifc::prop::Description'] = '$';
    node.attributes['bsi::ifc::prop::ObjectType'] = '*';
    node.attributes['bsi::ifc::prop::Tag'] = '.A.';
    node.attributes['bsi::ifc::prop::PredefinedType'] = '.SOLIDWALL.';
    collab.applyIfcxOverlay(peerDoc, layer);

    roomYjs.applyUpdate(ownerDoc, roomYjs.encodeStateAsUpdate(peerDoc));
    assert.deepEqual(owner.rejected, []);

    const exported = await exportStep(OWNER_MODEL, owner.store, owner.view);
    const wallLine = exported.split('\n').find((line) => line.startsWith(`#${expressId}=IFCWALL(`));
    assert.match(wallLine ?? '', /^#\d+=IFCWALL\('[^']{22}',[^,]*,'#12','\$','\*',(?:#\d+|\$),(?:#\d+|\$),'\.A\.',\.SOLIDWALL\.\);/);

    // Ordinary strings stay plain, and null clears to unset $.
    assert.equal(applyRemoteAttribute(owner.view, owner.store, expressId, 'bsi::ifc::prop::Name', 'Wall 1'), null);
    assert.equal(owner.view.getPositionalMutationsForEntity(expressId)?.get(2), 'Wall 1');
    assert.equal(applyRemoteAttribute(owner.view, owner.store, expressId, 'bsi::ifc::prop::Name', null), null);
    const cleared = await exportStep(OWNER_MODEL, owner.store, owner.view);
    const clearedLine = cleared.split('\n').find((line) => line.startsWith(`#${expressId}=IFCWALL(`));
    assert.match(clearedLine ?? '', /^#\d+=IFCWALL\('[^']{22}',[^,]*,\$,'\$','\*',/);
  });

  it('keeps live clears sent as bare $ by older viewers, positional edits, and addEntity unset on STEP export', async () => {
    const { ownerDoc, peerDoc, peer, owner } = await sharedRoom();
    const { expressId } = addWall(owner.adapter, OWNER_MODEL, 30, 'KeepMe');
    const path = pathForEntity(owner.store, expressId);
    assert.ok(path);
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(ownerDoc));
    await peer.reconstructor.reconstruct();

    // (a) Older viewer clears Description via unprefixed plain key 'Description' = '$'.
    collab.setAttribute(peerDoc, path, 'Description', '$');
    roomYjs.applyUpdate(ownerDoc, roomYjs.encodeStateAsUpdate(peerDoc));
    assert.deepEqual(owner.rejected, []);
    const afterOlder = await exportStep(OWNER_MODEL, owner.store, owner.view);
    const olderLine = afterOlder.split('\n').find((line) => line.startsWith(`#${expressId}=IFCWALL(`));
    assert.match(olderLine ?? '', /^#\d+=IFCWALL\('[^']{22}',[^,]*,'KeepMe',\$,'KeepMe',/);

    // (b) Current viewer clears ObjectType (slot 4) via positional '$'.
    const model = roomModel(peer);
    const peerClient = client(peerDoc, model.id, model.ifcDataStore!);
    const peerWallId = localIdOf(model, path);
    peerClient.adapter.setPositionalAttribute({ modelId: model.id, expressId: peerWallId }, 4, '$');
    roomYjs.applyUpdate(ownerDoc, roomYjs.encodeStateAsUpdate(peerDoc));
    assert.deepEqual(owner.rejected, []);
    const afterPositional = await exportStep(OWNER_MODEL, owner.store, owner.view);
    const positionalLine = afterPositional.split('\n').find((line) => line.startsWith(`#${expressId}=IFCWALL(`));
    assert.match(positionalLine ?? '', /^#\d+=IFCWALL\('[^']{22}',[^,]*,'KeepMe',\$,\$,/);

    // (c) Scripted addEntity with bare '$' in slot 3 (unset) and { literal: '$' } in slot 2 (literal '$').
    const created = peerClient.adapter.addEntity(model.id, {
      type: 'IfcWall',
      attributes: ['0peerbareunset00000000', '$', { literal: '$' }, '$', null, null, null, '$', null],
    });
    const createdPath = pathForEntity(peerClient.store, created.expressId);
    assert.ok(createdPath);
    roomYjs.applyUpdate(ownerDoc, roomYjs.encodeStateAsUpdate(peerDoc));
    assert.deepEqual(owner.rejected, []);
    const ownerCreatedId = entityForPath(owner.store, createdPath);
    assert.ok(ownerCreatedId !== null);
    const afterCreate = await exportStep(OWNER_MODEL, owner.store, owner.view);
    const createdLine = afterCreate.split('\n').find((line) => line.startsWith(`#${ownerCreatedId}=IFCWALL(`));
    assert.match(createdLine ?? '', /^#\d+=IFCWALL\('0peerbareunset00000000',\$,'\$',\$,\$,\$,\$,\$,\$\);/);
  });

  it('preserves file-sourced literal "$" text when pulled in by ensureSourceRoomEntities or mirrorSourceEntityRestore', async () => {
    const stepWithDollar = STEP.replace(
      'ENDSEC;\nEND-ISO-10303-21;',
      () => [
        "#35=IFCMATERIAL('$',$,$);",
        "#36=IFCWALL('0filedollarwall0000001',$,'$',$,$,$,$,$,$);",
        'ENDSEC;',
        'END-ISO-10303-21;',
      ].join('\n'),
    );
    const ownerStore = await parseStep(stepWithDollar);
    const peerStore = await parseStep(STEP);
    const ownerDoc = collab.createCollabDoc();
    registerStoreSlot(ownerStore, SLOT);
    registerStoreSlot(peerStore, SLOT);
    // Seed only the storey (leaving #35 material and #36 wall out of the initial room).
    collab.createEntity(ownerDoc, `/m0/${STOREY_GUID}`, { ifcClass: 'IfcBuildingStorey' });
    registerEntityPath(ownerStore, 30, `/m0/${STOREY_GUID}`);
    registerEntityPath(peerStore, 30, `/m0/${STOREY_GUID}`);
    const peerDoc = copyOf(ownerDoc);
    const owner = client(ownerDoc, OWNER_MODEL, ownerStore);
    const peer = client(peerDoc, 'peer-model', peerStore);

    // 1. ensureSourceRoomEntities pulls file material #35 (Name = '$') into the room.
    owner.adapter.addEntity(OWNER_MODEL, {
      type: 'IfcRelAssociatesMaterial',
      attributes: ['0relmatdollar000000001', null, null, null, ['#30'], '#35'],
    });
    const matPath = pathForEntity(ownerStore, 35);
    assert.ok(matPath);
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(ownerDoc));
    assert.deepEqual(peer.rejected, []);
    const peerMatId = entityForPath(peerStore, matPath);
    assert.ok(peerMatId !== null);
    const afterMat = await exportStep('peer-model', peerStore, peer.view);
    const matLine = afterMat.split('\n').find((line) => line.startsWith(`#${peerMatId}=IFCMATERIAL(`));
    assert.match(matLine ?? '', /^#\d+=IFCMATERIAL\('\$',\$,\$\);/);

    // 2. mirrorSourceEntityRestore re-publishes file wall #36 (Name = '$') after an undo.
    mirrorSourceEntityRestore(owner.viewer.getState(), OWNER_MODEL, 36, []);
    const wallPath = pathForEntity(ownerStore, 36);
    assert.ok(wallPath);
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(ownerDoc));
    assert.deepEqual(peer.rejected, []);
    const peerWallId = entityForPath(peerStore, wallPath);
    assert.ok(peerWallId !== null);
    const afterWall = await exportStep('peer-model', peerStore, peer.view);
    const wallLine = afterWall.split('\n').find((line) => line.startsWith(`#${peerWallId}=IFCWALL(`));
    assert.match(wallLine ?? '', /^#\d+=IFCWALL\('0filedollarwall0000001',\$,'\$',/);
  });

  it('exports portable room STEP with { literal } and flattened "$" matching live owners, while older clears stay unset', async () => {
    const storeyPath = `/m0/${STOREY_GUID}`;

    // 1. Editing storey #30 to { literal: '#12' } under bsi::ifc::prop::Name exports '#12' for a fresh joiner.
    {
      const { blobs, ownerDoc } = await sharedRoom();
      collab.setAttribute(ownerDoc, storeyPath, 'bsi::ifc::prop::Name', { literal: '#12' });
      const late = joiner(copyOf(ownerDoc), blobs, ROOM);
      await late.reconstructor.reconstruct();
      const lateModel = roomModel(late);
      const exported = await exportStep(lateModel.id, lateModel.ifcDataStore!);
      const storeyLine = exported.split('\n').find((line) => line.startsWith('#30=IFCBUILDINGSTOREY('));
      assert.match(storeyLine ?? '', /^#30=IFCBUILDINGSTOREY\('0storey0000000000000000',[^,]*,'#12',/);
    }

    // 2. Applying a flattened IFCX layer with bsi::ifc::prop::Name = '$' quotes '$' for a fresh joiner (matching live owner).
    {
      const { blobs, ownerDoc } = await sharedRoom();
      const layer = collab.snapshotToIfcx(ownerDoc);
      const node = layer.data.find((entry) => entry.path === storeyPath);
      assert.ok(node?.attributes);
      node.attributes['bsi::ifc::prop::Name'] = '$';
      collab.applyIfcxOverlay(ownerDoc, layer);
      const late = joiner(copyOf(ownerDoc), blobs, ROOM);
      await late.reconstructor.reconstruct();
      const lateModel = roomModel(late);
      const exported = await exportStep(lateModel.id, lateModel.ifcDataStore!);
      const storeyLine = exported.split('\n').find((line) => line.startsWith('#30=IFCBUILDINGSTOREY('));
      assert.match(storeyLine ?? '', /^#30=IFCBUILDINGSTOREY\('0storey0000000000000000',[^,]*,'\$',/);
    }

    // 3. Older viewer clearing unprefixed 'Name' = '$' still exports unset $ for a fresh joiner.
    {
      const { blobs, ownerDoc } = await sharedRoom();
      collab.setAttribute(ownerDoc, storeyPath, 'Name', '$');
      const late = joiner(copyOf(ownerDoc), blobs, ROOM);
      await late.reconstructor.reconstruct();
      const lateModel = roomModel(late);
      const exported = await exportStep(lateModel.id, lateModel.ifcDataStore!);
      const storeyLine = exported.split('\n').find((line) => line.startsWith('#30=IFCBUILDINGSTOREY('));
      assert.match(storeyLine ?? '', /^#30=IFCBUILDINGSTOREY\('0storey0000000000000000',[^,]*,\$,/);
    }

    // 4. A newer local named edit in roomView beats the room snapshot (plain string, flattened '$', or { literal: '#12' }).
    for (const [label, applySnapshot] of [
      ['ordinary string', (doc: RoomDoc) => collab.setAttribute(doc, storeyPath, 'bsi::ifc::prop::Name', 'Peer')],
      ['literal #12', (doc: RoomDoc) => collab.setAttribute(doc, storeyPath, 'bsi::ifc::prop::Name', { literal: '#12' })],
      ['flattened $', (doc: RoomDoc) => {
        const layer = collab.snapshotToIfcx(doc);
        const node = layer.data.find((entry) => entry.path === storeyPath);
        assert.ok(node?.attributes);
        node.attributes['bsi::ifc::prop::Name'] = '$';
        collab.applyIfcxOverlay(doc, layer);
      }],
    ] as const) {
      const { blobs, ownerDoc } = await sharedRoom();
      applySnapshot(ownerDoc);
      const late = joiner(copyOf(ownerDoc), blobs, ROOM);
      await late.reconstructor.reconstruct();
      const lateModel = roomModel(late);
      const roomView = new MutablePropertyView(lateModel.ifcDataStore!.properties, lateModel.id);
      const roomStoreyId = localIdOf(lateModel, storeyPath);
      roomView.setAttribute(roomStoreyId, 'Name', 'Local');
      const exported = await exportStep(lateModel.id, lateModel.ifcDataStore!, roomView);
      const storeyLine = exported.split('\n').find((line) => line.startsWith('#30=IFCBUILDINGSTOREY('));
      assert.match(storeyLine ?? '', /^#30=IFCBUILDINGSTOREY\('0storey0000000000000000',[^,]*,'Local',/, label);
    }
  });

  it('keeps both apostrophes in a split wall Description "\'#12\'" across STEP, IFCX, IFC5, and Parquet (#14568)', async () => {
    const baseStore = await parseStep(STEP);
    const baseView = new MutablePropertyView(null, 'm');
    const baseEditor = new StoreEditor(baseStore, baseView);
    const { wallId } = addWallToStore(baseEditor, resolveSpatialAnchor(baseStore, 30, baseView), {
      Start: [0, 0, 0], End: [6, 0, 0], Thickness: 0.2, Height: 3, Name: 'Quoted', Description: "'#12'",
    });
    const saved = new StepExporter(baseStore, baseView).export({ schema: 'IFC4', applyMutations: true }).content;
    const store = await parseStep(saved);
    const view = new MutablePropertyView(null, 'm');
    const editor = new StoreEditor(store, view);
    const { addedId } = splitElementInStore(store, editor, wallId, { kind: 'wall', distance: 2 });

    // 1. STEP
    const stepBytes = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content;
    const stepStore = await parseStep(stepBytes);
    const addedGuid = stepStore.entities.getGlobalId(addedId);
    assert.equal(stepStore.getEntity(addedId)?.attributes[3], "'#12'");
    const stepWallLine = new TextDecoder().decode(stepBytes).split('\n').find((line) => line.startsWith(`#${addedId}=IFCWALL(`));
    assert.match(stepWallLine ?? '', /,'Quoted','''#12''',/);

    // 2. IFCX
    const ifcx = JSON.parse(
      new IfcxWriter({ ...store, mutationView: view, effectiveSpatialEdges: [] }).export({ includeProperties: false }).content,
    ) as IfcxFile;
    assert.equal(ifcx.data.find((node) => node.path === addedGuid)?.attributes?.['bsi::ifc::prop::Description'], "'#12'");

    // 3. IFC5
    const ifc5 = JSON.parse(
      new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false }).content,
    ) as { data: { path: string; attributes?: Record<string, unknown> }[] };
    assert.equal(ifc5.data.find((node) => node.path === addedGuid)?.attributes?.['bsi::ifc::prop::Description'], "'#12'");

    // 4. Parquet
    const parquetBytes = await new ParquetExporter(store, undefined, view).exportTable('entities');
    const parquetTable = arrow.tableFromIPC(readParquet(parquetBytes).intoIPCStream());
    const rows = (parquetTable.toArray() as { toJSON(): Record<string, unknown> }[]).map((row) => row.toJSON());
    const addedRow = rows.find((row) => row.ExpressId === addedId);
    assert.equal(addedRow?.Description, "'#12'");
  });
});
