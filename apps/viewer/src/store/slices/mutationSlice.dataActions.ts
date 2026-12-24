/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The data actions of `mutationSlice`: georeference fields, mutation-view
 * registration and clearing, property / quantity / attribute / class edits,
 * and raw positional STEP writes with their undo batching.
 */

import { registerOverlayView } from './register-overlay-view.js';
import { getLegacySourceMutationView, isLegacySourceRef, LEGACY_MUTATION_MODEL_IDS } from '@/sdk/adapters/model-compat';
import { SetRenameConflictError, type Mutation } from '@ifc-lite/mutations';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { validatePropertyDataType } from '@ifc-lite/export';
import type { MapConversion } from '@ifc-lite/parser';
import { toast } from '@/components/ui/toast';
import { resolve as translate } from '@/i18n/registry';
import { positionCompletion } from '@/lib/geo/complete-position.js';
import { pruneStashByModel } from './mutation-mesh-stash.js';
import { mirroredSession, propertyBefore, rememberPublishedEdit } from './mutation-room-history.js';
import { isGeorefMutation, pruneMutationHistory } from './mutation-history-prune.js';
import { invalidateHistoryPatch } from './mutation-redo-remote-guard.js';
import { hasPendingScheduleEdits } from './pending-outside-view.js';
import { newMutationBatchId, withMutationBatchTags } from './mutation-batch-tags.js';
import { canMutateData, canMutate } from '../mutation-permission.js';
import { syncTypeOverride } from './mutation-history-apply.js';
import { recordMutationBatch } from './mutation-history-replay.js';
import { dropFromChangeSets, recordHistory } from './mutation-history-record.js';
import { positionalMutations } from './mutation-positional-batch.js';
import {
  applyMapConversionOrigin,
  readMapConversionOrigin,
  recordGeorefFieldOrigin,
  type MapConversionField,
  type MapConversionOrigin,
} from './georef-explicit-notes.js';
import { getOrCreateStoreEditor, writeView, type MutationGet, type MutationSet } from './mutationSlice.editor.js';
import type { GeorefMutationData, MutationSlice } from './mutationSlice.types.js';

type DataActions = Pick<MutationSlice,
  | 'setGeorefField' | 'setGeorefFields' | 'getGeorefMutations' | 'getMutationView' | 'registerMutationView'
  | 'clearMutationView' | 'setProperty' | 'deleteProperty' | 'createPropertySet' | 'deletePropertySet'
  | 'setQuantity' | 'createQuantitySet' | 'setAttribute' | 'setEntityType' | 'setPositionalAttribute'
  | 'setPositionalAttributesBatch' | 'recordMutationBatch' | 'tagMutationBatch'>;

/** Give the room a set that was made or removed as a whole, and let its undo and redo do the same. */
function sharePropertySet(get: MutationGet, modelId: string, mutation: Mutation): void {
  get().mirrorPropertySet(modelId, mutation.entityId, mutation.psetName!);
  const session = mirroredSession(get(), modelId);
  if (session) rememberPublishedEdit(mutation, session);
}

let lastSetRenameConflict: SetRenameConflictError | null = null;
/** Read and clear the last refused set-rename error (so SDK adapters rethrow instead of swallowing null). */
export function consumeLastSetRenameConflict(): SetRenameConflictError | null { const err = lastSetRenameConflict; lastSetRenameConflict = null; return err; }
function reportSetRenameConflict(error: SetRenameConflictError): null {
  lastSetRenameConflict = error;
  toast.error(error.conflicts.map(c => {
    const base = { from: c.before, to: c.after === '' ? '""' : c.after, recordId: String(c.recordId), entityId: String(c.entityId), members: c.members.join(', ') };
    if (c.reason === 'deleted-source' || c.reason === 'deleted-target') return translate('notices.edit.setRenameDeletedSet', { ...base, deleted: c.reason === 'deleted-target' ? c.after : c.before });
    return translate(c.reason === 'pending-on-target' ? 'notices.edit.setRenamePendingTarget' : 'notices.edit.setRenamePendingSource', base);
  }).join(' '));
  return null;
}

export const createDataActions = (set: MutationSet, get: MutationGet): DataActions => ({
  // Georeferencing Mutations
  setGeorefField: (modelId, entity, field, value, oldValue) => {
    get().setGeorefFields(modelId, entity, [{ field, value, oldValue }]);
  },

  setGeorefFields: (modelId, entity, fields, batch) => {
    if (fields.length === 0) return;
    if (!canMutate(get(), modelId)) return;
    set((state) => {
      const newGeorefMuts = new Map(state.georefMutations);
      const modelMuts = { ...newGeorefMuts.get(modelId) };
      const entityMuts = { ...modelMuts[entity] } as Record<string, unknown>;
      for (const entry of fields) {
        entityMuts[entry.field] = entry.value;
      }
      // An edit that leaves the map position incomplete completes it here, in the same undo step (see complete-position.ts).
      type Written = {
        entity: 'projectedCRS' | 'mapConversion';
        field: string;
        value: string | number;
        oldValue?: string | number;
        origin?: MapConversionOrigin | 'preserve';
      };
      const written: Written[] = fields.map((f) => ({
        entity,
        ...f,
        ...(entity === 'mapConversion' ? { origin: f.explicit === false ? ('preserve' as const) : ('explicit' as const) } : {}),
      }));
      const pending = { ...modelMuts, [entity]: entityMuts } as GeorefMutationData;
      const completion = positionCompletion(state.models.get(modelId)?.ifcDataStore, pending, state.mutationViews.get(modelId));
      const conversionMuts = { ...(entity === 'mapConversion' ? entityMuts : modelMuts.mapConversion) } as Record<string, unknown>;
      for (const done of completion) {
        conversionMuts[done.field] = done.value;
        written.push({ entity: 'mapConversion', field: done.field, value: done.value, origin: 'implicit' });
      }
      const nextModelMuts: GeorefMutationData = {
        ...modelMuts,
        [entity]: entityMuts,
        ...(completion.length ? { mapConversion: conversionMuts as Partial<MapConversion> } : {}),
      };

      // Track undo
      const nextMutations: Mutation[] = written.map(entry => {
        const mutation: Mutation = {
          id: `mut_georef_${entry.entity}_${entry.field}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
          type: 'UPDATE_ATTRIBUTE',
          timestamp: Date.now(),
          modelId,
          entityId: 0, // georef entities don't map to a specific element
          attributeName: `georef.${entry.entity}.${entry.field}`,
          oldValue: entry.oldValue,
          newValue: entry.value,
          propName: entry.field,
          psetName: entry.entity,
        };
        if (entry.entity === 'mapConversion' && entry.origin) {
          const mapField = entry.field as MapConversionField;
          const prev = readMapConversionOrigin(nextModelMuts, mapField);
          const next: MapConversionOrigin = entry.origin === 'preserve' ? prev : entry.origin;
          recordGeorefFieldOrigin(mutation, { prev, next });
          applyMapConversionOrigin(nextModelMuts, mapField, next);
        }
        return mutation;
      });
      newGeorefMuts.set(modelId, nextModelMuts);
      // An edit and its completion are one undo step (and one row in the Changes panel).
      const batchId = batch ?? (nextMutations.length > 1 ? newMutationBatchId() : null);
      return {
        georefMutations: newGeorefMuts, ...recordHistory(state, modelId, nextMutations),
        ...(batchId ? { mutationBatchTags: withMutationBatchTags(state.mutationBatchTags, nextMutations.map((m) => m.id), batchId) } : {}),
      };
    });
  },

  getGeorefMutations: (modelId) => {
    return get().georefMutations.get(modelId);
  },

  // Mutation View Management
  getMutationView: (modelId) => {
    const state = get();
    const view = isLegacySourceRef(state, modelId)
      ? getLegacySourceMutationView(state)
      : state.mutationViews.get(modelId);
    return view ?? null;
  },

  registerMutationView: (modelId, view) => set(state => registerOverlayView(state, modelId, view)),

  clearMutationView: (modelIds, options) => {
    set((initial) => {
      const mutationViews = new Map(initial.mutationViews), storeEditors = new Map(initial.storeEditors);
      const dirtyModels = new Set(initial.dirtyModels);
      const retainGeoref = options?.keepGeoref === true;
      const georefMutations = retainGeoref ? initial.georefMutations : new Map(initial.georefMutations);
      let removedNewEntities = initial.removedNewEntities, removedMeshes = initial.removedMeshes;
      let history = { undoStacks: initial.undoStacks, redoStacks: initial.redoStacks,
        mutationBatchTags: initial.mutationBatchTags, mutationMeshTranslations: initial.mutationMeshTranslations };
      const discarded: Mutation[] = [];
      const requestedIds = typeof modelIds === 'string' ? [modelIds] : modelIds;
      const clearedIds = new Set(requestedIds.flatMap(modelId =>
        isLegacySourceRef(initial, modelId)
          ? LEGACY_MUTATION_MODEL_IDS.filter(id => isLegacySourceRef(initial, id)) : [modelId]));
      for (const modelId of clearedIds) {
        const undo = history.undoStacks.get(modelId) ?? [], redo = history.redoStacks.get(modelId) ?? [];
        const keepGeoref = retainGeoref && [...undo, ...redo].some(isGeorefMutation);
        // What still makes the model unsaved without its view: a pending georeference
        // value, or the schedule it owns (generated tasks or edits).
        const stillUnsaved = hasPendingScheduleEdits(initial, modelId)
          || (retainGeoref && initial.georefMutations.has(modelId));
        mutationViews.delete(modelId);
        if (!retainGeoref) georefMutations.delete(modelId);
        storeEditors.delete(modelId);
        if (!stillUnsaved) dirtyModels.delete(modelId);
        removedNewEntities = pruneStashByModel(removedNewEntities, modelId);
        removedMeshes = pruneStashByModel(removedMeshes, modelId);
        for (const mutation of undo) if (!(keepGeoref && isGeorefMutation(mutation))) discarded.push(mutation);
        if (keepGeoref) {
          // Drops only the view's entries and their tags; georef entries keep theirs.
          const { collabGeometryNotice: _notice, ...kept } = invalidateHistoryPatch(history.undoStacks, history.redoStacks,
            history.mutationBatchTags, history.mutationMeshTranslations, modelId, (m) => !isGeorefMutation(m));
          history = { ...history, ...kept };
        } else {
          history = pruneMutationHistory(modelId, history.undoStacks, history.redoStacks,
            history.mutationBatchTags, history.mutationMeshTranslations);
        }
      }
      return { mutationViews, storeEditors, dirtyModels, georefMutations, removedNewEntities, removedMeshes, ...history,
        ...dropFromChangeSets(initial, discarded) };
    });
  },

  // Property Mutations
  setProperty: (modelId, entityId, psetName, propName, value, valueType = PropertyValueType.String, dataType) => {
    // Apply the shared edit-mode, role, and model gate before touching the
    // overlay, undo/redo, dirty state, or collaboration mirror (#5901).
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    if (dataType !== undefined) {
      if (value !== null && typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw new Error('Explicit property declarations require a scalar value');
      const declaration = validatePropertyDataType(value, dataType);
      dataType = declaration.dataType;
      valueType = declaration.valueType;
    }
    const session = mirroredSession(get(), modelId), previous = session ? propertyBefore(view, entityId, psetName, propName) : undefined;
    const mutation = view.setProperty(entityId, psetName, propName, value, valueType, undefined, false, dataType);

    set((state) => recordHistory(state, modelId, [mutation]));

    // Mirror into the collab CRDT (no-op without a session, and no-op unless
    // `modelId` is the ROOM's model — the mirror gates itself on the modelId it
    // is handed, so this call site cannot get the subject wrong. See
    // `@/lib/collab/room-model-target`.)
    get().mirrorPropertyEdit(modelId, entityId, psetName, propName, value, valueType, dataType);
    if (session) rememberPublishedEdit(mutation, session, { forward: { type: valueType, dataType }, inverse: previous });

    return mutation;
  },

  deleteProperty: (modelId, entityId, psetName, propName) => {
    // Shared mutation gate before the local commit — see setProperty.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const mutation = view.deleteProperty(entityId, psetName, propName);
    if (!mutation) return null;

    set((state) => recordHistory(state, modelId, [mutation]));

    // Mirror into the collab CRDT — room model only, gated in the callee. See
    // the note in `setProperty`.
    get().mirrorPropertyDelete(modelId, entityId, psetName, propName);
    // The delete recorded the row's types, which its undo restores here and in the room.
    const session = mirroredSession(get(), modelId);
    if (session) rememberPublishedEdit(mutation, session, mutation.valueType === undefined ? {} : { inverse: { type: mutation.valueType, dataType: mutation.dataType } });

    return mutation;
  },

  createPropertySet: (modelId, entityId, psetName, properties) => {
    // Shared mutation gate before the local commit — see setProperty.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const mutation = view.createPropertySet(entityId, psetName, properties);

    set((state) => recordHistory(state, modelId, [mutation]));
    sharePropertySet(get, modelId, mutation);

    return mutation;
  },

  deletePropertySet: (modelId, entityId, psetName) => {
    // Shared mutation gate before the local commit — see setProperty. Removing a
    // pset is no less of a write than creating one, and this arm was the one
    // `createPropertySet` and `deleteProperty` were both given the gate and
    // this one was not.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const mutation = view.deletePropertySet(entityId, psetName);

    set((state) => recordHistory(state, modelId, [mutation]));
    sharePropertySet(get, modelId, mutation);

    return mutation;
  },

  // Quantity Mutations
  setQuantity: (modelId, entityId, qsetName, quantName, value, quantityType = QuantityType.Count, unit) => {
    // Same gate as setProperty/setAttribute/createPropertySet, for the reason
    // spelled out there: a viewer-role user must not accumulate local-only
    // edits that silently never reach the room. This was missing here, so a
    // read-only participant's quantity edits committed locally, marked the
    // model dirty and entered their undo stack.
    //
    // NOTE the sync half of that comment is NOT yet true for quantities even
    // for an editor: there is no `mirrorQuantityEdit`, and `attachRemoteApply`
    // has no `quantities` arm, so a quantity edit still reaches no peer. That
    // is a separate, larger gap — see the tests below and the PR discussion.
    // Gating here at least stops an unauthorised writer, and stops the local
    // state diverging further than it already does.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const mutation = view.setQuantity(entityId, qsetName, quantName, value, quantityType, unit);

    set((state) => recordHistory(state, modelId, [mutation]));

    return mutation;
  },

  createQuantitySet: (modelId, entityId, qsetName, quantities) => {
    // See setQuantity above — same omission, same reason.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const mutation = view.createQuantitySet(entityId, qsetName, quantities);

    set((state) => recordHistory(state, modelId, [mutation]));

    return mutation;
  },

  // Attribute Mutations
  setAttribute: (modelId, entityId, attrName, value, oldValue) => {
    // Shared mutation gate before the local commit — see setProperty.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    // An unset prior has no value to restore locally: the undo drops the overlay.
    lastSetRenameConflict = null;
    let mutation: Mutation;
    try {
      mutation = view.setAttribute(entityId, attrName, value, oldValue ?? undefined);
    } catch (error) {
      if (error instanceof SetRenameConflictError) return reportSetRenameConflict(error);
      throw error;
    }

    set((state) => recordHistory(state, modelId, [mutation]));

    // Mirror into the collab CRDT — room model only, gated in the callee. See
    // the note in `setProperty`.
    get().mirrorAttributeEdit(modelId, entityId, attrName, value);
    const session = mirroredSession(get(), modelId);
    if (session) rememberPublishedEdit(mutation, session, oldValue === undefined ? {} : { attributePrior: oldValue });

    return mutation;
  },

  // Entity retype (reassign class)
  setEntityType: (modelId, entityId, newType, predefinedType) => {
    // Shared mutation gate before the local commit — see setProperty. Reclassing an
    // entity is an attribute write like any other, and `setAttribute` is gated.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    let mutation: Mutation | null = null;
    try {
      mutation = view.setEntityType(entityId, newType, predefinedType ?? null);
    } catch (err) {
      // Invalid class keyword — surface nothing rather than crash the store.
      // The dialog validates before calling, so this only guards stray callers;
      // log it so a programmatic bad value isn't swallowed silently.
      console.warn(`setEntityType(#${entityId} → "${newType}") rejected:`, err);
      return null;
    }

    // Reflect the new class live (inspector, hover, tree on rebuild).
    syncTypeOverride(get, modelId, entityId);

    set((state) => recordHistory(state, modelId, [mutation!]));

    return mutation;
  },

  // Store-Level Mutations
  setPositionalAttribute: (modelId, entityId, index, value) => {
    // Shared mutation gate before the local commit — see setProperty. This is the
    // rawest write in the slice (a direct STEP slot overwrite); every named
    // mutation above it is gated, so leaving this one open gated nothing.
    if (!canMutate(get(), modelId)) return null;
    const view = writeView(get, modelId);
    if (!view) return null;

    const editor = getOrCreateStoreEditor(get, set, modelId);
    if (!editor) return null;

    // Capture prior overlay value (if any) for undo. We can't recover the
    // base STEP value from here without parsing the source — that's the
    // RawStepRow's job — so undo of "first override" simply removes the
    // override, falling back to the original buffer value.
    let mutation: Mutation;
    try {
      [mutation] = positionalMutations(editor, modelId, [{ entityId, index, value }]);
    } catch (error) {
      if (error instanceof SetRenameConflictError) return reportSetRenameConflict(error);
      throw error;
    }
    set((state) => recordHistory(state, modelId, [mutation]));
    return mutation;
  },

  setPositionalAttributesBatch: (modelId, updates, continuing) => {
    // Same gate as setPositionalAttribute; one store update for the whole batch.
    const view = updates.length > 0 && canMutate(get(), modelId) ? writeView(get, modelId) : null;
    if (!view) return null;
    const editor = getOrCreateStoreEditor(get, set, modelId);
    if (!editor) return null;
    try {
      const renames = updates.filter(u => u.index === 2).map(u => ({ entityId: u.entityId, attr: '@2' as const, value: u.value }));
      if (renames.length > 0) view.validateSetRenames(renames);
      return recordMutationBatch(set, modelId, positionalMutations(editor, modelId, updates), continuing);
    } catch (error) {
      if (error instanceof SetRenameConflictError) return reportSetRenameConflict(error);
      throw error;
    }
  },

  recordMutationBatch: (modelId, mutations, batchId) => recordMutationBatch(set, modelId, mutations, batchId),

  tagMutationBatch: (mutationIds, batchId) => {
    if (mutationIds.length === 0) return;
    set((s) => ({ mutationBatchTags: withMutationBatchTags(s.mutationBatchTags, mutationIds, batchId) }));
  },
});
