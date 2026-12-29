/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Snapshot undo/redo stack, edit finalisation, and transaction coalescing for
 * the 4D schedule slice.
 */

import type { ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';
import { cloneExtraction } from './schedule-edit-helpers.js';
import { computeScheduleRange } from './schedule-selectors.js';
import type {
  ScheduleFieldPatchSnapshot,
  ScheduleFullSnapshot,
  ScheduleGet,
  ScheduleSet,
  ScheduleSlice,
  ScheduleSnapshot,
  ScheduleStoreState,
} from './schedule-types.js';

export const SCHEDULE_STACK_MAX = 50;

/**
 * Push a pre-mutation FULL snapshot onto the undo stack and clear redo.
 * Skipped while a transaction is active unless `forceIgnoreTxn` is true.
 */
export function pushScheduleSnapshot(
  get: ScheduleGet,
  set: ScheduleSet,
  label: string,
  forceIgnoreTxn = false,
): void {
  const s = get();
  if (s.scheduleTransaction.active && !forceIgnoreTxn) return;
  if (!s.scheduleData) return;
  const entry: ScheduleFullSnapshot = {
    kind: 'full',
    label,
    data: cloneExtraction(s.scheduleData),
    range: s.scheduleRange,
    isEdited: s.scheduleIsEdited,
  };
  const nextUndo = [...s.scheduleUndoStack, entry].slice(-SCHEDULE_STACK_MAX);
  set({
    scheduleUndoStack: nextUndo,
    scheduleRedoStack: [], // fork — clear redo
  });
}

/**
 * Push a pre-mutation FIELD-PATCH snapshot for a single-task edit.
 * Captures only the task's globalId + the before-state of changed fields.
 */
export function pushFieldPatchSnapshot(
  get: ScheduleGet,
  set: ScheduleSet,
  label: string,
  taskGlobalId: string,
  beforeFields: Partial<ScheduleTaskInfo>,
): void {
  const s = get();
  if (s.scheduleTransaction.active) return;
  if (!s.scheduleData) return;
  const entry: ScheduleFieldPatchSnapshot = {
    kind: 'fieldPatch',
    label,
    taskGlobalId,
    before: beforeFields,
    priorRange: s.scheduleRange,
    priorIsEdited: s.scheduleIsEdited,
  };
  const nextUndo = [...s.scheduleUndoStack, entry].slice(-SCHEDULE_STACK_MAX);
  set({
    scheduleUndoStack: nextUndo,
    scheduleRedoStack: [], // fork — clear redo
  });
}

/**
 * Capture the current value of the given fields from a task so undo can
 * restore them without aliasing nested structs.
 */
export function pickExistingFields(
  task: ScheduleTaskInfo,
  keys: ReadonlyArray<keyof ScheduleTaskInfo>,
): Partial<ScheduleTaskInfo> {
  const out: Partial<ScheduleTaskInfo> = {};
  for (const k of keys) {
    const v = task[k];
    if (v === undefined) {
      (out as Record<string, unknown>)[k] = undefined;
    } else if (typeof v === 'object' && v !== null) {
      (out as Record<string, unknown>)[k] = structuredClone(v);
    } else {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

/**
 * Finalise an edit: replace `scheduleData`, recompute range, flip the
 * edited flag, cross-slice-mark dirty, bump mutation version.
 */
export function commitEdit(
  get: ScheduleGet,
  set: ScheduleSet,
  next: ScheduleExtraction,
  extra?: Partial<ScheduleSlice>,
): void {
  const range = computeScheduleRange(next);
  set(state => {
    const sourceModelId = extra?.scheduleSourceModelId ?? state.scheduleSourceModelId;
    const newDirty = new Set(state.dirtyModels);
    if (sourceModelId) newDirty.add(sourceModelId);
    const bump = (state.mutationVersion ?? 0) + 1;
    const txnPatch = state.scheduleTransaction.active && !state.scheduleTransaction.dirty
      ? { scheduleTransaction: { ...state.scheduleTransaction, dirty: true } }
      : null;
    return {
      ...extra,
      ...txnPatch,
      scheduleData: next,
      scheduleRange: range,
      scheduleIsEdited: true,
      dirtyModels: newDirty,
      mutationVersion: bump,
    } as Partial<ScheduleSlice>;
  });
  void get();
}

/**
 * Build an inverse snapshot of the current state matching the popped entry's
 * kind so undo -> redo -> undo restores byte-identical state.
 */
function captureInverseSnapshot(
  state: ScheduleSlice,
  entry: ScheduleSnapshot,
): ScheduleSnapshot {
  if (entry.kind === 'full') {
    return {
      kind: 'full',
      label: entry.label,
      data: state.scheduleData ? cloneExtraction(state.scheduleData) : null,
      range: state.scheduleRange,
      isEdited: state.scheduleIsEdited,
    };
  }
  const task = state.scheduleData?.tasks.find(t => t.globalId === entry.taskGlobalId);
  const keys = Object.keys(entry.before) as Array<keyof ScheduleTaskInfo>;
  const currentFields = task ? pickExistingFields(task, keys) : {};
  return {
    kind: 'fieldPatch',
    label: entry.label,
    taskGlobalId: entry.taskGlobalId,
    before: currentFields,
    priorRange: state.scheduleRange,
    priorIsEdited: state.scheduleIsEdited,
  };
}

export function syncScheduleDirtyModels(state: ScheduleStoreState, isEdited: boolean): Set<string> {
  const newDirty = new Set(state.dirtyModels);
  const sourceModelId = state.scheduleSourceModelId;
  if (sourceModelId) {
    if (isEdited) {
      newDirty.add(sourceModelId);
    } else {
      const hasPropertyEdits = state.mutationViews?.has(sourceModelId) ?? false;
      const hasGeorefEdits = state.georefMutations?.has(sourceModelId) ?? false;
      if (!hasPropertyEdits && !hasGeorefEdits) {
        newDirty.delete(sourceModelId);
      }
    }
  }
  return newDirty;
}

/**
 * Restore a snapshot (shared by undo, redo, and transaction abort).
 */
function applySnapshot(
  get: ScheduleGet,
  set: ScheduleSet,
  snap: ScheduleSnapshot,
  newUndo: ScheduleSnapshot[],
  newRedo: ScheduleSnapshot[],
): void {
  if (snap.kind === 'full') {
    set(state => {
      const newDirty = syncScheduleDirtyModels(state, snap.isEdited);
      const bump = (state.mutationVersion ?? 0) + 1;
      return {
        scheduleData: snap.data,
        scheduleRange: snap.range,
        scheduleIsEdited: snap.isEdited,
        scheduleUndoStack: newUndo,
        scheduleRedoStack: newRedo,
        dirtyModels: newDirty,
        mutationVersion: bump,
      } as Partial<ScheduleSlice>;
    });
    void get();
    return;
  }

  set(state => {
    const newDirty = syncScheduleDirtyModels(state, snap.priorIsEdited);
    const bump = (state.mutationVersion ?? 0) + 1;

    const current = state.scheduleData;
    let nextData: ScheduleExtraction | null = current;
    if (current) {
      const idx = current.tasks.findIndex(t => t.globalId === snap.taskGlobalId);
      if (idx >= 0) {
        const nextTasks = current.tasks.slice();
        nextTasks[idx] = { ...current.tasks[idx], ...snap.before };
        nextData = { ...current, tasks: nextTasks };
      }
    }

    return {
      scheduleData: nextData,
      scheduleRange: snap.priorRange,
      scheduleIsEdited: snap.priorIsEdited,
      scheduleUndoStack: newUndo,
      scheduleRedoStack: newRedo,
      dirtyModels: newDirty,
      mutationVersion: bump,
    } as Partial<ScheduleSlice>;
  });
  void get();
}

export type ScheduleUndoActions = Pick<
  ScheduleSlice,
  | 'undoScheduleEdit'
  | 'redoScheduleEdit'
  | 'beginScheduleTransaction'
  | 'endScheduleTransaction'
  | 'abortScheduleTransaction'
>;

export function createScheduleUndoActions(set: ScheduleSet, get: ScheduleGet): ScheduleUndoActions {
  return {
    undoScheduleEdit: () => {
      const s = get();
      if (s.scheduleUndoStack.length === 0) return;
      const top = s.scheduleUndoStack[s.scheduleUndoStack.length - 1];
      const newUndo = s.scheduleUndoStack.slice(0, -1);
      const redoEntry = captureInverseSnapshot(s, top);
      const newRedo = [...s.scheduleRedoStack, redoEntry].slice(-SCHEDULE_STACK_MAX);
      applySnapshot(get, set, top, newUndo, newRedo);
    },

    redoScheduleEdit: () => {
      const s = get();
      if (s.scheduleRedoStack.length === 0) return;
      const top = s.scheduleRedoStack[s.scheduleRedoStack.length - 1];
      const newRedo = s.scheduleRedoStack.slice(0, -1);
      const undoEntry = captureInverseSnapshot(s, top);
      const newUndo = [...s.scheduleUndoStack, undoEntry].slice(-SCHEDULE_STACK_MAX);
      applySnapshot(get, set, top, newUndo, newRedo);
    },

    beginScheduleTransaction: (label) => {
      const s = get();
      if (s.scheduleTransaction.active) return;
      // Hold the pre-transaction snapshot outside the undo stack so a cancelled
      // or no-op drag neither evicts history at the 50-entry cap nor clears redo (#15623).
      const snapshot: ScheduleFullSnapshot | null = s.scheduleData
        ? {
            kind: 'full',
            label,
            data: cloneExtraction(s.scheduleData),
            range: s.scheduleRange,
            isEdited: s.scheduleIsEdited,
          }
        : null;
      set({
        scheduleTransaction: {
          active: true,
          label,
          pushedAt: s.scheduleUndoStack.length,
          snapshot,
          dirty: false,
        },
      });
    },

    endScheduleTransaction: () => {
      const s = get();
      const txn = s.scheduleTransaction;
      const closed = { active: false, label: '', pushedAt: -1 };
      if (!txn.active || !txn.dirty || !txn.snapshot) {
        set({ scheduleTransaction: closed });
        return;
      }
      const nextUndo = [...s.scheduleUndoStack, txn.snapshot].slice(-SCHEDULE_STACK_MAX);
      set({
        scheduleUndoStack: nextUndo,
        scheduleRedoStack: [], // fork — clear redo only on committed change
        scheduleTransaction: closed,
      });
    },

    abortScheduleTransaction: () => {
      const s = get();
      const txn = s.scheduleTransaction;
      if (!txn.active) return;
      if (txn.dirty && txn.snapshot) {
        applySnapshot(get, set, txn.snapshot, s.scheduleUndoStack, s.scheduleRedoStack);
      }
      set({ scheduleTransaction: { active: false, label: '', pushedAt: -1 } });
    },
  };
}
