/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schedule state slice — IFC 4D / IfcTask Gantt panel + playback animation.
 *
 * The slice holds:
 *   • extracted schedule data (tasks, sequences, work schedules)
 *   • UI state (panel visibility, selected work schedule, expanded rows)
 *   • playback state (current time, speed, isPlaying)
 *   • derived-set caches that wire into the 3D viewport's hidden-entity set
 *     during animation (written through `visibilitySlice.hiddenEntities`).
 *
 * Time is stored as an epoch-millisecond number. When the schedule lacks real
 * dates we fall back to a synthetic range (day 0 … sum-of-durations).
 */

import type { StateCreator } from 'zustand';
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
  resolveWorkScheduleFilter,
  resolveScheduleSourceModelId,
  resolveScheduleProducts,
  addTaskInputProducts,
  dropTaskProducts,
} from './schedule-edit-helpers.js';
import { taskStartEpoch, taskFinishEpoch, taskStartIso, plannedEditBase } from './schedule-task-dates.js';
import {
  computeScheduleRange,
  computeHiddenProductIds,
  computeActiveProductIds,
} from './schedule-selectors.js';
import {
  commitEdit,
  createScheduleUndoActions,
  pickExistingFields,
  pushFieldPatchSnapshot,
  pushScheduleSnapshot,
} from './schedule-undo-actions.js';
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

  // Actions
  setScheduleData: (scheduleData) => {
    const range = computeScheduleRange(scheduleData);
    // Extracted-schedule attribution: even though the schedule wasn't
    // user-generated, every downstream consumer (export splice gate,
    // `mutationSlice.hasChanges`, the Inspector's pending chip) cares
    // about "which model does this schedule live in?". Previously
    // sourceModelId was only set by `commitGeneratedSchedule`, which
    // meant extracted schedules surfaced as `null` and downstream
    // reads had to fall through a single-model heuristic to cope. Now
    // we populate it from the active model at every `setScheduleData`
    // call so the field is always truthful.
    set(state => {
      const activeId = state.activeModelId ?? null;
      const single = state.models && state.models.size === 1
        ? (state.models.keys().next().value as string | undefined) ?? null
        : null;
      const derivedSourceModelId = scheduleData ? (activeId ?? single) : null;
      return {
        scheduleData,
        scheduleRange: range,
        // Reset playback to the schedule's start when loading new data.
        playbackTime: range?.start ?? 0,
        playbackIsPlaying: false,
        activeWorkScheduleId: resolveWorkScheduleFilter(scheduleData),
        // Expand roots by default so the user sees something.
        expandedTaskGlobalIds: new Set(
          scheduleData?.tasks.filter(t => !t.parentGlobalId).map(t => t.globalId) ?? [],
        ),
        selectedTaskGlobalIds: new Set(),
        hoveredTaskGlobalId: null,
        scheduleSourceModelId: derivedSourceModelId,
        // New data = clean slate. Edit state from a prior schedule doesn't
        // carry over.
        scheduleIsEdited: false,
        scheduleUndoStack: [],
        scheduleRedoStack: [],
        // Any in-flight transaction is abandoned when fresh data is loaded.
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
        // Generated schedules haven't been edited (they're brand-new);
        // stacks reset so users can't undo back to a pre-generation state
        // via the schedule undo UI (keeps the semantic crisp).
        scheduleIsEdited: false,
        scheduleUndoStack: [],
        scheduleRedoStack: [],
        scheduleTransaction: { active: false, label: '', pushedAt: -1 },
        // Cross-slice writes live behind a cast because the slice creator
        // is only typed for its own shape; the store combines slices so
        // these fields exist at runtime.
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
    // Drop sequences that pointed at removed tasks so the STEP never ends
    // up with a dangling IfcRelSequence referencing a deleted task.
    const keptSequences = current.sequences.filter(
      s => keptTaskGlobalIds.has(s.relatingTaskGlobalId)
        && keptTaskGlobalIds.has(s.relatedTaskGlobalId),
    );
    // Work schedules are authored per-generation — if we have no tasks
    // left, drop them too; otherwise keep whichever ones still control a
    // surviving task.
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
      // Only remove the model from `dirtyModels` if this was its ONLY
      // outstanding edit — property / georef mutations keep it dirty.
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
        // Discarding generated tasks resets the edit state to "clean"
        // for the remaining parsed schedule. Any undo history from
        // prior edits is also dropped — you can't undo a discard.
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

  // ═════════════════════════════════════════════════════════════════════
  // Schedule editing (P1)
  //
  // All mutators funnel through the same pattern:
  //   1. If not inside a transaction, push a pre-mutation snapshot.
  //   2. Clone + patch `scheduleData` (deep enough — tasks/sequences/ws
  //      are shallow-patched, but the containing collection is rebuilt so
  //      Zustand's identity-based subscriptions fire).
  //   3. Recompute `scheduleRange` if time-affecting fields changed.
  //   4. Set `scheduleIsEdited = true`, mark the source model dirty, bump
  //      `mutationVersion` via the cross-slice cast so the export badge
  //      re-renders.
  // ═════════════════════════════════════════════════════════════════════

  updateTask: (globalId, patch) => {
    const current = get().scheduleData;
    if (!current) return;
    const idx = current.tasks.findIndex(t => t.globalId === globalId);
    if (idx < 0) return;

    // Which fields the patch actually touches — we snapshot exactly
    // these + `taskTime` if the milestone-collapse path applies, so
    // undo restores the minimum needed to reverse the edit.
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

    // Collect every descendant so we can also remove their tasks and the
    // sequences that reference them (cycle-safe BFS — we trust the tree
    // but don't assume it).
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

    // Reparent any survivors that reference a doomed parent (shouldn't
    // happen if the tree is well-formed, but doomedIds covers descendants
    // so this only catches weird multi-parent edges if they exist).
    for (const t of next.tasks) {
      if (doomedIds.has(t.globalId)) continue;
      if (t.parentGlobalId && doomedIds.has(t.parentGlobalId)) {
        t.parentGlobalId = target.parentGlobalId;
      }
      // Remove doomed children from surviving tasks' child lists.
      if (t.childGlobalIds.some(c => doomedIds.has(c))) {
        t.childGlobalIds = t.childGlobalIds.filter(c => !doomedIds.has(c));
      }
    }

    next.tasks = next.tasks.filter(t => !doomedIds.has(t.globalId));
    next.sequences = next.sequences.filter(s =>
      !doomedIds.has(s.relatingTaskGlobalId) && !doomedIds.has(s.relatedTaskGlobalId),
    );
    // Remove doomed task ids from any work schedule's taskGlobalIds.
    for (const ws of next.workSchedules) {
      if (ws.taskGlobalIds.some(g => doomedIds.has(g))) {
        ws.taskGlobalIds = ws.taskGlobalIds.filter(g => !doomedIds.has(g));
      }
    }
    if (next.tasks.length === 0) next.hasSchedule = false;

    // Also drop the deleted ids from the selection set so the Inspector
    // Task card dismisses cleanly.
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
    // Fresh globalId: deterministic hash of timestamp + task count. The
    // two-stream 128-bit hash guarantees no collision even when the user
    // spams "Add" rapidly.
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

    // Derive default start: after the predecessor's finish when we have
    // one, otherwise the schedule range start, otherwise today at 08:00.
    // An anchor whose task could not be written in years 0000-9999 falls
    // back to today too (#13128).
    const predIdx = afterGid ? next.tasks.findIndex(t => t.globalId === afterGid) : -1;
    const durationMs = durationDays * 86_400_000;
    const anchor = predIdx >= 0 ? taskFinishEpoch(next.tasks[predIdx]) : computeScheduleRange(next)?.start;
    const anchorIso = anchor === undefined ? undefined : toIsoUtc(anchor);
    const anchorFits = anchorIso !== undefined && toIsoUtc(anchor! + durationMs) !== undefined;
    const startIso = anchorFits ? anchorIso : isoNowAt8();
    const startMs = parseIsoDate(startIso) ?? Date.now();
    // Only a caller-supplied duration of millennia can overflow from today; such a task gets no length.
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

    // Insert in the tasks array after the predecessor (or at end).
    if (predIdx >= 0) next.tasks.splice(predIdx + 1, 0, newTask);
    else next.tasks.push(newTask);

    // Mirror insertion in the owning work-schedule's taskGlobalIds list
    // so renderers that walk via work-schedule see the new task. If no
    // work schedule exists, synthesise one — can't emit a schedule of
    // orphan tasks.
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

    // Auto-select the new task so the Inspector's Task card lights up
    // for immediate rename. The first task creates the schedule: pin the
    // model it belongs to, as setScheduleData does for an extracted one, so
    // product resolution (#12219) and the dirty flag do not follow later
    // active-model switches.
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

    // Move in the tasks array. Clamp to valid bounds.
    const safeNewIdx = Math.max(0, Math.min(next.tasks.length - 1, newIndex));
    const [moved] = next.tasks.splice(srcIdx, 1);
    // Adjust target index when moving downward: the splice above removed
    // one element before the drop position, so the effective target
    // shifts by one.
    const targetIdx = srcIdx < safeNewIdx ? safeNewIdx : safeNewIdx;
    next.tasks.splice(targetIdx, 0, moved);

    // Mirror the move in every work-schedule that owns the task so
    // STEP round-trip preserves order.
    for (const ws of next.workSchedules) {
      const wsIdx = ws.taskGlobalIds.indexOf(globalId);
      if (wsIdx < 0) continue;
      const wsTarget = srcIdx < safeNewIdx ? safeNewIdx : safeNewIdx;
      ws.taskGlobalIds.splice(wsIdx, 1);
      ws.taskGlobalIds.splice(Math.max(0, Math.min(ws.taskGlobalIds.length, wsTarget)), 0, globalId);
    }

    commitEdit(get, set, next);
  },

  ...createScheduleUndoActions(set, get),
});
