/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { downloadFile, modelExportFilename } from '@/lib/export/download.js';
import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import { changeOperations } from '@/lib/changes/change-operations.js';
import type { StoreApi } from 'zustand';
import type { ViewerState } from '@/store';
import { isLegacySourceRef } from '@/sdk/adapters/model-compat';
import { inverseMutationTargets, revertedMutationIds } from '@/store/slices/mutation-inverse-registry';

/** Whether a deletion changes nothing: the element is back, or the session had added it. An element that was added and
 * deleted never was in the file, so leaving out both is right, on every way to that state. */
function voidDeletions(modelId: string, state: ViewerState): (mutation: Mutation) => boolean {
  const view = state.getMutationView(modelId);
  const source = isLegacySourceRef(state, modelId) ? state.ifcDataStore : state.models.get(modelId)?.ifcDataStore;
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
  const records = raw.filter(mutation => !isVoid(mutation) && (visible.has(mutation.id)
    || (!tracked.has(mutation.id) && !reverted.has(mutation.id))));
  // Redo deletes the element once more in the view, which records it once more. The last record is the deletion in
  // effect: the element can have been restored and edited after an earlier one.
  const lastDeletion = new Map(records.filter(({ type }) => type === 'DELETE_ENTITY').map(({ entityId, id }) => [entityId, id]));
  return { visible, records: records.filter(({ type, entityId, id }) => type !== 'DELETE_ENTITY' || lastDeletion.get(entityId) === id) };
}

/** The records of the JSON delta: the view's active records and the active georeference edits. */
export function activeChangesJsonMutations(
  modelId: string,
  raw: Mutation[],
  store: StoreApi<ViewerState>,
): Mutation[] {
  const { records, visible } = activeViewRecords(modelId, raw, store);
  // Georeference commands are model-level history records, not entries in a
  // MutablePropertyView. The drawer still presents them as exportable edits.
  const included = new Set(records.map(mutation => mutation.id));
  const georefRecords = (store.getState().undoStacks.get(modelId) ?? []).filter(mutation =>
    mutation.type === 'UPDATE_ATTRIBUTE' && mutation.attributeName?.startsWith('georef.')
    && visible.has(mutation.id) && !included.has(mutation.id));
  return [...records, ...georefRecords];
}

/** The elements a changes-only IFCX file holds: those with an edit still in effect (#14717).
 * Without georeference edits, which that file does not carry. */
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
 * Source-independent by construction — it is built from the mutation view
 * alone and never touches the model's `IfcDataStore`. That is what keeps it
 * available for a LandXML model, which has no data store at all (#4937), and
 * it is why the dialog's data-store guard must not cover this branch.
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
