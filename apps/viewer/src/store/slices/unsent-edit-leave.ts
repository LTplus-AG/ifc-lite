/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StoreApi } from 'zustand';
import { unsentEdits } from '@/lib/collab/sent-edits.js';
import type { ViewerState } from '../index.js';
import { revertedMutationIds } from './mutation-inverse-registry.js';
import { hasPendingScheduleEdits } from './pending-outside-view.js';

/**
 * How many changes leaving the room discards that are nowhere else. Leaving removes the models of someone who joined; whoever
 * shared a model keeps it with its edits. A schedule is never sent to the room, and its edits count as one change.
 */
export function editsLostByLeaving(api: StoreApi<ViewerState>): number {
  const state = api.getState();
  if (state.collabSeedPhase !== 'none') return 0; // Only the person who shared the model seeds the room.
  return [...state.collabRoomModels.keys()].reduce((count, modelId) => {
    const view = state.getMutationView(modelId);
    return count + (hasPendingScheduleEdits(state, modelId) ? 1 : 0)
      + (view ? unsentEdits(view, revertedMutationIds(api, modelId)).length : 0);
  }, 0);
}
