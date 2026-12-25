/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { downloadFile, modelExportFilename } from '@/lib/export/download.js';
import { recordsInEffect, type MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import { changeOperations } from '@/lib/changes/change-operations.js';
import type { StoreApi } from 'zustand';
import type { ViewerState } from '@/store';
import { pendingGeorefFields } from '@/lib/geo/pending-georef-fields';
import { isLegacySourceRef } from '@/sdk/adapters/model-compat';
import { inverseMutationTargets, revertedMutationIds } from '@/store/slices/mutation-inverse-registry';

const sourceOf = (state: ViewerState, modelId: string) =>
  isLegacySourceRef(state, modelId) ? state.ifcDataStore : state.models.get(modelId)?.ifcDataStore;

/** Whether a deletion changes nothing: the element is back, or the session had added it. An element that was added and
 * deleted never was in the file, so leaving out both is right, on every way to that state. */
function voidDeletions(modelId: string, state: ViewerState): (mutation: Mutation) => boolean {
  const view = state.getMutationView(modelId);
  const source = sourceOf(state, modelId);
  if (!view) return () => false;
  const firstAdded = view.getCreatedExpressIdBounds().lowest || Infinity;
  // @raw-entity-enumeration-ok membership of the file itself: a deleted element of the file must never be dropped
  const inFile = (id: number) => source?.entityIndex?.byId.has(id) || source?.deferredEntityIndex?.has(id);
  return ({ type, entityId }) => type === 'DELETE_ENTITY'
    && (!view.isDeleted(entityId) || (entityId >= firstAdded && !inFile(entityId)));
}

/** The view records still in effect. Keep direct view writes, but omit recorded
 * commands that Undo or Revert removed from the active history. getMutations()
 * itself is append-only. `visible` holds the ids the change history still shows. */
function activeViewRecords(modelId: string, raw: Mutation[], store: StoreApi<ViewerState>): { records: Mutation[]; visible: Set<string> } {
  const state = store.getState(), { undoStacks, redoStacks, mutationBatchTags } = state;
  // A model opened on its own goes by several ids, and its edits keep the one they were made under.
  const alone = isLegacySourceRef(state, modelId);
  const isOwn = (mutation: Mutation) => mutation.modelId === modelId || (alone && isLegacySourceRef(state, mutation.modelId));
  const visible = new Set(changeOperations(undoStacks, mutationBatchTags, inverseMutationTargets(store))
    .flatMap(operation => operation.mutations.filter(isOwn).map(mutation => mutation.id)));
  const tracked = new Set<string>();
  for (const stacks of [undoStacks, redoStacks]) {
    for (const stack of stacks.values()) for (const mutation of stack) if (isOwn(mutation)) tracked.add(mutation.id);
  }
  // A direct view writer may not participate in the viewer's undo stack.
  // Retain its raw record; only stack-tracked records have a known replay state.
  const reverted = revertedMutationIds(store, modelId), isVoid = voidDeletions(modelId, state);
  // An added record can outlast the undo or Revert of its edit, because something else uses it by then (#14743).
  const view = state.getMutationView(modelId);
  const isKept = ({ type, entityId }: Mutation) => type === 'CREATE_ENTITY' && view?.hasNewEntity(entityId) === true;
  // The view marks what it saw undone (#14640). For tracked records the stacks decide.
  const inEffect = new Map(recordsInEffect(raw).map(mutation => [mutation.id, mutation]));
  const records = raw.flatMap((mutation): Mutation[] => {
    if (isVoid(mutation)) return [];
    const { undone: _, ...record } = mutation;
    if (visible.has(mutation.id) || isKept(mutation)) return recordsInEffect([record]); // Without the rows a rename keeps for Undo.
    const direct = inEffect.get(mutation.id);
    return direct && !tracked.has(mutation.id) && !reverted.has(mutation.id) ? [direct] : [];
  });
  // Redo deletes the element once more in the view, which records it once more. The last record is the deletion in
  // effect: the element can have been restored and edited after an earlier one.
  const lastDeletion = new Map(records.filter(({ type }) => type === 'DELETE_ENTITY').map(({ entityId, id }) => [entityId, id]));
  return { visible, records: records.filter(({ type, entityId, id }) => type !== 'DELETE_ENTITY' || lastDeletion.get(entityId) === id) };
}

/** The records of the JSON delta: the view's active records and the georeference edits in effect. */
export function activeChangesJsonMutations(
  modelId: string,
  raw: Mutation[],
  store: StoreApi<ViewerState>,
): Mutation[] {
  const { records, visible } = activeViewRecords(modelId, raw, store);
  // Georeference commands are model-level history records, not entries in a
  // MutablePropertyView. The drawer still presents them as exportable edits.
  const included = new Set(records.map(mutation => mutation.id)), state = store.getState();
  const georefRecords = (state.undoStacks.get(modelId) ?? []).filter(mutation =>
    mutation.type === 'UPDATE_ATTRIBUTE' && mutation.attributeName?.startsWith('georef.')
    && visible.has(mutation.id) && !included.has(mutation.id));
  // Some edits clear the history. A georeference value whose edit is no longer there gets a record from the value (#14814).
  const latest = new Map(georefRecords.map(({ attributeName, newValue }) => [attributeName, newValue]));
  const unrecorded = pendingGeorefFields(sourceOf(state, modelId), state.georefMutations.get(modelId))
    .filter(({ entity, field, value }) => latest.get(`georef.${entity}.${field}`) !== value)
    .map(({ entity, field, value, fileValue }): Mutation => ({
      id: `mut_georef_${entity}_${field}`, type: 'UPDATE_ATTRIBUTE', timestamp: Date.now(), modelId, entityId: 0,
      attributeName: `georef.${entity}.${field}`, oldValue: fileValue, newValue: value, propName: field, psetName: entity,
    }));
  return [...records, ...georefRecords, ...unrecorded];
}

/** The pending changes of the JSON delta: the elements its records name, and one for all its georeference records,
 * which name none. A value typed back keeps both its records in that file, so it counts (#14719). */
export function changesJsonCount(
  modelId: string, view: MutablePropertyView | null | undefined, store: StoreApi<ViewerState>,
): number {
  return new Set(activeChangesJsonMutations(modelId, view?.getMutations() ?? [], store).map(mutation => mutation.entityId)).size;
}

/** The elements a changes-only IFCX file holds: those with an edit still in effect (#14717).
 * Edited georeferencing is no element: `pendingGeoreferencing` tells whether that file holds it (#14805). */
export function changedEntityIds(
  modelId: string, view: MutablePropertyView | null | undefined, store: StoreApi<ViewerState>,
): Set<number> {
  return new Set(activeViewRecords(modelId, view?.getMutations() ?? [], store).records.map(mutation => mutation.entityId));
}

/** One queued edit, as the mutation view records it. */
export type ExportedMutation = unknown;

/**
 * The "Changes only (JSON delta)" export: the session's queued edits as a JSON delta.
 *
 * It needs no `IfcDataStore`: it writes the records it is given. That is what
 * keeps it available for a LandXML model, which has no data store at all
 * (#4937), and it is why the dialog's data-store guard must not cover this
 * branch. `activeChangesJsonMutations` reads the store of a model that has one,
 * to tell what an edit changed.
 */
export function buildChangesJson(
  modelId: string, modelName: string, mutations: ExportedMutation[],
) {
  const data = {
    version: 1,
    modelId,
    modelName,
    mutations,
    exportedAt: new Date().toISOString(),
  };
  return { content: JSON.stringify(data, null, 2), filename: modelExportFilename(modelName, 'json', '_changes'), mime: 'application/json' };
}

export function exportChangesJson(modelId: string, modelName: string, mutations: ExportedMutation[]): string {
  const artifact = buildChangesJson(modelId, modelName, mutations);
  downloadFile(artifact.content, artifact.filename, artifact.mime);
  return `Exported ${mutations.length} changes as JSON`;
}
