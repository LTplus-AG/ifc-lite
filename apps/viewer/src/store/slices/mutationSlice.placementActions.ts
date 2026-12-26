/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The placement actions of `mutationSlice`: move (`translateEntity`,
 * `setEntityPosition`) and rotate, with the position / rotation readers the
 * gizmo and geometry card gate on. Each falls back to the collab placement
 * when the store has no STEP placement chain (a recipient's IFCX store).
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { refused, refusal, type Refused } from '@/lib/refusal';
import { isSharedSourcePlacement } from '@/lib/collab/source-placement-ownership';
import { moveWithGeneratedRooms, notifySkippedRoomRotation, rotateWithGeneratedRooms } from './mutation-placement-rooms.js';
import { moveAttachedTargetIn } from './mutation-attached-target-move.js';
import { toGlobalIdFromModels } from '../globalId.js';
import { moveElementMeshes } from '@/lib/model-placement/move-element';
import { moveInModelAxes } from '@/lib/model-placement/parent-axes';
import { placementGraph } from '@/lib/model-placement/placement-dependents';
import { opfsPlacementRefusal } from '@/lib/model-placement/opfs-edit-admission';
import { remeshGridPlacementAfterCommit } from './mutation-grid-remesh';
import { presentEntityRotation, rotateImplicitRefEntity } from './mutation-rotate-entity.js';
import { publishMove } from './mutation-room-history.js';
import {
  resolvePlacementChain,
  resolveRotationState,
  verticalRefDirectionRefusal,
} from '@/lib/placement-edit.js';
import { pointToMetres, pointToNative } from '@/lib/length-unit-scale.js';
import { modelUnavailable, mutationRefusal } from '../mutation-permission.js';
import { getOrCreateStoreEditor, writeView, type MutationApi, type MutationGet, type MutationSet } from './mutationSlice.editor.js';
import type { MutationSlice } from './mutationSlice.types.js';

type PlacementActions = Pick<MutationSlice,
  'translateEntity' | 'setEntityPosition' | 'rotateEntity' | 'readEntityRotation' | 'readEntityPosition'>;

export const createPlacementActions = (set: MutationSet, get: MutationGet, api: MutationApi): PlacementActions => ({
  translateEntity: (modelId, expressId, delta, batchId) => {
    // Shared mutation gate also protects geometry writes.
    const denial = mutationRefusal(get(), modelId) ?? opfsPlacementRefusal(get().models, modelId, expressId);
    if (denial) return refused(denial);
    // Read the existing placement chain WITHOUT committing the edit
    // yet — we'll route the actual write through `setPositionalAttribute`
    // below so undo/redo + dirty-tracking come for free.
    const view = writeView(get, modelId);
    if (!view) return refused(modelUnavailable(modelId));
    const editor = getOrCreateStoreEditor(get, set, modelId);
    if (!editor) return refused(modelUnavailable(modelId));
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (!dataStore) return refused(modelUnavailable(modelId));

    const chain = resolvePlacementChain(dataStore, view, editor, expressId);
    if (!chain) {
      // No STEP placement chain — e.g. a recipient's IFCX-reconstructed store.
      // Route the move through the collab doc (`usd::xformop`) instead, which
      // syncs to peers and moves the local mesh. Returns false outside a room.
      if (get().collabTranslateEntity(modelId, expressId, delta)) {
        return { ok: true, newCoordinates: delta };
      }
      return refused(refusal('notices.edit.placementChain'));
    }
    const shared = sharedSourcePlacementRefusal(dataStore, view, chain.localPlacementId);
    if (shared) return shared;
    // `delta` is metres; the point holds the file's native unit (#6233).
    const [x, y, z] = chain.coordinates;
    const [nx, ny, nz] = pointToNative(dataStore, delta);
    const nativeNext: [number, number, number] = [x + nx, y + ny, z + nz];
    const attached = moveAttachedTargetIn(api, modelId, expressId, nativeNext, batchId);
    if (attached) {
      if (!attached.ok) return attached;
      // Same canonical placement as the plain move below; the remesh publishes the refit geometry.
      publishMove(get(), modelId, attached.mutation, expressId, delta);
      attached.remesh();
      return { ok: true, newCoordinates: pointToMetres(dataStore, attached.newCoordinates) };
    }
    // Go through the slice's own `setPositionalAttribute` action so
    // the mutation lands on the undo stack with the standard envelope.
    const updated = moveWithGeneratedRooms(api, modelId, expressId, chain.cartesianPointId, nativeNext, batchId);
    const mutation = updated?.mutation
      ?? get().setPositionalAttribute(modelId, chain.cartesianPointId, 0, nativeNext);
    const moveBatch = updated?.batch ?? batchId;

    if (!remeshGridPlacementAfterCommit(get, modelId, expressId, mutation, moveBatch)) {
      presentPlacementMove(get(), set, modelId, expressId, delta, mutation, moveBatch);
    }
    // Mirror the move to peers as the entity's canonical placement
    // (`usd::xformop`). No-op outside a collab session.
    publishMove(get(), modelId, mutation, expressId, delta);

    return { ok: true, newCoordinates: pointToMetres(dataStore, nativeNext) };
  },

  setEntityPosition: (modelId, expressId, position) => {
    const denial = mutationRefusal(get(), modelId) ?? opfsPlacementRefusal(get().models, modelId, expressId);
    if (denial) return refused(denial);
    const view = writeView(get, modelId);
    if (!view) return refused(modelUnavailable(modelId));
    const editor = getOrCreateStoreEditor(get, set, modelId);
    if (!editor) return refused(modelUnavailable(modelId));
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (!dataStore) return refused(modelUnavailable(modelId));

    const chain = resolvePlacementChain(dataStore, view, editor, expressId);
    if (!chain) {
      // No STEP chain (recipient/IFCX store): translate by the delta from the
      // current collab placement to the requested absolute position.
      const current = get().readCollabPlacement(modelId, expressId);
      if (current) {
        const delta: [number, number, number] = [
          position[0] - current.location[0],
          position[1] - current.location[1],
          position[2] - current.location[2],
        ];
        if (get().collabTranslateEntity(modelId, expressId, delta)) {
          return { ok: true, newCoordinates: position };
        }
      }
      return refused(refusal('notices.edit.placementChain'));
    }
    const shared = sharedSourcePlacementRefusal(dataStore, view, chain.localPlacementId);
    if (shared) return shared;
    // Push the IFC → renderer delta for the rendered mesh, converted
    // as in `translateEntity` above. `position` is
    // metres; the point holds the file's native unit (#6233).
    const [oldX, oldY, oldZ] = pointToMetres(dataStore, chain.coordinates);
    const dx = position[0] - oldX;
    const dy = position[1] - oldY;
    const dz = position[2] - oldZ;
    const attached = moveAttachedTargetIn(api, modelId, expressId, pointToNative(dataStore, position));
    if (attached) {
      if (!attached.ok) return attached;
      if (dx !== 0 || dy !== 0 || dz !== 0) publishMove(get(), modelId, attached.mutation, expressId, [dx, dy, dz]);
      attached.remesh();
      return { ok: true, newCoordinates: position };
    }
    const updated = moveWithGeneratedRooms(api, modelId, expressId, chain.cartesianPointId, pointToNative(dataStore, position));
    const mutation = updated?.mutation
      ?? get().setPositionalAttribute(modelId, chain.cartesianPointId, 0, pointToNative(dataStore, position));
    if (dx !== 0 || dy !== 0 || dz !== 0) {
      if (!remeshGridPlacementAfterCommit(get, modelId, expressId, mutation, updated?.batch)) {
        presentPlacementMove(get(), set, modelId, expressId, [dx, dy, dz], mutation, updated?.batch);
      }
      // Mirror the move to peers as the entity's placement (`usd::xformop`).
      publishMove(get(), modelId, mutation, expressId, [dx, dy, dz]);
    }
    return { ok: true, newCoordinates: position };
  },

  rotateEntity: (modelId, expressId, deltaYaw) => {
    const denial = mutationRefusal(get(), modelId) ?? opfsPlacementRefusal(get().models, modelId, expressId);
    if (denial) return refused(denial);
    const view = writeView(get, modelId);
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    const editor = view && dataStore ? getOrCreateStoreEditor(get, set, modelId) : null;
    const chain = view && dataStore && editor ? resolvePlacementChain(dataStore, view, editor, expressId) : null;
    if (view && dataStore && chain) {
      const shared = sharedSourcePlacementRefusal(dataStore, view, chain.localPlacementId);
      if (shared) return shared;
    }
    const updated = rotateWithGeneratedRooms(api, modelId, expressId, deltaYaw);
    if (updated) {
      if (updated.result.ok) presentEntityRotation(get, modelId, expressId, deltaYaw, updated.mutation, updated);
      return updated.result;
    }
    if (view && dataStore) {
      // An implicit RefDirection (`$`) is materialised from the frame the
      // renderer draws, then turned, as one undo step (#8446).
      const state = editor ? resolveRotationState(dataStore, view, editor, expressId) : null;
      if (state && state.refDirectionId === null) {
        return rotateImplicitRefEntity(api, get, modelId, expressId, deltaYaw);
      }
      if (state && state.refDirectionId !== null) {
        const vertical = verticalRefDirectionRefusal(state);
        if (vertical) return refused({ reason: vertical, message: { labelKey: 'notices.edit.rotationVertical' } });
        const newYaw = state.yawZ + deltaYaw;
        const inPlane = Math.hypot(state.refDirection[0], state.refDirection[1]);
        const newRatios: [number, number, number] = [
          inPlane * Math.cos(newYaw),
          inPlane * Math.sin(newYaw),
          state.refDirection[2],
        ];
        const mutation = get().setPositionalAttribute(modelId, state.refDirectionId, 0, newRatios);
        presentEntityRotation(get, modelId, expressId, deltaYaw, mutation);
        return { ok: true, newYawZ: newYaw };
      }
    }
    // No STEP rotation chain (recipient's IFCX-reconstructed store): rotate via
    // the collab doc, which syncs + live-rotates the local mesh.
    if (get().collabRotateEntity(modelId, expressId, deltaYaw)) {
      notifySkippedRoomRotation(api, modelId, expressId);
      return { ok: true, newYawZ: deltaYaw };
    }
    return refused(refusal('notices.edit.rotationChain'));
  },

  readEntityRotation: (modelId, expressId) => {
    // Try the STEP chain only when the view+editor exist; otherwise fall back
    // to the collab placement (recipient's IFCX store) so the rotate card lights
    // up there too — mirrors `readEntityPosition`'s view-independent fallback.
    const view = get().mutationViews.get(modelId);
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (view && dataStore) {
      const editor = getOrCreateStoreEditor(get, set, modelId);
      if (editor) {
        const state = resolveRotationState(dataStore, view, editor, expressId);
        if (state) return { yawZ: state.yawZ, refDirection: state.refDirection };
      }
    }
    const placement = get().readCollabPlacement(modelId, expressId);
    if (placement) {
      const ref = (placement.refDirection ?? [1, 0, 0]) as [number, number, number];
      return { yawZ: Math.atan2(ref[1], ref[0]), refDirection: ref };
    }
    return null;
  },

  readEntityPosition: (modelId, expressId) => {
    // Mirror of `readEntityRotation`'s lazy-create pattern. Used by
    // `GeometryEditCard` to seed its inputs, and as the "is this entity
    // movable?" gate of whatever offers a move.
    //
    // The STEP chain needs the mutation view + editor; but the collab
    // fallback (recipient's IFCX-reconstructed store) reads placement
    // straight from the doc, so it must NOT be gated on the view. A
    // freshly-joined recipient creates its MutablePropertyView lazily
    // *after* first selection, so gating the whole read on the view would
    // hide the card on the first selection. Try the STEP chain when we
    // can, then always offer the collab fallback.
    const view = get().mutationViews.get(modelId);
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (view && dataStore) {
      const editor = getOrCreateStoreEditor(get, set, modelId);
      if (editor) {
        const chain = resolvePlacementChain(dataStore, view, editor, expressId);
        if (chain) return pointToMetres(dataStore, chain.coordinates);
      }
    }
    // No STEP chain (recipient's IFCX-reconstructed store): fall back to the
    // collab placement so the geometry card still surfaces.
    return get().readCollabPlacement(modelId, expressId)?.location ?? null;
  },
});

/** Refuse mutating a source IfcLocalPlacement shared by multiple products. */
function sharedSourcePlacementRefusal(
  dataStore: IfcDataStore, view: MutablePropertyView, localPlacementId: number,
): Refused | null {
  return !view.getNewEntity(localPlacementId) && isSharedSourcePlacement(dataStore, localPlacementId)
    ? refused(refusal('notices.edit.sharedPlacement'))
    : null;
}

/** Save the exact displayed targets for history. Only the root owns an IFC write. */
function presentPlacementMove(
  state: ReturnType<MutationGet>, set: MutationSet, modelId: string, expressId: number,
  delta: readonly [number, number, number], mutation: { id: string } | null | undefined, batch?: string,
): void {
  const store = state.models.get(modelId)?.ifcDataStore;
  if (!mutation || !store) return;
  const graph = placementGraph(store, state.mutationViews.get(modelId) ?? null);
  const toGlobal = (id: number) => toGlobalIdFromModels(state.models, modelId, id);
  const globalId = toGlobal(expressId), carried = [...graph.dependents([expressId])].map(toGlobal);
  const rendererDelta = moveInModelAxes(state, modelId, expressId, delta);
  moveElementMeshes(state, modelId, [globalId, ...carried], rendererDelta);
  set({
    mutationMeshTranslations: new Map(state.mutationMeshTranslations).set(mutation.id, { globalId, rendererDelta, carried }),
    ...(batch ? { mutationBatchTags: new Map(state.mutationBatchTags).set(mutation.id, batch) } : {}),
  });
}
