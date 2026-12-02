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
 * commits, then re-seeds from the store, which also undoes a refused commit.
 * Every other field re-seeds when its own store value changes (undo/redo, the
 * time value another field's commit derives), and switching task re-seeds all.
 * Focus alone does not count: a field with no keystroke has no draft to lose.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ScheduleTaskInfo } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { taskStartIso, taskExplicitFinishIso, taskDurationIso } from '@/store/slices/schedule-task-dates';

export type TaskDraftField = 'name' | 'identification' | 'start' | 'finish' | 'duration';
type DraftValues = Record<TaskDraftField, string>;
type TimePatch = { scheduleStart?: string; scheduleFinish?: string; scheduleDuration?: string };

const FIELDS: readonly TaskDraftField[] = ['name', 'identification', 'start', 'finish', 'duration'];
/** Rapid typing or picker-spinning commits once, not one undo snapshot per keystroke. */
const TIME_COMMIT_DELAY_MS = 200;
const MS_PER_DAY = 86_400_000;

interface DraftState {
  taskGlobalId: string;
  values: DraftValues;
  /** The store value each draft last took; null re-seeds it on the next render. */
  seeded: Record<TaskDraftField, string | null>;
  editing: Record<TaskDraftField, boolean>;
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
  const sources = useMemo(() => draftSources(task), [task]);
  const [state, setState] = useState(() => seedAll(taskGlobalId, sources));
  const synced = resync(state, taskGlobalId, sources);
  // A conditional setState during render, not a side effect (#12220).
  if (synced !== state) setState(synced);

  const pending = useRef<{ timer: number; commit: () => void } | null>(null);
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
    setState((s) => ({ ...s, values: { ...s.values, [field]: value }, editing: { ...s.editing, [field]: true } }));
    const patch = timePatch(field, value);
    if (patch === undefined) return;
    if (pending.current) window.clearTimeout(pending.current.timer);
    // A draft that is not a number yet replaces the earlier keystroke's commit with none.
    if (patch === null) { pending.current = null; return; }
    const commit = () => updateTaskTime(taskGlobalId, patch);
    pending.current = { commit, timer: window.setTimeout(() => { pending.current = null; commit(); }, TIME_COMMIT_DELAY_MS) };
  };

  const endEdit = (field: TaskDraftField) => {
    flush();
    const value = synced.values[field];
    if (task && value !== sources[field]) {
      if (field === 'name') updateTask(taskGlobalId, { name: value });
      else if (field === 'identification') updateTask(taskGlobalId, { identification: value || undefined });
    }
    setState((s) => ({ ...s, editing: { ...s.editing, [field]: false }, seeded: { ...s.seeded, [field]: null } }));
  };

  return { values: synced.values, edit, endEdit };
}

function seedAll(taskGlobalId: string, sources: DraftValues): DraftState {
  const editing = { name: false, identification: false, start: false, finish: false, duration: false };
  return { taskGlobalId, values: sources, seeded: sources, editing };
}

/** The state with every draft the rule says to re-seed taken from `sources`; the same object when none is. */
function resync(state: DraftState, taskGlobalId: string, sources: DraftValues): DraftState {
  if (state.taskGlobalId !== taskGlobalId) return seedAll(taskGlobalId, sources);
  const stale = FIELDS.filter((f) => !state.editing[f] && state.seeded[f] !== sources[f]);
  if (stale.length === 0) return state;
  const values = { ...state.values };
  const seeded = { ...state.seeded };
  for (const f of stale) values[f] = seeded[f] = sources[f];
  return { ...state, values, seeded };
}

/** The store patch a time draft commits; null when the draft is not committable; undefined for a text field. */
function timePatch(field: TaskDraftField, value: string): TimePatch | null | undefined {
  if (field === 'start') return { scheduleStart: value ? `${value}:00` : undefined };
  if (field === 'finish') return { scheduleFinish: value ? `${value}:00` : undefined };
  if (field !== 'duration') return undefined;
  const days = parseFloat(value);
  return Number.isFinite(days) && days >= 0 ? { scheduleDuration: daysToIso(days) } : null;
}

/** Each field's value as its input shows it. */
function draftSources(task: ScheduleTaskInfo | null): DraftValues {
  const text = { name: task?.name ?? '', identification: task?.identification ?? '' };
  if (!task?.taskTime) return { ...text, start: '', finish: '', duration: '' };
  // The window the Gantt draws (#6803); `updateTaskTime` seeds early dates as planned on first edit.
  const [startIso, finishIso, duration] = [taskStartIso(task), taskExplicitFinishIso(task), taskDurationIso(task)];
  const start = parseIso(startIso);
  const finish = parseIso(finishIso);
  let durationDays = 0;
  if (start !== undefined && finish !== undefined) {
    durationDays = Math.round(((finish - start) / MS_PER_DAY) * 100) / 100;
  } else if (duration) {
    durationDays = isoDurationToDays(duration);
  }
  return {
    ...text,
    start: toDatetimeLocal(startIso),
    finish: toDatetimeLocal(finishIso),
    duration: durationDays === 0 ? '' : String(durationDays),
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

function parseIso(iso?: string): number | undefined {
  if (!iso) return undefined;
  const hasTz = /Z$|[+-]\d{2}:?\d{2}$/.test(iso);
  const t = Date.parse(hasTz ? iso : `${iso}Z`);
  return Number.isNaN(t) ? undefined : t;
}

function isoDurationToDays(iso: string): number {
  const match = iso.match(
    /^P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/,
  );
  if (!match) return 0;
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
