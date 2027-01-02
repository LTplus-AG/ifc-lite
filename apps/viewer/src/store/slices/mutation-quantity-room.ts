/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Send the quantity edits of the store's own actions to the shared room (#14866). */

import type { Mutation } from '@ifc-lite/mutations';
import { collabNotice } from '@/lib/collab/collab-notices.js';
import { pathForEntity } from '@/lib/collab/entity-paths.js';
import { rollbackRoomEntries, type SavedRoomEntry } from '@/lib/collab/quantity-set-send.js';
import { hasRoomPropertyApi } from '@/lib/collab/room-property-api.js';
import { getModelForRef } from '@/sdk/adapters/model-compat';
import { collectOverlayMetadataDelta, mirrorOverlayMetadataDelta } from '@/sdk/adapters/store-adapter-metadata.js';
import { mirroredSession } from './mutation-room-history.js';
import type { MutationGet, MutationSet } from './mutationSlice.editor.js';

const NOTHING_SEEN: ReadonlySet<string> = new Set();

/**
 * Give the room the quantities `mutation` wrote or replaced, with their type and unit, and let its undo and redo do the
 * same. Does nothing unless `modelId` is a model of the room. The local edit has already happened, so one the room does
 * not take stays an unsent edit with a notice: all of it, never a part.
 */
export function shareQuantities(set: MutationSet, get: MutationGet, modelId: string, mutation: Mutation): void {
  const state = get(), session = mirroredSession(state, modelId);
  const store = getModelForRef(state, modelId)?.ifcDataStore, view = state.getMutationView(modelId);
  if (!session || !store || !view) return;
  const path = pathForEntity(store, mutation.entityId);
  let shared = hasRoomPropertyApi() && path !== null && session.doc.getMap('entities').has(path);
  if (shared) {
    session.transact(() => {
      const saved: SavedRoomEntry[] = [];
      try {
        const delta = collectOverlayMetadataDelta(view, NOTHING_SEEN, store, [mutation]);
        mirrorOverlayMetadataDelta({ getState: get }, modelId, store, view, delta, 'quantity', saved);
      } catch (error) {
        console.error(`[collab] quantity edit on ${modelId}#${mutation.entityId} was not published to the room`, error);
        rollbackRoomEntries(session.doc, saved);
        shared = false;
      }
    });
  }
  if (!shared) set({ collabGeometryNotice: collabNotice.editNotShared() });
}
