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
import {
  replayPropertyMutation, replayQuantityMutation, type MutablePropertyView, type IfcAttributeValue, type Mutation, type NewEntity,
} from '@ifc-lite/mutations';
import { getAttributeNamesAcrossSchemas } from '@ifc-lite/parser';
import type { ViewerState } from '../index.js';
import { toGlobalIdFromModels } from '../globalId.js';
import { authoredDataStore, syncAuthoredTreeEntry } from './authoredTreeEntry.js';
import { mirrorCreateEntityRedo, mirrorSourceEntityRestore } from './mutation-cost-undo.js';
import { mayBeDrawn, stashAndPruneEntityMesh, restoreStashedEntityMesh, type RedoDeletionMeshItem } from './mutation-mesh-stash.js';
import { readEffectiveEntity } from '@/lib/effective-entity';
import { restoreHistoryOverlay, undoPropertyEdit } from './mutation-property-undo.js';
import { deleteQuantityAgain, replayedRecord } from './mutation-quantity-alone.js';
import { isTargetTombstoned } from './mutation-redo-remote-guard.js';
import { moveElementMeshes } from '@/lib/model-placement/move-element';
import { forgetReverted } from './mutation-inverse-registry.js';
import { restoreHostedPath } from '@/lib/collab/room-hosted';
import { collabNotice } from '@/lib/collab/collab-notices.js';
import { roomSlotFor } from '@/lib/collab/room-model-target.js';
import { toast } from '@/components/ui/toast';
import { isUnmirroredMutation, mirrorHistoryStep } from './mutation-room-history.js';
import { replayElementStep } from './mutation-room-element-replay.js';
import { replayRoomMove } from './mutation-room-move.js';
import { isWaiting } from './mutation-room-waiting-steps.js';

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

/** The step of a sent deletion in a rebuilt model, or of one beside a peer's change, names the quantity itself, so that it leaves the rest of the set alone (#14874). */
const deletesOneQuantity = ({ type, propName, oldValue, oldQuantityType }: Mutation): boolean =>
  type === 'DELETE_QUANTITY' && propName !== undefined && typeof oldValue === 'number' && oldQuantityType !== undefined;

/** A point, profile, placement or shape an add wrote has no GlobalId and no mesh, a relationship has a GlobalId and
 * no mesh: spare them the search through all meshes. */
const mayHaveMesh = (added: NewEntity | null): boolean =>
  !added || (!/^IfcRel/i.test(added.type) && getAttributeNamesAcrossSchemas(added.type)[0] === 'GlobalId');

/** The steps a rebuilt shared model has for what the room holds (#14874). False for one that the view replays. */
function replaysInRoom(get: Get, set: Set, modelId: string, view: MutablePropertyView, mutation: Mutation, direction: 'undo' | 'redo'): boolean {
  if (mutation.type === 'SESSION_EDIT') {
    replayRoomMove(get, set, modelId, mutation, direction);
    replayElementStep(get, set, modelId, mutation, direction, {
      takeOut: (deletion) => applyRedoToView(get, set, modelId, view, deletion),
      putBack: (deletion) => applyUndoToView(get, set, modelId, view, deletion),
    });
  } else if (isWaiting(get(), mutation)) set({ collabGeometryNotice: collabNotice.stepGone(direction) });
  else return false;
  return true;
}

/** Apply the inverse of `mutation` to `view` (one undo step, stacks untouched). A batch passes `stash` to collect the
 * records it takes back and stores them itself in one update: a store update per record is most of the cost. */
export function applyUndoToView(get: Get, set: Set, modelId: string, view: MutablePropertyView, mutation: Mutation, stash?: Map<string, NewEntity>): void {
  if (replaysInRoom(get, set, modelId, view, mutation, 'undo')) return; // Other retained domain state follows the Undo head.
  // Apply inverse mutation (skipHistory=true); skip onto a peer-deleted entity (#5223, see mutation-redo-remote-guard.ts)
  if (isTargetTombstoned(view, mutation)) {
    set({ collabGeometryNotice: translate('notices.collab.historySkipped') });
    return;
  }
  // Named for the view's journal, which then need not find out what is undone or redone (#14640).
  const record = replayedRecord(mutation);
  view.replayRecord(record, 'undo', () => writeUndo(get, set, modelId, view, record, stash));
  mirrorHistoryStep(get, set, modelId, mutation, 'undo');
}

/** Restore both edit slots. Older records only stored the previous class, so
 * replay this element's earlier choices in journal order, ignoring undone edits. */
function undoClassChoice(view: MutablePropertyView, row: Mutation): boolean {
  const id = row.entityId, before = row.predefinedBefore;
  const earlier = before ? [] : view.getMutationsForEntity(id);
  const at = before ? 0 : earlier.findIndex(edit => edit.id === row.id);
  if (at < 0) return false;
  view.removeTypeMutation(id);
  if (before?.type) view.setEntityType(id, before.type.newType, before.type.predefinedType, before.type.oldType, true);
  // Also what the way back through the first class carried there from another slot (#15380).
  view.removeAttributeMutation(id, 'PredefinedType');
  if (before?.named) view.setAttribute(id, 'PredefinedType', before.named.value, before.named.oldValue, true);
  if (before?.positional) view.setPositionalAttribute(id, before.positional.index, before.positional.value, true);
  const displaced = row.displacedAttribute;
  if (displaced && 'index' in displaced) view.setPositionalAttribute(id, displaced.index, displaced.value, true);
  for (const edit of earlier.slice(0, at)) {
    if (edit.undone) continue;
    if (edit.type === 'UPDATE_ENTITY_TYPE' && edit.entityType) {
      view.setEntityType(id, edit.entityType, edit.predefinedType, typeof edit.oldValue === 'string' ? edit.oldValue : undefined, true);
    } else if (edit.type === 'UPDATE_ATTRIBUTE' && edit.attributeName === 'PredefinedType' && typeof edit.newValue === 'string') {
      view.setAttribute(id, 'PredefinedType', edit.newValue, undefined, true);
    }
  }
  // An edit can name the value it replaced though no other edit wrote it (#15337).
  if (row.type === 'UPDATE_ATTRIBUTE' && typeof row.oldValue === 'string' && !displaced
    && !(row.oldFromFile && row.oldValue.trim() === '$')
    && !view.getEntityTypeMutation(id)?.predefinedType
    && !view.getAttributeMutationsForEntity(id).some(({ name }) => name === 'PredefinedType')) {
    view.setAttribute(id, 'PredefinedType', row.oldValue, undefined, true);
  }
  return true;
}

function writeUndo(get: Get, set: Set, modelId: string, view: MutablePropertyView, mutation: Mutation, stash?: Map<string, NewEntity>): void {
  if (mutation.setOverlay) {
    // A whole-set edit carries its set's overlay rows from right before (#5965).
    restoreHistoryOverlay(view, mutation.setOverlay.before, mutation.propName);
  } else if (mutation.type === 'CREATE_PROPERTY' || mutation.type === 'UPDATE_PROPERTY' || mutation.type === 'DELETE_PROPERTY') {
    undoPropertyEdit(view, mutation);
  } else if (mutation.type === 'CREATE_QUANTITY' && !mutation.propName) {
    // A whole set from a record without a snapshot.
    view.removeQuantityMutation(mutation.entityId, mutation.psetName!);
  } else if (mutation.type === 'CREATE_QUANTITY' || mutation.type === 'UPDATE_QUANTITY' || deletesOneQuantity(mutation)) {
    replayQuantityMutation(view, mutation, 'undo', true);
  } else if ((mutation.type === 'UPDATE_ENTITY_TYPE' || (mutation.type === 'UPDATE_ATTRIBUTE' && mutation.attributeName === 'PredefinedType'))
    && undoClassChoice(view, mutation)) {
    if (mutation.type === 'UPDATE_ENTITY_TYPE') syncTypeOverride(get, modelId, mutation.entityId);
  } else if (mutation.type === 'UPDATE_ATTRIBUTE') {
    if (mutation.attributeName) {
      const displaced = mutation.displacedAttribute;
      if (displaced && 'index' in displaced) {
        view.setPositionalAttribute(mutation.entityId, displaced.index, displaced.value, true);
      } else if (
        mutation.oldValue === undefined
        || mutation.oldValue === null
        || (mutation.oldFromFile && typeof mutation.oldValue === 'string' && mutation.oldValue.trim() === '$')
      ) {
        view.removeAttributeMutation(mutation.entityId, mutation.attributeName);
      } else {
        view.setAttribute(mutation.entityId, mutation.attributeName, String(mutation.oldValue), undefined, true);
      }
    }
  } else if (mutation.type === 'UPDATE_POSITIONAL_ATTRIBUTE') {
    // Positional attrs encode their index in `@N` since the existing
    // Mutation shape has no dedicated field for it.
    const index = positionalIndex(mutation.attributeName);
    if (index !== null) {
      // A slot that had been cleared goes back to cleared, not to the value the file gives it.
      const displaced = mutation.displacedAttribute;
      if (displaced && 'name' in displaced) {
        view.setAttribute(mutation.entityId, displaced.name, displaced.value, displaced.oldValue, true);
      } else if ((mutation.oldValue === null || mutation.oldValue === undefined) && !mutation.oldValueCleared) {
        view.removePositionalMutation(mutation.entityId, index);
      } else {
        view.setPositionalAttribute(mutation.entityId, index, (mutation.oldValue ?? null) as IfcAttributeValue, true);
      }
      if (mutation.predefinedBefore?.type) {
        const { newType, predefinedType, oldType } = mutation.predefinedBefore.type;
        view.setEntityType(mutation.entityId, newType, predefinedType, oldType, true);
      }
    }
    // If this mutation carried a mesh translation (gizmo / numeric
    // move), reverse it so the rendered mesh follows the undo.
    const meshMove = get().mutationMeshTranslations.get(mutation.id);
    if (meshMove) {
      const [x, y, z] = meshMove.rendererDelta;
      moveElementMeshes(get(), modelId, [meshMove.globalId, ...(meshMove.extraGlobalIds ?? [])], [-x, -y, -z]);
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
    try { if (!isUnmirroredMutation(mutation)) get().mirrorEntityRemove(modelId, mutation.entityId); }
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
      if (sharesReplay(get(), modelId)) {
        if (stashed) mirrorCreateEntityRedo(get(), modelId, stashed, meshes);
        else mirrorSourceEntityRestore(get(), modelId, mutation.entityId, meshes ?? []);
      }
    } finally {
      if (stashed) syncAuthoredTreeEntry(get(), modelId, mutation.entityId, stashed, true);
      // Re-insert the mesh removeEntity stashed when it pruned geometryResult (#4925).
      restoreStashedEntityMesh(get, set, modelId, mutation.entityId);
      // Also un-hide — covers the (no-mesh) fallback path in removeEntity.
      const cross: Partial<ViewerState> = get(); // a store of this slice alone has no visibility actions
      if (cross.toGlobalId && cross.showEntity) {
        const dataStore = authoredDataStore(get(), modelId);
        const entity = dataStore && readEffectiveEntity(dataStore, mutation.entityId, view);
        // A record that is never drawn (the Axis a join replaced) may have no published id, and asking for one throws.
        // Its own deletion can still have hidden it, under the plain id (`completeEntityRemoval`).
        const drawn = !entity || mayBeDrawn(entity);
        cross.showEntity(drawn ? cross.toGlobalId(modelId, mutation.entityId) : toGlobalIdFromModels(get().models, modelId, mutation.entityId));
      }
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
  } else if (mutation.type !== 'SESSION_EDIT') {
    reportUnreplayable('undo', mutation.type, mutation.entityId);
  }
}

/** Whether an element that comes back goes to the room too. Someone who can no longer edit undoes and redoes here only. */
const sharesReplay = (state: ViewerState, modelId: string): boolean => Boolean(roomSlotFor(state, modelId)) && state.canCollabEdit();

/** Re-apply `mutation` to `view` (one redo step, stacks untouched). A batch passes `redoBatch` so overlay stashing and
 * mesh pruning/hiding run in one pass rather than scanning all meshes per deleted record. */
export function applyRedoToView(
  get: Get, set: Set, modelId: string, view: MutablePropertyView, mutation: Mutation,
  redoBatch?: { stash: Map<string, NewEntity>; deletions: RedoDeletionMeshItem[] },
): void {
  if (replaysInRoom(get, set, modelId, view, mutation, 'redo')) return; // Revisit other retained domain state at the Redo head.
  // Re-apply mutation (skipHistory=true); same tombstone guard as undo() (#5223)
  if (isTargetTombstoned(view, mutation)) {
    set({ collabGeometryNotice: translate('notices.collab.historySkipped') });
    return;
  }
  // Named for the view's journal, which then need not find out what is undone or redone (#14640).
  const record = replayedRecord(mutation);
  view.replayRecord(record, 'redo', () => writeRedo(get, set, modelId, view, record, redoBatch));
  mirrorHistoryStep(get, set, modelId, mutation, 'redo');
}

function writeRedo(
  get: Get, set: Set, modelId: string, view: MutablePropertyView, mutation: Mutation,
  redoBatch?: { stash: Map<string, NewEntity>; deletions: RedoDeletionMeshItem[] },
): void {
  if (mutation.setOverlay) {
    // ...and from right after, so redo lands the edit exactly again (#5965).
    restoreHistoryOverlay(view, mutation.setOverlay.after, mutation.propName);
  } else if (mutation.type === 'CREATE_PROPERTY' || mutation.type === 'UPDATE_PROPERTY' || mutation.type === 'DELETE_PROPERTY') {
    replayPropertyMutation(view, mutation, 'redo', true);
  } else if (mutation.type === 'CREATE_QUANTITY' || mutation.type === 'UPDATE_QUANTITY') {
    replayQuantityMutation(view, mutation, 'redo', true);
  } else if (deletesOneQuantity(mutation)) {
    deleteQuantityAgain(view, mutation.entityId, mutation.psetName!, mutation.propName!);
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
      moveElementMeshes(get(), modelId, [meshMove.globalId, ...(meshMove.extraGlobalIds ?? [])], meshMove.rendererDelta);
    }
  } else if (mutation.type === 'CREATE_ENTITY') {
    const stashKey = `${modelId}:${mutation.entityId}`;
    const stashed = get().removedNewEntities.get(stashKey);
    // The undo left a part that something else uses; it is there already.
    if (view.hasNewEntity(mutation.entityId)) return;
    const store = get().models.get(modelId)?.ifcDataStore;
    // Rebuilt hosted rows have no overlay stash. Local Redo still works after leaving the room.
    const hosted = !stashed && store?.sharedFile && restoreHostedPath(store, mutation);
    if (stashed) view.restoreNewEntity(stashed);
    else if (hosted) view.restoreFromTombstone(mutation.entityId);
    try {
      if (!isUnmirroredMutation(mutation) && sharesReplay(get(), modelId)) {
        const meshes = get().removedMeshes.get(stashKey)?.meshes;
        if (stashed) mirrorCreateEntityRedo(get(), modelId, stashed, meshes);
        else if (hosted) mirrorSourceEntityRestore(get(), modelId, mutation.entityId, meshes ?? []);
      }
    } finally {
      if (stashed) syncAuthoredTreeEntry(get(), modelId, mutation.entityId, stashed, true);
      // Bring the mesh back too, inverse of the undo handler's stash (#4925).
      restoreStashedEntityMesh(get, set, modelId, mutation.entityId);
    }
  } else if (mutation.type === 'DELETE_ENTITY') {
    // Redo of a delete: tombstone again. For overlay-only entities we
    // first stash the NewEntity (it'll be re-fetched for the next undo).
    const overlay = view.getNewEntity(mutation.entityId);
    if (overlay && redoBatch) redoBatch.stash.set(`${modelId}:${mutation.entityId}`, overlay);
    else if (overlay) {
      set((s) => {
        const next = new Map(s.removedNewEntities);
        next.set(`${modelId}:${mutation.entityId}`, overlay);
        return { removedNewEntities: next };
      });
    }
    // Read before the delete below, after which the view no longer answers for it.
    const dataStore = authoredDataStore(get(), modelId);
    const entity = dataStore && readEffectiveEntity(dataStore, mutation.entityId, view);
    syncAuthoredTreeEntry(get(), modelId, mutation.entityId, overlay, false);
    view.deleteEntity(mutation.entityId);
    try { get().mirrorEntityRemove(modelId, mutation.entityId); }
    finally {
      if (redoBatch) {
        redoBatch.deletions.push({ expressId: mutation.entityId, mayHaveMesh: mayHaveMesh(overlay), mayBeDrawn: !entity || mayBeDrawn(entity) });
      } else {
        const gone = mayHaveMesh(overlay) && stashAndPruneEntityMesh(get, set, modelId, mutation.entityId);
        const cross: Partial<ViewerState> = get(); // a store of this slice alone has no visibility actions
        if (!gone && (!entity || mayBeDrawn(entity)) && cross.toGlobalId && cross.hideEntity) {
          cross.hideEntity(cross.toGlobalId(modelId, mutation.entityId));
        }
      }
    }
  } else if (mutation.type === 'UPDATE_ENTITY_TYPE') {
    const newType = mutation.entityType ?? (typeof mutation.newValue === 'string' ? mutation.newValue : undefined);
    if (newType) {
      view.setEntityType(mutation.entityId, newType, mutation.predefinedType ?? undefined, undefined, true);
    }
    syncTypeOverride(get, modelId, mutation.entityId);
  } else if (mutation.type !== 'SESSION_EDIT') {
    reportUnreplayable('redo', mutation.type, mutation.entityId);
  }
}
