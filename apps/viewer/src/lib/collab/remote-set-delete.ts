/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StoreApi } from 'zustand';
import type { ViewerState } from '@/store/index.js';
import { revertedMutationIds } from '@/store/slices/mutation-inverse-registry.js';
import { describeEdit, droppedEditsNotice } from './dropped-edits-notice.js';
import { roomMutationViewFor, roomStoreFor } from './room-model-target.js';
import { dropSetEdits, type SetGroup } from './sent-edits.js';

interface PendingNotice {
  notice: string;
  names: string[];
}

/**
 * Remove a property or quantity set that a peer deleted in the room (#15110).
 *
 * The whole set goes as the peer intended. Active unsent edits in that set are
 * marked dropped so a later rebuild cannot resurrect them, and named to the
 * user in the same notice format as edits lost to a removed element. If several
 * sets vanish before the UI consumes the notice, their names are merged.
 */
export function createRemoteSetDeleter(api: StoreApi<ViewerState>): (
  modelId: string,
  entityId: number,
  group: SetGroup,
  setName: string,
) => void {
  let pending: PendingNotice | null = null;
  return (modelId, entityId, group, setName) => {
    const state = api.getState();
    const view = roomMutationViewFor(state, modelId);
    if (!view) return;
    const store = roomStoreFor(state, modelId);
    const priorNotice = state.collabGeometryNotice;
    const dropped = dropSetEdits(view, entityId, group, setName, revertedMutationIds(api, modelId));
    if (group === 'property') view.deletePropertySet(entityId, setName);
    else view.deleteQuantitySet(entityId, setName);
    api.getState().invalidateHistoryForEntity(modelId, entityId);
    const names = store ? [...new Set(dropped.map((mutation) => describeEdit(mutation, view, store)))] : [];
    api.setState((s) => {
      const carried = pending && priorNotice === pending.notice ? pending : null;
      if (names.length === 0) {
        return carried
          ? { collabGeometryNotice: carried.notice, mutationVersion: s.mutationVersion + 1 }
          : { mutationVersion: s.mutationVersion + 1 };
      }
      const merged = carried ? [...new Set([...carried.names, ...names])] : names;
      const notice = droppedEditsNotice(merged);
      pending = { notice, names: merged };
      return { collabGeometryNotice: notice, mutationVersion: s.mutationVersion + 1 };
    });
  };
}
