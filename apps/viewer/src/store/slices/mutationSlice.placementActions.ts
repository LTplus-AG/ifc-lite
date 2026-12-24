/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The placement actions of `mutationSlice`: move (`translateEntity`,
 * `setEntityPosition`) and rotate, with the position / rotation readers the
 * gizmo and geometry card gate on. Each falls back to the collab placement
 * when the store has no STEP placement chain (a recipient's IFCX store).
 */

import { moveWithGeneratedRooms, notifySkippedRoomRotation, rotateWithGeneratedRooms } from './mutation-placement-rooms.js';
import { moveAttachedTargetIn } from './mutation-attached-target-move.js';
import { toGlobalIdFromModels } from '../globalId.js';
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
import { mutationDenial } from '../mutation-permission.js';
import { otherUnitsRefusal } from '@/lib/other-units-refusal';
import { getOrCreateStoreEditor, writeView, type MutationApi, type MutationGet, type MutationSet } from './mutationSlice.editor.js';
import type { MutationSlice } from './mutationSlice.types.js';

type PlacementActions = Pick<MutationSlice,
  'translateEntity' | 'setEntityPosition' | 'rotateEntity' | 'readEntityRotation' | 'readEntityPosition'>;

/** Why the element cannot be moved or turned: the model, its streamed mesh, or the units of its project. */
function placementDenial(get: MutationGet, modelId: string, expressId: number): string | null {
  const denial = mutationDenial(get(), modelId) ?? opfsPlacementRefusal(get().models, modelId, expressId);
  const dataStore = get().models.get(modelId)?.ifcDataStore;
  return denial ?? (dataStore ? otherUnitsRefusal(dataStore, get().mutationViews.get(modelId), [expressId]) : null);
}

export const createPlacementActions = (set: MutationSet, get: MutationGet, api: MutationApi): PlacementActions => ({
  translateEntity: (modelId, expressId, delta, batchId) => {
    // Shared mutation gate also protects geometry writes.
    const denial = placementDenial(get, modelId, expressId);
    if (denial) return { ok: false, reason: denial };
    // Read the existing placement chain WITHOUT committing the edit
    // yet — we'll route the actual write through `setPositionalAttribute`
    // below so undo/redo + dirty-tracking come for free.
    const view = writeView(get, modelId);
    if (!view) return { ok: false, reason: 'Model has no editable mutation view yet' };
    const editor = getOrCreateStoreEditor(get, set, modelId);
    if (!editor) return { ok: false, reason: 'Failed to resolve store editor' };
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (!dataStore) return { ok: false, reason: `No model loaded for id "${modelId}"` };

    const chain = resolvePlacementChain(dataStore, view, editor, expressId);
    if (!chain) {
      // No STEP placement chain — e.g. a recipient's IFCX-reconstructed store.
      // Route the move through the collab doc (`usd::xformop`) instead, which
      // syncs to peers and moves the local mesh. Returns false outside a room.
      if (get().collabTranslateEntity(modelId, expressId, delta)) {
        return { ok: true, newCoordinates: delta };
      }
      return {
        ok: false,
        reason:
          'Entity placement is not a simple IfcLocalPlacement → IfcAxis2Placement3D → IfcCartesianPoint chain',
      };
    }
    // `delta` is metres; the point holds the file's native unit (#6233).
    const [x, y, z] = chain.coordinates;
    const [nx, ny, nz] = pointToNative(dataStore, delta);
    const nativeNext: [number, number, number] = [x + nx, y + ny, z + nz];
    const attached = moveAttachedTargetIn(api, modelId, expressId, nativeNext, batchId);
    if (attached) {
      if (!attached.ok) return attached;
      // Same canonical placement as the plain move below; the remesh publishes the refit geometry.
      publishMove(get(), modelId, attached.mutation, expressId, delta);
      return { ok: true, newCoordinates: pointToMetres(dataStore, attached.newCoordinates) };
    }
    // Go through the slice's own `setPositionalAttribute` action so
    // the mutation lands on the undo stack with the standard envelope.
    const updated = moveWithGeneratedRooms(api, modelId, expressId, chain.cartesianPointId, nativeNext, batchId);
    const mutation = updated?.mutation
      ?? get().setPositionalAttribute(modelId, chain.cartesianPointId, 0, nativeNext);
    const moveBatch = updated?.batch ?? batchId;

    if (!remeshGridPlacementAfterCommit(get, modelId, expressId, mutation, moveBatch)) {

      // Push the renderer-frame delta so the visible mesh follows
      // the IFC mutation. IFC is Z-up; renderer is Y-up. Conversion:
      //   renderer.x =  ifc.x
      //   renderer.y =  ifc.z
      //   renderer.z = -ifc.y
      const globalId = toGlobalIdFromModels(get().models, modelId, expressId);
      const rendererDelta: [number, number, number] = [delta[0], delta[2], -delta[1]];
      get().setPendingMeshTranslations(new Map([[globalId, rendererDelta]]));

      // Record the mesh translation against the mutation id so undo /
      // redo can move the rendered mesh back / forward — the mutation
      // alone only carries the IfcCartesianPoint coordinate change.
      // When a `batchId` is supplied (gizmo drag), tag the mutation so
      // all the drag's per-frame translates collapse to one undo step.
      if (mutation) {
        const meshTags = new Map(get().mutationMeshTranslations);
        meshTags.set(mutation.id, { globalId, rendererDelta });
        if (moveBatch) {
          const batchTags = new Map(get().mutationBatchTags);
          batchTags.set(mutation.id, moveBatch);
          set({ mutationMeshTranslations: meshTags, mutationBatchTags: batchTags });
        } else {
          set({ mutationMeshTranslations: meshTags });
        }
      }

    }
    // Mirror the move to peers as the entity's canonical placement
    // (`usd::xformop`). No-op outside a collab session.
    publishMove(get(), modelId, mutation, expressId, delta);

    return { ok: true, newCoordinates: pointToMetres(dataStore, nativeNext) };
  },

  setEntityPosition: (modelId, expressId, position) => {
    const denial = placementDenial(get, modelId, expressId);
    if (denial) return { ok: false, reason: denial };
    const view = writeView(get, modelId);
    if (!view) return { ok: false, reason: 'Model has no editable mutation view yet' };
    const editor = getOrCreateStoreEditor(get, set, modelId);
    if (!editor) return { ok: false, reason: 'Failed to resolve store editor' };
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (!dataStore) return { ok: false, reason: `No model loaded for id "${modelId}"` };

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
      return {
        ok: false,
        reason:
          'Entity placement is not a simple IfcLocalPlacement → IfcAxis2Placement3D → IfcCartesianPoint chain',
      };
    }
    // Push the IFC → renderer delta for the rendered mesh. Same
    // Z-up → Y-up conversion as `translateEntity` above. `position` is
    // metres; the point holds the file's native unit (#6233).
    const [oldX, oldY, oldZ] = pointToMetres(dataStore, chain.coordinates);
    const dx = position[0] - oldX;
    const dy = position[1] - oldY;
    const dz = position[2] - oldZ;
    const attached = moveAttachedTargetIn(api, modelId, expressId, pointToNative(dataStore, position));
    if (attached) {
      if (!attached.ok) return attached;
      if (dx !== 0 || dy !== 0 || dz !== 0) publishMove(get(), modelId, attached.mutation, expressId, [dx, dy, dz]);
      return { ok: true, newCoordinates: position };
    }
    const updated = moveWithGeneratedRooms(api, modelId, expressId, chain.cartesianPointId, pointToNative(dataStore, position));
    const mutation = updated?.mutation
      ?? get().setPositionalAttribute(modelId, chain.cartesianPointId, 0, pointToNative(dataStore, position));
    if (dx !== 0 || dy !== 0 || dz !== 0) {
      if (!remeshGridPlacementAfterCommit(get, modelId, expressId, mutation, updated?.batch)) {
        const globalId = toGlobalIdFromModels(get().models, modelId, expressId);
        const rendererDelta: [number, number, number] = [dx, dz, -dy];
        get().setPendingMeshTranslations(new Map([[globalId, rendererDelta]]));
        // Record so undo / redo can move the rendered mesh — see the
        // matching note in `translateEntity`.
        if (mutation) {
          const tags = new Map(get().mutationMeshTranslations);
          tags.set(mutation.id, { globalId, rendererDelta });
          set({ mutationMeshTranslations: tags });
        }
      }
      // Mirror the move to peers as the entity's placement (`usd::xformop`).
      publishMove(get(), modelId, mutation, expressId, [dx, dy, dz]);
    }
    return { ok: true, newCoordinates: position };
  },

  rotateEntity: (modelId, expressId, deltaYaw) => {
    const denial = placementDenial(get, modelId, expressId);
    if (denial) return { ok: false, reason: denial };
    const updated = rotateWithGeneratedRooms(api, modelId, expressId, deltaYaw);
    if (updated) {
      if (updated.result.ok) presentEntityRotation(get, modelId, expressId, deltaYaw, updated.mutation, updated.batch);
      return updated.result;
    }
    const view = writeView(get, modelId);
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (view && dataStore) {
      const editor = getOrCreateStoreEditor(get, set, modelId);
      // An implicit RefDirection (`$`) is materialised from the frame the
      // renderer draws, then turned, as one undo step (#8446).
      const state = editor ? resolveRotationState(dataStore, view, editor, expressId) : null;
      if (state && state.refDirectionId === null) {
        return rotateImplicitRefEntity(api, get, modelId, expressId, deltaYaw);
      }
      if (state && state.refDirectionId !== null) {
        const vertical = verticalRefDirectionRefusal(state);
        if (vertical) return { ok: false, reason: vertical };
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
    return {
      ok: false,
      reason: 'Entity placement is not a simple IfcLocalPlacement → IfcAxis2Placement3D chain',
    };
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
    // `GeometryEditCard` to seed its inputs AND by `GizmoOverlay`
    // as its "is this entity movable?" gate — one code path means
    // the controls and the visual gizmo agree on availability.
    //
    // The STEP chain needs the mutation view + editor; but the collab
    // fallback (recipient's IFCX-reconstructed store) reads placement
    // straight from the doc, so it must NOT be gated on the view. A
    // freshly-joined recipient creates its MutablePropertyView lazily
    // *after* first selection, so gating the whole read on the view would
    // hide the gizmo on the first selection. Try the STEP chain when we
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
    // collab placement so the move gizmo + geometry card still surface. The
    // gizmo's origin comes from the mesh bbox, so a [0,0,0] here is fine — this
    // is purely the "is this entity movable?" gate.
    return get().readCollabPlacement(modelId, expressId)?.location ?? null;
  },
});
