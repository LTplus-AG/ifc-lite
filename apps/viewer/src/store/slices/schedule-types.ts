/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Type contracts for the 4D schedule slice (`scheduleSlice.ts` and its
 * action/selector sibling modules).
 */

import type { ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';

export type GanttTimeScale = 'hour' | 'day' | 'week' | 'month' | 'year';

/** Ids an assign/unassign refused because the schedule's model does not own them. */
export interface ScheduleProductEditResult { skippedForeign: number }

/**
 * Undo / redo entry — discriminated union with two kinds:
 *   • `kind: 'full'` — deep clone of `scheduleData` (structural edits & transactions).
 *   • `kind: 'fieldPatch'` — sparse before-state of changed fields on one task.
 */
export interface ScheduleFullSnapshot {
  kind: 'full';
  label: string;
  data: ScheduleExtraction | null;
  range: ScheduleTimeRange | null;
  isEdited: boolean;
}

export interface ScheduleFieldPatchSnapshot {
  kind: 'fieldPatch';
  label: string;
  taskGlobalId: string;
  /** Fields on the task as they were BEFORE the edit. Sparse. */
  before: Partial<ScheduleTaskInfo>;
  /** Range before the edit — restored verbatim on undo. */
  priorRange: ScheduleTimeRange | null;
  /** `scheduleIsEdited` flag before the edit. */
  priorIsEdited: boolean;
}

export type ScheduleSnapshot = ScheduleFullSnapshot | ScheduleFieldPatchSnapshot;

export interface ScheduleTimeRange {
  /** Earliest task start time, epoch ms. */
  start: number;
  /** Latest task finish time, epoch ms. */
  end: number;
  /** true when task dates were synthesized from durations (no ScheduleStart values). */
  synthetic: boolean;
}

export interface ScheduleTransactionState {
  active: boolean;
  label: string;
  pushedAt: number;
  /** Pre-transaction snapshot held outside undo history until a change commits (#15623). */
  snapshot?: ScheduleFullSnapshot | null;
  /** True once an edit inside this transaction mutates schedule state (#15623). */
  dirty?: boolean;
}

export interface ScheduleSlice {
  // ── Data ──────────────────────────────────────────────
  scheduleData: ScheduleExtraction | null;
  scheduleRange: ScheduleTimeRange | null;
  activeWorkScheduleId: string;

  // ── Panel UI ──────────────────────────────────────────
  ganttPanelVisible: boolean;
  generateScheduleDialogOpen: boolean;
  expandedTaskGlobalIds: Set<string>;
  hoveredTaskGlobalId: string | null;
  selectedTaskGlobalIds: Set<string>;
  ganttTimeScale: GanttTimeScale;

  scheduleSourceModelId: string | null;
  scheduleIsEdited: boolean;
  scheduleUndoStack: ScheduleSnapshot[];
  scheduleRedoStack: ScheduleSnapshot[];
  scheduleTransaction: ScheduleTransactionState;

  // ── Actions ──────────────────────────────────────────
  setScheduleData: (data: ScheduleExtraction | null) => void;
  setGanttPanelVisible: (visible: boolean) => void;
  toggleGanttPanel: () => void;
  setActiveWorkScheduleId: (globalId: string) => void;
  setGanttTimeScale: (scale: GanttTimeScale) => void;

  setGenerateScheduleDialogOpen: (open: boolean) => void;

  toggleTaskExpanded: (globalId: string) => void;
  expandAllTasks: () => void;
  collapseAllTasks: () => void;
  setHoveredTaskGlobalId: (globalId: string | null) => void;
  setSelectedTaskGlobalIds: (globalIds: string[]) => void;

  commitGeneratedSchedule: (data: ScheduleExtraction, sourceModelId: string) => void;
  clearGeneratedSchedule: () => number;
  /** Drop the schedule on screen with every edit and generated task; the Gantt panel then reads the active model's again. */
  discardSchedule: () => void;

  // ── Schedule editing (P1) ──────────────────────────────
  updateTask: (
    globalId: string,
    patch: Partial<Pick<ScheduleTaskInfo,
      'name' | 'identification' | 'description' | 'longDescription'
      | 'objectType' | 'predefinedType' | 'isMilestone'>>,
  ) => void;
  updateTaskTime: (
    globalId: string,
    patch: { scheduleStart?: string; scheduleFinish?: string; scheduleDuration?: string },
  ) => void;
  assignProductsToTask: (taskGlobalId: string, globalProductIds: number[]) => ScheduleProductEditResult;
  unassignProductsFromTask: (taskGlobalId: string, globalProductIds: number[]) => ScheduleProductEditResult;
  deleteTask: (globalId: string) => void;
  addTask: (options?: {
    afterGlobalId?: string;
    parentGlobalId?: string | null;
    nameDefault?: string;
    predefinedTypeDefault?: string;
    durationDays?: number;
  }) => string;
  moveTask: (globalId: string, newIndex: number) => void;

  // ── Undo / redo ────────────────────────────────────────
  undoScheduleEdit: () => void;
  redoScheduleEdit: () => void;
  beginScheduleTransaction: (label: string) => void;
  endScheduleTransaction: () => void;
  abortScheduleTransaction: () => void;
}

/**
 * Narrow cross-slice projection read/written by the schedule slice so we
 * never import sibling slice modules (avoiding cycles through store/index.ts).
 */
export interface ScheduleCrossSliceReads {
  activeModelId?: string | null;
  models?: Map<string, unknown>;
  resolveGlobalIdInModel?: (modelId: string, globalId: number) => { expressId: number } | null;
  dirtyModels?: Set<string>;
  mutationVersion?: number;
  mutationViews?: Map<string, unknown>;
  georefMutations?: Map<string, unknown>;
}

export type ScheduleStoreState = ScheduleSlice & ScheduleCrossSliceReads;

export type ScheduleSet = (
  patch:
    | Partial<ScheduleSlice>
    | ((state: ScheduleStoreState) => Partial<ScheduleSlice>),
) => void;

export type ScheduleGet = () => ScheduleStoreState;
