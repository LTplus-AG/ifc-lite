/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StoreApi } from 'zustand';
import type { CollabSession } from '@ifc-lite/collab';
import { extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import type { ViewerState } from '@/store';
import { canMutate } from '@/store/mutation-permission';
import { roomSlotFor, roomStoreFor, roomMutationViewFor } from './room-model-target';
import { createRoomSpatialContext, decodeRoomSpatialContext, forgetRoomSpatialFacts, receivedGeorefMutations, restoreRoomSpatialFacts } from './room-spatial-context';
import { applyRoomModelData } from './room-model-apply';
import { bottomGapLike, markGaps } from '@/store/slices/mutation-history-gap';
import { invalidateHistoryPatch } from '@/store/slices/mutation-redo-remote-guard';
import { isGeorefMutation } from '@/store/slices/mutation-history-prune';
import { dropFromChangeSets } from '@/store/slices/mutation-history-record';
import { georefEditRefusal } from '@/lib/geo/georef-edit-refusal';
import { resolve } from '@/i18n/registry';
import { collabNotice, isRoomNoticeError } from './collab-notices';

/** Room values can hold NaN and Infinity. Plain JSON writes them as null, and `georeferencing: null` is a fact of its own: "no position". */
const factsText = (facts: unknown): string | undefined =>
  JSON.stringify(facts, (_key, value: unknown) => typeof value === 'number' && !Number.isFinite(value) ? { notFinite: String(value) } : value);

/** #6499: edit, undo and redo all publish through the same slot metadata. */
export function attachRoomSpatialContextMirror(api: StoreApi<ViewerState>, session: CollabSession): () => void {
  const models = session.doc.getMap<unknown>('models');
  let applying = false;
  // An undo publishes inside its own transaction, so its event arrives only after that: known by the record, not by a flag.
  const published = new WeakSet<object>();
  const notice = (error: unknown) => {
    if (!isRoomNoticeError(error)) console.warn('[collab] room spatial context update failed:', error);
    api.setState({ collabGeometryNotice: isRoomNoticeError(error) ? error.message : collabNotice.spatialNotApplied() });
  };
  const clearHistory = (modelId: string) => {
    const current = api.getState();
    const stacks = [current.undoStacks.get(modelId) ?? [], current.redoStacks.get(modelId) ?? []];
    const ended = new Set(stacks.flat().filter(isGeorefMutation));
    // Undo and Redo say that this step is gone before they go on with an older edit (#14874).
    for (const stack of stacks) markGaps(stack, ended, current.mutationBatchTags);
    const patch = invalidateHistoryPatch(current.undoStacks, current.redoStacks, current.mutationBatchTags,
      current.mutationMeshTranslations, modelId, isGeorefMutation, collabNotice.georefHistoryCleared());
    if (!patch.undoStacks) return;
    for (const key of ['undoStacks', 'redoStacks'] as const) bottomGapLike(patch[key].get(modelId) ?? [], current[key].get(modelId));
    // Undone ones too: an imported copy of a set still lists them.
    api.setState({ ...patch, ...dropFromChangeSets(current, [...ended]) });
  };
  // Not only at the next rebuild: an edit or an undo before it would write the old facts over what the room has now (#14602).
  const forget = (modelId: string) => {
    if (!forgetRoomSpatialFacts(roomStoreFor(api.getState(), modelId))) return;
    const georefMutations = new Map(api.getState().georefMutations);
    georefMutations.delete(modelId);
    api.setState({ georefMutations, mutationVersion: api.getState().mutationVersion + 1 });
    clearHistory(modelId);
  };
  const receive: Parameters<typeof models.observe>[0] = event => {
    if (api.getState().collabSession !== session) return;
    applying = true; // Applying remote facts must never echo through the local edit subscription.
    try {
      for (const [modelId, slot] of api.getState().collabRoomModels) {
        if (!event.keysChanged.has(slot.slotId)) continue;
        try {
          const record = models.get(slot.slotId);
          if (!record || typeof record !== 'object' || Array.isArray(record) || published.has(record)) continue;
          const previous = event.changes.keys.get(slot.slotId)?.oldValue as unknown;
          // Slot names/source metadata can change independently. Reapplying
          // identical immutable JSON facts must not invalidate pending geo undo.
          if (previous && typeof previous === 'object' && !Array.isArray(previous)
            && factsText((previous as Record<string, unknown>).spatialContext)
              === factsText((record as Record<string, unknown>).spatialContext)) continue;
          const decoded = decodeRoomSpatialContext((record as Record<string, unknown>).spatialContext);
          const store = roomStoreFor(api.getState(), modelId);
          if (!decoded) forget(modelId);
          if (!decoded || !store) continue;
          const context = structuredClone(decoded);
          // The edits of a collaborator are edits of this file too: an export compares them with what it states (#14805).
          if (store.sourceGeoreferencing === undefined) store.sourceGeoreferencing = extractGeoreferencingOnDemand(store);
          restoreRoomSpatialFacts(store, context);
          // Replace the stale local overlay with the received facts. Native
          // owners also retain these fields for the canonical STEP exporter.
          const georefMutations = new Map(api.getState().georefMutations);
          if (context.georeferencing) georefMutations.set(modelId, receivedGeorefMutations(context.georeferencing, store, roomMutationViewFor(api.getState(), modelId)));
          else georefMutations.delete(modelId);
          api.setState({ georefMutations, mutationVersion: api.getState().mutationVersion + 1 });
          clearHistory(modelId);
          applyRoomModelData(api.getState(), modelId, { ifcDataStore: store });
        } catch (error) { forget(modelId); notice(error); }
      }
    }
    finally { applying = false; }
  };
  models.observe(receive);
  const detach = api.subscribe((state, previous) => {
    if (applying || state.collabSession !== session || state.georefMutations === previous.georefMutations) return;
    const ids = new Set([...state.georefMutations.keys(), ...previous.georefMutations.keys()]);
    for (const modelId of ids) {
      if (state.georefMutations.get(modelId) === previous.georefMutations.get(modelId) || !canMutate(state, modelId)) continue;
      const slot = roomSlotFor(state, modelId), store = roomStoreFor(state, modelId);
      if (!slot || !store) continue;
      const refused = georefEditRefusal(store)?.message;
      if (refused) { api.setState({ collabGeometryNotice: resolve(refused.labelKey) }); continue; }
      const record = models.get(slot.slotId);
      if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
      try {
        const spatialContext = createRoomSpatialContext(store, state.models.get(modelId)?.geometryResult?.coordinateInfo,
          state.georefMutations.get(modelId));
        const next = { ...record, spatialContext };
        published.add(next);
        // CollabSession owns LOCAL_ORIGIN, including undo/redo publications.
        session.transact(() => models.set(slot.slotId, next));
      } catch (error) { notice(error); }
    }
  });
  return () => { detach(); models.unobserve(receive); };
}
