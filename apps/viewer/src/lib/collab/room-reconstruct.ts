/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Recipient side of a share: rebuild every room model, one viewer model per
 * slot (#4444).
 * A recipient reconstructs one IFCX snapshot per room slot, then attaches its
 * blob-backed geometry. IFC5 rooms carry containment + properties natively;
 * legacy STEP and pre-slot rooms use the same IFCX shape. Each slot is a
 * federated model, so copies with identical express ids and GlobalIds remain
 * independently selectable. Hydrated meshes are re-homed with
 * `applyFederationOffsetToMesh` exactly as the loader does for an added file.
 * Dependency-injected so it can run against a real document without a socket.
 */
import type { BlobStore, CollabSession, DeclaredQuantity, LocalPlacement, ModelSlot, ModelSlotRef } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MeshData } from '@ifc-lite/geometry';
import type { ViewerState } from '@/store';
import type { ViewerModelPayload } from '@/hooks/ingest/viewerModelIngest';
import { applyFederationOffsetToMesh } from '@/hooks/ingest/federationOffset';
import { toGlobalIdFromModels } from '@/store/globalId';
import { ownsExpressId } from '@/store/overlay-capacity';
import { roomMutationViewFor } from './room-model-target';
import { applyRoomModelData } from './room-model-apply';
import { registerEntityMaps, registerStoreSlot } from './entity-paths';
import { attachSharedHelperIds, splitSharedHelperNodes } from './file-records';
import { buildGeometryResultFromMeshes, hydrateGeometryFromRoom, type CollabGeomApi } from './geometry-sync';
import { missingRoomGeometryMessage, readGeometrySeedMarker } from './geometry-seed-signal';
import { highestExpressId, raisedMaxExpressId } from './express-id-bounds';
import { clearAppliedPlacements, clearPendingPlacementQueues, sweepPlacements, type PlacementSweepApi } from './placement-sweep';
import { savedPlacementPointProvenance } from './placement-carry';
import { pathInRoomSlot, roomModelIdFor, roomModelNameFor } from './model-slot-ref';
import { RoomEntityIds } from './room-entity-ids';
import { dropReplacedMeshes, geometryCount, sameShapes, shapesIn, slotGeometry } from './room-slot-shapes';
import type { ParsedRoomStepSource } from './room-step-source';
import { applyRoomSpatialContext, currentSpatialFacts } from './room-spatial-context';
import { applyRoomUnits } from './room-units';
import { applyRoomQuantityTypes } from './room-quantity-types';
import { attachRoomStepSource } from './room-step-attach';
import { hasStepObjectTypeSeeded, hasStepTypeOwnPsetsSeeded } from './step-seed';
import { cleanupRoomModels } from './room-reconstruct-cleanup';
import { hydrateStructuredEntityAttributes } from './room-structured-attributes';
import { droppedEditsNotice } from './dropped-edits-notice';
import { collabNotice, isRoomNoticeError } from './collab-notices';
import { createCoalescingRunner } from './coalescing-runner';
import { createRoomFollower } from './room-follow';
import { includeHostedProducts, RoomHosts, hostedWarnings } from './room-hosted';
import { createRoomEntityReader } from './room-entity-reader';
/** The slice of the collab runtime the reconstruct needs. */
export type RoomReconstructRuntime = Pick<typeof import('@ifc-lite/collab'),
  'snapshotToIfcx' | 'readableSnapshot' | 'withOlderAttributeEdits' | 'listModelSlots' | 'listDeclaredQuantities' | 'getEntity' | 'entityToJSON'>;
/** The store actions and reads the reconstruct goes through (a narrow view of `ViewerState`). */
export type RoomReconstructState = Pick<ViewerState,
  'collabRoomId' | 'models' | 'upsertModel' | 'updateModel' | 'removeModel' | 'registerModelOffset' | 'rebuildRoomModel'>
  & Parameters<typeof applyRoomModelData>[0] & Parameters<typeof roomMutationViewFor>[0]
  & Parameters<typeof clearPendingPlacementQueues>[0];
export interface RoomReconstructDeps {
  roomId: string;
  session: CollabSession;
  collab: RoomReconstructRuntime;
  geomApi: CollabGeomApi;
  sweepApi: PlacementSweepApi;
  blobStore: BlobStore;
  /** The viewer's IFCX importer, lazy-loaded by the caller (code-split). `knownIds`: the ids given so far, by path. */
  parseIfcx: (buffer: ArrayBuffer, knownIds?: ReadonlyMap<string, number>) => Promise<ViewerModelPayload>;
  get: () => RoomReconstructState;
  /** Publish the room's models (viewer id → slot) once the slots are known. */
  setRoomModels: (models: Map<string, ModelSlotRef>) => void;
  /** One-shot user notice (the slice routes it to the toast channel). */
  notify: (message: string) => void;
  /** The live placement bookkeeping, keyed by federation GLOBAL id. */
  applied: () => { loc: Map<number, [number, number, number]> | null; yaw: Map<number, number> | null };
  /** The slice's live reconciler — moves one entity's mesh to `placement`. */
  reconcile: (modelId: string, store: IfcDataStore, entityId: number, placement: LocalPlacement) => void;
}
export interface RoomReconstructor {
  /** Re-derive every slot from the doc (no-op while a run is in flight). */
  reconstruct(): Promise<boolean>;
  /** The same, but a failure is told to the person instead of thrown. */
  refresh(): Promise<void>;
  /** Re-run (debounced) whenever a peer edits the doc. */
  attachLive(): void;
  /** Stop listening and drop every model this reconstructor registered. */
  teardown(): void;
}
interface SlotState {
  modelId: string;
  created: boolean;
  ids: RoomEntityIds;
  /** What the last hydrate drew (`shapesIn`). */
  drawn?: ReadonlyMap<string, string>;
  /** The room's `geometryCount` when a hydrate last failed in part. */
  failedAt?: string;
  meshCount: number;
  /** The person was told that the numbers ran out. */
  refused?: boolean;
}
export function createRoomReconstructor(deps: RoomReconstructDeps): RoomReconstructor {
  const { roomId, session, collab, geomApi, sweepApi, blobStore } = deps;
  // The same room can be joined again while a build of this one still runs.
  let closed = false;
  const live = (): boolean => !closed && deps.get().collabRoomId === roomId;
  const slots = new Map<string, SlotState>();
  // The missing-geometry warning fires at most once per room: reconstruct
  // re-runs on every peer edit, and a repeating alarm gets tuned out.
  let warnedMissingGeometry = false;
  // Persist decoded meshes across reconstructions so peer edits fetch only
  // new content-addressed blobs.
  const geomCache = new Map<string, MeshData>();
  const symbolicSources = new Map<string, Promise<ParsedRoomStepSource>>();
  const pendingAppearanceModels = new Set<string>();
  const shifted = new WeakSet<MeshData>();
  const rehome = (meshes: readonly MeshData[], idOffset: number): MeshData[] => {
    for (const m of meshes) {
      if (shifted.has(m)) continue;
      shifted.add(m);
      applyFederationOffsetToMesh(m, idOffset);
    }
    return meshes.slice();
  };

  // Publish only when slots change; subscribers compare Map references.
  let publishedSlots = '';
  const publishRoomModels = (listed: ModelSlotRef[]): void => {
    const signature = listed.map((s) => `${s.slotId}=${s.pathPrefix}:${s.paths ?? ''}`).join(',');
    if (signature === publishedSlots) return;
    publishedSlots = signature;
    const next = new Map<string, ModelSlotRef>();
    for (const slot of listed) next.set(roomModelIdFor(roomId, slot.slotId), slot);
    deps.setRoomModels(next);
  };

  const reader = createRoomEntityReader(session.doc, collab, deps.notify);

  const pathsOf = (slot: ModelSlot): Set<string> => {
    const paths = new Set<string>();
    for (const [path] of sweepApi.iterEntities(session.doc)) if (pathInRoomSlot(slot, path)) paths.add(path);
    return paths;
  };

  /** One slot's snapshot as a model of its own, not yet registered. Null once the room is left. */
  const parseSlot = async (slot: ModelSlot, modelId: string, ids: RoomEntityIds): Promise<{ payload: ViewerModelPayload; helperClasses: Map<number, string> } | null> => {
    const shown = pathsOf(slot);
    // Match applyRoomUnits below: the file's length unit takes precedence over its spatial context.
    const scale = slot.units?.LENGTHUNIT?.siScale ?? slot.spatialContext?.lengthUnitScale;
    const hosts = new RoomHosts(session.doc.getMap('entities'), () => scale), { held } = hosts.refresh();
    const snapshot = reader.snapshot(slot);
    const { filtered, helpers } = splitSharedHelperNodes(slot, held.size
      ? { ...snapshot, data: snapshot.data.filter(node => !held.has(node.path)) } : snapshot);
    const payload = await deps.parseIfcx(new TextEncoder().encode(JSON.stringify(filtered)).buffer as ArrayBuffer, ids.known);
    if (!live()) return null;
    hosts.remember(payload.dataStore, path => pathInRoomSlot(slot, path));
    for (const message of hostedWarnings(payload.dataStore)) deps.notify(message);
    const helperClasses = attachSharedHelperIds(helpers, ids.known, payload.pathToId, payload.idToPath);
    if (slot.stepSourceBlobHash && payload.pathToId) {
      const key = `${slot.slotId}:${slot.stepSourceBlobHash}`;
      try {
        pendingAppearanceModels.add(modelId);
        await attachRoomStepSource({
          payload, modelId, slot, blobStore, sources: symbolicSources,
          reads: {
            placementForPath: path => sweepApi.getEntityPlacement(session.doc, path),
            baselineForPath: path => sweepApi.getPlacementBaseline(session.doc, path),
            pointForPath: path => sweepApi.getPlacementPoint(session.doc, path),
            pointProvenanceForPath: path => savedPlacementPointProvenance(session.doc, path),
            structuredForPath: reader.settledEntityForPath, heldWalls: new Set([...held.values()].map(host => host.wall)),
            droppedRecordPaths: () => reader.droppedTreeRecordsForSlot(slot),
            declaredQuantities: () => collab.listDeclaredQuantities(session.doc),
            sameEntities: () => { const now = pathsOf(slot); return now.size === shown.size && [...now].every(path => shown.has(path)); },
            typeOwnPsetsSeeded: () => hasStepTypeOwnPsetsSeeded(session.doc, slot), objectTypeSeeded: () => hasStepObjectTypeSeeded(session.doc, slot),
          },
          live,
        });
        if (!live()) return null;
      } catch (error) {
        symbolicSources.delete(key);
        if (!isRoomNoticeError(error)) console.warn('[collab] portable room source could not be loaded:', error);
        if (live()) deps.notify(isRoomNoticeError(error) ? error.message : collabNotice.roomSourceNotLoaded());
      } finally {
        pendingAppearanceModels.delete(modelId);
      }
      if (!live()) return null;
    }
    return { payload, helperClasses };
  };

  /** One slot: snapshot → parse → register/refresh the model, then geometry and placements. False once the room is left. */
  const reconstructSlot = async (slot: ModelSlot, name: string, count: string, declared: readonly DeclaredQuantity[]): Promise<boolean> => {
    const modelId = roomModelIdFor(roomId, slot.slotId);
    let state = slots.get(modelId);
    if (!state) slots.set(modelId, state = { modelId, created: false, ids: new RoomEntityIds(), meshCount: 0 });
    let parsed: { payload: ViewerModelPayload; helperClasses: Map<number, string> } | null;
    const lastGiven = () => (roomMutationViewFor(deps.get(), modelId)?.peekNextExpressId() ?? 1) - 1;
    do {
      state.ids.adopt(lastGiven());
      parsed = await parseSlot(slot, modelId, state.ids);
      if (!parsed) return false;
      // Elements added while that ran keep the numbers they have on screen; one that needs the same number is given another.
      state.ids.adopt(lastGiven());
    } while (!state.ids.fits(parsed.payload.pathToId));
    const { payload, helperClasses } = parsed;
    if (state.created && !ownsExpressId(modelId, highestExpressId(payload.idToPath))) {
      // More elements were added and deleted than there are numbers for: past the last one they would be the next
      // model's. What is on screen stays as it is, and joining again numbers the elements afresh.
      if (!state.refused) deps.notify(collabNotice.noMoreChanges(name));
      state.refused = true;
      return true;
    }
    // No `await` from here until the model is registered: what is added in between would go by unnoticed.
    state.ids.install(payload.dataStore, payload.pathToId);
    // Register IFCX path maps and hydrate structured attributes (and stripped helper records) onto the store.
    if (payload.idToPath && payload.pathToId) {
      registerEntityMaps(payload.dataStore, payload.idToPath, payload.pathToId);
      const diagnostics = hydrateStructuredEntityAttributes(payload.dataStore, payload.pathToId, reader.settledForPath, slot.schemaVersion, helperClasses);
      for (const diagnostic of diagnostics) deps.notify(collabNotice.roomAttribute(diagnostic));
    }
    applyRoomSpatialContext(payload, currentSpatialFacts(session.doc, slot), deps.notify);
    applyRoomUnits(payload.dataStore, slot);
    applyRoomQuantityTypes(payload.dataStore, payload.pathToId, declared);
    registerStoreSlot(payload.dataStore, slot);

    const firstBuild = !state.created;
    if (firstBuild) {
      // First build: register a real model record (like a normal file load),
      // giving the recipient an activeModelId + selection that resolves to a
      // model (not 'legacy') so PropertiesPanel registers an editable
      // MutablePropertyView. The id offset comes from the federation registry
      // like any added file's, so slots never share a global id range.
      state.created = true;
      const maxExpressId = highestExpressId(payload.idToPath);
      const idOffset = deps.get().registerModelOffset(modelId, maxExpressId);
      for (const m of payload.geometryResult.meshes) applyFederationOffsetToMesh(m, idOffset);
      deps.get().upsertModel({
        id: modelId,
        name,
        ifcDataStore: payload.dataStore,
        geometryResult: payload.geometryResult,
        visible: true,
        collapsed: false,
        schemaVersion: payload.schemaVersion,
        loadedAt: Date.now(),
        fileSize: 0,
        idOffset,
        maxExpressId,
        loadState: 'complete',
      });
    } else {
      // Re-derivation on a peer edit: refresh the ROOM model's store in place
      // (keeps the model id + activeModelId stable). Addressed by id, not
      // through the bare active-model setter: the recipient may have their
      // own model active (see `applyRoomModelData`), and writing there would
      // replace their file's store with the room's.
      // The snapshot has every edit the document holds, so the old view goes
      // before the swap: it would lay an older value over the snapshot's. The
      // edits the document does not hold are applied again to the new view.
      const lost = deps.get().rebuildRoomModel(modelId,
        () => applyRoomModelData(deps.get(), modelId, { ifcDataStore: payload.dataStore }));
      if (lost.length > 0) deps.notify(droppedEditsNotice(lost));
      // `applyRoomModelData`'s ifcDataStore write leaves `maxExpressId` at
      // whatever the FIRST reconstruct captured (#2719). A peer's newly
      // created entity gets a number ABOVE that frozen bound, and `globalId.ts`
      // gates resolution on `localExpressId <= model.maxExpressId`. Raised,
      // never lowered: ids already handed out elsewhere (selection,
      // annotations) must keep resolving, so the bound is a high-water mark.
      const model = deps.get().models.get(modelId);
      const raised = model ? raisedMaxExpressId(model.maxExpressId, payload.idToPath) : null;
      if (raised !== null) deps.get().updateModel(modelId, { maxExpressId: raised });
    }

    const slotApi = slotGeometry(geomApi, slot, payload.pathToId), shapes = shapesIn(slotApi, session.doc, payload.pathToId);
    includeHostedProducts(payload.dataStore, shapes);
    const hydrated = firstBuild || !sameShapes(shapes, state.drawn) || (state.failedAt !== undefined && state.failedAt !== count);
    if (hydrated) {
      state.failedAt = undefined;
      const idOffset = deps.get().models.get(modelId)?.idOffset ?? 0;
      const meshes = await hydrateGeometryFromRoom(slotApi, session, blobStore, payload.pathToId, {
        cache: geomCache,
        onFailure: (message) => {
          state.failedAt = count;
          if (live()) deps.notify(message);
        },
        onProgress: (soFar) => {
          if (live() && soFar.length > 0) {
            applyRoomModelData(deps.get(), modelId, {
              geometryResult: buildGeometryResultFromMeshes(rehome(soFar, idOffset), payload.geometryResult.coordinateInfo),
            });
          }
        },
      });
      state.drawn = shapes;
      state.meshCount = meshes.length;
      if (!live()) return false;
      applyRoomModelData(deps.get(), modelId, {
        geometryResult:
          meshes.length > 0 ? buildGeometryResultFromMeshes(rehome(meshes, idOffset), payload.geometryResult.coordinateInfo) : payload.geometryResult,
      });
    }

    const { loc, yaw } = deps.applied(), { models } = deps.get();
    const globalId = (entityId: number): number => toGlobalIdFromModels(models, modelId, entityId);
    if (hydrated) {
      // The meshes just installed are BAKED, i.e. back at
      // `meta.placementBaseline` (hydrate copies the vertex arrays per
      // consumer, so a re-hydrate returns the original geometry rather than
      // a copy the renderer had already translated in place). The
      // applied-placement bookkeeping describes the meshes just replaced,
      // so it is now false — and false in the one direction that silently
      // pins the damage: the sweep below would read "already applied" and
      // leave the entity reverted. Forget it here, AFTER this slot's
      // `await hydrateGeometryFromRoom`: a remote placement event landing
      // during that await re-stamps `applied` for a mesh that is
      // discarded by this replacement, and clearing beforehand would let
      // that stale stamp survive into the sweep.
      //
      // SAFE FOR A NON-OBVIOUS REASON: the applied maps are shared with the
      // live placement-event path, so a clear here is only correct if
      // nothing can observe it mid-way. Nothing can — there is no `await`
      // between this clear and the `sweepPlacements` call below
      // (`collectPlacementDrift` reads the doc synchronously), so the
      // clear-then-sweep pair is one uninterruptible turn of the event
      // loop. Inserting an `await` anywhere in that span reopens the window
      // this comment closes.
      const replacedIds = [...payload.idToPath?.keys() ?? []].map(globalId);
      clearPendingPlacementQueues(deps.get(), replacedIds);
      clearAppliedPlacements(loc, yaw, replacedIds);
    }
    // Placement is NOT carried by the blobs: a hydrated mesh sits at the
    // `usd::xformop` it was baked at, and only a live placement *event* ever
    // moved it. So re-derive it from the doc here — for a late joiner (which
    // receives no such event at all), for an event dropped before this
    // model existed, and for the meshes just re-hydrated. Idempotent:
    // `sweepPlacements` skips anything already applied, so this is a no-op
    // on a room where nothing has moved, and it is the ONLY
    // placement-replay mechanism. Slot by slot, so that a later one that
    // fails leaves none of these at its bake.
    const { dataStore } = payload;
    sweepPlacements(deps.sweepApi, session.doc, payload.pathToId, loc, yaw,
      (entityId, placement) => deps.reconcile(modelId, dataStore, entityId, placement), globalId);
    return true;
  };

  const reconstructOnce = async (): Promise<void> => {
    if (!live()) return;
    const listed = collab.listModelSlots(session.doc);
    publishRoomModels(listed);
    const geomCount = session.doc.getMap('geometry').size, count = geometryCount(geomApi, session.doc);
    // Read once for all models. A quantity that changes from here on makes the room build again.
    const declared = collab.listDeclaredQuantities(session.doc);
    for (const slot of listed) {
      if (!await reconstructSlot(slot, roomModelNameFor(listed, slot.slotId), count, declared)) return;
    }
    if (!live()) return;
    dropReplacedMeshes(geomCache, [...slots.values()].flatMap((state) => state.drawn ?? []));
    // Warn about a room that rendered nothing. The old guard was
    // `geomCount > 0`, which cannot fire in the case that actually breaks a
    // room: a failed upload leaves no geometry records at all. The owner's
    // seed marker is what separates that from a legitimately geometry-less
    // model. Checked OUTSIDE the geometry-changed guard because the marker
    // can land on its own, with no geometry record to change (that is
    // precisely the failed seed), and would otherwise never be looked at.
    if (!warnedMissingGeometry) {
      const missing = missingRoomGeometryMessage({
        marker: readGeometrySeedMarker(session.doc),
        geometryRecords: geomCount,
        hydratedMeshes: [...slots.values()].reduce((sum, state) => sum + state.meshCount, 0),
      });
      if (missing && live()) {
        warnedMissingGeometry = true;
        console.warn(`[collab] recipient: ${missing}`);
        deps.notify(missing);
      }
    }
  };
  // A debounced update that matures during parse/hydration must trigger a
  // fresh snapshot after the active pass, not disappear behind an in-flight
  // guard and leave that update cleared from the mutation overlay.
  const reconstruct = createCoalescingRunner(live, reconstructOnce);

  const follower = createRoomFollower({ doc: session.doc, reconstruct, live, hasModel: () => [...slots.values()].some((state) => state.created), notify: deps.notify });

  return {
    reconstruct,
    refresh: follower.refresh,
    attachLive: follower.attach,
    teardown: () => {
      closed = true;
      follower.detach();
      // Drop the reconstructed room models on leave so rejoining a different
      // room doesn't accumulate stale `room:*` models. (Only the recipient
      // path creates these; the owner shares its own local models.)
      cleanupRoomModels(pendingAppearanceModels, slots.values(), deps.get().removeModel);
      pendingAppearanceModels.clear();
      slots.clear();
    },
  };
}
