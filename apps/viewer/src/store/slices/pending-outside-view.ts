/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ViewerState } from '../index.js';
import { countGeneratedTasks, resolveScheduleSourceModelId } from './schedule-edit-helpers.js';

type PendingState = Partial<Pick<ViewerState, 'georefMutations' | 'scheduleSourceModelId' | 'scheduleIsEdited' | 'scheduleData'>>;

/** Whether the schedule on screen holds unsaved work: edits, or tasks that no file has yet. */
export function isSchedulePending(state: PendingState): boolean {
  return !!state.scheduleData && (state.scheduleIsEdited === true || countGeneratedTasks(state.scheduleData) > 0);
}

/** The open model whose unsaved schedule is on screen although `modelId` is the active one, if there is one (#14946). */
export function modelWithPendingSchedule(state: PendingState & Pick<ViewerState, 'models'>, modelId: string): string | null {
  const owner = state.scheduleSourceModelId ?? null;
  return owner !== null && owner !== modelId && state.models.has(owner) && isSchedulePending(state) ? owner : null;
}

/** Whether a new schedule for `modelId` would take the unsaved one of another model away. That model can also be closed and wait for Retry. */
export function replacesOtherSchedule(state: PendingState, modelId: string): boolean {
  return isSchedulePending(state) && (state.scheduleSourceModelId ?? '__legacy__') !== modelId;
}

/** Remember the schedule on screen and the active model. The check returned says whether an answer about them still holds. */
export function rememberSchedule(getState: () => ViewerState): () => boolean {
  const now = () => {
    const { models, activeModelId, scheduleData, scheduleIsEdited, scheduleSourceModelId } = getState();
    const active = resolveScheduleSourceModelId(models, activeModelId, '__legacy__');
    return [scheduleData, scheduleIsEdited, scheduleSourceModelId, active, models.get(active)?.ifcDataStore];
  };
  const asked = now();
  return () => now().every((part, i) => part === asked[i]);
}

export function hasPendingScheduleEdits(state: PendingState, modelId: string): boolean {
  return state.scheduleSourceModelId === modelId
    && ((state.scheduleIsEdited ?? false) || countGeneratedTasks(state.scheduleData) > 0);
}

/** Unsaved work of a model that lives outside its mutation view: a pending
 *  georeference value, or the schedule it owns (generated tasks or edits). */
export function hasPendingWorkOutsideView(state: PendingState, modelId: string): boolean {
  return (state.georefMutations?.has(modelId) ?? false)
    || hasPendingScheduleEdits(state, modelId);
}
