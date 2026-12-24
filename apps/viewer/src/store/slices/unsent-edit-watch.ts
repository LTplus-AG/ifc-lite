/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tell someone in a shared room, once, that some of their edits do not reach the others. That holds for the person who
 * shared the model as for those who joined. It looks for edits without a note of being sent, so a kind of edit that
 * nobody taught to send is reported too.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { StoreApi } from 'zustand';
import { unsentEdits } from '@/lib/collab/sent-edits.js';
import type { ViewerState } from '../index.js';
import { revertedMutationIds } from './mutation-inverse-registry.js';

/** Watches from now on: what the model had before went into the room when it was shared. Returns how to stop. */
export function watchUnsentEdits(api: StoreApi<ViewerState>, tell: () => void): () => void {
  const looked = new WeakMap<MutablePropertyView, number>();
  let queued = false, stopped = false;
  const views = (): Array<readonly [string, MutablePropertyView]> => {
    const state = api.getState();
    return [...state.collabRoomModels?.keys() ?? []].flatMap((modelId) => {
      const view = state.getMutationView(modelId);
      return view ? [[modelId, view] as const] : [];
    });
  };
  for (const [, view] of views()) looked.set(view, view.getMutationCount());
  // Edits are recorded first and sent right after, so look when both are done.
  const look = (): void => {
    queued = false;
    if (stopped) return;
    for (const [modelId, view] of views()) {
      const from = looked.get(view) ?? 0;
      looked.set(view, view.getMutationCount());
      if (unsentEdits(view, revertedMutationIds(api, modelId), from).length === 0) continue;
      stop();
      tell();
      return;
    }
  };
  const unsubscribe = api.subscribe((now, before) => {
    if (queued || (now.mutationVersion === before.mutationVersion && now.dirtyModels === before.dirtyModels)) return;
    queued = true;
    queueMicrotask(look);
  });
  const stop = (): void => { stopped = true; unsubscribe(); };
  return stop;
}
