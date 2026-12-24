/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The per-mutation half of undo / redo: apply one recorded mutation's
 * inverse (undo) or re-apply it (redo) to the model's `MutablePropertyView`,
 * with `skipHistory` so the view does not record it again. Stack bookkeeping
 * lives in `mutation-history-replay.ts`, which calls these once per mutation
 * and commits the stacks in one store update per batch (#5861).
 */

import { resolve as translate } from '@/i18n/registry';
import { replayQuantityMutation, type MutablePropertyView, type IfcAttributeValue, type Mutation, type NewEntity } from '@ifc-lite/mutations';
import { getAttributeNamesAcrossSchemas } from '@ifc-lite/parser';
import type { ViewerState } from '../index.js';
import { authoredDataStore, syncAuthoredTreeEntry } from './authoredTreeEntry.js';
import { mirrorCreateEntityRedo, mirrorSourceEntityRestore } from './mutation-cost-undo.js';
import { stashAndPruneEntityMesh, restoreStashedEntityMesh } from './mutation-mesh-stash.js';
import { isTargetTombstoned } from './mutation-redo-remote-guard.js';
import { forgetReverted } from './mutation-inverse-registry.js';
import { roomSlotFor } from '@/lib/collab/room-model-target.js';
import { toast } from '@/components/ui/toast';
import { mirrorHistoryStep } from './mutation-room-history.js';
import { replayRoomRecord } from './mutation-room-records.js';
import { mirrorSentSlot } from './mutation-room-slots.js';
import { recordReplay } from './mutation-replay-log.js';

type Get = () => ViewerState;
type Set = (partial: Partial<ViewerState> | ((s: ViewerState) => Partial<ViewerState>)) => void;

/** Decode the `@N` form used to encode positional indices into Mutation.attributeName. */
function positionalIndex(attributeName: string | undefined): number | null {
  if (!attributeName || attributeName[0] !== '@') return null;
  const n = Number(attributeName.slice(1));
  return Number.isFinite(n) && n >= 0 && Number.isInteger(n) ? n : null;
}

/**
 * Push the overlay's effective class for an entity into the model's
 * EntityTable as an additive display override, so a UI retype reflects
 * immediately in the inspector, hover, and the (mutationVersion-rebuilt)
 * hierarchy tree. Reads the current overlay, so it also clears the override
 * on undo (removeTypeMutation → null) and re-applies it on redo.
 */
export function syncTypeOverride(get: Get, modelId: string, entityId: number): void {
  const view = get().getMutationView(modelId);
  const newType = view?.getEntityTypeMutation?.(entityId)?.newType ?? null;
  const dataStore = get().models.get(modelId)?.ifcDataStore ?? get().ifcDataStore;
  dataStore?.entities?.setTypeOverride?.(entityId, newType);
}

/**
 * Clear a model's view and every EntityTable override its retypes wrote.
 * Resets the whole table rather than replaying the view's retypes: a deleted
 * created entity's retype moves into the view's private stash, where the view
 * can no longer name it, yet its override stays on the table.
 */
export function clearViewAndTypeOverrides(get: Get, modelId: string): void {
  const view = get().mutationViews.get(modelId);
  if (!view) return;
  view.clear();
  forgetReverted(view);
  // Only this model's own table: a whole-table reset must never reach another
  // loaded model's table through `syncTypeOverride`'s legacy fallback.
  authoredDataStore(get(), modelId)?.entities?.clearTypeOverrides?.();
}

/**
 * Whole-set mutations are replayed from their `setOverlay` snapshots, the
 * first branch of both handlers; every other type has its own branch. Only a
 * whole-set record WITHOUT snapshots can fall through to here (one built by
 * hand rather than by `MutablePropertyView`), and the parameter type makes a
 * new `MutationType` with no undo / redo branch a compile error (#5965). The
 * user is told, so a step that changed nothing never reads as one that worked.
 */
function reportUnreplayable(
  direction: 'undo' | 'redo',
  type: 'DETACH_PROPERTY_SET' | 'DETACH_QUANTITY_SET' | 'CREATE_PROPERTY_SET' | 'DELETE_PROPERTY_SET' | 'DELETE_QUANTITY' | 'DELETE_QUANTITY_SET',
  entityId: number,
): void {
  console.warn(`${direction}: ${type} on #${entityId} carries no set snapshot; the view was left unchanged`);
  toast.error(translate(direction === 'undo' ? 'notices.edit.undoNotPossible' : 'notices.edit.redoNotPossible'));
}

/** A point, profile, placement or shape an add wrote has no GlobalId and no mesh, a relationship has a GlobalId and
 * no mesh: spare them the search through all meshes. */
const mayHaveMesh = (added: NewEntity | null): boolean =>
  !added || (!/^IfcRel/i.test(added.type) && getAttributeNamesAcrossSchemas(added.type)[0] === 'GlobalId');

/** Apply the inverse of `mutation` to `view` (one undo step, stacks untouched). A batch passes `stash` to collect the
 * records it takes back and stores them itself in one update: a store update per record is most of the cost. */
export function applyUndoToView(get: Get, set: Set, modelId: string, view: MutablePropertyView, mutation: Mutation, stash?: Map<string, NewEntity>): void {
  if (mutation.type === 'SESSION_EDIT') return; // Its retained domain state follows the Undo head.
  // Apply inverse mutation (skipHistory=true); skip onto a peer-deleted entity (#5223, see mutation-redo-remote-guard.ts)
  if (isTargetTombstoned(view, mutation)) {
    set({ collabGeometryNotice: 'An element was removed by a collaborator. Its local history was skipped.' });
    return;
  }
  if (replayRoomRecord(get, set, modelId, view, mutation, 'undo')) return;
  recordReplay(view, mutation, 'undo');
  if (mutation.setOverlay) {
    // A whole-set edit carries its set's overlay rows from right before (#5965).
    view.restoreSetOverlay(mutation.setOverlay.before);
  } else if (mutation.type === 'UPDATE_PROPERTY' || mutation.type === 'CREATE_PROPERTY') {
    // Decide by mutation TYPE, not by `oldValue === null`: a property can have
    // a null (unset) value yet still have existed before the edit (an unset
    // Boolean). Undoing a CREATE removes the property; undoing an UPDATE
    // restores its prior value — which may legitimately be null/unset (#1107).
    if (mutation.type === 'CREATE_PROPERTY' && mutation.psetName && mutation.propName) {
      view.deleteProperty(mutation.entityId, mutation.psetName, mutation.propName, true);
    } else if (mutation.psetName && mutation.propName && mutation.oldValue !== undefined) {
      view.setProperty(
        mutation.entityId,
        mutation.psetName,
        mutation.propName,
        mutation.oldValue,
        mutation.valueType,
        undefined,
        true, // skipHistory
        mutation.oldDataType,
      );
    }
  } else if (mutation.type === 'DELETE_PROPERTY') {
    if (mutation.psetName && mutation.propName && mutation.oldValue !== undefined) {
      // The delete recorded the row's types and unit, so the property returns as it was, not as text.
      view.setProperty(
        mutation.entityId,
        mutation.psetName,
        mutation.propName,
        mutation.oldValue,
        mutation.valueType,
        mutation.unit,
        true, // skipHistory
        mutation.dataType,
      );
    }
  } else if (mutation.type === 'CREATE_QUANTITY') {
    // Undo creation: remove the quantity mutation
    view.removeQuantityMutation(mutation.entityId, mutation.psetName!, mutation.propName);
    // A rebuilt model of a shared room has the quantity itself (#14874): it was not there before, so it goes.
    if (mutation.propName) view.deleteQuantity(mutation.entityId, mutation.psetName!, mutation.propName, true);
  } else if (mutation.type === 'UPDATE_QUANTITY') {
    replayQuantityMutation(view, mutation, 'undo', true);
  } else if (mutation.type === 'UPDATE_ATTRIBUTE') {
    if (mutation.attributeName) {
      if (mutation.oldValue !== undefined && mutation.oldValue !== null) {
        view.setAttribute(mutation.entityId, mutation.attributeName, String(mutation.oldValue), undefined, true);
      } else {
        view.removeAttributeMutation(mutation.entityId, mutation.attributeName);
      }
    }
  } else if (mutation.type === 'UPDATE_POSITIONAL_ATTRIBUTE') {
    // Positional attrs encode their index in `@N` since the existing
    // Mutation shape has no dedicated field for it.
    const index = positionalIndex(mutation.attributeName);
    if (index !== null) {
      // A slot that had been cleared goes back to cleared, not to the value the file gives it.
      if ((mutation.oldValue === null || mutation.oldValue === undefined) && !mutation.oldValueCleared) {
        view.removePositionalMutation(mutation.entityId, index);
      } else {
        view.setPositionalAttribute(mutation.entityId, index, (mutation.oldValue ?? null) as IfcAttributeValue, true);
      }
    }
    // If this mutation carried a mesh translation (gizmo / numeric
    // move), reverse it so the rendered mesh follows the undo.
    const meshMove = get().mutationMeshTranslations.get(mutation.id);
    if (meshMove) {
      get().setPendingMeshTranslations(
        new Map([[meshMove.globalId, [
          -meshMove.rendererDelta[0],
          -meshMove.rendererDelta[1],
          -meshMove.rendererDelta[2],
        ]]]),
      );
    }
  } else if (mutation.type === 'CREATE_ENTITY') {
    // Undo of a create: stash the NewEntity payload so a subsequent redo
    // can restore it. Without this, redo finds an empty stash and becomes
    // a no-op for the create-then-undo-then-redo path.
    const overlay = view.getNewEntity(mutation.entityId);
    if (overlay && stash) stash.set(`${modelId}:${mutation.entityId}`, overlay);
    else if (overlay) {
      set((s) => {
        const next = new Map(s.removedNewEntities);
        next.set(`${modelId}:${mutation.entityId}`, overlay);
        return { removedNewEntities: next };
      });
    }
    syncAuthoredTreeEntry(get(), modelId, mutation.entityId, overlay, false);
    // The view's `deleteEntity` returns false if it's already gone, which
    // is fine for redo to re-establish.
    view.deleteEntity(mutation.entityId);
    // The local half is finished even if the room cannot follow; the replay then takes both back (#14700).
    try { get().mirrorEntityRemove(modelId, mutation.entityId); }
    finally {
      // Also remove the created mesh from the scene + geometryResult (#4925).
      if (mayHaveMesh(overlay)) stashAndPruneEntityMesh(get, set, modelId, mutation.entityId);
    }
  } else if (mutation.type === 'DELETE_ENTITY') {
    // Restore a source tombstone or replay an overlay-only entity.
    const stashKey = `${modelId}:${mutation.entityId}`;
    const stashed = get().removedNewEntities.get(stashKey);
    const meshes = get().removedMeshes.get(stashKey)?.meshes;
    if (stashed) view.restoreNewEntity(stashed);
    else view.restoreFromTombstone(mutation.entityId);
    try {
      if (!stashed) mirrorSourceEntityRestore(get(), modelId, mutation.entityId, meshes ?? []);
      else if (roomSlotFor(get(), modelId)) mirrorCreateEntityRedo(get(), modelId, stashed, meshes);
    } finally {
      if (stashed) syncAuthoredTreeEntry(get(), modelId, mutation.entityId, stashed, true);
      // Re-insert the mesh removeEntity stashed when it pruned geometryResult (#4925).
      restoreStashedEntityMesh(get, set, modelId, mutation.entityId);
      // Also un-hide — covers the (no-mesh) fallback path in removeEntity.
      const cross: Partial<ViewerState> = get(); // a store of this slice alone has no visibility actions
      if (cross.toGlobalId && cross.showEntity) cross.showEntity(cross.toGlobalId(modelId, mutation.entityId));
    }
  } else if (mutation.type === 'UPDATE_ENTITY_TYPE') {
    // `oldValue` is the class right before this retype: restore it when an
    // earlier retype is still on the stack, otherwise drop the intent to
    // revert the entity to its original class entirely.
    const prevType = mutation.oldValue;
    if (prevType != null && prevType !== '') {
      view.setEntityType(mutation.entityId, String(prevType), undefined, undefined, true);
    } else {
      view.removeTypeMutation(mutation.entityId);
    }
    syncTypeOverride(get, modelId, mutation.entityId);
  } else {
    reportUnreplayable('undo', mutation.type, mutation.entityId);
  }
  mirrorSentSlot(get(), modelId, view, mutation);
  mirrorHistoryStep(get, set, modelId, mutation, 'undo');
}

/** Re-apply `mutation` to `view` (one redo step, stacks untouched). */
export function applyRedoToView(get: Get, set: Set, modelId: string, view: MutablePropertyView, mutation: Mutation): void {
  if (mutation.type === 'SESSION_EDIT') return; // Revisit the retained domain state at the Redo head.
  // Re-apply mutation (skipHistory=true); same tombstone guard as undo() (#5223)
  if (isTargetTombstoned(view, mutation)) {
    set({ collabGeometryNotice: 'An element was removed by a collaborator. Its local history was skipped.' });
    return;
  }
  if (replayRoomRecord(get, set, modelId, view, mutation, 'redo')) return;
  recordReplay(view, mutation, 'redo');
  if (mutation.setOverlay) {
    // ...and from right after, so redo lands the edit exactly again (#5965).
    view.restoreSetOverlay(mutation.setOverlay.after);
  } else if (mutation.type === 'UPDATE_PROPERTY' || mutation.type === 'CREATE_PROPERTY') {
    if (mutation.psetName && mutation.propName && mutation.newValue !== undefined) {
      view.setProperty(
        mutation.entityId,
        mutation.psetName,
        mutation.propName,
        mutation.newValue,
        mutation.valueType,
        undefined,
        true, // skipHistory
        mutation.dataType,
      );
    }
  } else if (mutation.type === 'DELETE_PROPERTY') {
    if (mutation.psetName && mutation.propName) {
      view.deleteProperty(mutation.entityId, mutation.psetName, mutation.propName, true);
    }
  } else if (mutation.type === 'CREATE_QUANTITY' || mutation.type === 'UPDATE_QUANTITY') {
    replayQuantityMutation(view, mutation, 'redo', true);
  } else if (mutation.type === 'UPDATE_ATTRIBUTE') {
    if (mutation.attributeName && mutation.newValue !== undefined) {
      // As the forward edit wrote it: a null is the attribute cleared, never the text 'null'.
      const value = mutation.newValue === null ? '$' : String(mutation.newValue);
      view.setAttribute(mutation.entityId, mutation.attributeName, value, undefined, true);
    }
  } else if (mutation.type === 'UPDATE_POSITIONAL_ATTRIBUTE') {
    const index = positionalIndex(mutation.attributeName);
    if (index !== null && mutation.newValue !== undefined) {
      view.setPositionalAttribute(mutation.entityId, index, mutation.newValue as IfcAttributeValue, true);
    }
    // Replay the mesh translation forward so the rendered mesh
    // follows the redo — mirror of the undo reversal above.
    const meshMove = get().mutationMeshTranslations.get(mutation.id);
    if (meshMove) {
      get().setPendingMeshTranslations(
        new Map([[meshMove.globalId, meshMove.rendererDelta]]),
      );
    }
  } else if (mutation.type === 'CREATE_ENTITY') {
    const stashKey = `${modelId}:${mutation.entityId}`;
    const stashed = get().removedNewEntities.get(stashKey);
    // The undo left a part that something else uses; it is there already.
    if (view.hasNewEntity(mutation.entityId)) return;
    if (stashed) view.restoreNewEntity(stashed);
    try {
      if (stashed && roomSlotFor(get(), modelId)) mirrorCreateEntityRedo(get(), modelId, stashed, get().removedMeshes.get(stashKey)?.meshes);
    } finally {
      if (stashed) syncAuthoredTreeEntry(get(), modelId, mutation.entityId, stashed, true);
      // Source-buffer entities have no stash; the editor's deleteEntity
      // call simply re-tombstoned them — which is exactly what we want
      // here? No — for CREATE_ENTITY redo we want the entity to come back.
      // Source-entity creates are not a real path; CREATE_ENTITY in this
      // codebase only ever fires for overlay-added entities. Nothing to
      // do if the stash is empty (means the redo is unreachable).
      // Bring the mesh back too, inverse of the undo handler's stash (#4925).
      restoreStashedEntityMesh(get, set, modelId, mutation.entityId);
    }
  } else if (mutation.type === 'DELETE_ENTITY') {
    // Redo of a delete: tombstone again. For overlay-only entities we
    // first stash the NewEntity (it'll be re-fetched for the next undo).
    const overlay = view.getNewEntity(mutation.entityId);
    if (overlay) {
      set((s) => {
        const next = new Map(s.removedNewEntities);
        next.set(`${modelId}:${mutation.entityId}`, overlay);
        return { removedNewEntities: next };
      });
    }
    syncAuthoredTreeEntry(get(), modelId, mutation.entityId, overlay, false);
    view.deleteEntity(mutation.entityId);
    try { get().mirrorEntityRemove(modelId, mutation.entityId); }
    finally {
      // Drop the mesh back out, inverse of the undo handler's restore (#4925).
      if (mayHaveMesh(overlay)) stashAndPruneEntityMesh(get, set, modelId, mutation.entityId);
      // Re-hide the mesh — symmetric with the menu's delete handler
      // and with the undo path above.
      const cross: Partial<ViewerState> = get(); // a store of this slice alone has no visibility actions
      if (cross.toGlobalId && cross.hideEntity) cross.hideEntity(cross.toGlobalId(modelId, mutation.entityId));
    }
  } else if (mutation.type === 'UPDATE_ENTITY_TYPE') {
    const newType = mutation.entityType ?? (typeof mutation.newValue === 'string' ? mutation.newValue : undefined);
    if (newType) {
      view.setEntityType(mutation.entityId, newType, mutation.predefinedType ?? undefined, undefined, true);
    }
    syncTypeOverride(get, modelId, mutation.entityId);
  } else {
    reportUnreplayable('redo', mutation.type, mutation.entityId);
  }
  mirrorSentSlot(get(), modelId, view, mutation);
  mirrorHistoryStep(get, set, modelId, mutation, 'redo');
}
