/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Helpers for the Gantt UI — date formatting, tick generation, and the
 * task-tree flattener that feeds the virtualized list.
 */

import type { ScheduleExtraction, ScheduleTaskInfo, WorkScheduleInfo } from '@ifc-lite/parser';
import { deterministicGlobalId, serializeScheduleToStep } from '@ifc-lite/parser';
import type { GanttTimeScale } from '@/store';

export interface FlattenedTask {
  task: ScheduleTaskInfo;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
}

/**
 * Longest `IfcTask --[IfcRelNests]--> IfcTask` parent/child chain either walk
 * below will follow. `childGlobalIds` / `parentGlobalId` are built straight
 * from the file's `IfcRelNests` graph (`schedule-extractor.ts`'s Pass 2),
 * which records every RelatingObject/RelatedObjects pair without checking for
 * a cycle — nothing in the schema forbids a task nesting its own ancestor. A
 * generous cap: real work breakdown structures are a handful of levels deep.
 */
const MAX_TASK_NEST_DEPTH = 64;

/** Calendar-only refreshes must not replace an edited/generated task graph. */
export function shouldApplyExtractedSchedule(
  extraction: ScheduleExtraction,
  hasPendingSchedule: boolean,
): boolean {
  if (!extraction.hasSchedule) return false;
  const hasTaskData = extraction.tasks.length > 0
    || extraction.workSchedules.length > 0
    || extraction.sequences.length > 0;
  return !hasPendingSchedule || hasTaskData;
}

interface ScheduleTaskScope {
  readonly taskByGlobalId: ReadonlyMap<string, ScheduleTaskInfo>;
  readonly memberGlobalIds: ReadonlySet<string>;
  readonly explicitOrAncestorGlobalIds: ReadonlySet<string>;
  isTaskVisible(task: ScheduleTaskInfo): boolean;
  getVisibleChildren(task: ScheduleTaskInfo): ScheduleTaskInfo[];
}

function collectReachable(seeds: Iterable<string>, next: (gid: string) => Iterable<string>): Set<string> {
  const reached = new Set(seeds);
  const queue = [...reached];
  for (let i = 0; i < queue.length; i++) {
    for (const id of next(queue[i])) { if (!reached.has(id)) { reached.add(id); queue.push(id); } }
  }
  return reached;
}

/**
 * Precompute O(V + E) schedule scope shared by `flattenTaskTree` and 3D task
 * selection. Duplicate `globalId`s resolve to last-write `taskByGlobalId`.
 */
export function buildScheduleTaskScope(data: ScheduleExtraction, filterScheduleGlobalId?: string | null): ScheduleTaskScope {
  const scheduleId = filterScheduleGlobalId || undefined;
  const taskByGlobalId = new Map<string, ScheduleTaskInfo>();
  for (const t of data.tasks) taskByGlobalId.set(t.globalId, t);
  let explicitOrAncestorGlobalIds: Set<string>;
  let memberGlobalIds: Set<string>;
  if (!scheduleId) {
    explicitOrAncestorGlobalIds = memberGlobalIds = new Set(taskByGlobalId.keys());
  } else {
    const parentsByChild = new Map<string, string[]>();
    const explicitSeeds = new Set<string>();
    for (const task of taskByGlobalId.values()) {
      if (task.controllingScheduleGlobalIds.includes(scheduleId)) explicitSeeds.add(task.globalId);
      for (const childGid of task.childGlobalIds) {
        if (!taskByGlobalId.has(childGid)) continue;
        const parents = parentsByChild.get(childGid);
        if (parents) parents.push(task.globalId); else parentsByChild.set(childGid, [task.globalId]);
      }
    }
    explicitOrAncestorGlobalIds = collectReachable(explicitSeeds, gid => parentsByChild.get(gid) ?? []);
    memberGlobalIds = collectReachable(explicitSeeds, gid =>
      (taskByGlobalId.get(gid)?.childGlobalIds ?? [])
        .filter(c => taskByGlobalId.get(c)?.controllingScheduleGlobalIds.length === 0));
  }
  return {
    taskByGlobalId, memberGlobalIds, explicitOrAncestorGlobalIds,
    isTaskVisible: (task) => explicitOrAncestorGlobalIds.has(task.globalId) || memberGlobalIds.has(task.globalId),
    getVisibleChildren: (task) => {
      const canonical = taskByGlobalId.get(task.globalId);
      if (!canonical) return [];
      const inSchedule = !scheduleId || memberGlobalIds.has(canonical.globalId);
      return canonical.childGlobalIds.map(id => taskByGlobalId.get(id)).filter((child): child is ScheduleTaskInfo =>
        Boolean(child && (!scheduleId || explicitOrAncestorGlobalIds.has(child.globalId)
          || (inSchedule && child.controllingScheduleGlobalIds.length === 0))));
    },
  };
}

/**
 * Flatten a task tree into Gantt display order via iterative, bounded walks.
 * Precomputed scope membership keeps cycles and diamonds order-independent
 * while honoring collapsed rows and normal tree ordering.
 */
export function flattenTaskTree(data: ScheduleExtraction | null, expanded: Set<string>, filterScheduleGlobalId?: string): FlattenedTask[] {
  if (!data || data.tasks.length === 0) return [];
  const scheduleId = filterScheduleGlobalId || undefined;
  const scope = buildScheduleTaskScope(data, scheduleId);
  const { taskByGlobalId, explicitOrAncestorGlobalIds } = scope;
  const tasks = [...taskByGlobalId.values()];
  const getChildren = scope.getVisibleChildren;
  const result: FlattenedTask[] = [];
  const visited = new Set<string>();
  const reachable = new Set<string>();
  const emitRoot = (rootTask: ScheduleTaskInfo) => {
    for (const id of collectReachable([rootTask.globalId], k =>
      getChildren(taskByGlobalId.get(k)!).map(c => c.globalId).filter(c => !reachable.has(c)))) reachable.add(id);
    const stack: Array<[ScheduleTaskInfo, number]> = [[rootTask, 0]];
    while (stack.length > 0) {
      const [task, depth] = stack.pop()!;
      if (visited.has(task.globalId) || depth > MAX_TASK_NEST_DEPTH) continue;
      visited.add(task.globalId);
      const visibleChildren = getChildren(task);
      const hasChildren = depth < MAX_TASK_NEST_DEPTH && visibleChildren.length > 0;
      const isExpanded = expanded.has(task.globalId);
      result.push({ task, depth, hasChildren, expanded: isExpanded });
      if (!hasChildren || !isExpanded) continue;
      for (let i = visibleChildren.length - 1; i >= 0; i--) {
        if (!visited.has(visibleChildren[i].globalId)) stack.push([visibleChildren[i], depth + 1]);
      }
    }
  };
  const unreached = () => tasks.filter(t => !reachable.has(t.globalId) && explicitOrAncestorGlobalIds.has(t.globalId));
  for (const t of tasks) {
    if (!t.parentGlobalId && !reachable.has(t.globalId) && explicitOrAncestorGlobalIds.has(t.globalId)) emitRoot(t);
  }
  const pending = unreached();
  if (pending.length === 0) return result;
  const visibleParents = new Map<string, string[]>();
  for (const t of tasks) {
    if (!scope.isTaskVisible(t)) continue;
    for (const c of getChildren(t)) {
      if (c.globalId === t.globalId) continue;
      const p = visibleParents.get(c.globalId);
      if (p) p.push(t.globalId); else visibleParents.set(c.globalId, [t.globalId]);
    }
  }
  for (const t of pending) { if (!reachable.has(t.globalId) && !visibleParents.has(t.globalId)) emitRoot(t); }
  const remaining = unreached();
  if (remaining.length === 0) return result;

  // Iterative Kosaraju: pick one deterministic root per source SCC of rootless cycles.
  const remainingSet = new Set(remaining.map(t => t.globalId));
  const seen = new Set<string>();
  const finish: string[] = [];
  for (const t of remaining) {
    if (seen.has(t.globalId)) continue;
    const stack: Array<[string, boolean]> = [[t.globalId, false]];
    while (stack.length > 0) {
      const [id, done] = stack.pop()!;
      if (done) { finish.push(id); continue; }
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push([id, true]);
      for (const c of getChildren(taskByGlobalId.get(id)!)) {
        if (remainingSet.has(c.globalId) && !seen.has(c.globalId)) stack.push([c.globalId, false]);
      }
    }
  }
  const taskIndex = new Map(tasks.map((t, i) => [t.globalId, i]));
  const rank = (t: ScheduleTaskInfo) => !scheduleId ? 0
    : t.controllingScheduleGlobalIds.includes(scheduleId) ? 0 : scope.memberGlobalIds.has(t.globalId) ? 1 : 2;
  const covered = new Set<string>();
  const cycleRoots: ScheduleTaskInfo[] = [];
  for (let i = finish.length - 1; i >= 0; i--) {
    const start = finish[i];
    if (covered.has(start)) continue;
    let best = taskByGlobalId.get(start)!;
    for (const id of collectReachable([start], k => (visibleParents.get(k) ?? []).filter(p => remainingSet.has(p) && !covered.has(p)))) {
      const cand = taskByGlobalId.get(id)!;
      const d = rank(cand) - rank(best);
      if (d < 0 || (d === 0 && taskIndex.get(id)! < taskIndex.get(best.globalId)!)) best = cand;
    }
    cycleRoots.push(best);
    for (const id of collectReachable([best.globalId], k =>
      getChildren(taskByGlobalId.get(k)!).map(c => c.globalId).filter(c => remainingSet.has(c) && !covered.has(c)))) covered.add(id);
  }
  cycleRoots.sort((a, b) => taskIndex.get(a.globalId)! - taskIndex.get(b.globalId)!);
  for (const root of cycleRoots) { if (!reachable.has(root.globalId)) emitRoot(root); }
  return result;
}

/**
 * Compute evenly spaced tick marks across [start..end] matching the given
 * time scale. Returns tick timestamps in epoch ms.
 */
export function computeTicks(
  start: number,
  end: number,
  scale: GanttTimeScale,
): number[] {
  const ticks: number[] = [];
  if (end <= start) return [start];
  const startDate = new Date(start);

  const addTick = (t: number) => { if (t >= start && t <= end) ticks.push(t); };

  switch (scale) {
    case 'hour': {
      const step = 3_600_000;
      for (let t = Math.ceil(start / step) * step; t <= end; t += step) addTick(t);
      break;
    }
    case 'day': {
      const d = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
      while (d.getTime() <= end) {
        addTick(d.getTime());
        d.setDate(d.getDate() + 1);
      }
      break;
    }
    case 'week': {
      const d = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
      // Back up to the previous Monday (ISO week anchor).
      d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      while (d.getTime() <= end) {
        addTick(d.getTime());
        d.setDate(d.getDate() + 7);
      }
      break;
    }
    case 'month': {
      const d = new Date(startDate.getFullYear(), startDate.getMonth(), 1);
      while (d.getTime() <= end) {
        addTick(d.getTime());
        d.setMonth(d.getMonth() + 1);
      }
      break;
    }
    case 'year': {
      const d = new Date(startDate.getFullYear(), 0, 1);
      while (d.getTime() <= end) {
        addTick(d.getTime());
        d.setFullYear(d.getFullYear() + 1);
      }
      break;
    }
  }
  // Always include endpoints for a clean label frame.
  if (ticks[0] !== start) ticks.unshift(start);
  if (ticks[ticks.length - 1] !== end) ticks.push(end);
  return ticks;
}

export function formatTickLabel(t: number, scale: GanttTimeScale): string {
  const d = new Date(t);
  switch (scale) {
    case 'hour':
      return `${d.getHours().toString().padStart(2, '0')}:00`;
    case 'day':
    case 'week':
      return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    case 'month':
      return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
    case 'year':
      return String(d.getFullYear());
    default:
      return d.toLocaleDateString();
  }
}

/** Move a keyboard seek by elapsed hours or a local calendar day/month/year. */
export function advanceCalendarTime(time: number, scale: GanttTimeScale, step: number): number {
  const date = new Date(time);
  switch (scale) {
    case 'hour': return time + step * 3_600_000;
    case 'day': date.setDate(date.getDate() + step); break;
    case 'week': date.setDate(date.getDate() + step * 7); break;
    case 'month':
    case 'year': {
      const day = date.getDate();
      date.setDate(1);
      if (scale === 'month') date.setMonth(date.getMonth() + step);
      else date.setFullYear(date.getFullYear() + step);
      date.setDate(Math.min(day, new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()));
      break;
    }
  }
  return date.getTime();
}

export function formatDateTime(t: number | undefined): string {
  if (t === undefined) return '—';
  const d = new Date(t);
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * Map an epoch ms to an x pixel given the timeline bounds.
 */
export function timeToX(t: number, start: number, end: number, pixelWidth: number): number {
  if (end <= start) return 0;
  const clamped = Math.min(Math.max(t, start), end);
  return ((clamped - start) / (end - start)) * pixelWidth;
}

/**
 * Produce a short "5d" / "3h" / "2w" label from an ISO 8601 duration string.
 */
/**
 * Build a standalone `IfcWorkPlan` container to add alongside a generated
 * `IfcWorkSchedule`, grouping it via `childScheduleGlobalIds`.
 *
 * `schedule-extractor.ts` now resolves an `IfcWorkPlan` nesting an
 * `IfcWorkSchedule` on both relations the schema allows (`IfcRelNests` and
 * `IfcRelAssignsToControl`), and `schedule-serializer.ts` emits `IFCRELNESTS`
 * for any plan whose `childScheduleGlobalIds` is non-empty — so the grouping
 * this builds here now round-trips instead of being silently dropped.
 *
 * `scheduleGlobalIds` is always assigned into `childScheduleGlobalIds` as an
 * array, never left `undefined`, matching the extractor's own convention
 * (`schedule-extractor.ts`'s Pass 4): this function is a full producer of a
 * `WorkScheduleInfo`, so it always knows definitively whether the plan has
 * schedules to group, the same way the extractor always knows once a file
 * has been walked. An empty array here means "deliberately grouped
 * nothing", not "grouping wasn't attempted" — there is no "not checked"
 * state for a plan this function constructs from scratch.
 */
export function buildWorkPlanInfo(
  seed: string,
  name: string,
  scheduleGlobalIds: string[] = [],
): WorkScheduleInfo {
  return {
    expressId: 0,
    globalId: deterministicGlobalId(`gen-workplan|${seed}`),
    kind: 'WorkPlan',
    name,
    taskGlobalIds: [],
    childScheduleGlobalIds: [...new Set(scheduleGlobalIds.filter(Boolean))],
  };
}

/**
 * Debug dump of a just-generated schedule — the extraction (tasks + work
 * schedules + sequences) *and* the STEP lines the serializer will emit when
 * the file is exported. Called from `GenerateScheduleDialog`'s submit
 * handler; safe to keep in production — runs only on user-initiated
 * generation and only logs to console.
 */
export function logGeneratedScheduleDebug(extraction: ScheduleExtraction, options: unknown): void {
  try {
    const stepPreview = serializeScheduleToStep(extraction, {
      // These IDs don't matter for inspection — the export adapter remaps
      // them to the host file's ID space at injection time.
      nextId: 1_000_000,
    });
    console.groupCollapsed(
      `%c[IfcTask] Generated schedule — ${extraction.tasks.length} task(s), ${stepPreview.lines.length} STEP line(s)`,
      'color:#6ea2ff;font-weight:bold',
    );
    console.log('options', options);
    console.log('workSchedules', extraction.workSchedules);
    console.log('tasks', extraction.tasks);
    console.log('sequences', extraction.sequences);
    console.log('stats', stepPreview.stats);
    console.log('STEP preview (first 50 lines):');
    for (const line of stepPreview.lines.slice(0, 50)) console.log(line);
    if (stepPreview.lines.length > 50) {
      console.log(`… ${stepPreview.lines.length - 50} more line(s). Full STEP:`);
      console.log(stepPreview.lines.join('\n'));
    }
    console.log('raw extraction (JSON)', JSON.stringify(extraction, null, 2));
    console.groupEnd();
  } catch (err) {
    console.warn('[IfcTask] Debug log failed (non-fatal):', err);
  }
}

export function formatDurationShort(iso: string | undefined): string {
  if (!iso) return '—';
  const m = iso.match(/^P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/);
  if (!m) return iso;
  const [, y, mo, w, d, h, mi, s] = m;
  const parts: string[] = [];
  if (y) parts.push(`${y}y`);
  if (mo) parts.push(`${mo}mo`);
  if (w) parts.push(`${w}w`);
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (mi) parts.push(`${mi}m`);
  if (s) parts.push(`${s}s`);
  return parts.length ? parts.join(' ') : '—';
}
