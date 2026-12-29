/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The data actions of `mutationSlice`: georeference fields, mutation-view
 * registration and clearing, property / quantity / attribute / class edits,
 * and raw positional STEP writes with their undo batching.
 */

import { registerOverlayView } from './register-overlay-view.js';
import { getLegacySourceMutationView, getModelForRef, isLegacySourceRef, LEGACY_MUTATION_MODEL_IDS } from '@/sdk/adapters/model-compat';
import type { Mutation } from '@ifc-lite/mutations';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { validatePropertyDataType } from '@ifc-lite/export';
import { prepareGeorefWrite } from './georef-write.js';
import { georefEditRefusal } from '@/lib/geo/georef-edit-refusal.js';
import { pruneStashByModel } from './mutation-mesh-stash.js';
import { mirroredSession, propertyBefore, rememberPublishedEdit, sharedSetTypesBefore, sharedTypesBefore } from './mutation-room-history.js';
import { inheritedLocalPropertyDeclaration, mirroredPropertyDataType } from '@/lib/collab/property-type';
import { isGeorefMutation, pruneMutationHistory } from './mutation-history-prune.js';
import { invalidateHistoryPatch } from './mutation-redo-remote-guard.js';
import { hasPendingScheduleEdits } from './pending-outside-view.js';
import { newMutationBatchId, withMutationBatchTags } from './mutation-batch-tags.js';
import { canMutateData, canMutate, mutationRefusal } from '../mutation-permission.js';
import { classLabelPrior } from './class-label-prior.js';
import { syncTypeOverride } from './mutation-history-apply.js';
import { recordMutationBatch } from './mutation-history-replay.js';
import { historyRecorder } from './mutation-held-history.js';
import { dropFromChangeSets, recordHistory } from './mutation-history-record.js';
import { positionalMutations } from './mutation-positional-batch.js';
import { shareQuantities } from './mutation-quantity-room.js';
import {
  applyMapConversionOrigin,
  readMapConversionOrigin,
  recordGeorefFieldOrigin,
  clearGeorefFieldOnUndo,
  type MapConversionField,
  type MapConversionOrigin,
} from './georef-explicit-notes.js';
import { getOrCreateStoreEditor, writeView, type MutationGet, type MutationSet } from './mutationSlice.editor.js';
import type { MutationSlice } from './mutationSlice.types.js';

type DataActions = Pick<MutationSlice,
  | 'editTogether' | 'setGeorefField' | 'setGeorefFields' | 'getGeorefMutations' | 'getMutationView' | 'registerMutationView'
  | 'clearMutationView' | 'setProperty' | 'deleteProperty' | 'createPropertySet' | 'deletePropertySet'
  | 'setQuantity' | 'createQuantitySet' | 'setAttribute' | 'setEntityType' | 'setPositionalAttribute'
  | 'setPositionalAttributesBatch' | 'recordMutationBatch' | 'tagMutationBatch'>;

/** Give the room a set that was made or removed as a whole, and let its undo and redo do the same. */
function sharePropertySet(get: MutationGet, modelId: string, mutation: Mutation, setBefore: ReturnType<typeof sharedSetTypesBefore>): void {
  get().mirrorPropertySet(modelId, mutation.entityId, mutation.psetName!);
  const session = mirroredSession(get(), modelId);
  if (session) rememberPublishedEdit(mutation, session, { setBefore });
}

export const createDataActions = (set: MutationSet, get: MutationGet, { record, editTogether } = historyRecorder(set, get)): DataActions => ({
  editTogether,

  // Georeferencing Mutations
  setGeorefField: (modelId, entity, field, value, oldValue) => {
    return get().setGeorefFields(modelId, entity, [{ field, value, oldValue }]);
  },

  setGeorefFields: (modelId, entity, fields, batch, options) => {
    if (fields.length === 0) return null;
    // Resolves the ids that stand for a store without a model row too: what the file states is read, never assumed (#14848).
    const dataStore = getModelForRef(get(), modelId)?.ifcDataStore;
    const refused = mutationRefusal(get(), modelId) ?? georefEditRefusal(dataStore);
    if (refused) return refused;
    const view = get().getMutationView(modelId) ?? undefined;
    set((state) => {
      const newGeorefMuts = new Map(state.georefMutations);
      const modelMuts = { ...newGeorefMuts.get(modelId) };
      const { written, nextModelMuts, clearOnUndo } = prepareGeorefWrite(
        dataStore, view, modelMuts, entity, fields, options?.keepPlace === true,
      );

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
        if (clearOnUndo(entry)) clearGeorefFieldOnUndo(mutation);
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
    return null;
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
    const inherited = inheritedLocalPropertyDeclaration(view.getPropertyMutation(entityId, psetName, propName), value, valueType, dataType);
    const mutation = view.setProperty(entityId, psetName, propName, value, inherited.valueType, inherited.unit, false, inherited.dataType);
    const effective = session ? propertyBefore(view, entityId, psetName, propName) : undefined;
    const mirroredDataType = mirroredPropertyDataType(inherited.dataType, effective?.dataType, value, inherited.valueType);
    const mirroredType = mirroredDataType !== undefined ? (effective?.type ?? inherited.valueType) : inherited.valueType;

    record(modelId, mutation);
    const inverse = session ? sharedTypesBefore(get(), session, modelId, mutation, previous) : undefined;

    // Mirror into the collab CRDT (no-op without a session, and no-op unless
    // `modelId` is the ROOM's model — the mirror gates itself on the modelId it
    // is handed, so this call site cannot get the subject wrong. See
    // `@/lib/collab/room-model-target`.)
    get().mirrorPropertyEdit(modelId, entityId, psetName, propName, value, mirroredType, mirroredDataType);
    if (session) rememberPublishedEdit(mutation, session, { forward: { type: mirroredType, dataType: mirroredDataType }, inverse });

    return mutation;
  },

  deleteProperty: (modelId, entityId, psetName, propName) => {
    // Shared mutation gate before the local commit — see setProperty.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const mutation = view.deleteProperty(entityId, psetName, propName);
    if (!mutation) return null;

    record(modelId, mutation);
    // The delete recorded the row's types. Its undo gives the room the ones it has until now.
    const session = mirroredSession(get(), modelId), { valueType: type, dataType } = mutation;
    const inverse = session && type !== undefined ? sharedTypesBefore(get(), session, modelId, mutation, { type, dataType }) : undefined;

    // Mirror into the collab CRDT — room model only, gated in the callee. See
    // the note in `setProperty`.
    get().mirrorPropertyDelete(modelId, entityId, psetName, propName);
    if (session) rememberPublishedEdit(mutation, session, inverse && { inverse });

    return mutation;
  },

  createPropertySet: (modelId, entityId, psetName, properties) => {
    // Shared mutation gate before the local commit — see setProperty.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const setBefore = sharedSetTypesBefore(get(), modelId, view, entityId, psetName);
    const mutation = view.createPropertySet(entityId, psetName, properties);

    set((state) => recordHistory(state, modelId, [mutation]));
    sharePropertySet(get, modelId, mutation, setBefore);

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

    const setBefore = sharedSetTypesBefore(get(), modelId, view, entityId, psetName);
    const mutation = view.deletePropertySet(entityId, psetName);

    set((state) => recordHistory(state, modelId, [mutation]));
    sharePropertySet(get, modelId, mutation, setBefore);

    return mutation;
  },

  // Quantity Mutations
  setQuantity: (modelId, entityId, qsetName, quantName, value, quantityType = QuantityType.Count, unit) => {
    // Shared mutation gate before the local commit — see setProperty.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const mutation = view.setQuantity(entityId, qsetName, quantName, value, quantityType, unit);

    record(modelId, mutation);
    shareQuantities(set, get, modelId, mutation);

    return mutation;
  },

  createQuantitySet: (modelId, entityId, qsetName, quantities) => {
    // Shared mutation gate before the local commit — see setProperty.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const mutation = view.createQuantitySet(entityId, qsetName, quantities);

    set((state) => recordHistory(state, modelId, [mutation]));
    shareQuantities(set, get, modelId, mutation);

    return mutation;
  },

  // Attribute Mutations
  setAttribute: (modelId, entityId, attrName, value, oldValue) => {
    // Shared mutation gate before the local commit — see setProperty.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    // An unset prior has no value to restore locally: the undo drops the overlay. So does the undo of an edit over the
    // free text of a class choice, which then shows again (#15380). The room does not have that text.
    const label = classLabelPrior(view, getModelForRef(get(), modelId)?.ifcDataStore, entityId, attrName);
    const prior = label ? label.own : oldValue;
    const mutation = view.setAttribute(entityId, attrName, value, label ? undefined : oldValue ?? undefined);

    record(modelId, mutation);

    // Mirror into the collab CRDT — room model only, gated in the callee. See
    // the note in `setProperty`.
    get().mirrorAttributeEdit(modelId, entityId, attrName, value);
    const session = mirroredSession(get(), modelId);
    if (session) rememberPublishedEdit(mutation, session, prior === undefined ? {} : { attributePrior: prior });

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
    const [mutation] = positionalMutations(editor, modelId, [{ entityId, index, value }]);
    set((state) => recordHistory(state, modelId, [mutation]));
    return mutation;
  },

  setPositionalAttributesBatch: (modelId, updates, continuing) => {
    // Same gate as setPositionalAttribute; one store update for the whole batch.
    if (updates.length === 0 || !canMutate(get(), modelId) || !writeView(get, modelId)) return null;
    const editor = getOrCreateStoreEditor(get, set, modelId);
    return editor ? recordMutationBatch(set, modelId, positionalMutations(editor, modelId, updates), continuing) : null;
  },

  recordMutationBatch: (modelId, mutations, batchId) => recordMutationBatch(set, modelId, mutations, batchId),

  tagMutationBatch: (mutationIds, batchId) => {
    if (mutationIds.length === 0) return;
    set((s) => ({ mutationBatchTags: withMutationBatchTags(s.mutationBatchTags, mutationIds, batchId) }));
  },
});
