/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `scheduleSlice`'s contribution to the store teardown registry (`store/teardown.ts`).
 *
 * SEPARATE FILE, not the bottom of `scheduleSlice.ts`, because that file sits
 * at its module-size budget exactly (1317 lines, frozen by
 * `scripts/module-size-allowlist.txt`): a single added line fails the ratchet,
 * and raising a budget to make room for a refactor is what the gate exists to
 * stop. Splitting at the teardown seam is the supported answer, and
 * `schedule-edit-helpers.ts` is the same slice's existing precedent for a
 * sibling module of this slice.
 *
 * Every value below is the slice's own initial value (`scheduleSlice.ts`).
 */

import { defineSliceTeardown, notApplicable } from '../teardown.js';
import type { ScheduleSlice } from './schedule-types.js';

/** The schedule with its owner, unsaved edits and undo history: they only make sense together. */
const noSchedule = () => ({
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

type OpenFile = { source?: { readonly length: number } } | null | undefined;

/**
 * Drop the schedule of a file without a registered model when another file
 * takes its place: nothing names its owner, so an export would write it, or
 * its edits, into the new file. A fuller parse of the same bytes keeps it.
 * Files without bytes all share one empty source, so that tells nothing.
 */
export function dropReplacedFileSchedule(
  state: { ifcDataStore: OpenFile; models: ReadonlyMap<string, unknown> } & Partial<Pick<ScheduleSlice, 'scheduleSourceModelId'>>,
  next: OpenFile,
) {
  const previous = state.ifcDataStore;
  if (!previous || next === previous || (next?.source?.length && next.source === previous.source)) return {};
  if (state.scheduleSourceModelId && state.models.has(state.scheduleSourceModelId)) return {};
  return { ...noSchedule(), playbackTime: 0, playbackIsPlaying: false };
}

/**
 * Schedule (4D) — drop panel + data; definitions are re-extracted on next load.
 *
 * `ganttTimeScale` is deliberately absent from both `owns` and the body: it is
 * a user preference that survives file loads, as are `playbackSpeed` and
 * `playbackLoop` over in `playbackSlice`.
 *
 * `clearGeneratedSchedule()` is called by `removeModel` when the federation
 * empties. That stays an entry-point side effect: it prunes generated tasks out
 * of a surviving `scheduleData` rather than dropping the whole extraction, so
 * it is not this teardown under another name.
 */
export const scheduleTeardown = defineSliceTeardown(
  'scheduleSlice',
  [
    'ganttPanelVisible',
    'generateScheduleDialogOpen',
    'scheduleData',
    'scheduleRange',
    'activeWorkScheduleId',
    'expandedTaskGlobalIds',
    'hoveredTaskGlobalId',
    'selectedTaskGlobalIds',
    'scheduleSourceModelId',
    'scheduleIsEdited',
    'scheduleUndoStack',
    'scheduleRedoStack',
    'scheduleTransaction',
  ],
  {
    'session-reset': () => ({
      ganttPanelVisible: false,
      generateScheduleDialogOpen: false,
      ...noSchedule(),
    }),
    'model-removed': notApplicable,
    'all-models-cleared': notApplicable,
  },
);
