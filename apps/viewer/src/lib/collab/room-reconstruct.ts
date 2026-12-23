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
import type { BlobStore, CollabSession, LocalPlacement, ModelSlot, ModelSlotRef } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MeshData } from '@ifc-lite/geometry';
import type { ViewerState } from '@/store';
import type { ViewerModelPayload } from '@/hooks/ingest/viewerModelIngest';
import { applyFederationOffsetToMesh } from '@/hooks/ingest/federationOffset';
import { toGlobalIdFromModels } from '@/store/globalId';
import { applyRoomModelData } from './room-model-apply';
import { registerEntityMaps, registerStoreSlot } from './entity-paths';
import { buildGeometryResultFromMeshes, hydrateGeometryFromRoom, type CollabGeomApi } from './geometry-sync';
import { missingRoomGeometryMessage, readGeometrySeedMarker } from './geometry-seed-signal';
import { highestExpressId, raisedMaxExpressId } from './express-id-bounds';
import { clearAppliedPlacements, sweepPlacements, type PlacementSweepApi } from './placement-sweep';
import { pathInRoomSlot, roomModelIdFor, roomModelNameFor } from './model-slot-ref';
import type { ParsedRoomStepSource } from './room-step-source';
import { applyRoomSpatialContext } from './room-spatial-context';
import { attachRoomStepSource } from './room-step-attach';
import { cleanupRoomModels } from './room-reconstruct-cleanup';
import { hydrateStructuredEntityAttributes } from './room-structured-attributes';
import { createCoalescingRunner } from './coalescing-runner';
import { snapshotForRecipient } from './room-property-snapshot';
/** The slice of the collab runtime the reconstruct needs. */
export type RoomReconstructRuntime = Pick<typeof import('@ifc-lite/collab'),
  'snapshotToIfcx' | 'listModelSlots' | 'getEntity' | 'entityToJSON'>;
/** The store actions and reads the reconstruct goes through (a narrow view of `ViewerState`). */
export type RoomReconstructState = Pick<
  ViewerState,
  'collabRoomId' | 'models' | 'upsertModel' | 'updateModel' | 'removeModel' | 'registerModelOffset' | 'clearMutationView'
> &
  Parameters<typeof applyRoomModelData>[0];
export interface RoomReconstructDeps {
  roomId: string;
  session: CollabSession;
  collab: RoomReconstructRuntime;
  geomApi: CollabGeomApi;
  sweepApi: PlacementSweepApi;
  blobStore: BlobStore;
  /** The viewer's IFCX importer, lazy-loaded by the caller (code-split). */
  /** `knownIds`: the ids this model has given so far, by path. */
  parseIfcx: (buffer: ArrayBuffer, knownIds?: ReadonlyMap<string, number>) => Promise<ViewerModelPayload>;
  get: () => RoomReconstructState;
  /** Publish the room's models (viewer id → slot) once the slots are known. */
  setRoomModels: (models: Map<string, ModelSlotRef>) => void;
  /** One-shot user notice (the slice routes it to the toast channel). */
  notify: (message: string) => void;
  /** The live placement bookkeeping, keyed by federation GLOBAL id. */
  applied: () => {
    loc: Map<number, [number, number, number]> | null;
    yaw: Map<number, number> | null;
  };
  /** The slice's live reconciler — moves one entity's mesh to `placement`. */
  reconcile: (modelId: string, store: IfcDataStore, entityId: number, placement: LocalPlacement) => void;
}
export interface RoomReconstructor {
  /** Re-derive every slot from the doc (no-op while a run is in flight). */
  reconstruct(): Promise<void>;
  /** Re-run (debounced) whenever a peer edits the doc. */
  attachLive(): void;
  /** Stop listening and drop every model this reconstructor registered. */
  teardown(): void;
}
interface SlotState {
  modelId: string;
  created: boolean;
  /** Every id this model gave a path, those of deleted entities included: an entity keeps its id through every
   * rebuild, since the selection, the hidden elements and the shapes on screen are held by id (#14699, #14792). */
  ids: Map<string, number>;
  /** The registered map of the last build. Entities created since, here or by a peer, have entered theirs. */
  current?: ReadonlyMap<string, number>;
  /** What the last hydrate drew: by path, the entity's id and its blobs. */
  drawn?: ReadonlyMap<string, string>;
  /** The room's record count when a hydrate last failed in part: it is tried again once there are others. */
  failedAt?: number;
  meshCount: number;
}
const LIVE_DEBOUNCE_MS = 800;
export function createRoomReconstructor(deps: RoomReconstructDeps): RoomReconstructor {
  const { roomId, session, collab, geomApi, sweepApi, blobStore } = deps;
  const live = (): boolean => deps.get().collabRoomId === roomId;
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
    const signature = listed.map((s) => `${s.slotId}=${s.pathPrefix}`).join(',');
    if (signature === publishedSlots) return;
    publishedSlots = signature;
    const next = new Map<string, ModelSlotRef>();
    for (const slot of listed) next.set(roomModelIdFor(roomId, slot.slotId), slot);
    deps.setRoomModels(next);
  };

  /**
   * What there is to draw of one slot: by path, the entity's id and its blobs. Compared with what the last hydrate
   * drew, it tells whether this model's geometry changed, whatever the records and references of the room add up to:
   * geometry is content-addressed, so a shape can change back, and a second copy of a file adds no record at all.
   */
  const drawable = (slot: ModelSlot, pathToId: ReadonlyMap<string, number> | undefined): Map<string, string> => {
    const shapes = new Map<string, string>();
    for (const [path] of geomApi.iterEntities(session.doc)) {
      if (!pathInRoomSlot(slot, path)) continue;
      const blobs = (geomApi.getGeometryRef(session.doc, path)?.geomIds ?? [])
        .flatMap((geomId) => geomApi.getGeometry(session.doc, geomId)?.get('blobHash') ?? []);
      if (blobs.length > 0) shapes.set(path, `${pathToId?.get(path) ?? ''}:${blobs.join()}`);
    }
    return shapes;
  };
  const sameShapes = (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean => {
    if (a.size !== b.size) return false;
    for (const [path, shape] of a) if (b.get(path) !== shape) return false;
    return true;
  };
  /** Keep the ids that entities got since the last build, unless a deleted entity had the number before. */
  const adoptIds = (state: SlotState): void => {
    const fresh = [...state.current ?? []].filter(([path]) => !state.ids.has(path));
    if (fresh.length === 0) return;
    const used = new Set(state.ids.values());
    for (const [path, id] of fresh) if (!used.has(id)) { used.add(id); state.ids.set(path, id); }
  };

  /** One slot: snapshot → parse → register/refresh the model, then geometry. */
  const reconstructSlot = async (
    slot: ModelSlot,
    name: string,
  ): Promise<{ payload: ViewerModelPayload; state: SlotState; hydrated: boolean } | null> => {
    const modelId = roomModelIdFor(roomId, slot.slotId);
    let state = slots.get(modelId);
    if (!state) slots.set(modelId, state = { modelId, created: false, ids: new Map(), meshCount: 0 });
    adoptIds(state);
    const ifcxFile = snapshotForRecipient(collab.snapshotToIfcx(session.doc, { slot }), deps.notify);
    const buffer = new TextEncoder().encode(JSON.stringify(ifcxFile)).buffer as ArrayBuffer;
    const payload = await deps.parseIfcx(buffer, state.ids);
    if (!live()) return null;
    for (const [path, id] of payload.pathToId ?? []) state.ids.set(path, id);
    state.current = payload.pathToId;
    if (slot.stepSourceBlobHash && payload.pathToId) {
      const key = `${slot.slotId}:${slot.stepSourceBlobHash}`;
      try {
        pendingAppearanceModels.add(modelId);
        await attachRoomStepSource({
          payload,
          modelId,
          slot,
          blobStore,
          sources: symbolicSources,
          placementForPath: path => sweepApi.getEntityPlacement(session.doc, path) ?? undefined,
          baselineForPath: path => sweepApi.getPlacementBaseline(session.doc, path) ?? undefined,
          structuredForPath: path => {
            const entity = collab.getEntity(session.doc, path);
            return entity ? collab.entityToJSON(entity) : undefined;
          },
          live,
        });
        if (!live()) return null;
      } catch (error) {
        symbolicSources.delete(key);
        if (live()) deps.notify(error instanceof Error ? error.message : String(error));
      } finally {
        pendingAppearanceModels.delete(modelId);
      }
      if (!live()) return null;
    }
    // Register the IFCX path maps so the recipient's outbound mirror and
    // inbound apply can resolve entity↔path (the reconstructed store has no
    // STEP `entityIndex.byId`). The snapshot's paths are the doc's, already
    // slot-qualified. Without this, recipient edits don't sync.
    if (payload.idToPath && payload.pathToId) {
      registerEntityMaps(payload.dataStore, payload.idToPath, payload.pathToId);
      const diagnostics = hydrateStructuredEntityAttributes(payload.dataStore, payload.pathToId, path => {
        const entity = collab.getEntity(session.doc, path);
        return entity ? collab.entityToJSON(entity) : undefined;
      });
      for (const diagnostic of diagnostics) deps.notify(`Room attribute ${diagnostic}`);
    }
    applyRoomSpatialContext(payload, slot, deps.notify);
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
      // The room document already contains both local and remote edits, so the
      // replacement snapshot is the new base: any old view state (properties,
      // positional attrs, types, creates, tombstones) would lay an older value
      // over it. Cleared before the swap.
      // Model-keyed georeference edits must survive changes to the entity ids.
      deps.get().clearMutationView(modelId, { keepGeoref: true });
      applyRoomModelData(deps.get(), modelId, { ifcDataStore: payload.dataStore });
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

    const records = session.doc.getMap('geometry').size, shapes = drawable(slot, payload.pathToId);
    const hydrated = firstBuild || !sameShapes(shapes, state.drawn ?? new Map())
      || (state.failedAt !== undefined && state.failedAt !== records);
    if (hydrated) {
      state.drawn = shapes;
      state.failedAt = undefined;
      const idOffset = deps.get().models.get(modelId)?.idOffset ?? 0;
      // Only this slot's entities: geometry is walked by entity path, and the
      // paths of every other slot are not this model's.
      const slotApi: CollabGeomApi = {
        ...geomApi,
        iterEntities: function* (doc) {
          for (const entry of geomApi.iterEntities(doc)) {
            if (pathInRoomSlot(slot, entry[0])) yield entry;
          }
        },
      };
      const meshes = await hydrateGeometryFromRoom(slotApi, session, blobStore, payload.pathToId, {
        cache: geomCache,
        onFailure: (message) => {
          state.failedAt = records;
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
      state.meshCount = meshes.length;
      if (live()) {
        applyRoomModelData(deps.get(), modelId, {
          geometryResult:
            meshes.length > 0 ? buildGeometryResultFromMeshes(rehome(meshes, idOffset), payload.geometryResult.coordinateInfo) : payload.geometryResult,
        });
      }
    }
    return { payload, state, hydrated };
  };

  const reconstructOnce = async (): Promise<void> => {
    if (!live()) return;
    const listed = collab.listModelSlots(session.doc);
    publishRoomModels(listed);
    const geomCount = session.doc.getMap('geometry').size;
    const built: Array<{ payload: ViewerModelPayload; state: SlotState; hydrated: boolean }> = [];
    for (const slot of listed) {
      const result = await reconstructSlot(slot, roomModelNameFor(listed, slot.slotId));
      if (!result) return;
      built.push(result);
    }
    if (!live()) return;

    const { loc, yaw } = deps.applied();
    for (const { payload, state, hydrated } of built) {
      if (!hydrated) continue;
      // The meshes just installed are BAKED, i.e. back at
      // `meta.placementBaseline` (hydrate copies the vertex arrays per
      // consumer, so a re-hydrate returns the original geometry rather than
      // a copy the renderer had already translated in place). The
      // applied-placement bookkeeping describes the meshes just replaced,
      // so it is now false — and false in the one direction that silently
      // pins the damage: the sweep below would read "already applied" and
      // leave the entity reverted. Forget it here, AFTER every slot's
      // `await hydrateGeometryFromRoom`: a remote placement event landing
      // during those awaits re-stamps `applied` for a mesh that is
      // discarded by this replacement, and clearing beforehand would let
      // that stale stamp survive into the sweep.
      //
      // SAFE FOR A NON-OBVIOUS REASON: the applied maps are shared with the
      // live placement-event path, so a clear here is only correct if
      // nothing can observe it mid-way. Nothing can — there is no `await`
      // between this clear and the `sweepPlacements` calls below
      // (`collectPlacementDrift` reads the doc synchronously), so the
      // clear-then-sweep pair is one uninterruptible turn of the event
      // loop. Inserting an `await` anywhere in that span reopens the window
      // this comment closes.
      const { models } = deps.get();
      clearAppliedPlacements(loc, yaw, [...payload.idToPath?.keys() ?? []].map((id) => toGlobalIdFromModels(models, state.modelId, id)));
    }
    // Placement is NOT carried by the blobs: a hydrated mesh sits at the
    // `usd::xformop` it was baked at, and only a live placement *event* ever
    // moved it. So re-derive it from the doc here — for a late joiner (which
    // receives no such event at all), for an event dropped before this
    // model existed, and for the meshes just re-hydrated. Idempotent:
    // `sweepPlacements` skips anything already applied, so this is a no-op
    // on a room where nothing has moved, and it is the ONLY
    // placement-replay mechanism.
    for (const { payload, state } of built) {
      const models = deps.get().models;
      sweepPlacements(
        deps.sweepApi,
        session.doc,
        payload.pathToId,
        loc,
        yaw,
        (entityId, placement) => {
          deps.reconcile(state.modelId, payload.dataStore, entityId, placement);
        },
        (entityId) => toGlobalIdFromModels(models, state.modelId, entityId),
      );
    }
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

  let debounceHandle: ReturnType<typeof setTimeout> | null = null;
  const onDocUpdate = (): void => {
    if (debounceHandle) clearTimeout(debounceHandle);
    debounceHandle = setTimeout(() => {
      void reconstruct();
    }, LIVE_DEBOUNCE_MS);
  };

  return {
    reconstruct,
    attachLive: () => {
      session.doc.on('update', onDocUpdate);
    },
    teardown: () => {
      if (debounceHandle) clearTimeout(debounceHandle);
      try {
        session.doc.off('update', onDocUpdate);
      } catch {
        /* swallow-ok: listener teardown during room leave is safe to ignore */
      }
      // Drop the reconstructed room models on leave so rejoining a different
      // room doesn't accumulate stale `room:*` models. (Only the recipient
      // path creates these; the owner shares its own local models.)
      cleanupRoomModels(pendingAppearanceModels, slots.values(), deps.get().removeModel);
      pendingAppearanceModels.clear();
      slots.clear();
    },
  };
}
