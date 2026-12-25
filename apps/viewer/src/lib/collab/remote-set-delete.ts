/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StoreApi } from 'zustand';
import type { ViewerState } from '@/store/index.js';
import { revertedMutationIds } from '@/store/slices/mutation-inverse-registry.js';
import { collabNotice } from './collab-notices.js';
import { describeEdit, droppedEditsNotice } from './dropped-edits-notice.js';
import { roomMutationViewFor, roomStoreFor } from './room-model-target.js';
import { dropSetEdits, type SetGroup } from './sent-edits.js';

export interface RemoteSetDeleter {
  deleteSet(modelId: string, entityId: number, group: SetGroup, setName: string): void;
  stop(): void;
}

/**
 * Remove a property or quantity set that a peer deleted in the room (#15110).
 *
 * The whole set goes as the peer intended. Active unsent edits in that set are
 * marked dropped so a later rebuild cannot resurrect them, and named to the
 * user in the same notice format as edits lost to a removed element. Dropped
 * names stay pinned in `collabGeometryNotice` until the UI consumes the notice,
 * so a later handler in the same Yjs catch-up update (such as another element's
 * history-cleared notice or a rejected write) cannot silently overwrite them.
 */
export function createRemoteSetDeleter(api: StoreApi<ViewerState>): RemoteSetDeleter {
  let pendingNames: string[] = [];
  let otherNotices: string[] = [];
  let lastPublished: string | null = null;
  let writing = false;

  const formatPending = (): string => {
    const dropped = droppedEditsNotice(pendingNames);
    return otherNotices.length > 0 ? [dropped, ...otherNotices].join(' ') : dropped;
  };

  const publish = (bumpMutationVersion = false): void => {
    const notice = formatPending();
    lastPublished = notice;
    writing = true;
    try {
      api.setState((s) => ({
        collabGeometryNotice: notice,
        ...(bumpMutationVersion ? { mutationVersion: s.mutationVersion + 1 } : {}),
      }));
    } finally {
      writing = false;
    }
  };

  const reset = (): void => {
    pendingNames = [];
    otherNotices = [];
    lastPublished = null;
  };

  const unsubscribe = api.subscribe((now, prev) => {
    if (writing || now.collabGeometryNotice === prev.collabGeometryNotice || pendingNames.length === 0) return;
    const next = now.collabGeometryNotice;
    if (next === null) {
      reset();
      return;
    }
    if (next === lastPublished) return;
    if (next !== collabNotice.elementHistoryCleared() && !otherNotices.includes(next)) {
      otherNotices.push(next);
    }
    publish();
  });

  return {
    deleteSet: (modelId, entityId, group, setName) => {
      const state = api.getState();
      const view = roomMutationViewFor(state, modelId);
      if (!view) return;
      const store = roomStoreFor(state, modelId);
      const priorNotice = state.collabGeometryNotice;
      const dropped = dropSetEdits(view, entityId, group, setName, revertedMutationIds(api, modelId));
      const names = store ? [...new Set(dropped.map((mutation) => describeEdit(mutation, view, store)))] : [];
      if (names.length > 0 && pendingNames.length === 0 && priorNotice
        && priorNotice !== collabNotice.elementHistoryCleared() && !otherNotices.includes(priorNotice)) {
        otherNotices.push(priorNotice);
      }
      if (group === 'property') view.deletePropertySet(entityId, setName);
      else view.deleteQuantitySet(entityId, setName);
      api.getState().invalidateHistoryForEntity(modelId, entityId);
      if (names.length === 0) {
        api.setState((s) => ({ mutationVersion: s.mutationVersion + 1 }));
        return;
      }
      pendingNames = [...new Set([...pendingNames, ...names])];
      publish(true);
    },
    stop: () => {
      unsubscribe();
      reset();
    },
  };
}
