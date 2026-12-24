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
import type { Mutation, PropertyValue } from '@ifc-lite/mutations';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { validatePropertyDataType } from '@ifc-lite/export';
import { extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { declaresOnlyCrsInSets, georefCompletion, type GeorefCompletion } from '@/lib/geo/complete-position.js';
import { georefEditRefusal } from '@/lib/geo/georef-edit-refusal.js';
import { followMapUnit, stateMapUnit } from '@/lib/geo/map-unit-change.js';
import { isFilledGeorefValue, noteGeorefEdit } from './georef-edit-notes.js';
import { pruneStashByModel } from './mutation-mesh-stash.js';
import { mirroredSession, propertyBefore, rememberPublishedEdit } from './mutation-room-history.js';
import { isGeorefMutation, pruneMutationHistory } from './mutation-history-prune.js';
import { invalidateHistoryPatch } from './mutation-redo-remote-guard.js';
import { hasPendingScheduleEdits } from './pending-outside-view.js';
import { newMutationBatchId, withMutationBatchTags } from './mutation-batch-tags.js';
import { canMutateData, canMutate, mutationRefusal } from '../mutation-permission.js';
import { syncTypeOverride } from './mutation-history-apply.js';
import { recordMutationBatch } from './mutation-history-replay.js';
import { dropFromChangeSets, recordHistory } from './mutation-history-record.js';
import { positionalMutations } from './mutation-positional-batch.js';
import { getOrCreateStoreEditor, writeView, type MutationGet, type MutationSet } from './mutationSlice.editor.js';
import type { GeorefMutationData, MutationSlice } from './mutationSlice.types.js';

type DataActions = Pick<MutationSlice,
  | 'setGeorefField' | 'setGeorefFields' | 'getGeorefMutations' | 'getMutationView' | 'registerMutationView'
  | 'clearMutationView' | 'setProperty' | 'deleteProperty' | 'createPropertySet' | 'deletePropertySet'
  | 'setQuantity' | 'createQuantitySet' | 'setAttribute' | 'setEntityType' | 'setPositionalAttribute'
  | 'setPositionalAttributesBatch' | 'recordMutationBatch' | 'tagMutationBatch'>;

export const createDataActions = (set: MutationSet, get: MutationGet): DataActions => ({
  // Georeferencing Mutations
  setGeorefField: (modelId, entity, field, value, oldValue) => {
    return get().setGeorefFields(modelId, entity, [{ field, value, oldValue }]);
  },

  setGeorefFields: (modelId, entity, fields, batch, options) => {
    if (fields.length === 0) return null;
    // Resolves the ids that stand for a store without a model row too: what the file states is read, never assumed (#14848).
    const dataStore = getModelForRef(get(), modelId)?.ifcDataStore;
    const refused = mutationRefusal(get(), modelId) ?? georefEditRefusal(dataStore, fields, get().georefMutations.get(modelId)?.mapConversion);
    if (refused) return refused;
    const view = get().getMutationView(modelId) ?? undefined;
    set((state) => {
      const newGeorefMuts = new Map(state.georefMutations);
      const modelMuts = { ...newGeorefMuts.get(modelId) };
      const entityMuts = { ...modelMuts[entity] } as Record<string, unknown>;
      for (const entry of fields) {
        entityMuts[entry.field] = entry.value;
      }
      // An edit that leaves the georeference incomplete completes it here, in the same undo step (see complete-position.ts).
      type Written = { entity: 'projectedCRS' | 'mapConversion'; field: string; value: string | number; oldValue?: string | number; filled?: boolean };
      const written: Written[] = fields.map((f) => ({ entity, ...f }));
      const pending = { ...modelMuts, [entity]: entityMuts } as GeorefMutationData;
      const wasPending = (of: Written['entity'], field: string) => (modelMuts[of] as Record<string, string | number | undefined> | undefined)?.[field];
      const fill = (filled: readonly GeorefCompletion[]) => {
        for (const done of filled) {
          pending[done.entity] = { ...pending[done.entity], [done.field]: done.value };
          written.push({ ...done, oldValue: wasPending(done.entity, done.field), filled: true });
        }
      };
      // A new map unit first: the offsets and the Scale it changes are then no longer missing (see map-unit-change.ts).
      if (entity === 'projectedCRS') {
        fill(followMapUnit(dataStore, modelMuts, pending, {
          keepPlace: options?.keepPlace === true,
          scaleFilled: isFilledGeorefValue(state.undoStacks.get(modelId), 'georef.mapConversion.scale', modelMuts.mapConversion?.scale),
        }));
      } else {
        fill(stateMapUnit(dataStore, modelMuts, pending, fields.map((f) => f.field)));
      }
      fill(georefCompletion(dataStore, pending, view));
      newGeorefMuts.set(modelId, pending);

      // Track undo
      const nextMutations: Mutation[] = written.map(entry => ({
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
      }));
      const stated = dataStore ? extractGeoreferencingOnDemand(dataStore) : null;
      const noRecord = stated?.source === 'ePSetMapConversion' || stated?.source === 'siteLocation' || declaresOnlyCrsInSets(dataStore, stated);
      nextMutations.forEach((mutation, i) => noteGeorefEdit(mutation, {
        filled: written[i].filled === true,
        undoClears: noRecord && wasPending(written[i].entity, written[i].field) === undefined,
      }));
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
    // Shared mutation gate before the local commit — see setProperty. (Pset
    // creation isn't mirrored yet, which is all the more reason a read-only
    // role must not accumulate local-only psets in a shared session.)
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const mutation = view.createPropertySet(entityId, psetName, properties);

    set((state) => recordHistory(state, modelId, [mutation]));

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
    const mutation = view.setAttribute(entityId, attrName, value, oldValue ?? undefined);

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
    const prior = view.getPositionalMutationsForEntity(entityId)?.get(index);
    editor.setPositionalAttribute(entityId, index, value);

    const mutation: Mutation = {
      id: `mut_pos_${entityId}_${index}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
      type: 'UPDATE_POSITIONAL_ATTRIBUTE',
      timestamp: Date.now(),
      modelId,
      entityId,
      attributeName: `@${index}`,
      oldValue: (prior ?? null) as PropertyValue,
      newValue: value as PropertyValue,
    };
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
