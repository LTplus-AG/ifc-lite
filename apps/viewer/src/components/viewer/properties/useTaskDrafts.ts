/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The task editor's field drafts: what each input shows, how it commits, and
 * when it follows the store (#12306).
 *
 * The rule: a field is being edited from its first keystroke until it blurs.
 * While it is, its draft ignores the store, so its own debounced commit cannot
 * rewrite what the user is typing (`1.` stays `1.`, `0` stays `0`). On blur it
 * commits and drops its draft, so it shows the store again, which also undoes
 * a refused commit. Every other field always shows its store value (undo/redo,
 * the time value another field's commit derives), and switching task drops all
 * drafts. Focus alone does not count: a field with no keystroke has no draft.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ScheduleTaskInfo } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { extractIsoOffset, parseIsoDate } from '@/store/slices/schedule-edit-helpers';
import { taskStartIso, taskExplicitFinishIso, taskDurationIso } from '@/store/slices/schedule-task-dates';

export type TaskDraftField = 'name' | 'identification' | 'start' | 'finish' | 'duration';
type DraftValues = Record<TaskDraftField, string>;
type TimePatch = { scheduleStart?: string; scheduleFinish?: string; scheduleDuration?: string };

/** Rapid typing or picker-spinning commits once, not one undo snapshot per keystroke. */
const TIME_COMMIT_DELAY_MS = 200;
const MS_PER_DAY = 86_400_000;

/** Typed values of the fields being edited; every other field shows the store's value. */
interface DraftState {
  taskGlobalId: string;
  drafts: Partial<DraftValues>;
}

export interface TaskDrafts {
  values: DraftValues;
  /** A keystroke: update the draft, and for a time field schedule its commit. */
  edit: (field: TaskDraftField, value: string) => void;
  /** Blur: commit the field now, then show the store's value again. */
  endEdit: (field: TaskDraftField) => void;
}

export function useTaskDrafts(taskGlobalId: string, task: ScheduleTaskInfo | null): TaskDrafts {
  const updateTask = useViewerStore((s) => s.updateTask);
  const updateTaskTime = useViewerStore((s) => s.updateTaskTime);
  const sources = draftSources(task);
  const [state, setState] = useState<DraftState>({ taskGlobalId, drafts: {} });
  // Switching task drops every draft: a conditional setState during render, not a side effect (#12220).
  if (state.taskGlobalId !== taskGlobalId) setState({ taskGlobalId, drafts: {} });
  // React discards this render after that setState, so the old drafts are never shown.
  const values = { ...sources, ...state.drafts };

  const pending = useRef<{ field: TaskDraftField; timer: number; commit: () => void } | null>(null);
  const flush = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    window.clearTimeout(p.timer);
    p.commit();
  }, []);
  // Flush on unmount or task switch so no edit is silently dropped.
  useEffect(() => flush, [taskGlobalId, flush]);

  const edit = (field: TaskDraftField, value: string) => {
    setState((s) => ({ ...s, drafts: { ...s.drafts, [field]: value } }));
    const patch = timePatch(field, value, task);
    if (!patch) {
      // A cleared date segment supersedes the pending value for that input.
      if ((field === 'start' || field === 'finish') && pending.current?.field === field) {
        window.clearTimeout(pending.current.timer);
        pending.current = null;
      }
      return;
    }
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = { field, commit: () => updateTaskTime(taskGlobalId, patch), timer: window.setTimeout(flush, TIME_COMMIT_DELAY_MS) };
  };

  const endEdit = (field: TaskDraftField) => {
    flush();
    const value = values[field];
    if (task && value !== sources[field]) {
      if (field === 'name') updateTask(taskGlobalId, { name: value });
      else if (field === 'identification') updateTask(taskGlobalId, { identification: value || undefined });
    }
    setState((s) => {
      const drafts = { ...s.drafts };
      delete drafts[field];
      return { ...s, drafts };
    });
  };

  return { values, edit, endEdit };
}

/** The store patch a time draft commits; null for a text field or an incomplete time value. */
function timePatch(field: TaskDraftField, value: string, task: ScheduleTaskInfo | null): TimePatch | null {
  if (field === 'start' || field === 'finish') {
    if (!value) return null;
    const withSeconds = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? `${value}:00` : value;
    const startIso = task ? taskStartIso(task) : undefined;
    const finishIso = task ? taskExplicitFinishIso(task) : undefined;
    const sourceIso = field === 'start' ? (startIso ?? finishIso) : (finishIso ?? startIso);
    const iso = extractIsoOffset(value) ? withSeconds : `${withSeconds}${extractIsoOffset(sourceIso)}`;
    return field === 'start' ? { scheduleStart: iso } : { scheduleFinish: iso };
  }
  if (field !== 'duration') return null;
  const days = parseFloat(value);
  return Number.isFinite(days) && days >= 0 ? { scheduleDuration: daysToIso(days) } : null;
}

/** Each field's value as its input shows it. */
function draftSources(task: ScheduleTaskInfo | null): DraftValues {
  const text = { name: task?.name ?? '', identification: task?.identification ?? '' };
  if (!task?.taskTime) return { ...text, start: '', finish: '', duration: '' };
  // The window the Gantt draws (#6803); `updateTaskTime` seeds early dates as planned on first edit.
  const [startIso, finishIso, duration] = [taskStartIso(task), taskExplicitFinishIso(task), taskDurationIso(task)];
  const start = parseIsoDate(startIso);
  const finish = parseIsoDate(finishIso);
  let durationDays: number | undefined;
  if (start !== undefined && finish !== undefined) {
    durationDays = Math.round(((finish - start) / MS_PER_DAY) * 100) / 100;
  } else if (duration) {
    durationDays = isoDurationToDays(duration);
  }
  return {
    ...text,
    start: toDatetimeLocal(startIso),
    finish: toDatetimeLocal(finishIso),
    duration: durationDays === undefined ? '' : String(durationDays),
  };
}

/** ISO-8601 → `datetime-local` string (strips seconds and any TZ). */
function toDatetimeLocal(iso?: string): string {
  if (!iso) return '';
  // Accept both `2024-05-01T08:00:00` and `2024-05-01T08:00:00Z`; the
  // `<input type=datetime-local>` doesn't take TZ info, so we just
  // trim whatever's past the minute segment.
  const trimmed = iso.replace(/(Z|[+-]\d{2}:?\d{2})$/, '');
  return trimmed.slice(0, 16);
}

function isoDurationToDays(iso: string): number | undefined {
  const match = iso.match(
    /^P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/,
  );
  if (!match) return undefined;
  const [, y, mo, w, d, h, mi, s] = match;
  const days =
    (y ? parseFloat(y) * 365.2425 : 0) +
    (mo ? parseFloat(mo) * 30.4369 : 0) +
    (w ? parseFloat(w) * 7 : 0) +
    (d ? parseFloat(d) : 0) +
    (h ? parseFloat(h) / 24 : 0) +
    (mi ? parseFloat(mi) / 1440 : 0) +
    (s ? parseFloat(s) / 86_400 : 0);
  return Math.round(days * 100) / 100;
}

function daysToIso(days: number): string {
  if (days === 0) return 'PT0S';
  const wholeDays = Math.floor(days);
  const fractionalMs = Math.round((days - wholeDays) * MS_PER_DAY);
  const hours = Math.floor(fractionalMs / 3_600_000);
  const mins = Math.floor((fractionalMs - hours * 3_600_000) / 60_000);
  let out = 'P';
  if (wholeDays > 0) out += `${wholeDays}D`;
  if (hours > 0 || mins > 0) {
    out += 'T';
    if (hours > 0) out += `${hours}H`;
    if (mins > 0) out += `${mins}M`;
  }
  return out === 'P' ? 'P0D' : out;
}
