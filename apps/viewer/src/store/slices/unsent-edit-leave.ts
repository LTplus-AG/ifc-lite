/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StoreApi } from 'zustand';
import { unsentEdits } from '@/lib/collab/sent-edits.js';
import type { ViewerState } from '../index.js';
import { revertedMutationIds } from './mutation-inverse-registry.js';
import { holdsUnsentStep } from './mutation-replay-log.js';
import { hasPendingScheduleEdits } from './pending-outside-view.js';

/**
 * Whether leaving the room discards work that is nowhere else. Leaving removes the models of someone who joined; whoever
 * shared a model keeps it with its edits. A schedule is never sent to the room.
 */
export function leavingLosesEdits(api: StoreApi<ViewerState>): boolean {
  const state = api.getState();
  if (state.collabSeedPhase !== 'none') return false; // Only the person who shared the model seeds the room.
  return [...state.collabRoomModels.keys()].some((modelId) => {
    const view = state.getMutationView(modelId);
    return hasPendingScheduleEdits(state, modelId)
      || (view ? unsentEdits(view, revertedMutationIds(api, modelId)).length > 0 || holdsUnsentStep(view, state.undoStacks.get(modelId) ?? []) : false);
  });
}
