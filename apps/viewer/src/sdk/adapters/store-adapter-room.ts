/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expandTypeNamesToDescendants } from '@ifc-lite/data';
import type { MeshData } from '@ifc-lite/geometry';
import { createRoomCommandBackend, type createModellingStoreBackend, type PreparedRoomCommand, type RoomCommand } from '@ifc-lite/sdk';
import { SpacePlateHandle } from '@ifc-lite/wasm';
import type { StoreApi } from './types.js';
import { isLegacyMutationRef, normalizeMutationModelId } from './mutation-view.js';
import { trackBackendWrite } from './backend-write-capture.js';
import { completePhysicalEdit } from './store-adapter-physical.js';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records';
import { completeEntityRemoval } from '@/store/slices/mutation-mesh-stash';
import { mutationDenial } from '@/store/mutation-permission';
import { ensureSpaceWasm } from '@/lib/rooms/space-wasm';
import { roomLayoutCache, undoHead } from '@/lib/rooms/room-layout';
import { storeyWalls, storeySpaces, storeyOccupancy, storeyRoomGeometryIds } from '@/lib/rooms/storey-rooms';
import { readRoomModelMeshes } from '@/lib/rooms/stored-room-meshes';
import { assertBoundInPlace, bindStoredModels, keepsFlatMeshesStored, ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { storedSceneRead, storedSceneReadFor } from '@/lib/geometry-backing/stored-scene-read';
import { buildStoreyWorkplane } from '@/lib/commands/modeling/workplane';
import { expandAffectedSet } from '@/lib/remesh/affected-set';
import { requestRemesh } from '@/lib/remesh/remesh-service';
import { toGlobalIdFromModels } from '@/store/globalId';
import { missingRoomWallGeometry, roomGeometryLease, type StoredRoomGeometry } from './store-adapter-room-geometry';
import { nativeLengthUnitAvailable, readOnlyModelEditTarget } from '@/lib/actions/model-authoring-read-target';
import { effectiveContextType } from '@/components/viewer/EntityContextMenu.effective-selection';

const productTypesBySchema = new Map<string, ReadonlySet<string>>();
function productTypesForSchema(schemaVersion: string | undefined): ReadonlySet<string> {
  const key = schemaVersion ?? '';
  let types = productTypesBySchema.get(key);
  if (!types) {
    types = new Set(expandTypeNamesToDescendants(['IfcProduct'], schemaVersion));
    productTypesBySchema.set(key, types);
  }
  return types;
}

type Methods = ReturnType<typeof createModellingStoreBackend>;

const services = new WeakMap<StoreApi, ReturnType<typeof createNativeRoomService>>();

/** One preparation owner shared by native SDK actions and reviewed actions on this host. */
function nativeRoomService(store: StoreApi) {
  let service = services.get(store);
  if (!service) { service = createNativeRoomService(store); services.set(store, service); }
  return service;
}

function createNativeRoomService(store: StoreApi) {
  type NativeTarget = NonNullable<ReturnType<typeof readOnlyModelEditTarget>>;
  const absentViews = new WeakMap<NativeTarget['dataStore'], Map<string, NativeTarget>>();
  const resolve = (modelId: string) => {
    const denial = mutationDenial(store.getState(), modelId);
    if (denial) throw new Error(denial);
    const state = store.getState();
    const live = state.mutationViews.get(modelId);
    const source = state.models.get(modelId)?.ifcDataStore;
    let target = source ? absentViews.get(source)?.get(modelId) : undefined;
    if (live || !target || target.dataStore !== state.models.get(modelId)?.ifcDataStore) {
      target = readOnlyModelEditTarget(state,modelId) ?? undefined;
      if (target && !live) {
        let targets = absentViews.get(target.dataStore);
        if (!targets) { targets = new Map(); absentViews.set(target.dataStore,targets); }
        targets.set(modelId,target);
      }
    }
    if (!target || !nativeLengthUnitAvailable(target)) throw new Error('Room requires an editable loaded model with an authoritative native length unit');
    return { modelId, store: target.dataStore, editor: target.editor, mutationView: live ?? target.view, ownerHistoryId: null };
  };
  const service = createRoomCommandBackend(resolve, async (model, storeyId) => {
    await ensureSpaceWasm();
    // Await the canonical native mesh producer so an immediately preceding
    // script edit cannot derive rooms from an older renderer snapshot.
    const initial = store.getState(), initialPlane = buildStoreyWorkplane(initial, model.modelId, storeyId, 0);
    if ('refused' in initialPlane) return { walls:[],factory:SpacePlateHandle,unavailable:initialPlane.refused.reason };
    const initialModel = initial.models.get(model.modelId);
    if (!initialModel?.geometryResult) return {walls:[],factory:SpacePlateHandle,unavailable:'Current native mesh geometry is unavailable'};
    const frameBefore = JSON.stringify([[0,0,0],[1,0,0],[0,1,0],[0,0,1]].map(point=>initialPlane.localToRender(point as [number,number,number])));
    const ids = storeyRoomGeometryIds(initial, model.modelId, storeyId, initialPlane);
    const storedModel = keepsFlatMeshesStored(initialModel);
    const remeshIds = storedModel
      ? (() => {
          const view = initial.mutationViews.get(model.modelId);
          if (!view || view.getShapeRevision() === 0 || !initialModel.ifcDataStore) return [];
          const edited = new Set(view.getEffectiveChanges().map((c) => c.entityId));
          if (edited.size === 0) return [];
          // Non-product source edits (e.g. a wall profile or placement record edited via setPositionalAttribute)
          // are not walked back to their owning products by expandAffectedSet, so remesh the storey's room inputs.
          const productTypes = productTypesForSchema(initialModel.ifcDataStore.schemaVersion);
          for (const id of edited) {
            if (view.getNewEntity(id)) continue;
            const type = effectiveContextType(initialModel.ifcDataStore, view, id);
            if (!type || !productTypes.has(type.toUpperCase())) return ids;
          }
          const affected = expandAffectedSet(initialModel.ifcDataStore, view, edited, 'shape');
          return ids.filter((id) => affected.has(id));
        })()
      : ids;
    if (remeshIds.length) {
      const mesh = await requestRemesh(store.getState, model.modelId, remeshIds, 'shape', 'view');
      const applied = mesh.status === 'applied' ? new Set(mesh.globalIds) : null;
      const models = store.getState().models;
      if (!applied || !remeshIds.every((id) => applied.has(toGlobalIdFromModels(models, model.modelId, id)))) {
        throw new Error(`Room native geometry preparation ${mesh.status === 'applied' ? 'stale' : mesh.status}; retry after the model finishes updating`);
      }
    }
    const state = store.getState(), plane = buildStoreyWorkplane(state, model.modelId, storeyId, 0);
    if ('refused' in plane) return {walls:[],factory:SpacePlateHandle,unavailable:plane.refused.reason};
    if (JSON.stringify([[0,0,0],[1,0,0],[0,1,0],[0,0,1]].map(point=>plane.localToRender(point as [number,number,number])))!==frameBefore) throw new Error('The native storey/model frame changed during Room preparation');
    let storedGeometry: StoredRoomGeometry | undefined;
    let roomMeshes: readonly MeshData[] | undefined = state.models.get(model.modelId)?.geometryResult?.meshes;
    if (storedModel) {
      const bound = bindStoredModels([model.modelId]);
      try {
        const read = await readRoomModelMeshes(model.modelId);
        assertBoundInPlace(bound);
        if (read) {
          storedGeometry = { bound, flat: read.storedFlat };
          roomMeshes = read.meshes;
        }
      } catch (error) {
        if (error instanceof ModelShapesUnreadableError) return { walls: [], factory: SpacePlateHandle, unavailable: error.message };
        throw error;
      }
    }
    const afterRead = store.getState(), afterPlane = storedModel ? buildStoreyWorkplane(afterRead, model.modelId, storeyId, 0) : plane;
    if ('refused' in afterPlane) return { walls: [], factory: SpacePlateHandle, unavailable: afterPlane.refused.reason };
    if (JSON.stringify([[0,0,0],[1,0,0],[0,1,0],[0,0,1]].map(point=>afterPlane.localToRender(point as [number,number,number])))!==frameBefore) throw new Error('The native storey/model frame changed during Room preparation');
    const missing = missingRoomWallGeometry(afterRead, model.modelId, storeyId, afterPlane, roomMeshes);
    if (missing) return {walls:[],factory:SpacePlateHandle,unavailable:missing};
    const lease = roomGeometryLease(store.getState, model.modelId, storeyId, storedGeometry);
    return { factory: SpacePlateHandle, validate:lease.validate, current:lease.current, walls: storeyWalls(afterRead, model.modelId, storeyId, afterPlane, roomMeshes),
      spaces: storeySpaces(afterRead, model.modelId, storeyId), occupied: storeyOccupancy(afterRead, model.modelId, storeyId, afterPlane, roomMeshes) };
  }, {
    layouts: roomLayoutCache,
    historyHead: modelId => undoHead(store.getState(), modelId),
    globalIdScopes: () => [...store.getState().models].flatMap(([id, model]) => model.ifcDataStore ? [{ dataStore: model.ifcDataStore, view: store.getState().mutationViews.get(id) ?? null }] : []),
    record: (modelId, write) => {
      resolve(modelId);
      const setState = store.setState;
      if (!setState) throw new Error('Room editing requires a writable viewer store');
      return trackBackendWrite(store, () => recordModellingCommit({ ...store, setState }, modelId, (editor, dataStore) =>
        write({ modelId, store: dataStore, editor, mutationView: editor.getMutationView(), ownerHistoryId: null })));
    },
  });
  const prepare = async (modelId: string, storeyId: number, command: RoomCommand): Promise<PreparedRoomCommand> => {
    command.signal?.throwIfAborted();
    const stateBefore = store.getState();
    const waitTarget = normalizeMutationModelId(stateBefore, modelId);
    const pending = storedSceneReadFor(waitTarget, command.signal)
      ?? (waitTarget !== modelId ? storedSceneReadFor(modelId, command.signal) : undefined)
      ?? (isLegacyMutationRef(stateBefore, modelId) ? storedSceneRead(command.signal) : undefined);
    if (pending) await pending;
    const normalized = normalizeMutationModelId(store.getState(), modelId);
    const prepared = await service.prepareRoomCommand(normalized, storeyId, command);
    return { ...prepared, commit: () => {
      const undoBefore = store.getState().undoStacks.get(normalized)?.length ?? 0;
      const result = prepared.commit();
      if (result.created.length || result.updated.length || result.deleted.length) {
        const setState = store.setState;
        if (!setState) throw new Error('Room editing requires a writable viewer store');
        for (const ref of result.deleted) completeEntityRemoval(store.getState, setState, normalized, ref.expressId, store.getState().removedNewEntities.get(`${normalized}:${ref.expressId}`));
        completePhysicalEdit(store, normalized, undoBefore, [...result.created, ...result.updated].map(ref => ref.expressId));
      }
      return result;
    } };
  };
  return { prepare,
    async roomCommand(modelId: string, storeyId: number, command: RoomCommand) {
      const prepared = await prepare(modelId, storeyId, command);
      try { return prepared.commit(); } finally { prepared.dispose(); }
    },
  };
}

/** Same native planner, detached graph preview and synchronous approval seam as SDK Room. */
export function prepareNativeRoomCommand(store: StoreApi, modelId: string, storeyId: number, command: RoomCommand): Promise<PreparedRoomCommand> {
  return nativeRoomService(store).prepare(modelId, storeyId, command);
}

/** Native SDK methods keep their existing asynchronous execute-on-call contract. */
export function roomMutationTracking(store: StoreApi): Pick<Methods, 'roomCommand'> {
  return { roomCommand: nativeRoomService(store).roomCommand };
}
