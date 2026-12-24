/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { modelsAwaitingRefreshRetry } from '@/lib/refresh-retry';
import { useViewerStore } from '@/store';
import { hasPendingScheduleEdits } from '@/store/slices/pending-outside-view';
import { countGeneratedTasks } from '@/store/slices/schedule-edit-helpers';
import { collectChangedModels } from './model-changes.js';

/** Unsaved changes per open model: what an export would write, and work that no export can write, which is lost all the same. */
export function unsavedChanges(): Map<string, number> {
  const state = useViewerStore.getState();
  const { models, scheduleTargetModelId } = collectChangedModels(state);
  const counts = new Map(models.map(({ id, changeCount }) => [id, changeCount]));
  for (const id of state.models.keys()) {
    if (id !== scheduleTargetModelId && hasPendingScheduleEdits(state, id)) counts.set(id, (counts.get(id) ?? 0) + (countGeneratedTasks(state.scheduleData) || 1));
  }
  return counts;
}

/** Unsaved changes of one model that is not open. */
export function waitingChanges(id: string): number {
  const state = useViewerStore.getState();
  return (state.mutationViews.get(id)?.getModifiedEntityCount() ?? 0) + (state.georefMutations.has(id) ? 1 : 0)
    + (state.scheduleData !== null && hasPendingScheduleEdits(state, id) ? countGeneratedTasks(state.scheduleData) || 1 : 0);
}

/** Unsaved changes of models that did not load again (#14860). Only Retry brings them back, and anything that replaces the open models drops them. */
export function changesAwaitingRetry(): number {
  const counted = unsavedChanges();
  return modelsAwaitingRefreshRetry().filter((id) => !counted.has(id)).reduce((sum, id) => sum + waitingChanges(id), 0);
}

/** A generated or edited schedule that belongs to no open model, so {@link unsavedChanges} does not have it, and that does not wait for Retry. */
function hasUnownedSchedule(): boolean {
  const state = useViewerStore.getState();
  return state.scheduleData !== null && (state.scheduleIsEdited || countGeneratedTasks(state.scheduleData) > 0)
    && collectChangedModels(state).scheduleTargetModelId === null
    && (state.scheduleSourceModelId === null || !state.models.has(state.scheduleSourceModelId))
    && !modelsAwaitingRefreshRetry().some((id) => id === state.scheduleSourceModelId);
}

/** What the user can lose when the open models are replaced, and the state it was counted in. */
export function unexportedEdits() {
  const state = useViewerStore.getState();
  return {
    count: [...unsavedChanges().values()].reduce((sum, count) => sum + count, changesAwaitingRetry() + (hasUnownedSchedule() ? 1 : 0)),
    version: [state.mutationVersion, state.georefMutations, state.scheduleData, state.scheduleIsEdited, state.scheduleSourceModelId] as const,
  };
}

/** Whether there are edits now that were not among the ones counted in `agreed`. */
export function editedSince(agreed: ReturnType<typeof unexportedEdits>): boolean {
  const now = unexportedEdits();
  return now.count > 0 && now.version.some((part, i) => part !== agreed.version[i]);
}
