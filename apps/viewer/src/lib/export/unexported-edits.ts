/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';
import { collectChangedModels, totalChangeCount } from './model-changes.js';

/** What the user can lose with the open models, and the state it was counted in. */
export function unexportedEdits() {
  const state = useViewerStore.getState();
  return {
    count: totalChangeCount(collectChangedModels(state)),
    version: [state.mutationVersion, state.georefMutations, state.scheduleData, state.scheduleIsEdited, state.scheduleSourceModelId] as const,
  };
}

/** Whether there are edits now that were not among the ones counted in `agreed`. */
export function editedSince(agreed: ReturnType<typeof unexportedEdits>): boolean {
  const now = unexportedEdits();
  return now.count > 0 && now.version.some((part, i) => part !== agreed.version[i]);
}
