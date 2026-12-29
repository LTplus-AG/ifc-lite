/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure derived selectors for the 4D schedule slice: time-range computation
 * and playback visibility/active-front product ID sets.
 */

import type { ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';
import { taskProductExpressIds } from '@ifc-lite/parser';
import { taskStartEpoch, taskFinishEpoch } from './schedule-task-dates.js';
import type { ScheduleTimeRange } from './schedule-types.js';

/**
 * Compute the schedule time range across all tasks. Prefers real dates from
 * TaskTime attributes; falls back to a synthetic 0 … +30d window.
 */
export function computeScheduleRange(data: ScheduleExtraction | null): ScheduleTimeRange | null {
  if (!data || data.tasks.length === 0) return null;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const task of data.tasks) {
    const start = taskStartEpoch(task);
    const finish = taskFinishEpoch(task);
    // Use whichever datapoint we have — a task with only ScheduleFinish still
    // anchors the range. Folding start into `max` (and finish into `min`) keeps
    // the range deterministic even when only one end is defined.
    if (start !== undefined) {
      min = Math.min(min, start);
      max = Math.max(max, start);
    }
    if (finish !== undefined) {
      min = Math.min(min, finish);
      max = Math.max(max, finish);
    }
  }
  if (Number.isFinite(min) && Number.isFinite(max) && max >= min) {
    // Single-point schedules get a nominal 1-day tail so the Gantt has something to render.
    return { start: min, end: max === min ? min + 86_400_000 : max, synthetic: false };
  }
  // No dates anywhere — synthesize a deterministic day-0 / +30d window keyed on
  // the task count so playback state survives reloads of the same model.
  const base = 0;
  return { start: base, end: base + 30 * 86_400_000, synthetic: true };
}

/**
 * True when the task participates in the given work-schedule filter.
 *
 * An empty or null `scheduleGlobalId` means "no filter" — every task passes.
 * Tasks whose `controllingScheduleGlobalIds` is empty are treated as
 * always-visible so they still contribute to playback when a schedule is
 * selected but the extractor didn't record controlling-schedule info.
 */
function taskMatchesScheduleFilter(
  task: ScheduleTaskInfo,
  scheduleGlobalId: string | null | undefined,
): boolean {
  if (!scheduleGlobalId) return true;
  if (task.controllingScheduleGlobalIds.length === 0) return true;
  return task.controllingScheduleGlobalIds.includes(scheduleGlobalId);
}

/**
 * Compute the set of product expressIds that should be hidden at the given
 * playback time. A product is hidden when every task that assigns it has
 * `scheduleStart > playbackTime`. Products with no controlling task are
 * always shown.
 */
export function computeHiddenProductIds(
  data: ScheduleExtraction | null,
  playbackTime: number,
  scheduleGlobalId?: string | null,
): Set<number> {
  const hidden = new Set<number>();
  if (!data) return hidden;
  /** product expressId -> true iff it was revealed by at least one task. */
  const revealed = new Map<number, boolean>();
  for (const task of data.tasks) {
    if (!taskMatchesScheduleFilter(task, scheduleGlobalId)) continue;
    const start = taskStartEpoch(task);
    const productIds = taskProductExpressIds(task);
    if (productIds.length === 0) continue;
    // If no scheduled start, treat the task as always-active (don't hide its products).
    const isRevealed = start === undefined ? true : start <= playbackTime;
    for (const id of productIds) {
      if (isRevealed) {
        revealed.set(id, true);
      } else if (!revealed.has(id)) {
        revealed.set(id, false);
      }
    }
  }
  for (const [id, isRevealed] of revealed) {
    if (!isRevealed) hidden.add(id);
  }
  return hidden;
}

/**
 * Compute product expressIds that are currently part of an in-progress task —
 * useful for highlighting the "active construction front" during playback.
 */
export function computeActiveProductIds(
  data: ScheduleExtraction | null,
  playbackTime: number,
  scheduleGlobalId?: string | null,
): Set<number> {
  const active = new Set<number>();
  if (!data) return active;
  for (const task of data.tasks) {
    if (!taskMatchesScheduleFilter(task, scheduleGlobalId)) continue;
    const start = taskStartEpoch(task);
    const finish = taskFinishEpoch(task);
    if (start === undefined || finish === undefined) continue;
    if (playbackTime >= start && playbackTime <= finish) {
      for (const id of taskProductExpressIds(task)) active.add(id);
    }
  }
  return active;
}

/**
 * Cycle-safe BFS over a task and all reachable descendants for deletion
 * (#15624). Shared by `deleteTask` and `TaskEditCard` so the confirmation
 * prompt counts the exact recursive subtree that confirming will delete.
 */
export function collectTaskDeletionPlan(
  tasks: ReadonlyArray<Pick<ScheduleTaskInfo, 'globalId' | 'childGlobalIds'>>,
  globalId: string,
): { doomedIds: Set<string>; descendantCount: number } {
  const byId = new Map(tasks.map(t => [t.globalId, t] as const));
  const doomedIds = new Set<string>();
  if (!byId.has(globalId)) return { doomedIds, descendantCount: 0 };
  const queue: string[] = [globalId];
  let head = 0;
  let descendantCount = 0;
  while (head < queue.length) {
    const g = queue[head++];
    if (doomedIds.has(g)) continue;
    doomedIds.add(g);
    const task = byId.get(g);
    if (!task) continue;
    if (g !== globalId) descendantCount++;
    for (const child of task.childGlobalIds) {
      if (!doomedIds.has(child)) queue.push(child);
    }
  }
  return { doomedIds, descendantCount };
}
