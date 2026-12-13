/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schedule task editing actions: field edits, time edits, product assignment,
 * task creation, deletion with cascade cleanup, and flat root reordering.
 */

import type { ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';
import { deterministicGlobalId } from '@ifc-lite/parser';
import {
  parseIsoDate,
  msToIsoDuration,
  toIsoUtc,
  isUnwritableTaskDate,
  isoNowAt8,
  reconcileTaskTime,
  sameTaskDuration,
  cloneExtraction,
  resolveScheduleSourceModelId,
  resolveScheduleProducts,
  addTaskInputProducts,
  dropTaskProducts,
} from './schedule-edit-helpers.js';
import { taskFinishEpoch, taskStartIso, plannedEditBase } from './schedule-task-dates.js';
import { computeScheduleRange } from './schedule-selectors.js';
import {
  commitEdit,
  pickExistingFields,
  pushFieldPatchSnapshot,
  pushScheduleSnapshot,
} from './schedule-undo-actions.js';
import type { ScheduleGet, ScheduleSet, ScheduleSlice } from './schedule-types.js';

export type ScheduleTaskActions = Pick<
  ScheduleSlice,
  | 'updateTask'
  | 'updateTaskTime'
  | 'assignProductsToTask'
  | 'unassignProductsFromTask'
  | 'deleteTask'
  | 'addTask'
  | 'moveTask'
>;

export function createScheduleTaskActions(set: ScheduleSet, get: ScheduleGet): ScheduleTaskActions {
  return {
    updateTask: (globalId, patch) => {
      const current = get().scheduleData;
      if (!current) return;
      const idx = current.tasks.findIndex(t => t.globalId === globalId);
      if (idx < 0) return;

      const touchedKeys: Array<keyof ScheduleTaskInfo> = [];
      if (patch.name !== undefined) touchedKeys.push('name');
      if (patch.identification !== undefined) touchedKeys.push('identification');
      if (patch.description !== undefined) touchedKeys.push('description');
      if (patch.longDescription !== undefined) touchedKeys.push('longDescription');
      if (patch.objectType !== undefined) touchedKeys.push('objectType');
      if (patch.predefinedType !== undefined) touchedKeys.push('predefinedType');
      if (patch.isMilestone !== undefined) {
        touchedKeys.push('isMilestone');
        if (patch.isMilestone) touchedKeys.push('taskTime');
      }
      if (touchedKeys.length === 0) return;

      const beforeFields = pickExistingFields(current.tasks[idx], touchedKeys);
      pushFieldPatchSnapshot(
        get, set,
        `Edit task: ${current.tasks[idx].name || 'untitled'}`,
        globalId,
        beforeFields,
      );

      const next = cloneExtraction(current);
      const t = next.tasks[idx];
      if (patch.name !== undefined) t.name = patch.name;
      if (patch.identification !== undefined) t.identification = patch.identification;
      if (patch.description !== undefined) t.description = patch.description;
      if (patch.longDescription !== undefined) t.longDescription = patch.longDescription;
      if (patch.objectType !== undefined) t.objectType = patch.objectType;
      if (patch.predefinedType !== undefined) t.predefinedType = patch.predefinedType;
      if (patch.isMilestone !== undefined) {
        t.isMilestone = patch.isMilestone;
        if (patch.isMilestone && t.taskTime) {
          // Milestones have zero duration — collapse finish to start and set
          // PT0S explicitly so the serializer emits it verbatim on export.
          t.taskTime = {
            ...t.taskTime,
            // Anchor on the resolved start (#6803) so an early-only task keeps its date.
            scheduleStart: taskStartIso(t),
            scheduleFinish: taskStartIso(t) ?? t.taskTime.scheduleFinish,
            scheduleDuration: 'PT0S',
          };
        }
      }
      commitEdit(get, set, next);
    },

    updateTaskTime: (globalId, patch) => {
      const current = get().scheduleData;
      if (!current) return;
      const idx = current.tasks.findIndex(t => t.globalId === globalId);
      if (idx < 0) return;

      if (isUnwritableTaskDate(patch.scheduleStart) || isUnwritableTaskDate(patch.scheduleFinish)) return;
      const previous = current.tasks[idx].taskTime;
      const preferDuration = patch.scheduleDuration !== undefined && patch.scheduleFinish === undefined;
      const reconciled = reconcileTaskTime({ ...plannedEditBase(previous), ...patch }, preferDuration);
      if (!reconciled) return;
      if (preferDuration && previous
        && reconciled.scheduleStart === previous.scheduleStart
        && sameTaskDuration(previous.scheduleDuration, reconciled.scheduleDuration)) {
        const previousFinish = parseIsoDate(previous.scheduleFinish);
        if (reconciled.scheduleFinish === previous.scheduleFinish
          || (previousFinish !== undefined && previousFinish === parseIsoDate(reconciled.scheduleFinish))) return;
      }

      const beforeFields = pickExistingFields(current.tasks[idx], ['taskTime']);
      pushFieldPatchSnapshot(
        get, set,
        `Edit task time: ${current.tasks[idx].name || 'untitled'}`,
        globalId,
        beforeFields,
      );

      const next = cloneExtraction(current);
      next.tasks[idx].taskTime = reconciled;
      commitEdit(get, set, next);
    },

    assignProductsToTask: (taskGlobalId, globalProductIds) => {
      const s = get();
      const current = s.scheduleData;
      const idx = current?.tasks.findIndex(t => t.globalId === taskGlobalId) ?? -1;
      if (!current || idx < 0) return { skippedForeign: 0 };

      const { products, skippedForeign } = resolveScheduleProducts(s, globalProductIds);
      if (products.length === 0) return { skippedForeign };

      pushScheduleSnapshot(get, set, `Assign ${products.length} product(s)`);
      const next = cloneExtraction(current);
      addTaskInputProducts(next.tasks[idx], products);
      commitEdit(get, set, next);
      return { skippedForeign };
    },

    unassignProductsFromTask: (taskGlobalId, globalProductIds) => {
      const s = get();
      const current = s.scheduleData;
      const idx = current?.tasks.findIndex(t => t.globalId === taskGlobalId) ?? -1;
      if (!current || idx < 0) return { skippedForeign: 0 };

      const { products, skippedForeign } = resolveScheduleProducts(s, globalProductIds);
      if (products.length === 0) return { skippedForeign };

      pushScheduleSnapshot(get, set, `Remove ${products.length} product(s)`);
      const next = cloneExtraction(current);
      dropTaskProducts(
        next.tasks[idx],
        new Set(products.map(p => p.local)),
        new Set(products.map(p => p.global)),
      );
      commitEdit(get, set, next);
      return { skippedForeign };
    },

    deleteTask: (globalId) => {
      const current = get().scheduleData;
      if (!current) return;
      const target = current.tasks.find(t => t.globalId === globalId);
      if (!target) return;

      pushScheduleSnapshot(get, set, `Delete task: ${target.name || 'untitled'}`);
      const next = cloneExtraction(current);

      // Cycle-safe BFS across descendants.
      const byId = new Map(next.tasks.map(t => [t.globalId, t] as const));
      const doomedIds = new Set<string>();
      const queue: string[] = [globalId];
      while (queue.length > 0) {
        const g = queue.shift()!;
        if (doomedIds.has(g)) continue;
        doomedIds.add(g);
        const task = byId.get(g);
        if (!task) continue;
        for (const child of task.childGlobalIds) {
          if (!doomedIds.has(child)) queue.push(child);
        }
      }

      for (const t of next.tasks) {
        if (doomedIds.has(t.globalId)) continue;
        if (t.parentGlobalId && doomedIds.has(t.parentGlobalId)) {
          t.parentGlobalId = target.parentGlobalId;
        }
        if (t.childGlobalIds.some(c => doomedIds.has(c))) {
          t.childGlobalIds = t.childGlobalIds.filter(c => !doomedIds.has(c));
        }
      }

      next.tasks = next.tasks.filter(t => !doomedIds.has(t.globalId));
      next.sequences = next.sequences.filter(s =>
        !doomedIds.has(s.relatingTaskGlobalId) && !doomedIds.has(s.relatedTaskGlobalId),
      );
      for (const ws of next.workSchedules) {
        if (ws.taskGlobalIds.some(g => doomedIds.has(g))) {
          ws.taskGlobalIds = ws.taskGlobalIds.filter(g => !doomedIds.has(g));
        }
      }
      if (next.tasks.length === 0) next.hasSchedule = false;

      const selected = new Set(get().selectedTaskGlobalIds);
      let selectionChanged = false;
      for (const g of doomedIds) {
        if (selected.delete(g)) selectionChanged = true;
      }

      commitEdit(get, set, next, selectionChanged ? { selectedTaskGlobalIds: selected } : undefined);
    },

    addTask: (options) => {
      const current = get().scheduleData;
      const now = Date.now();
      const seed = `user-add|${now}|${current?.tasks.length ?? 0}|${Math.random().toString(36).slice(2, 8)}`;
      const newGid = deterministicGlobalId(seed);
      const afterGid = options?.afterGlobalId;
      const durationDays = Math.max(0.5, options?.durationDays ?? 5);
      const name = options?.nameDefault ?? 'New task';
      const predefinedType = options?.predefinedTypeDefault ?? 'CONSTRUCTION';

      pushScheduleSnapshot(get, set, `Add task: ${name}`);
      const next = current
        ? cloneExtraction(current)
        : { hasSchedule: true, workSchedules: [], sequences: [], tasks: [], workCalendars: [] } as ScheduleExtraction;

      // Derive default start: after predecessor finish when present, else schedule
      // range start, else today at 08:00. Unwritable years fall back to today (#13128).
      const predIdx = afterGid ? next.tasks.findIndex(t => t.globalId === afterGid) : -1;
      const durationMs = durationDays * 86_400_000;
      const anchor = predIdx >= 0 ? taskFinishEpoch(next.tasks[predIdx]) : computeScheduleRange(next)?.start;
      const anchorIso = anchor === undefined ? undefined : toIsoUtc(anchor);
      const anchorFits = anchorIso !== undefined && toIsoUtc(anchor! + durationMs) !== undefined;
      const startIso = anchorFits ? anchorIso : isoNowAt8();
      const startMs = parseIsoDate(startIso) ?? Date.now();
      const finishIso = toIsoUtc(startMs + durationMs) ?? startIso;
      const finishMs = parseIsoDate(finishIso) ?? startMs;

      const newTask: ScheduleTaskInfo = {
        expressId: 0,
        globalId: newGid,
        name,
        isMilestone: false,
        predefinedType,
        childGlobalIds: [],
        productExpressIds: [],
        productGlobalIds: [],
        controllingScheduleGlobalIds: next.workSchedules[0]
          ? [next.workSchedules[0].globalId]
          : [],
        taskTime: {
          scheduleStart: startIso,
          scheduleFinish: finishIso,
          scheduleDuration: msToIsoDuration(finishMs - startMs),
        },
      };

      if (predIdx >= 0) next.tasks.splice(predIdx + 1, 0, newTask);
      else next.tasks.push(newTask);

      if (next.workSchedules.length === 0) {
        next.workSchedules.push({
          expressId: 0,
          globalId: deterministicGlobalId(`user-add|ws|${now}`),
          kind: 'WorkSchedule',
          name: 'Construction schedule',
          description: 'User-authored',
          creationDate: startIso,
          startTime: startIso,
          finishTime: finishIso,
          predefinedType: 'PLANNED',
          taskGlobalIds: [newGid],
        });
        newTask.controllingScheduleGlobalIds = [next.workSchedules[0].globalId];
      } else {
        const ws = next.workSchedules[0];
        const wsPredIdx = afterGid ? ws.taskGlobalIds.indexOf(afterGid) : -1;
        if (wsPredIdx >= 0) ws.taskGlobalIds.splice(wsPredIdx + 1, 0, newGid);
        else ws.taskGlobalIds.push(newGid);
      }
      next.hasSchedule = true;

      const nextSelected = new Set<string>([newGid]);
      const { models, activeModelId } = get();
      commitEdit(get, set, next, {
        selectedTaskGlobalIds: nextSelected,
        ...(current ? {} : { scheduleSourceModelId: resolveScheduleSourceModelId(models ?? new Map(), activeModelId) || null }),
      });

      return newGid;
    },

    moveTask: (globalId, newIndex) => {
      const current = get().scheduleData;
      if (!current) return;
      const srcIdx = current.tasks.findIndex(t => t.globalId === globalId);
      if (srcIdx < 0) return;

      pushScheduleSnapshot(get, set, `Move task: ${current.tasks[srcIdx].name || 'untitled'}`);
      const next = cloneExtraction(current);

      const safeNewIdx = Math.max(0, Math.min(next.tasks.length - 1, newIndex));
      const [moved] = next.tasks.splice(srcIdx, 1);
      next.tasks.splice(safeNewIdx, 0, moved);

      for (const ws of next.workSchedules) {
        const wsIdx = ws.taskGlobalIds.indexOf(globalId);
        if (wsIdx < 0) continue;
        ws.taskGlobalIds.splice(wsIdx, 1);
        ws.taskGlobalIds.splice(Math.max(0, Math.min(ws.taskGlobalIds.length, safeNewIdx)), 0, globalId);
      }

      commitEdit(get, set, next);
    },
  };
}
