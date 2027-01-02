/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15103: adding a storey in a shared room puts it under its building for
 * everyone in the room and for late joiners, in STEP and IFCX downloads alike;
 * undo removes it for everyone; unpublishable edits are reported instead of
 * dropped silently.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { addStoreyInStore, addWallToStore, removeProductInStore, resolveSpatialAnchor } from '@ifc-lite/create';
import { IfcTypeEnum, type SpatialNode } from '@ifc-lite/data';
import { Ifc5Exporter, StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { parseIfcxViewerModel } from '@/hooks/ingest/viewerModelIngest.js';
import { useViewerStore } from '@/store';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import { mirrorSlotStep } from '@/store/slices/mutation-room-slots.js';
import { ensureSourceRoomEntities } from '@/sdk/adapters/store-adapter-collab.js';
import { fixtureModel } from '@/test/store-fixture.js';
import { joiner, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { effectiveStoreyId } from '../effective-storey.js';
import { pathForEntity, registerStoreSlot } from './entity-paths.js';
import { bindFileRecords } from './file-records.js';
import { encodeRoomAttributeValue, referencedExpressIds, withStepReferences } from './entity-reference-wire.js';
import { applyRemoteAttribute, attachRemoteApply, mirrorAttribute, type CollabDocApi } from './mutation-bridge.js';
import { createRemoteOverlayEntity, deleteRemoteOverlayEntity } from './remote-entity-create.js';

const MODEL = 'hello-15103';
const SLOT = { slotId: 'm0', pathPrefix: '/m0' };

const docApi: CollabDocApi = {
  hasEntity: collab.hasEntity,
  setPropertyValue: collab.setPropertyValue,
  deletePropertyValue: collab.deletePropertyValue,
  setAttribute: collab.setAttribute,
  deleteAttribute: collab.deleteAttribute,
  setEntityPlacement: collab.setEntityPlacement,
  deleteEntity: collab.deleteEntity,
  createEntity: (doc, path, options) => { collab.createEntity(doc, path, options); },
  XFORMOP_KEY: collab.USD_XFORMOP,
  placementFromXformOp: (value) => {
    const xform = value as { transform?: number[][] } | undefined;
    return xform && Array.isArray(xform.transform) ? collab.matrixToPlacement(xform.transform) : null;
  },
  PROPERTY_TYPE_NAMES: collab.PROPERTY_TYPE_NAMES,
};

async function loadHelloWall(): Promise<IfcDataStore> {
  const bytes = await readFile(new URL('../../../public/samples/hello-wall.ifc', import.meta.url));
  return new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });
}

function findBuilding(node: SpatialNode | undefined): SpatialNode | null {
  if (!node) return null;
  if (node.type === IfcTypeEnum.IfcBuilding) return node;
  for (const child of node.children) {
    const hit = findBuilding(child);
    if (hit) return hit;
  }
  return null;
}

function storeyNamesInBuilding(store: IfcDataStore): string[] {
  const building = findBuilding(store.spatialHierarchy?.project);
  assert.ok(building, 'model has an IfcBuilding in its spatial hierarchy');
  return building.children
    .filter((child) => child.type === IfcTypeEnum.IfcBuildingStorey)
    .map((child) => child.name);
}

function syncDocs(from: RoomDoc, to: RoomDoc): void {
  roomYjs.applyUpdate(to, roomYjs.encodeStateAsUpdate(from));
}

async function startAuthorRoom(authorStore: IfcDataStore) {
  const roomId = `storey-15103-${crypto.randomUUID()}`;
  const authorView = new MutablePropertyView(authorStore.properties, MODEL);
  useViewerStore.setState({
    models: new Map([[MODEL, { ...fixtureModel(MODEL), ifcDataStore: authorStore }]]),
    activeModelId: MODEL,
    ifcDataStore: authorStore,
    mutationViews: new Map([[MODEL, authorView]]),
    storeEditors: new Map(),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    removedNewEntities: new Map(),
    removedMeshes: new Map(),
    collabGeometryNotice: null,
  });
  await useViewerStore.getState().startCollab({
    roomId,
    role: 'admin',
    seed: {
      models: [{
        modelId: MODEL,
        name: 'hello-wall.ifc',
        store: authorStore,
        isIfcx: false,
        meshes: [],
        idOffset: 0,
        schemaVersion: 'IFC4',
        fileName: 'hello-wall.ifc',
      }],
    },
  });
  const session = useViewerStore.getState().collabSession;
  assert.ok(session, 'author collab session started');
  return { roomId, session, authorView };
}

function attachStepPeer(peerDoc: RoomDoc, peerStore: IfcDataStore) {
  registerStoreSlot(peerStore, SLOT);
  bindFileRecords(peerDoc, collab, SLOT, peerStore, undefined);
  const peerView = new MutablePropertyView(peerStore.properties, MODEL);
  const rejected: string[] = [];
  const detach = attachRemoteApply(
    docApi,
    { doc: peerDoc, transact: (fn: () => void) => peerDoc.transact(fn) } as unknown as collab.CollabSession,
    () => ({ modelId: MODEL, store: peerStore }),
    {
      isLocallyDeleted: (_m, id) => peerView.isDeleted(id),
      onRejectedWrite: (reason) => rejected.push(reason),
      onEntityCreate: ({ store }, entityPath, ifcClass, attributes, sourceExpressId) =>
        createRemoteOverlayEntity(store, peerView, entityPath, ifcClass, attributes, (r) => rejected.push(r), sourceExpressId),
      onProperty: () => {},
      onPropertyDelete: () => {},
      onAttribute: (_m, id, name, value) => {
        const err = applyRemoteAttribute(peerView, peerStore, id, name, value);
        if (err) rejected.push(err);
      },
      onEntityDelete: (_m, id) => {
        deleteRemoteOverlayEntity(peerStore, peerView, id);
      },
    },
  );
  return { peerView, rejected, detach };
}

async function roundTripStep(store: IfcDataStore, view: MutablePropertyView): Promise<IfcDataStore> {
  const exported = new StepExporter(store, view).export({
    schema: 'IFC4',
    includeGeometry: true,
    applyMutations: true,
    preserveSource: 'prefer',
  });
  const bytes = exported.content instanceof Uint8Array
    ? exported.content
    : new TextEncoder().encode(exported.content);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new IfcParser().parseColumnar(copy.buffer, { disableWorkerScan: true });
}

describe('#15103 shared room storey sync', () => {
  it('STEP peer receives the new storey under its building, round-trips STEP export, and follows undo/redo', async () => {
    const authorStore = await loadHelloWall();
    const peerStore = await loadHelloWall();
    const { session } = await startAuthorRoom(authorStore);
    const peerDoc = collab.createCollabDoc();
    syncDocs(session.doc, peerDoc);
    const { peerView, rejected, detach } = attachStepPeer(peerDoc, peerStore);

    try {
      const originalStoreys = storeyNamesInBuilding(peerStore);
      assert.ok(originalStoreys.length > 0, 'fixture starts with at least one storey under its building');

      const { storeyId } = recordModellingCommit(useViewerStore, MODEL, (editor, data) =>
        addStoreyInStore(data, editor, { Name: 'Upper Floor', Elevation: 7 }));
      const { wallId } = recordModellingCommit(useViewerStore, MODEL, (editor, data) =>
        addWallToStore(
          editor,
          resolveSpatialAnchor(data, storeyId, editor.getMutationView()),
          { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 3, Name: 'Upper Wall' },
        ));
      assert.equal(effectiveStoreyId(authorStore, useViewerStore.getState().mutationViews.get(MODEL)!, wallId), storeyId);

      syncDocs(session.doc, peerDoc);
      assert.deepEqual(rejected, [], 'peer accepts all mirrored storey and wall records cleanly');

      const reopened = await roundTripStep(peerStore, peerView);
      const building = findBuilding(reopened.spatialHierarchy?.project);
      assert.ok(building, 'reopened STEP has an IfcBuilding');
      const upperNode = building.children.find(
        (child) => child.type === IfcTypeEnum.IfcBuildingStorey && child.name === 'Upper Floor',
      );
      assert.ok(upperNode, 'new storey is aggregated under its building in the peer STEP export');
      assert.equal(upperNode.elevation, 7);

      const wallIds = reopened.entityIndex.byType.get('IFCWALL') ?? [];
      const upperWallId = wallIds.find((id) => reopened.entities.getName(id) === 'Upper Wall');
      assert.ok(upperWallId !== undefined, 'new wall is present in the peer STEP export');
      assert.equal(
        reopened.spatialHierarchy?.elementToStorey.get(upperWallId),
        upperNode.expressId,
        'new wall is contained in the new storey in the reopened STEP file',
      );

      // Undo wall then storey on author -> peer removes both and preserves pre-existing storeys.
      useViewerStore.getState().undo(MODEL);
      useViewerStore.getState().undo(MODEL);
      syncDocs(session.doc, peerDoc);
      assert.deepEqual(rejected, [], 'undo syncs with no rejected writes');

      const afterUndo = await roundTripStep(peerStore, peerView);
      assert.deepEqual(
        storeyNamesInBuilding(afterUndo),
        originalStoreys,
        'undo removes the new storey while preserving pre-existing storeys in the building',
      );
      assert.equal(
        (afterUndo.entityIndex.byType.get('IFCWALL') ?? []).some((id) => afterUndo.entities.getName(id) === 'Upper Wall'),
        false,
        'undo removes the new wall from the peer STEP export',
      );

      // Redo storey then wall on author -> peer gets both back under the building and storey.
      useViewerStore.getState().redo(MODEL);
      useViewerStore.getState().redo(MODEL);
      syncDocs(session.doc, peerDoc);
      assert.deepEqual(rejected, [], 'redo syncs with no rejected writes');

      const afterRedo = await roundTripStep(peerStore, peerView);
      const redoBuilding = findBuilding(afterRedo.spatialHierarchy?.project);
      const redoUpper = redoBuilding?.children.find(
        (child) => child.type === IfcTypeEnum.IfcBuildingStorey && child.name === 'Upper Floor',
      );
      assert.ok(redoUpper, 'redo restores the new storey under the building in the peer STEP export');
      const redoWallId = (afterRedo.entityIndex.byType.get('IFCWALL') ?? []).find(
        (id) => afterRedo.entities.getName(id) === 'Upper Wall',
      );
      assert.ok(redoWallId !== undefined, 'redo restores the new wall in the peer STEP export');
      assert.equal(
        afterRedo.spatialHierarchy?.elementToStorey.get(redoWallId),
        redoUpper.expressId,
        'redo restores wall containment on the restored storey',
      );

      // Adding a second storey rewrites the now-materialized IfcRelAggregates in place.
      recordModellingCommit(useViewerStore, MODEL, (editor, data) =>
        addStoreyInStore(data, editor, { Name: 'Attic', Elevation: 10 }));
      syncDocs(session.doc, peerDoc);
      assert.deepEqual(rejected, [], 'second storey syncs cleanly onto the materialized relation');
      const afterSecond = await roundTripStep(peerStore, peerView);
      assert.equal(storeyNamesInBuilding(afterSecond).includes('Upper Floor'), true);
      assert.equal(storeyNamesInBuilding(afterSecond).includes('Attic'), true);
    } finally {
      detach();
      useViewerStore.getState().stopCollab();
    }
  });

  it('live and late reconstructed joiners see the new storey under its building, including IFCX download and undo', async () => {
    const authorStore = await loadHelloWall();
    const { roomId, session } = await startAuthorRoom(authorStore);
    const blobs = new collab.MemoryBlobStore();
    const liveDoc = collab.createCollabDoc();
    syncDocs(session.doc, liveDoc);
    const liveJoiner = joiner(liveDoc, blobs, roomId);
    await liveJoiner.reconstructor.reconstruct();

    try {
      const { storeyId } = recordModellingCommit(useViewerStore, MODEL, (editor, data) =>
        addStoreyInStore(data, editor, { Name: 'Roof Level', Elevation: 7 }));
      const { wallId } = recordModellingCommit(useViewerStore, MODEL, (editor, data) =>
        addWallToStore(
          editor,
          resolveSpatialAnchor(data, storeyId, editor.getMutationView()),
          { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 3, Name: 'Roof Wall' },
        ));

      // Live joiner reconstructs after update.
      syncDocs(session.doc, liveDoc);
      await liveJoiner.reconstructor.reconstruct();

      // Late joiner joins fresh after the storey and wall were added.
      const lateDoc = collab.createCollabDoc();
      syncDocs(session.doc, lateDoc);
      const lateJoiner = joiner(lateDoc, blobs, roomId);
      await lateJoiner.reconstructor.reconstruct();

      for (const [label, peer] of [['live joiner', liveJoiner], ['late joiner', lateJoiner]] as const) {
        const model = peer.store.state().models.get(`room:${roomId}:m0`);
        assert.ok(model?.ifcDataStore, `${label} has reconstructed model`);
        const building = findBuilding(model.ifcDataStore.spatialHierarchy?.project);
        assert.ok(building, `${label} has building`);
        const roofNode = building.children.find(
          (child) => child.type === IfcTypeEnum.IfcBuildingStorey && child.name === 'Roof Level',
        );
        assert.ok(roofNode, `${label} sees Roof Level under its building`);
        assert.equal(roofNode.elevation, 7, `${label} sees Roof Level elevation`);
        const roofWallIds = model.ifcDataStore.spatialHierarchy?.byStorey.get(roofNode.expressId) ?? [];
        assert.ok(
          roofWallIds.some((id) => model.ifcDataStore!.entities.getName(id) === 'Roof Wall'),
          `${label} sees Roof Wall on Roof Level`,
        );

        // IFCX download from reconstructed joiner round-trips with the storey under its building.
        const exported = new Ifc5Exporter(model.ifcDataStore, null, undefined, 0).export({
          includeGeometry: false,
          includeProperties: true,
          applyMutations: true,
        });
        const reparsed = await parseIfcxViewerModel(
          new TextEncoder().encode(exported.content).buffer as ArrayBuffer,
          undefined,
          { allowEmptyGeometry: true, paramEvaluation: false },
        );
        const reparsedBuilding = findBuilding(reparsed.dataStore.spatialHierarchy?.project);
        const reparsedRoof = reparsedBuilding?.children.find(
          (child) => child.type === IfcTypeEnum.IfcBuildingStorey && child.name === 'Roof Level',
        );
        assert.ok(reparsedRoof, `${label} IFCX download keeps Roof Level under its building`);
        const reparsedWallIds = reparsed.dataStore.spatialHierarchy?.byStorey.get(reparsedRoof.expressId) ?? [];
        assert.ok(
          reparsedWallIds.some((id) => reparsed.dataStore.entities.getName(id) === 'Roof Wall'),
          `${label} IFCX download keeps Roof Wall on Roof Level`,
        );
      }

      // Undo wall and storey on author -> both live joiner and a fresh post-undo joiner lose Roof Level.
      useViewerStore.getState().undo(MODEL);
      useViewerStore.getState().undo(MODEL);
      syncDocs(session.doc, liveDoc);
      await liveJoiner.reconstructor.reconstruct();

      const afterUndoDoc = collab.createCollabDoc();
      syncDocs(session.doc, afterUndoDoc);
      const afterUndoJoiner = joiner(afterUndoDoc, blobs, roomId);
      await afterUndoJoiner.reconstructor.reconstruct();

      for (const [label, peer] of [['live joiner after undo', liveJoiner], ['late joiner after undo', afterUndoJoiner]] as const) {
        const model = peer.store.state().models.get(`room:${roomId}:m0`);
        assert.ok(model?.ifcDataStore, `${label} has reconstructed model`);
        assert.equal(
          storeyNamesInBuilding(model.ifcDataStore).includes('Roof Level'),
          false,
          `${label} no longer has Roof Level under its building`,
        );
      }

      // Redo storey and wall -> live joiner gets Roof Level and Roof Wall back under the building/storey.
      useViewerStore.getState().redo(MODEL);
      useViewerStore.getState().redo(MODEL);
      syncDocs(session.doc, liveDoc);
      await liveJoiner.reconstructor.reconstruct();
      const redoModel = liveJoiner.store.state().models.get(`room:${roomId}:m0`);
      assert.ok(redoModel?.ifcDataStore);
      const redoBuilding = findBuilding(redoModel.ifcDataStore.spatialHierarchy?.project);
      const redoRoof = redoBuilding?.children.find(
        (child) => child.type === IfcTypeEnum.IfcBuildingStorey && child.name === 'Roof Level',
      );
      assert.ok(redoRoof, 'redo restores Roof Level under its building on the live reconstructed joiner');
      const redoWallIds = redoModel.ifcDataStore.spatialHierarchy?.byStorey.get(redoRoof.expressId) ?? [];
      assert.ok(
        redoWallIds.some((id) => redoModel.ifcDataStore!.entities.getName(id) === 'Roof Wall'),
        'redo restores Roof Wall under Roof Level on the live reconstructed joiner',
      );

      // Forward deletion of the overlay wall removes it from the storey on reconstructed joiners.
      recordModellingCommit(useViewerStore, MODEL, (editor, data) => removeProductInStore(data, editor, wallId));
      syncDocs(session.doc, liveDoc);
      await liveJoiner.reconstructor.reconstruct();
      const afterDeleteModel = liveJoiner.store.state().models.get(`room:${roomId}:m0`);
      assert.ok(afterDeleteModel?.ifcDataStore);
      const afterDeleteBuilding = findBuilding(afterDeleteModel.ifcDataStore.spatialHierarchy?.project);
      const afterDeleteRoof = afterDeleteBuilding?.children.find(
        (child) => child.type === IfcTypeEnum.IfcBuildingStorey && child.name === 'Roof Level',
      );
      assert.ok(afterDeleteRoof, 'deleting the wall keeps Roof Level under its building');
      const remainingWallIds = afterDeleteModel.ifcDataStore.spatialHierarchy?.byStorey.get(afterDeleteRoof.expressId) ?? [];
      assert.equal(
        remainingWallIds.some((id) => afterDeleteModel.ifcDataStore!.entities.getName(id) === 'Roof Wall'),
        false,
        'forward deletion of an overlay wall removes it from the storey children on reconstructed joiners',
      );
      lateJoiner.reconstructor.teardown();
      afterUndoJoiner.reconstructor.teardown();
    } finally {
      liveJoiner.reconstructor.teardown();
      useViewerStore.getState().stopCollab();
    }
  });

  it('preserves colliding building child roles pointing to a separate target across add, undo, and redo', async () => {
    const authorStore = await loadHelloWall();
    const { roomId, session } = await startAuthorRoom(authorStore);
    const blobs = new collab.MemoryBlobStore();
    const liveDoc = collab.createCollabDoc();
    syncDocs(session.doc, liveDoc);
    const liveJoiner = joiner(liveDoc, blobs, roomId);
    await liveJoiner.reconstructor.reconstruct();

    try {
      const buildingId = (authorStore.entityIndex.byType.get('IFCBUILDING') ?? [])[0];
      assert.ok(buildingId !== undefined);
      const buildingPath = pathForEntity(authorStore, buildingId);
      assert.ok(buildingPath);

      const { storeyId } = recordModellingCommit(useViewerStore, MODEL, (editor, data) =>
        addStoreyInStore(data, editor, { Name: 'Penthouse', Elevation: 12 }));
      const storeyPath = pathForEntity(authorStore, storeyId);
      assert.ok(storeyPath);

      // Add a separate storey target under a role key that collides with `storeyPath` (`{'A': 'B'}`).
      const separatePath = '/m0/0SeparateStorey0000001';
      session.transact(() => {
        collab.createEntity(session.doc, separatePath, {
          ifcClass: 'IfcBuildingStorey',
          attributes: {
            'bsi::ifc::class': { code: 'IfcBuildingStorey' },
            'bsi::ifc::prop::Name': 'Separate Target',
            'bsi::ifc::prop::Elevation': 20,
          },
        });
        collab.setChild(session.doc, buildingPath, storeyPath, separatePath);
      });

      syncDocs(session.doc, liveDoc);
      await liveJoiner.reconstructor.reconstruct();
      const lateDoc = collab.createCollabDoc();
      syncDocs(session.doc, lateDoc);
      const lateJoiner = joiner(lateDoc, blobs, roomId);
      await lateJoiner.reconstructor.reconstruct();

      for (const [label, peer] of [['live joiner', liveJoiner], ['late joiner', lateJoiner]] as const) {
        const names = storeyNamesInBuilding(peer.store.state().models.get(`room:${roomId}:m0`)!.ifcDataStore!);
        assert.ok(names.includes('Penthouse'), `${label} places Penthouse via a collision-safe edge`);
        assert.ok(names.includes('Separate Target'), `${label} keeps Separate Target intact under the colliding role`);
      }

      // Undo Penthouse: Separate Target under the colliding role must remain untouched.
      useViewerStore.getState().undo(MODEL);
      syncDocs(session.doc, liveDoc);
      await liveJoiner.reconstructor.reconstruct();
      const afterUndoNames = storeyNamesInBuilding(liveJoiner.store.state().models.get(`room:${roomId}:m0`)!.ifcDataStore!);
      assert.equal(afterUndoNames.includes('Penthouse'), false, 'undo removes Penthouse');
      assert.equal(afterUndoNames.includes('Separate Target'), true, 'undo preserves Separate Target under colliding role');

      // Redo Penthouse: both survive together again.
      useViewerStore.getState().redo(MODEL);
      syncDocs(session.doc, liveDoc);
      await liveJoiner.reconstructor.reconstruct();
      const afterRedoNames = storeyNamesInBuilding(liveJoiner.store.state().models.get(`room:${roomId}:m0`)!.ifcDataStore!);
      assert.equal(afterRedoNames.includes('Penthouse'), true, 'redo restores Penthouse');
      assert.equal(afterRedoNames.includes('Separate Target'), true, 'redo preserves Separate Target');

      lateJoiner.reconstructor.teardown();
    } finally {
      liveJoiner.reconstructor.teardown();
      useViewerStore.getState().stopCollab();
    }
  });

  it('retains duplicate aggregation links and keeps tree edge synthesis linear at N and 2N', () => {
    const makeDoc = (count: number, duplicateFirst = false) => {
      const doc = collab.createCollabDoc();
      const storeys: string[] = [];
      doc.transact(() => {
        collab.createEntity(doc, '/m0/proj', { ifcClass: 'IfcProject', attributes: { 'bsi::ifc::class': { code: 'IfcProject' } } });
        collab.createEntity(doc, '/m0/bldg', { ifcClass: 'IfcBuilding', attributes: { 'bsi::ifc::class': { code: 'IfcBuilding' } } });
        collab.setChild(doc, '/m0/proj', '/m0/bldg', '/m0/bldg');
        for (let i = 0; i < count; i++) {
          const path = `/m0/storey-${i}`;
          storeys.push(path);
          collab.createEntity(doc, path, { ifcClass: 'IfcBuildingStorey', attributes: { 'bsi::ifc::class': { code: 'IfcBuildingStorey' } } });
        }
        collab.createEntity(doc, '/m0/rel-main', {
          ifcClass: 'IfcRelAggregates',
          attributes: {
            'bsi::ifc::class': { code: 'IfcRelAggregates' },
            'bsi::ifc::prop::RelatingObject': { 'ifc-lite::entityPath': '/m0/bldg' },
            'bsi::ifc::prop::RelatedObjects': storeys.map((p) => ({ 'ifc-lite::entityPath': p })),
          },
        });
        if (duplicateFirst) {
          collab.createEntity(doc, '/m0/rel-dup', {
            ifcClass: 'IfcRelAggregates',
            attributes: {
              'bsi::ifc::class': { code: 'IfcRelAggregates' },
              'bsi::ifc::prop::RelatingObject': { 'ifc-lite::entityPath': '/m0/bldg' },
              'bsi::ifc::prop::RelatedObjects': [{ 'ifc-lite::entityPath': storeys[0] }],
            },
          });
        }
      });
      return { doc, storeys };
    };

    // Duplicate aggregation link: removing rel-main leaves storey-0 linked via rel-dup.
    const dup = makeDoc(3, true);
    dup.doc.transact(() => collab.deleteEntity(dup.doc, '/m0/rel-main'));
    const dupOut = collab.readableSnapshot(collab.snapshotToIfcx(dup.doc));
    const dupAdded = dupOut.data.at(-1);
    assert.equal(dupAdded?.path, '/m0/bldg');
    assert.deepEqual(Object.values(dupAdded?.children ?? {}), ['/m0/storey-0']);

    // Linear work check across N and 2N storeys in a wide relation.
    const countGets = (n: number): number => {
      const { doc } = makeDoc(n);
      const snapshot = collab.snapshotToIfcx(doc);
      const origGet = Map.prototype.get;
      let gets = 0;
      Map.prototype.get = function wrappedGet(this: Map<unknown, unknown>, key: unknown) {
        gets += 1;
        return origGet.call(this, key);
      };
      try {
        const result = collab.readableSnapshot(snapshot);
        assert.equal(Object.keys(result.data.at(-1)?.children ?? {}).length, n);
      } finally {
        Map.prototype.get = origGet;
      }
      return gets;
    };
    const visitsN = countGets(100);
    const visits2N = countGets(200);
    assert.ok(visits2N < visitsN * 2.5, `expected linear scaling from N=${visitsN} to 2N=${visits2N}`);
  });

  it('bounds source reference normalization iteratively and publishes no partial shells on excessive nesting', async () => {
    let deep: unknown = 42;
    for (let i = 0; i < 300; i += 1) deep = [deep];
    assert.throws(
      () => withStepReferences(deep, true),
      /exceeds depth 256/,
      'withStepReferences refuses excessive nesting without overflowing the call stack',
    );

    const authorStore = await loadHelloWall();
    const { session, authorView } = await startAuthorRoom(authorStore);
    try {
      const editor = new StoreEditor(authorStore, authorView);
      const relId = (authorStore.entityIndex.byType.get('IFCRELAGGREGATES') ?? [])[0];
      assert.ok(relId !== undefined && pathForEntity(authorStore, relId) === null);
      const origGetEntity = authorStore.getEntity.bind(authorStore);
      authorStore.getEntity = (id: number) => {
        const ent = origGetEntity(id);
        if (id !== relId || !ent) return ent;
        const attrs = [...ent.attributes];
        attrs[5] = deep as typeof attrs[number];
        return { ...ent, attributes: attrs };
      };
      const beforeCount = [...collab.iterEntities(session.doc)].length;
      assert.throws(
        () => ensureSourceRoomEntities(useViewerStore, MODEL, editor, [relId], authorStore),
        /exceeds depth 256/,
        'ensureSourceRoomEntities refuses deeply nested source references before publishing',
      );
      assert.equal(
        [...collab.iterEntities(session.doc)].length,
        beforeCount,
        'refused normalization leaves zero partial entity shells in the room doc',
      );
      assert.equal(pathForEntity(authorStore, relId), null, 'refused record registers no room path');
    } finally {
      useViewerStore.getState().stopCollab();
    }
  });

  it('rejects wide source reference lists before child reads or allocation and publishes no partial shells', async () => {
    const trackedList = (length: number) => {
      let childReads = 0;
      const list = new Proxy(new Array<unknown>(length), {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) childReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
      return { list, reads: () => childReads };
    };

    // Exceeds MAX_VALUE_NODES locally: must reject before reading any element or allocating output.
    const huge = trackedList(20_001);
    assert.throws(
      () => withStepReferences(huge.list, true),
      /exceeds 10000 nodes/,
      'withStepReferences rejects an over-wide list against MAX_VALUE_NODES',
    );
    assert.equal(huge.reads(), 0, 'over-wide list is rejected before any child element is read');

    // Exceeds shared remainingNodes when accounting for already-pending sibling frames.
    const wideSibling = trackedList(8);
    assert.throws(
      () => withStepReferences([wideSibling.list, 1, 2, 3], true, { remainingNodes: 9 }),
      /traversal work budget/,
      'withStepReferences accounts for pending siblings against shared remainingNodes before expanding a list',
    );
    assert.equal(wideSibling.reads(), 0, 'budget-exceeding sibling list is rejected before any child element is read');

    // referencedExpressIds: zero indexed reads on both wide list and pending-sibling budget overflow.
    const refHuge = trackedList(20_001);
    assert.throws(
      () => referencedExpressIds(refHuge.list, true, new Set(), { remainingNodes: 9 }),
      /exceeds 10000 nodes|traversal work budget/,
      'referencedExpressIds rejects an over-wide list before reading children',
    );
    assert.equal(refHuge.reads(), 0, 'referencedExpressIds reads zero elements from an over-wide list');

    const refSibling = trackedList(8);
    assert.throws(
      () => referencedExpressIds([refSibling.list, '#1', '#2', '#3'], true, new Set(), { remainingNodes: 9 }),
      /traversal work budget/,
      'referencedExpressIds accounts for pending siblings against shared remainingNodes',
    );
    assert.equal(refSibling.reads(), 0, 'referencedExpressIds reads zero elements from a budget-exceeding sibling list');

    // End-to-end ensureSourceRoomEntities + encodeRoomAttributeValue: zero reads and no partial shells on
    // both source normalization and the bypass paths (mutation override + overlay record).
    const authorStore = await loadHelloWall();
    const { session, authorView } = await startAuthorRoom(authorStore);
    try {
      const encHuge = trackedList(20_001);
      assert.throws(
        () => encodeRoomAttributeValue(authorStore, encHuge.list, true, () => null, { remainingNodes: 9 }),
        /exceeds 10000 nodes|traversal work budget/,
        'encodeRoomAttributeValue rejects an over-wide list before reading children',
      );
      assert.equal(encHuge.reads(), 0, 'encodeRoomAttributeValue reads zero elements from an over-wide list');

      const encSibling = trackedList(8);
      assert.throws(
        () => encodeRoomAttributeValue(authorStore, [encSibling.list, '#1', '#2', '#3'], true, () => null, { remainingNodes: 9 }),
        /traversal work budget/,
        'encodeRoomAttributeValue accounts for pending siblings against shared remainingNodes',
      );
      assert.equal(encSibling.reads(), 0, 'encodeRoomAttributeValue reads zero elements from a budget-exceeding sibling list');

      const editor = new StoreEditor(authorStore, authorView);
      const relId = (authorStore.entityIndex.byType.get('IFCRELAGGREGATES') ?? [])[0];
      assert.ok(relId !== undefined && pathForEntity(authorStore, relId) === null);
      const sourceWide = trackedList(20_001);
      const origGetEntity = authorStore.getEntity.bind(authorStore);
      authorStore.getEntity = (id: number) => {
        const ent = origGetEntity(id);
        if (id !== relId || !ent) return ent;
        const attrs = [...ent.attributes];
        attrs[5] = sourceWide.list as typeof attrs[number];
        return { ...ent, attributes: attrs };
      };
      const beforeCount = [...collab.iterEntities(session.doc)].length;
      assert.throws(
        () => ensureSourceRoomEntities(useViewerStore, MODEL, editor, [relId], authorStore),
        /exceeds 10000 nodes|traversal work budget/,
        'ensureSourceRoomEntities refuses an over-wide source relation list before publishing',
      );
      assert.equal(sourceWide.reads(), 0, 'source wide list is rejected before any child element is read');
      assert.equal(
        [...collab.iterEntities(session.doc)].length,
        beforeCount,
        'wide-list refusal leaves zero partial entity shells in the room doc',
      );
      assert.equal(pathForEntity(authorStore, relId), null, 'wide-list refusal registers no room path');

      // Bypass path 1: positional mutation override applied after entityOnlySlots normalization.
      authorStore.getEntity = origGetEntity;
      const overrideWide = trackedList(20_001);
      authorView.setPositionalAttribute(relId, 5, overrideWide.list as never);
      assert.throws(
        () => ensureSourceRoomEntities(useViewerStore, MODEL, editor, [relId], authorStore),
        /exceeds 10000 nodes|traversal work budget/,
        'ensureSourceRoomEntities refuses a wide mutation override before publishing',
      );
      assert.equal(overrideWide.reads(), 0, 'wide mutation override is rejected before any child element is read');
      assert.equal(
        [...collab.iterEntities(session.doc)].length,
        beforeCount,
        'wide mutation override refusal leaves zero partial entity shells in the room doc',
      );
      assert.equal(pathForEntity(authorStore, relId), null, 'wide mutation override registers no room path');

      // Bypass path 2: new overlay entity bypasses source entityOnlySlots normalization completely.
      const overlayWide = trackedList(20_001);
      const overlayRel = editor.addEntity('IFCRELAGGREGATES', [
        '0WideOverlayRel0000001', null, null, null, '#15', overlayWide.list as never,
      ]);
      assert.throws(
        () => ensureSourceRoomEntities(useViewerStore, MODEL, editor, [overlayRel.expressId], authorStore),
        /exceeds 10000 nodes/,
        'ensureSourceRoomEntities refuses an over-wide overlay attribute before publishing',
      );
      assert.equal(overlayWide.reads(), 0, 'wide overlay attribute is rejected before any child element is read');
      assert.equal(
        [...collab.iterEntities(session.doc)].length,
        beforeCount,
        'wide overlay refusal leaves zero partial entity shells in the room doc',
      );
      assert.equal(pathForEntity(authorStore, overlayRel.expressId), null, 'wide overlay refusal registers no room path');
    } finally {
      useViewerStore.getState().stopCollab();
    }
  });

  it('reports an attribute edit that cannot be published instead of dropping it silently', async () => {
    const authorStore = await loadHelloWall();
    const { session } = await startAuthorRoom(authorStore);
    try {
      // A source relationship without a room path cannot be mirrored directly.
      const relId = (authorStore.entityIndex.byType.get('IFCRELAGGREGATES') ?? [])[0];
      assert.ok(relId !== undefined && pathForEntity(authorStore, relId) === null);

      const bridgeResult = mirrorAttribute(docApi, session, authorStore, relId, 'bsi::ifc::prop::Name', 'Lost');
      assert.equal(bridgeResult as unknown, false, 'mirrorAttribute signals when an edit could not be published');

      useViewerStore.setState({ collabGeometryNotice: null });
      const sliceResult = useViewerStore.getState().mirrorAttributeEdit(MODEL, relId, 'bsi::ifc::prop::Name', 'Lost');
      assert.equal(sliceResult as unknown, false, 'collabSlice mirrorAttributeEdit signals publication failure');
      assert.ok(
        useViewerStore.getState().collabGeometryNotice,
        'collabSlice posts a user-visible notice when a room edit cannot be published',
      );
    } finally {
      useViewerStore.getState().stopCollab();
    }
  });

  it('building with no initial storeys syncs brand-new IfcRelAggregates across add, second storey, undo, and redo', async () => {
    const emptyBuildingStep = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
      "FILE_NAME('empty-building.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPERSON($,$,'Author',$,$,$,$,$);",
      "#2=IFCORGANIZATION($,'Org',$,$,$);",
      '#3=IFCPERSONANDORGANIZATION(#1,#2,$);',
      "#4=IFCAPPLICATION(#2,'1.0','Test','Test');",
      '#5=IFCOWNERHISTORY(#3,#4,$,.NOCHANGE.,$,$,$,0);',
      '#6=IFCCARTESIANPOINT((0.,0.,0.));',
      '#7=IFCAXIS2PLACEMENT3D(#6,$,$);',
      "#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#7,$);",
      '#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#10=IFCUNITASSIGNMENT((#9));',
      "#11=IFCPROJECT('0ProjGuid0000000000001',#5,'Project',$,$,$,$,(#8),#10);",
      '#12=IFCLOCALPLACEMENT($,#7);',
      "#13=IFCSITE('0SiteGuid0000000000001',#5,'Site',$,$,#12,$,$,.ELEMENT.,$,$,$,$,$);",
      '#14=IFCLOCALPLACEMENT(#12,#7);',
      "#15=IFCBUILDING('0BldgGuid0000000000001',#5,'Building',$,$,#14,$,$,.ELEMENT.,$,$,$);",
      "#16=IFCRELAGGREGATES('0RelPS0000000000000001',#5,$,$,#11,(#13));",
      "#17=IFCRELAGGREGATES('0RelSB0000000000000001',#5,$,$,#13,(#15));",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
    const parseEmpty = () => new IfcParser().parseColumnar(
      new TextEncoder().encode(emptyBuildingStep).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const authorStore = await parseEmpty();
    const peerStore = await parseEmpty();
    const { roomId, session } = await startAuthorRoom(authorStore);
    const peerDoc = collab.createCollabDoc();
    syncDocs(session.doc, peerDoc);
    const { peerView, rejected, detach } = attachStepPeer(peerDoc, peerStore);
    const blobs = new collab.MemoryBlobStore();
    const liveDoc = collab.createCollabDoc();
    syncDocs(session.doc, liveDoc);
    const liveJoiner = joiner(liveDoc, blobs, roomId);
    await liveJoiner.reconstructor.reconstruct();

    try {
      recordModellingCommit(useViewerStore, MODEL, (editor, data) =>
        addStoreyInStore(data, editor, { Name: 'First', Elevation: 0 }));
      recordModellingCommit(useViewerStore, MODEL, (editor, data) =>
        addStoreyInStore(data, editor, { Name: 'Second', Elevation: 3.5 }));

      syncDocs(session.doc, peerDoc);
      syncDocs(session.doc, liveDoc);
      await liveJoiner.reconstructor.reconstruct();
      assert.deepEqual(rejected, []);
      assert.deepEqual(storeyNamesInBuilding(await roundTripStep(peerStore, peerView)), ['First', 'Second']);
      assert.deepEqual(storeyNamesInBuilding(liveJoiner.store.state().models.get(`room:${roomId}:m0`)!.ifcDataStore!), ['First', 'Second']);

      // Undo second storey: First must survive on both STEP peer and reconstructed joiner.
      useViewerStore.getState().undo(MODEL);
      syncDocs(session.doc, peerDoc);
      syncDocs(session.doc, liveDoc);
      await liveJoiner.reconstructor.reconstruct();
      assert.deepEqual(rejected, []);
      assert.deepEqual(storeyNamesInBuilding(await roundTripStep(peerStore, peerView)), ['First']);
      assert.deepEqual(storeyNamesInBuilding(liveJoiner.store.state().models.get(`room:${roomId}:m0`)!.ifcDataStore!), ['First']);

      // Undo first storey, then redo it -> disappears and returns on both peers.
      useViewerStore.getState().undo(MODEL);
      syncDocs(session.doc, peerDoc);
      syncDocs(session.doc, liveDoc);
      await liveJoiner.reconstructor.reconstruct();
      assert.deepEqual(storeyNamesInBuilding(await roundTripStep(peerStore, peerView)), []);
      assert.deepEqual(storeyNamesInBuilding(liveJoiner.store.state().models.get(`room:${roomId}:m0`)!.ifcDataStore!), []);

      useViewerStore.getState().redo(MODEL);
      syncDocs(session.doc, peerDoc);
      syncDocs(session.doc, liveDoc);
      await liveJoiner.reconstructor.reconstruct();
      assert.deepEqual(rejected, []);
      assert.deepEqual(storeyNamesInBuilding(await roundTripStep(peerStore, peerView)), ['First']);
      assert.deepEqual(storeyNamesInBuilding(liveJoiner.store.state().models.get(`room:${roomId}:m0`)!.ifcDataStore!), ['First']);
    } finally {
      detach();
      liveJoiner.reconstructor.teardown();
      useViewerStore.getState().stopCollab();
    }
  });

  it('pre-share storey add undone before sharing redoes cleanly into the room for peers', async () => {
    const authorStore = await loadHelloWall();
    const authorView = new MutablePropertyView(authorStore.properties, MODEL);
    useViewerStore.setState({
      models: new Map([[MODEL, { ...fixtureModel(MODEL), ifcDataStore: authorStore }]]),
      activeModelId: MODEL,
      ifcDataStore: authorStore,
      mutationViews: new Map([[MODEL, authorView]]),
      storeEditors: new Map(),
      undoStacks: new Map(),
      redoStacks: new Map(),
      mutationBatchTags: new Map(),
      removedNewEntities: new Map(),
      removedMeshes: new Map(),
      collabRoomId: null,
      collabSession: null,
      collabRoomModels: new Map(),
      collabGeometryNotice: null,
    });
    // Add a storey offline, undo it offline, then share the room and redo it live.
    recordModellingCommit(useViewerStore, MODEL, (editor, data) =>
      addStoreyInStore(data, editor, { Name: 'PreShare Floor', Elevation: 9 }));
    useViewerStore.getState().undo(MODEL);

    const roomId = `storey-15103-${crypto.randomUUID()}`;
    await useViewerStore.getState().startCollab({
      roomId,
      role: 'admin',
      seed: {
        models: [{
          modelId: MODEL,
          name: 'hello-wall.ifc',
          store: authorStore,
          isIfcx: false,
          meshes: [],
          idOffset: 0,
          schemaVersion: 'IFC4',
          fileName: 'hello-wall.ifc',
        }],
      },
    });
    const session = useViewerStore.getState().collabSession;
    assert.ok(session, 'author collab session started');
    const blobs = new collab.MemoryBlobStore();
    const liveDoc = collab.createCollabDoc();
    syncDocs(session.doc, liveDoc);
    const liveJoiner = joiner(liveDoc, blobs, roomId);
    await liveJoiner.reconstructor.reconstruct();

    try {
      useViewerStore.getState().redo(MODEL);
      syncDocs(session.doc, liveDoc);
      await liveJoiner.reconstructor.reconstruct();
      const names = storeyNamesInBuilding(liveJoiner.store.state().models.get(`room:${roomId}:m0`)!.ifcDataStore!);
      assert.equal(names.includes('PreShare Floor'), true, 'redoing a pre-share storey add publishes it under its building');
    } finally {
      liveJoiner.reconstructor.teardown();
      useViewerStore.getState().stopCollab();
    }
  });

  it('seed -> snapshot -> reseed preserves custom IFCX { real } objects while keeping storey Elevation numeric', async () => {
    // Seed a custom IFCX attribute with `{ real: 7 }` directly into a room doc alongside a storey.
    const seededDoc = collab.createCollabDoc();
    const customIfcx: Parameters<typeof collab.seedFromIfcx>[1] = {
      header: {
        id: 'custom-real-roundtrip',
        ifcxVersion: 'ifcx_alpha',
        dataVersion: '1.0.0',
        author: 'test',
        timestamp: '2026-01-01T00:00:00Z',
      },
      imports: [],
      schemas: {},
      data: [
        {
          path: 'proj',
          children: { bldg: 'bldg' },
          attributes: { 'bsi::ifc::class': { code: 'IfcProject' }, 'bsi::ifc::prop::Name': 'P' },
        },
        {
          path: 'bldg',
          children: { storey: 'storey' },
          attributes: { 'bsi::ifc::class': { code: 'IfcBuilding' }, 'bsi::ifc::prop::Name': 'B' },
        },
        {
          path: 'storey',
          attributes: {
            'bsi::ifc::class': { code: 'IfcBuildingStorey' },
            'bsi::ifc::prop::Name': 'L0',
            'bsi::ifc::prop::Elevation': 7,
            'vendor::sample': { real: 7 },
          },
        },
      ],
    };
    collab.seedFromIfcx(seededDoc, customIfcx);
    const snap = collab.snapshotToIfcx(seededDoc);
    const reseededDoc = collab.createCollabDoc();
    collab.seedFromIfcx(reseededDoc, snap);

    assert.deepEqual(
      collab.getAttribute(reseededDoc, 'storey', 'vendor::sample'),
      { real: 7 },
      'seed -> snapshot -> reseed preserves custom IFCX { real: 7 } object untouched',
    );
    assert.equal(
      collab.getAttribute(reseededDoc, 'storey', 'bsi::ifc::prop::Elevation'),
      7,
      'seed -> snapshot -> reseed preserves numeric storey Elevation',
    );

    // Also verify a live shared-room storey added via addStoreyInStore stores numeric Elevation
    // in the CRDT and snapshot without unwrapping custom IFCX attributes in the same room.
    const authorStore = await loadHelloWall();
    const { session } = await startAuthorRoom(authorStore);
    try {
      const { storeyId } = recordModellingCommit(useViewerStore, MODEL, (editor, data) =>
        addStoreyInStore(data, editor, { Name: 'Numeric Level', Elevation: 7 }));
      const storeyPath = pathForEntity(authorStore, storeyId);
      assert.ok(storeyPath);
      session.transact(() => {
        collab.setAttribute(session.doc, storeyPath, 'vendor::sample', { real: 7 });
      });

      assert.strictEqual(
        collab.getAttribute(session.doc, storeyPath, 'bsi::ifc::prop::Elevation'),
        7,
        'addStoreyInStore normalizes STEP { real: 7 } to numeric Elevation at the typed boundary',
      );
      const roomSnap = collab.snapshotToIfcx(session.doc);
      const roundTripped = collab.createCollabDoc();
      collab.seedFromIfcx(roundTripped, roomSnap);
      assert.strictEqual(
        collab.getAttribute(roundTripped, storeyPath, 'bsi::ifc::prop::Elevation'),
        7,
        'snapshot -> reseed preserves numeric Elevation of added storey',
      );
      assert.deepEqual(
        collab.getAttribute(roundTripped, storeyPath, 'vendor::sample'),
        { real: 7 },
        'snapshot -> reseed preserves custom vendor::sample { real: 7 } object alongside numeric Elevation',
      );
    } finally {
      useViewerStore.getState().stopCollab();
    }
  });

  it('materializes mixed SELECT entity references such as IfcTrimmedCurve Cartesian-point trims while preserving typed scalars', async () => {
    const trimmedCurveStep = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
      "FILE_NAME('trimmed-curve.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPERSON($,$,'Author',$,$,$,$,$);",
      "#2=IFCORGANIZATION($,'Org',$,$,$);",
      '#3=IFCPERSONANDORGANIZATION(#1,#2,$);',
      "#4=IFCAPPLICATION(#2,'1.0','Test','Test');",
      '#5=IFCOWNERHISTORY(#3,#4,$,.NOCHANGE.,$,$,$,0);',
      '#6=IFCCARTESIANPOINT((0.,0.,0.));',
      '#7=IFCAXIS2PLACEMENT3D(#6,$,$);',
      "#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#7,$);",
      '#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#10=IFCUNITASSIGNMENT((#9));',
      "#11=IFCPROJECT('0ProjTrim0000000000001',#5,'Project',$,$,$,$,(#8),#10);",
      '#12=IFCLOCALPLACEMENT($,#7);',
      "#13=IFCSITE('0SiteTrim0000000000001',#5,'Site',$,$,#12,$,$,.ELEMENT.,$,$,$,$,$);",
      '#14=IFCLOCALPLACEMENT(#12,#7);',
      "#15=IFCBUILDING('0BldgTrim0000000000001',#5,'Building',$,$,#14,$,$,.ELEMENT.,$,$,$);",
      "#16=IFCRELAGGREGATES('0RelPSTrim000000000001',#5,$,$,#11,(#13));",
      "#17=IFCRELAGGREGATES('0RelSBTrim000000000001',#5,$,$,#13,(#15));",
      '#20=IFCCARTESIANPOINT((1.,0.,0.));',
      '#21=IFCCARTESIANPOINT((0.,1.,0.));',
      '#22=IFCCIRCLE(#7,1.);',
      '#23=IFCTRIMMEDCURVE(#22,(#20,IFCPARAMETERVALUE(0.)),(#21,IFCPARAMETERVALUE(1.5)),.T.,.CARTESIAN.);',
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
    const parseTrimmed = () => new IfcParser().parseColumnar(
      new TextEncoder().encode(trimmedCurveStep).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const authorStore = await parseTrimmed();
    const peerStore = await parseTrimmed();
    const { session, authorView } = await startAuthorRoom(authorStore);
    const peerDoc = collab.createCollabDoc();
    syncDocs(session.doc, peerDoc);
    const { peerView, rejected, detach } = attachStepPeer(peerDoc, peerStore);

    try {
      const editor = new StoreEditor(authorStore, authorView);
      const published = ensureSourceRoomEntities(useViewerStore, MODEL, editor, [23], authorStore);
      assert.equal(published, true, 'IfcTrimmedCurve source graph publishes cleanly');

      const curvePath = pathForEntity(authorStore, 23);
      const p1Path = pathForEntity(authorStore, 20);
      const p2Path = pathForEntity(authorStore, 21);
      assert.ok(curvePath, 'IfcTrimmedCurve gets a room path');
      assert.ok(p1Path, 'Trim1 IfcCartesianPoint #20 is materialized into the room');
      assert.ok(p2Path, 'Trim2 IfcCartesianPoint #21 is materialized into the room');
      assert.deepEqual(
        collab.getAttribute(session.doc, curvePath, 'bsi::ifc::prop::Trim1'),
        [{ 'ifc-lite::entityPath': p1Path }, ['IFCPARAMETERVALUE', 0]],
        'Trim1 encodes point reference as room path while preserving IFCPARAMETERVALUE',
      );
      assert.deepEqual(
        collab.getAttribute(session.doc, curvePath, 'bsi::ifc::prop::Trim2'),
        [{ 'ifc-lite::entityPath': p2Path }, ['IFCPARAMETERVALUE', 1.5]],
        'Trim2 encodes point reference as room path while preserving IFCPARAMETERVALUE',
      );

      syncDocs(session.doc, peerDoc);
      assert.deepEqual(rejected, [], 'STEP peer accepts materialized IfcTrimmedCurve and trim points cleanly');
      const point1 = { 'ifc-lite::entityPath': p1Path }, point2 = { 'ifc-lite::entityPath': p2Path };
      const firstParameter = ['IFCPARAMETERVALUE', 0.25], secondParameter = ['IFCPARAMETERVALUE', 1.5];
      collab.setAttribute(session.doc, curvePath, 'bsi::ifc::prop::Trim1', [point1, firstParameter]);
      syncDocs(session.doc, peerDoc);
      assert.deepEqual(rejected, []);
      const original = await roundTripStep(peerStore, peerView);
      assert.deepEqual(original.getEntity(23)?.attributes.slice(1, 3), [
        [20, firstParameter], [21, secondParameter],
      ], 'the changed mixed trim and its reference reach the exported IFC');

      collab.setAttribute(session.doc, curvePath, 'bsi::ifc::prop::Trim1', [{ 'ifc-lite::entityPath': p1Path }]);
      collab.setAttribute(session.doc, curvePath, 'bsi::ifc::prop::Trim2', [['IFCPARAMETERVALUE', 1.5]]);
      syncDocs(session.doc, peerDoc);
      assert.deepEqual(rejected, []);
      const next = await roundTripStep(peerStore, peerView);
      assert.deepEqual(next.getEntity(23)?.attributes.slice(1, 3), [[20], [['IFCPARAMETERVALUE', 1.5]]]);

      const circlePath = pathForEntity(authorStore, 22);
      assert.ok(circlePath);
      for (const invalid of [
        [], [point1, point2], [firstParameter, secondParameter], [point1, point2, firstParameter],
        [{ 'ifc-lite::entityPath': circlePath }], [['IFCLABEL', 'wrong type']], '[object Object]',
      ]) {
        const numRejected: number = rejected.length;
        collab.setAttribute(session.doc, curvePath, 'bsi::ifc::prop::Trim2', invalid);
        syncDocs(session.doc, peerDoc);
        assert.deepEqual(rejected.slice(numRejected), ['invalid IFC curve trim']);
      }
      const retained = await roundTripStep(peerStore, peerView);
      assert.deepEqual(retained.getEntity(23)?.attributes[2], [['IFCPARAMETERVALUE', 1.5]]);
    } finally {
      detach();
      useViewerStore.getState().stopCollab();
    }
  });

  it('replay via mirrorSlotStep selects a surviving override before normalizing discarded wide source slots and still refuses over-budget values', async () => {
    const trackedList = (length: number) => {
      let childReads = 0;
      const list = new Proxy(new Array<unknown>(length), {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) childReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
      return { list, reads: () => childReads };
    };

    const authorStore = await loadHelloWall();
    const { session, authorView } = await startAuthorRoom(authorStore);
    try {
      const buildingId = (authorStore.entityIndex.byType.get('IFCBUILDING') ?? [])[0];
      const existingStoreyId = (authorStore.entityIndex.byType.get('IFCBUILDINGSTOREY') ?? [])[0];
      const relId = (authorStore.entityIndex.byType.get('IFCRELAGGREGATES') ?? []).find((id) => {
        const ent = authorStore.getEntity(id);
        return ent?.attributes[4] === buildingId;
      });
      assert.ok(buildingId !== undefined && existingStoreyId !== undefined && relId !== undefined);
      const existingStoreyPath = pathForEntity(authorStore, existingStoreyId);
      assert.ok(existingStoreyPath);

      // Replace the source relationship's RelatedObjects slot with an over-wide (>10,000) proxy list.
      const discardedSourceWide = trackedList(20_001);
      const origGetEntity = authorStore.getEntity.bind(authorStore);
      authorStore.getEntity = (id: number) => {
        const ent = origGetEntity(id);
        if (id !== relId || !ent) return ent;
        const attrs = [...ent.attributes];
        attrs[5] = discardedSourceWide.list as typeof attrs[number];
        return { ...ent, attributes: attrs };
      };

      // Step 1: grouped add with a small live override replacing the wide source slot.
      const storey1Id = recordModellingCommit(useViewerStore, MODEL, (editor) => {
        const added = editor.addEntity('IFCBUILDINGSTOREY', [
          '0WideReplayS1000000001', null, 'Replay Floor 1', null, null, null, null, null, '.ELEMENT.', { real: 3 },
        ]);
        editor.setPositionalAttribute(relId, 5, [`#${existingStoreyId}`, `#${added.expressId}`]);
        return added.expressId;
      });
      // Step 2: second grouped add extending the live override.
      const storey2Id = recordModellingCommit(useViewerStore, MODEL, (editor) => {
        const added = editor.addEntity('IFCBUILDINGSTOREY', [
          '0WideReplayS2000000002', null, 'Replay Floor 2', null, null, null, null, null, '.ELEMENT.', { real: 6 },
        ]);
        editor.setPositionalAttribute(relId, 5, [`#${existingStoreyId}`, `#${storey1Id}`, `#${added.expressId}`]);
        return added.expressId;
      });

      const relPath = pathForEntity(authorStore, relId);
      const s1Path = pathForEntity(authorStore, storey1Id);
      const s2Path = pathForEntity(authorStore, storey2Id);
      assert.ok(relPath && s1Path && s2Path);
      assert.equal(discardedSourceWide.reads(), 0, 'initial grouped adds read zero elements from discarded wide source slot');

      // Undo Step 2: replay runs mirrorSlotStep with a surviving live override [existing, storey1].
      useViewerStore.getState().undo(MODEL);
      assert.equal(authorView.isDeleted(storey2Id), true, 'undo succeeds with surviving override over wide source slot');
      assert.equal(discardedSourceWide.reads(), 0, 'undo replay reads zero elements from discarded wide source slot');
      assert.deepEqual(
        collab.getAttribute(session.doc, relPath, 'bsi::ifc::prop::RelatedObjects'),
        [{ 'ifc-lite::entityPath': existingStoreyPath }, { 'ifc-lite::entityPath': s1Path }],
        'undo replay publishes the surviving live override to the room',
      );

      // Redo Step 2: replay advances back to [existing, storey1, storey2] with zero discarded source reads.
      useViewerStore.getState().redo(MODEL);
      assert.equal(authorView.isDeleted(storey2Id), false, 'redo succeeds with surviving override over wide source slot');
      assert.equal(discardedSourceWide.reads(), 0, 'redo replay reads zero elements from discarded wide source slot');
      assert.deepEqual(
        collab.getAttribute(session.doc, relPath, 'bsi::ifc::prop::RelatedObjects'),
        [{ 'ifc-lite::entityPath': existingStoreyPath }, { 'ifc-lite::entityPath': s1Path }, { 'ifc-lite::entityPath': s2Path }],
        'redo replay publishes the restored live override to the room',
      );

      // Actual over-budget fallback (no surviving override): mirrorSlotStep must still refuse with zero child reads.
      useViewerStore.getState().undo(MODEL);
      const snapshotBeforeFallback = collab.getAttribute(session.doc, relPath, 'bsi::ifc::prop::RelatedObjects');
      // Undoing Step 1 removes the last override on relId slot 5, exposing the actual 20,001-item source fallback;
      // replay rolls back cleanly rather than publishing or reading children from the over-budget source list.
      useViewerStore.getState().undo(MODEL);
      assert.equal(authorView.isDeleted(storey1Id), false, 'undo exposing actual over-budget source fallback rolls back cleanly');
      assert.equal(discardedSourceWide.reads(), 0, 'refused over-budget source fallback reads zero elements');
      assert.deepEqual(
        collab.getAttribute(session.doc, relPath, 'bsi::ifc::prop::RelatedObjects'),
        snapshotBeforeFallback,
        'refused over-budget fallback leaves published room attribute intact',
      );

      // Direct check: actual over-budget source fallback (no override) and over-budget live override both throw with zero reads.
      authorView.clear();
      assert.throws(
        () => mirrorSlotStep(
          useViewerStore.getState(),
          MODEL,
          authorView,
          { id: 'test-fallback', type: 'UPDATE_POSITIONAL_ATTRIBUTE', timestamp: 0, modelId: MODEL, entityId: relId, attributeName: '$5', newValue: undefined },
          new Set([storey1Id]),
        ),
        /exceeds 10000 nodes/,
        'mirrorSlotStep refuses an actual over-budget source fallback when no override survives',
      );
      assert.equal(discardedSourceWide.reads(), 0, 'direct over-budget source fallback reads zero elements');

      const overrideWide = trackedList(20_001);
      authorView.setPositionalAttribute(relId, 5, overrideWide.list as never);
      assert.throws(
        () => mirrorSlotStep(
          useViewerStore.getState(),
          MODEL,
          authorView,
          { id: 'test-override', type: 'UPDATE_POSITIONAL_ATTRIBUTE', timestamp: 0, modelId: MODEL, entityId: relId, attributeName: '$5', newValue: overrideWide.list as never },
          new Set([storey1Id]),
        ),
        /exceeds 10000 nodes/,
        'mirrorSlotStep refuses an actual over-budget live override',
      );
      assert.equal(overrideWide.reads(), 0, 'refused over-budget live override reads zero elements');
    } finally {
      useViewerStore.getState().stopCollab();
    }
  });
});
