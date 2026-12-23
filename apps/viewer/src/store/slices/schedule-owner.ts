/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What becomes of the schedule when the file it was read from goes away.
 *
 * A schedule names its model in `scheduleSourceModelId`. In a session without
 * a registered model there is no id to name, and an export gives such a
 * schedule to whichever file is open. So it has to leave with its file, or
 * the next file gets its tasks. A schedule that names a model is safe: only
 * that model is written with it, and `realignLoadedModels` relies on finding
 * it after it cleared all models and loads them again under the same ids.
 */

import type { ViewerState } from '../index.js';
import { hasPendingScheduleEdits } from './pending-outside-view.js';

type OpenFile = { source?: { readonly length: number } } | null | undefined;

/** Ids that stand for "the file without a registered model": in the export services, and in the agent host. */
const UNREGISTERED_IDS: readonly string[] = ['__legacy__', 'default'];

/** The schedule with its owner, unsaved edits and undo history: they only make sense together. */
export const noSchedule = () => ({
  scheduleData: null,
  scheduleRange: null,
  activeWorkScheduleId: '',
  expandedTaskGlobalIds: new Set<string>(),
  hoveredTaskGlobalId: null,
  selectedTaskGlobalIds: new Set<string>(),
  scheduleSourceModelId: null,
  scheduleIsEdited: false,
  scheduleUndoStack: [],
  scheduleRedoStack: [],
  scheduleTransaction: { active: false, label: '', pushedAt: -1 },
});

/** Whether there is a schedule, or edits of one, that names no registered model as its owner. */
function hasUnownedSchedule(state: Partial<ViewerState>): boolean {
  const owner = state.scheduleSourceModelId;
  if (owner && (!UNREGISTERED_IDS.includes(owner) || state.models?.has(owner))) return false;
  return !!state.scheduleData || !!state.scheduleIsEdited
    || !!state.scheduleUndoStack?.length || !!state.scheduleRedoStack?.length || !!state.scheduleTransaction?.active;
}

/** `dirtyModels` without the mark that only the schedule had set. */
function withoutScheduleMark(state: Partial<ViewerState>): Set<string> {
  const dirtyModels = new Set(state.dirtyModels);
  const owner = state.scheduleSourceModelId;
  const view = owner ? state.mutationViews?.get(owner) : undefined;
  // A view can be there without a change in it: reading a property is enough to make one.
  const viewChanged = view !== undefined && (view.hasPendingChanges() || view.getMutationCount() > 0);
  if (owner && !viewChanged && !state.georefMutations?.has(owner)) dirtyModels.delete(owner);
  return dirtyModels;
}

/** Drop a schedule without a registered owner, because its file is gone. */
export function dropUnownedSchedule(state: Partial<ViewerState>): Partial<ViewerState> {
  if (!hasUnownedSchedule(state)) return {};
  return {
    ...noSchedule(), playbackTime: 0, playbackIsPlaying: false, animationEnabled: false,
    dirtyModels: withoutScheduleMark(state), mutationVersion: (state.mutationVersion ?? 0) + 1,
  };
}

/**
 * A fuller parse of the same bytes is still the same file. Files without bytes
 * all share one empty source, so that tells nothing about them.
 */
const isSameFile = (previous: OpenFile, next: OpenFile): boolean =>
  next === previous || (!!next?.source?.length && next.source === previous?.source);

/** Another file takes the place of the open one, which has no registered model. */
export function scheduleAfterFileChange(state: Partial<ViewerState>, next: OpenFile): Partial<ViewerState> {
  return !state.ifcDataStore || isSameFile(state.ifcDataStore, next) ? {} : dropUnownedSchedule(state);
}

/**
 * The first model of the session is registered. If it is the file that was
 * open before, its schedule now names it, and an export finds the edits.
 */
export function scheduleAfterRegistering(
  state: Partial<ViewerState>,
  model: { readonly id: string; readonly ifcDataStore?: OpenFile },
): Partial<ViewerState> {
  if (!state.ifcDataStore || !hasUnownedSchedule(state)) return {};
  if (!isSameFile(state.ifcDataStore, model.ifcDataStore)) return dropUnownedSchedule(state);
  const dirtyModels = withoutScheduleMark(state);
  if (hasPendingScheduleEdits({ ...state, scheduleSourceModelId: model.id }, model.id)) dirtyModels.add(model.id);
  return { scheduleSourceModelId: model.id, dirtyModels, mutationVersion: (state.mutationVersion ?? 0) + 1 };
}
