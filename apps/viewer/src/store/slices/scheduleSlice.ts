/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schedule state slice — IFC 4D / IfcTask Gantt panel + schedule authoring.
 *
 * Composes cohesive domain modules:
 *   • `schedule-types.ts`        — slice, snapshot, and cross-slice contracts
 *   • `schedule-selectors.ts`    — pure range and playback-visibility selectors
 *   • `schedule-task-actions.ts` — task CRUD, time edits, and product assignment
 *   • `schedule-undo-actions.ts` — snapshot undo/redo stack and transactions
 *
 * Playback runtime state lives separately in `playbackSlice.ts`.
 */

import type { StateCreator } from 'zustand';
import type { ScheduleExtraction } from '@ifc-lite/parser';
import { parseIsoDate, resolveWorkScheduleFilter } from './schedule-edit-helpers.js';
import { taskStartEpoch, taskFinishEpoch } from './schedule-task-dates.js';
import {
  computeScheduleRange,
  computeHiddenProductIds,
  computeActiveProductIds,
} from './schedule-selectors.js';
import { createScheduleTaskActions } from './schedule-task-actions.js';
import { createScheduleUndoActions, syncScheduleDirtyModels } from './schedule-undo-actions.js';
import type {
  GanttTimeScale,
  ScheduleCrossSliceReads,
  ScheduleFieldPatchSnapshot,
  ScheduleFullSnapshot,
  ScheduleProductEditResult,
  ScheduleSlice,
  ScheduleSnapshot,
  ScheduleTimeRange,
} from './schedule-types.js';

export type {
  GanttTimeScale,
  ScheduleFieldPatchSnapshot,
  ScheduleFullSnapshot,
  ScheduleProductEditResult,
  ScheduleSlice,
  ScheduleSnapshot,
  ScheduleTimeRange,
};

export {
  computeScheduleRange,
  computeHiddenProductIds,
  computeActiveProductIds,
  taskStartEpoch,
  taskFinishEpoch,
  parseIsoDate,
};

// Re-exported from pure helpers so lean consumers can import without pulling the slice.
export { countGeneratedTasks } from './schedule-edit-helpers.js';

export const createScheduleSlice: StateCreator<
  ScheduleSlice & ScheduleCrossSliceReads,
  [],
  [],
  ScheduleSlice
> = (set, get) => ({
  // Initial state
  scheduleData: null,
  scheduleRange: null,
  activeWorkScheduleId: '',
  ganttPanelVisible: false,
  generateScheduleDialogOpen: false,
  expandedTaskGlobalIds: new Set(),
  hoveredTaskGlobalId: null,
  selectedTaskGlobalIds: new Set(),
  ganttTimeScale: 'week',
  scheduleSourceModelId: null,
  scheduleIsEdited: false,
  scheduleUndoStack: [],
  scheduleRedoStack: [],
  scheduleTransaction: { active: false, label: '', pushedAt: -1 },

  // Data & panel UI lifecycle
  setScheduleData: (scheduleData) => {
    const range = computeScheduleRange(scheduleData);
    set(state => {
      const activeId = state.activeModelId ?? null;
      const single = state.models && state.models.size === 1
        ? (state.models.keys().next().value as string | undefined) ?? null
        : null;
      const derivedSourceModelId = scheduleData ? (activeId ?? single) : null;
      return {
        scheduleData,
        scheduleRange: range,
        playbackTime: range?.start ?? 0,
        playbackIsPlaying: false,
        activeWorkScheduleId: resolveWorkScheduleFilter(scheduleData),
        expandedTaskGlobalIds: new Set(
          scheduleData?.tasks.filter(t => !t.parentGlobalId).map(t => t.globalId) ?? [],
        ),
        selectedTaskGlobalIds: new Set(),
        hoveredTaskGlobalId: null,
        scheduleSourceModelId: derivedSourceModelId,
        scheduleIsEdited: false,
        scheduleUndoStack: [],
        scheduleRedoStack: [],
        scheduleTransaction: { active: false, label: '', pushedAt: -1 },
      } as Partial<ScheduleSlice>;
    });
  },

  setGanttPanelVisible: (ganttPanelVisible) => set({ ganttPanelVisible }),
  toggleGanttPanel: () => set((s) => ({ ganttPanelVisible: !s.ganttPanelVisible })),
  setActiveWorkScheduleId: (activeWorkScheduleId) =>
    set(state => ({ activeWorkScheduleId: resolveWorkScheduleFilter(state.scheduleData, activeWorkScheduleId) })),
  setGanttTimeScale: (ganttTimeScale) => set({ ganttTimeScale }),
  setGenerateScheduleDialogOpen: (generateScheduleDialogOpen) => set({ generateScheduleDialogOpen }),

  toggleTaskExpanded: (globalId) => set((s) => {
    const next = new Set(s.expandedTaskGlobalIds);
    if (next.has(globalId)) next.delete(globalId);
    else next.add(globalId);
    return { expandedTaskGlobalIds: next };
  }),
  expandAllTasks: () => set((s) => ({
    expandedTaskGlobalIds: new Set(s.scheduleData?.tasks.map(t => t.globalId) ?? []),
  })),
  collapseAllTasks: () => set({ expandedTaskGlobalIds: new Set() }),

  setHoveredTaskGlobalId: (hoveredTaskGlobalId) => set({ hoveredTaskGlobalId }),
  setSelectedTaskGlobalIds: (ids) => set({ selectedTaskGlobalIds: new Set(ids) }),

  commitGeneratedSchedule: (data, sourceModelId) => {
    const range = computeScheduleRange(data);
    set(state => {
      const newDirty = new Set(state.dirtyModels);
      newDirty.add(sourceModelId);
      const bump = (state.mutationVersion ?? 0) + 1;
      return {
        scheduleData: data,
        scheduleRange: range,
        scheduleSourceModelId: sourceModelId,
        playbackTime: range?.start ?? 0,
        playbackIsPlaying: false,
        activeWorkScheduleId: resolveWorkScheduleFilter(data),
        expandedTaskGlobalIds: new Set(
          data.tasks.filter(t => !t.parentGlobalId).map(t => t.globalId),
        ),
        selectedTaskGlobalIds: new Set(),
        hoveredTaskGlobalId: null,
        scheduleIsEdited: false,
        scheduleUndoStack: [],
        scheduleRedoStack: [],
        scheduleTransaction: { active: false, label: '', pushedAt: -1 },
        dirtyModels: newDirty,
        mutationVersion: bump,
      } as Partial<ScheduleSlice>;
    });
  },

  clearGeneratedSchedule: () => {
    const current = get().scheduleData;
    if (!current || current.tasks.length === 0) return 0;

    const keptTasks = current.tasks.filter(t => t.expressId && t.expressId > 0);
    const removed = current.tasks.length - keptTasks.length;
    if (removed === 0) return 0;

    const keptTaskGlobalIds = new Set(keptTasks.map(t => t.globalId));
    const keptSequences = current.sequences.filter(
      s => keptTaskGlobalIds.has(s.relatingTaskGlobalId)
        && keptTaskGlobalIds.has(s.relatedTaskGlobalId),
    );
    const keptSchedules = keptTasks.length === 0
      ? []
      : current.workSchedules.filter(ws =>
          keptTasks.some(t => t.controllingScheduleGlobalIds.includes(ws.globalId)),
        );

    const next: ScheduleExtraction = keptTasks.length === 0
      ? { hasSchedule: false, workSchedules: [], tasks: [], sequences: [], workCalendars: [] }
      : { hasSchedule: true, workSchedules: keptSchedules, tasks: keptTasks, sequences: keptSequences, workCalendars: current.workCalendars ?? [] };

    const nextRange = computeScheduleRange(keptTasks.length === 0 ? null : next);
    const sourceModelId = get().scheduleSourceModelId;

    set(state => {
      const newDirty = new Set(state.dirtyModels);
      if (sourceModelId) {
        const hasPropertyEdits = state.mutationViews?.has(sourceModelId) ?? false;
        const hasGeorefEdits = state.georefMutations?.has(sourceModelId) ?? false;
        if (!hasPropertyEdits && !hasGeorefEdits) {
          newDirty.delete(sourceModelId);
        }
      }
      const bump = (state.mutationVersion ?? 0) + 1;
      return {
        scheduleData: keptTasks.length === 0 ? null : next,
        scheduleRange: nextRange,
        scheduleSourceModelId: keptTasks.length === 0 ? null : sourceModelId,
        playbackTime: nextRange?.start ?? 0,
        playbackIsPlaying: false,
        selectedTaskGlobalIds: new Set(),
        hoveredTaskGlobalId: null,
        scheduleIsEdited: false,
        scheduleUndoStack: [],
        scheduleRedoStack: [],
        scheduleTransaction: { active: false, label: '', pushedAt: -1 },
        dirtyModels: newDirty,
        mutationVersion: bump,
      } as Partial<ScheduleSlice>;
    });

    return removed;
  },

  discardSchedule: () => {
    const dirtyModels = syncScheduleDirtyModels(get(), false);
    get().setScheduleData(null);
    set(state => ({ dirtyModels, mutationVersion: (state.mutationVersion ?? 0) + 1 }) as Partial<ScheduleSlice>);
  },

  ...createScheduleTaskActions(set, get),
  ...createScheduleUndoActions(set, get),
});
