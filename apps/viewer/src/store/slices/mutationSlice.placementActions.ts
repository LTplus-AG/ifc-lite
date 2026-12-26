/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The placement actions of `mutationSlice`: move (`translateEntity`,
 * `setEntityPosition`) and rotate, with the position / rotation readers the
 * gizmo and geometry card gate on. Each falls back to the collab placement
 * when the store has no STEP placement chain (a recipient's IFCX store).
 */

import { refused, refusal } from '@/lib/refusal';
import { moveWithGeneratedRooms, notifySkippedRoomRotation, rotateWithGeneratedRooms } from './mutation-placement-rooms.js';
import { moveAttachedTargetIn } from './mutation-attached-target-move.js';
import { toGlobalIdFromModels } from '../globalId.js';
import { withHostedFillings } from '@/lib/commands/modeling/copy-elements';
import { moveElementMesh } from '@/lib/model-placement/move-element';
import { moveInModelAxes } from '@/lib/model-placement/parent-axes';
import { opfsPlacementRefusal } from '@/lib/model-placement/opfs-edit-admission';
import { remeshAfterCommit } from '@/lib/remesh/remesh-registry';
import { remeshGridPlacementAfterCommit } from './mutation-grid-remesh';
import { formatPlacementRefusal, notifyLeftBehindFollowers, presentEntityRotation, rotateStepEntity, writeOwnedPosition, writeOwnedTranslation } from './mutation-rotate-entity.js';
import { publishMove } from './mutation-room-history.js';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { asExpressIdRef, readPlacementAttributes } from '@/lib/placement-core.js';
import {
  resolvePlacementChain,
  resolveRotationState,
} from '@/lib/placement-edit.js';
import { pointToMetres, pointToNative } from '@/lib/length-unit-scale.js';
import { modelUnavailable, mutationRefusal } from '../mutation-permission.js';
import { getOrCreateStoreEditor, writeView, type MutationApi, type MutationGet, type MutationSet } from './mutationSlice.editor.js';
import type { MutationSlice } from './mutationSlice.types.js';

type PlacementActions = Pick<MutationSlice,
  'translateEntity' | 'setEntityPosition' | 'rotateEntity' | 'readEntityRotation' | 'readEntityPosition'>;

/** True when `candidateId`'s `PlacementRelTo` chain runs through `targetLpId`. */
function dependsOnPlacement(
  dataStore: IfcDataStore, view: MutablePropertyView, editor: StoreEditor, candidateId: number, targetLpId: number,
): boolean {
  let cur = asExpressIdRef(readPlacementAttributes(dataStore, view, editor, candidateId)?.[5]);
  const seen = new Set<number>();
  while (cur !== null && !seen.has(cur)) {
    if (cur === targetLpId) return true;
    seen.add(cur);
    cur = asExpressIdRef(readPlacementAttributes(dataStore, view, editor, cur)?.[0]);
  }
  return false;
}

/** Hosted fillings whose placement chain really hangs from `expressId`'s placement, plus explicitly carried ids. */
function movedChildIds(
  get: MutationGet, modelId: string, dataStore: IfcDataStore, view: MutablePropertyView, editor: StoreEditor,
  expressId: number, carried: readonly number[] | undefined,
): number[] {
  const movedLpId = resolvePlacementChain(dataStore, view, editor, expressId)?.localPlacementId ?? null;
  const hosted = movedLpId === null
    ? []
    : withHostedFillings(get(), modelId, [expressId]).filter((id) => id !== expressId && dependsOnPlacement(dataStore, view, editor, id, movedLpId));
  return [...new Set([...hosted, ...(carried ?? [])])].filter((id) => id !== expressId);
}

/** True when a split hung `expressId`'s new `IfcLocalPlacement` directly below `originalLpId`. */
function wasHungUnderOriginalLp(
  dataStore: IfcDataStore, view: MutablePropertyView, editor: StoreEditor, expressId: number, originalLpId: number,
): boolean {
  const afterLpId = resolvePlacementChain(dataStore, view, editor, expressId)?.localPlacementId ?? null;
  if (afterLpId === null || afterLpId === originalLpId) return false;
  return asExpressIdRef(readPlacementAttributes(dataStore, view, editor, afterLpId)?.[0]) === originalLpId;
}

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
    // `delta` is metres; the point holds the file's native unit (#6233).
    const [x, y, z] = chain.coordinates;
    const [nx, ny, nz] = pointToNative(dataStore, delta);
    if (nx === 0 && ny === 0 && nz === 0) return { ok: true, newCoordinates: pointToMetres(dataStore, chain.coordinates) };
    const nativeNext: [number, number, number] = [x + nx, y + ny, z + nz];
    // Capture model-space delta before the write in case a split hangs the element below a rotated ancestor LP (#15403).
    const rendererDelta = moveInModelAxes(get(), modelId, expressId, delta);
    const attached = moveAttachedTargetIn(api, modelId, expressId, nativeNext, batchId);
    if (attached) {
      if (!attached.ok) return attached;
      const hung = wasHungUnderOriginalLp(dataStore, view, editor, expressId, chain.localPlacementId);
      const roomDelta = hung ? pointToMetres(dataStore, attached.newCoordinates) : delta;
      // Publish before remeshing so `snapshotFilePlacements` sees this move already in the room (#15403).
      publishMove(get(), modelId, attached.mutation, expressId, roomDelta, 0, attached.mutationIds);
      attached.remesh();
      notifyLeftBehindFollowers(attached.leftBehind);
      return { ok: true, newCoordinates: pointToMetres(dataStore, attached.newCoordinates) };
    }
    const updated = moveWithGeneratedRooms(api, modelId, expressId, nativeNext, batchId);
    if (updated && !updated.result.ok) return formatPlacementRefusal('move', updated.result);
    const written = updated ? null : writeOwnedTranslation(api, get, modelId, expressId, [nx, ny, nz], batchId);
    if (written && !written.ok) return written;
    const mutation = updated ? updated.mutation : written!.mutation;
    const mutationIds = updated ? updated.mutationIds : written!.mutationIds;
    const moveBatch = updated ? updated.batch : written!.batch;
    const actualNative = updated?.result.ok ? updated.result.newCoordinates : written!.newCoordinates;
    const hung = wasHungUnderOriginalLp(dataStore, view, editor, expressId, chain.localPlacementId);
    const roomDelta = hung ? pointToMetres(dataStore, actualNative) : delta;
    const carriedLocal = movedChildIds(
      get, modelId, dataStore, view, editor, expressId,
      updated?.result.ok ? updated.result.carried : written?.carried,
    );

    // Mirror to peers before remeshing so `snapshotFilePlacements` sees this move already in the room (#15403).
    publishMove(get(), modelId, mutation, expressId, roomDelta, 0, mutationIds);
    if (!remeshGridPlacementAfterCommit(get, modelId, expressId, mutation, moveBatch)) {
      const models = get().models;
      const globalId = toGlobalIdFromModels(models, modelId, expressId);
      const extraGlobalIds = carriedLocal.map((id) => toGlobalIdFromModels(models, modelId, id));
      moveElementMesh(get(), modelId, globalId, rendererDelta);
      for (const extraId of extraGlobalIds) moveElementMesh(get(), modelId, extraId, rendererDelta);
      if (mutation) {
        const meshTags = new Map(get().mutationMeshTranslations);
        meshTags.set(mutation.id, extraGlobalIds.length > 0 ? { globalId, rendererDelta, extraGlobalIds } : { globalId, rendererDelta });
        set({ mutationMeshTranslations: meshTags });
      }
      if (carriedLocal.length > 0) remeshAfterCommit(get, modelId, moveBatch, [expressId, ...carriedLocal], 'shape');
    }
    notifyLeftBehindFollowers(updated?.result.ok ? updated.result.leftBehind : written?.leftBehind);

    return { ok: true, newCoordinates: pointToMetres(dataStore, actualNative) };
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
    // Push the IFC → renderer delta for the rendered mesh, converted
    // as in `translateEntity` above. `position` is
    // metres; the point holds the file's native unit (#6233).
    const [oldX, oldY, oldZ] = pointToMetres(dataStore, chain.coordinates);
    const dx = position[0] - oldX;
    const dy = position[1] - oldY;
    const dz = position[2] - oldZ;
    if (dx === 0 && dy === 0 && dz === 0) return { ok: true, newCoordinates: position };
    const nativeNext = pointToNative(dataStore, position);
    const deltaMetres: [number, number, number] = [dx, dy, dz];
    const rendererDelta = moveInModelAxes(get(), modelId, expressId, deltaMetres);
    const attached = moveAttachedTargetIn(api, modelId, expressId, nativeNext);
    if (attached) {
      if (!attached.ok) return attached;
      const hung = wasHungUnderOriginalLp(dataStore, view, editor, expressId, chain.localPlacementId);
      const roomDelta = hung ? pointToMetres(dataStore, attached.newCoordinates) : deltaMetres;
      if (dx !== 0 || dy !== 0 || dz !== 0) publishMove(get(), modelId, attached.mutation, expressId, roomDelta, 0, attached.mutationIds);
      attached.remesh();
      notifyLeftBehindFollowers(attached.leftBehind);
      return { ok: true, newCoordinates: pointToMetres(dataStore, attached.newCoordinates) };
    }
    const updated = moveWithGeneratedRooms(api, modelId, expressId, nativeNext);
    if (updated && !updated.result.ok) return formatPlacementRefusal('move', updated.result);
    const written = updated ? null : writeOwnedPosition(api, get, modelId, expressId, nativeNext);
    if (written && !written.ok) return written;
    const mutation = updated ? updated.mutation : written!.mutation;
    const mutationIds = updated ? updated.mutationIds : written!.mutationIds;
    const moveBatch = updated ? updated.batch : written!.batch;
    const actualNative = updated?.result.ok ? updated.result.newCoordinates : written!.newCoordinates;
    const hung = wasHungUnderOriginalLp(dataStore, view, editor, expressId, chain.localPlacementId);
    const roomDelta = hung ? pointToMetres(dataStore, actualNative) : deltaMetres;
    const carriedLocal = movedChildIds(
      get, modelId, dataStore, view, editor, expressId,
      updated?.result.ok ? updated.result.carried : written?.carried,
    );
    if (dx !== 0 || dy !== 0 || dz !== 0) {
      // Mirror to peers before remeshing so `snapshotFilePlacements` sees this move already in the room (#15403).
      publishMove(get(), modelId, mutation, expressId, roomDelta, 0, mutationIds);
      if (!remeshGridPlacementAfterCommit(get, modelId, expressId, mutation, moveBatch)) {
        const models = get().models;
        const globalId = toGlobalIdFromModels(models, modelId, expressId);
        const extraGlobalIds = carriedLocal.map((id) => toGlobalIdFromModels(models, modelId, id));
        moveElementMesh(get(), modelId, globalId, rendererDelta);
        for (const extraId of extraGlobalIds) moveElementMesh(get(), modelId, extraId, rendererDelta);
        if (mutation) {
          const tags = new Map(get().mutationMeshTranslations);
          tags.set(mutation.id, extraGlobalIds.length > 0 ? { globalId, rendererDelta, extraGlobalIds } : { globalId, rendererDelta });
          set({ mutationMeshTranslations: tags });
        }
        if (carriedLocal.length > 0) remeshAfterCommit(get, modelId, moveBatch, [expressId, ...carriedLocal], 'shape');
      }
    }
    notifyLeftBehindFollowers(updated?.result.ok ? updated.result.leftBehind : written?.leftBehind);
    return { ok: true, newCoordinates: pointToMetres(dataStore, actualNative) };
  },

  rotateEntity: (modelId, expressId, deltaYaw) => {
    const denial = mutationRefusal(get(), modelId) ?? opfsPlacementRefusal(get().models, modelId, expressId);
    if (denial) return refused(denial);
    const preUp = moveInModelAxes(get(), modelId, expressId, [0, 0, 1])[1];
    const updated = rotateWithGeneratedRooms(api, modelId, expressId, deltaYaw);
    if (updated) {
      if (!updated.result.ok) return formatPlacementRefusal('rotate', updated.result);
      const flipped = (preUp < 0) !== (moveInModelAxes(get(), modelId, expressId, [0, 0, 1])[1] < 0);
      presentEntityRotation(get, modelId, expressId, flipped ? -deltaYaw : deltaYaw, updated.mutation, {
        ...updated,
        carried: updated.result.carried,
      });
      notifyLeftBehindFollowers(updated.result.leftBehind);
      return updated.result;
    }
    const view = writeView(get, modelId);
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (view && dataStore) {
      const editor = getOrCreateStoreEditor(get, set, modelId);
      const state = editor ? resolveRotationState(dataStore, view, editor, expressId) : null;
      if (state) {
        return rotateStepEntity(api, get, modelId, expressId, deltaYaw);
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
