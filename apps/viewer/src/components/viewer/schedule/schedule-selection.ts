/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * schedule-selection — pure helpers for Gantt ↔ 3D viewport sync.
 *
 * Two public surfaces:
 *
 *  1. `collectProductLocalIdsForTasks` — given a set of Gantt-selected task
 *     globalIds, walk the task tree and return the *union* of every
 *     descendant task's products (`taskProductExpressIds`: inputs + outputs). Selecting a parent row in the
 *     Gantt therefore isolates every leaf below it — matching the mental
 *     model that a WBS row represents "all the work under this heading".
 *
 *  2. `findTaskForProductGlobalId` — reverse lookup used by the viewport →
 *     Gantt sync: user clicks a product in 3D, we find the first task that
 *     claims it and highlight that row in the Gantt (expanding ancestors
 *     so the row is visible).
 *
 * All functions are pure and side-effect-free; the React hooks in
 * `useGanttSelection3DSync` / `useViewportToGanttSync` wire them into the
 * store.
 */

import type { ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';
import { taskProductExpressIds, taskProductGlobalIds } from '@ifc-lite/parser';
import {
  localIdInOverlay,
  localIdInParseRange,
  toGlobalIdFromModels,
  type OwnershipModel,
} from '@/store/globalId';
import { resolveSingleModelId } from '@/store/slices/schedule-edit-helpers';
import { getLegacyMutationView, LEGACY_MUTATION_MODEL_IDS } from '@/sdk/adapters/model-compat';
import { resolvePresentationIds } from '@/lib/presentation/resolvePresentationIds';
import { buildScheduleTaskScope } from './schedule-utils';

export interface ResolvedTaskProduct {
  modelId: string;
  expressId: number;
  globalId: number;
}

interface TaskProductResolutionState {
  models: ReadonlyMap<string, OwnershipModel>;
  activeModelId?: string | null;
  scheduleSourceModelId: string | null;
  activeWorkScheduleId?: string | null;
  mutationViews?: ReadonlyMap<string, {
    getNewEntity(id: number): unknown;
    isDeleted?(id: number): boolean;
  }>;
  resolveGlobalIdInModel: (modelId: string, globalId: number) => { modelId: string; expressId: number } | null;
}

/**
 * Returns true when another loaded model already owns `globalId` in its
 * parse range or in a live (non-deleted) mutation overlay. Prevents an
 * overlay-allocated id from colliding with another federated model in shared
 * renderer global-id space.
 */
function hasOverlappingOtherModelOwner(
  state: Pick<TaskProductResolutionState, 'models' | 'mutationViews'>,
  sourceModelId: string,
  globalId: number,
): boolean {
  for (const [otherId, otherModel] of state.models) {
    if (otherId === sourceModelId) continue;
    if (localIdInParseRange(otherModel, globalId) !== null) return true;
    const otherView = state.mutationViews?.get(otherId);
    const otherOverlay = localIdInOverlay(otherModel, globalId, otherView);
    if (otherOverlay !== null && otherView?.isDeleted?.(otherOverlay) !== true) {
      return true;
    }
  }
  return false;
}

/**
 * Walk the task graph starting at `rootGlobalIds`, collecting every in-scope
 * descendant task's LOCAL product expressIds (including each root itself when
 * it belongs to the active schedule).
 *
 * When `filterScheduleGlobalId` is set, traversal shares the exact schedule
 * scope semantics of `flattenTaskTree` (`buildScheduleTaskScope`):
 *   • Tasks explicitly controlled by `filterScheduleGlobalId` and unassigned
 *     descendants inheriting it contribute their products.
 *   • Ancestor tasks kept visible solely to bridge down to an in-scope
 *     descendant are traversed without emitting their own out-of-scope
 *     products or descending into hidden sibling subtrees.
 *   • Hidden tasks controlled by another schedule (or outside the active
 *     schedule) are skipped even if still present in `rootGlobalIds`.
 *
 * Cycles are defended against via a visited set — schedule data from
 * `extractScheduleOnDemand` is a forest in practice, but we don't trust that
 * at this boundary.
 *
 * Returns LOCAL expressIds. The caller federation-translates them via
 * `toGlobalIdFromModels` since the viewport operates on globals.
 */
export function collectProductLocalIdsForTasks(
  data: ScheduleExtraction | null,
  rootGlobalIds: Iterable<string>,
  filterScheduleGlobalId?: string | null,
): Set<number> {
  const productIds = new Set<number>();
  if (!data || data.tasks.length === 0) return productIds;

  const scope = buildScheduleTaskScope(data, filterScheduleGlobalId);
  const { taskByGlobalId, memberGlobalIds } = scope;

  // Scope resolves each ID to one task. A Set preserves breadth-first
  // insertion order and visits each task once, even in cycles and diamonds.
  const pending = new Set<ScheduleTaskInfo>();
  for (const gid of rootGlobalIds) {
    const task = taskByGlobalId.get(gid);
    if (task && scope.isTaskVisible(task)) pending.add(task);
  }
  for (const task of pending) {
    if (memberGlobalIds.has(task.globalId)) {
      for (const local of taskProductExpressIds(task)) productIds.add(local);
    }
    for (const child of scope.getVisibleChildren(task)) pending.add(child);
  }
  return productIds;
}

/**
 * Resolve every product owned by `rootGlobalIds` (including in-scope WBS
 * descendants and both `IfcRelAssignsToProcess` inputs and
 * `IfcRelAssignsToProduct` outputs via `collectProductLocalIdsForTasks`) into
 * bounded, federation- and overlay-safe `{ modelId, expressId, globalId }`
 * targets.
 *
 * Ownership rules:
 *   • Schedule scope: honors `filterScheduleGlobalId` when passed, otherwise
 *     falls back to `state.activeWorkScheduleId` (empty/null = all schedules).
 *   • Legacy single-store mode (`models.size === 0`): keeps the canonical
 *     `globalId === expressId` fallback, skipping non-positive ids and any
 *     entity tombstoned in the legacy mutation view (`__legacy__`, `default`,
 *     or `legacy`).
 *   • Loaded-model mode (`models.size > 0`): uses `scheduleSourceModelId` when
 *     set (failing closed if that model is no longer in `models` rather than
 *     silently bleeding into another model), otherwise falls back ONLY to the
 *     sole loaded model via `resolveSingleModelId` — never guessing from
 *     `activeModelId` in a multi-model session. Every local id is translated
 *     via `toGlobalIdFromModels` and verified with `resolveGlobalIdInModel`
 *     (covering both parse-range and live mutation-overlay entities above
 *     `maxExpressId`) while skipping tombstoned entities and any overlay id
 *     whose global id collides with another model's parse range or live overlay.
 */
export function resolveTaskProductTargets(
  state: TaskProductResolutionState,
  data: ScheduleExtraction | null,
  rootGlobalIds: Iterable<string>,
  filterScheduleGlobalId?: string | null,
): ResolvedTaskProduct[] {
  const activeScheduleId = filterScheduleGlobalId !== undefined
    ? filterScheduleGlobalId
    : state.activeWorkScheduleId;
  const localIds = collectProductLocalIdsForTasks(data, rootGlobalIds, activeScheduleId);
  if (localIds.size === 0) return [];

  if (state.models.size === 0) {
    // Extracted tasks can outlive the last federated model during unload.
    const source = state.scheduleSourceModelId;
    if (source !== null && !LEGACY_MUTATION_MODEL_IDS.includes(source)) return [];
    const legacyView = state.mutationViews ? getLegacyMutationView(state.mutationViews) : undefined;
    const out: ResolvedTaskProduct[] = [];
    for (const localId of localIds) {
      if (!Number.isSafeInteger(localId) || localId <= 0) continue;
      if (legacyView?.isDeleted?.(localId) === true) continue;
      out.push({ modelId: 'legacy', expressId: localId, globalId: localId });
    }
    return out;
  }

  const sourceModelId = state.scheduleSourceModelId !== null
    ? state.scheduleSourceModelId
    : resolveSingleModelId(state);
  if (!sourceModelId) return [];
  const sourceModel = state.models.get(sourceModelId);
  if (!sourceModel) return [];

  const view = state.mutationViews?.get(sourceModelId);
  const out: ResolvedTaskProduct[] = [];
  for (const localId of localIds) {
    if (!Number.isSafeInteger(localId) || localId <= 0) continue;
    if (view?.isDeleted?.(localId) === true) continue;
    const globalId = toGlobalIdFromModels(state.models, sourceModelId, localId);
    const owned = state.resolveGlobalIdInModel(sourceModelId, globalId);
    if (!owned || owned.expressId !== localId) continue;
    if (localId > sourceModel.maxExpressId && hasOverlappingOtherModelOwner(state, sourceModelId, globalId)) {
      continue;
    }
    out.push({ modelId: sourceModelId, expressId: localId, globalId });
  }
  return out;
}

/**
 * Expand `targets` through `resolveHighlightIds` while dropping any expanded
 * ID that is tombstoned, foreign/unowned, or an overlapping overlay collision.
 */
export function resolveLiveTaskHighlightIds(
  state: TaskProductResolutionState,
  targets: readonly ResolvedTaskProduct[],
  resolveHighlightIds: ((ids: number[]) => number[]) | undefined,
): number[] {
  if (targets.length === 0) return [];
  const rawGlobalIds = targets.map(t => t.globalId);
  const expanded = resolvePresentationIds(resolveHighlightIds, rawGlobalIds);
  if (expanded.length === rawGlobalIds.length && expanded.every((id, i) => id === rawGlobalIds[i])) {
    return expanded;
  }
  const rawSet = new Set(rawGlobalIds);
  const sourceModelId = targets[0]?.modelId;
  const legacyView = state.models.size === 0 && state.mutationViews
    ? getLegacyMutationView(state.mutationViews)
    : undefined;
  const sourceModel = sourceModelId && state.models.size > 0
    ? state.models.get(sourceModelId)
    : undefined;
  const sourceView = sourceModelId ? state.mutationViews?.get(sourceModelId) : undefined;

  return expanded.filter((id) => {
    if (rawSet.has(id)) return true;
    if (!Number.isSafeInteger(id) || id <= 0) return false;
    if (state.models.size === 0) return legacyView?.isDeleted?.(id) !== true;
    if (!sourceModelId || !sourceModel) return false;
    const owned = state.resolveGlobalIdInModel(sourceModelId, id);
    if (!owned || owned.expressId <= 0) return false;
    if (sourceView?.isDeleted?.(owned.expressId) === true) return false;
    return !(owned.expressId > sourceModel.maxExpressId && hasOverlappingOtherModelOwner(state, sourceModelId, id));
  });
}

/**
 * Find the *first* task in the schedule whose product list contains the
 * given globalId (renderer-space / federated ID), returning its task
 * globalId plus the full ancestor chain so the Gantt can expand rows to
 * reveal it.
 *
 * Multi-task assignment is rare but happens — we return the first match in
 * `data.tasks` iteration order, which is a deterministic function of the
 * STEP file. Callers that need multi-match behaviour can layer on top.
 */
export interface TaskHitForProduct {
  /** globalId of the task that owns the product. */
  taskGlobalId: string;
  /** Ancestor task globalIds from root → direct parent (excludes the hit). */
  ancestorGlobalIds: string[];
}

export function findTaskForProductGlobalId(
  data: ScheduleExtraction | null,
  productGlobalId: number,
): TaskHitForProduct | null {
  if (!data || data.tasks.length === 0) return null;

  // Fast path: generated schedules populate `productGlobalIds` with the
  // renderer-space IDs, so we can string-match the number directly. For
  // extracted schedules the field may be empty — in that case we fall back
  // to a per-model local-id scan (not implemented here; the caller is
  // expected to have pre-translated productGlobalIds for extracted data).
  const productIdStr = String(productGlobalId);
  const hit = data.tasks.find(t => taskProductGlobalIds(t).includes(productIdStr));
  if (!hit) return null;

  // Walk parent pointers to build the ancestor chain. `parentGlobalId` may
  // be absent for root tasks — we stop at the first missing link.
  const byGlobalId = new Map<string, ScheduleTaskInfo>();
  for (const task of data.tasks) byGlobalId.set(task.globalId, task);

  const ancestors: string[] = [];
  const seen = new Set<string>([hit.globalId]);
  let cursor = hit.parentGlobalId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    ancestors.unshift(cursor);
    const parent = byGlobalId.get(cursor);
    cursor = parent?.parentGlobalId;
  }

  return { taskGlobalId: hit.globalId, ancestorGlobalIds: ancestors };
}

/**
 * Reverse lookup that also handles extracted (non-generated) schedules,
 * which don't pre-populate `productGlobalIds`. The caller supplies a
 * `localFromGlobal(globalId) => localExpressId` federation translator.
 *
 * If the schedule is generated (has non-empty productGlobalIds), the
 * cheap string-match path inside `findTaskForProductGlobalId` wins and
 * this fallback is not reached.
 */
export function findTaskForProductGlobalIdWithLocal(
  data: ScheduleExtraction | null,
  productGlobalId: number,
  localFromGlobal: (globalId: number) => number | undefined,
): TaskHitForProduct | null {
  const fast = findTaskForProductGlobalId(data, productGlobalId);
  if (fast) return fast;
  if (!data) return null;

  const local = localFromGlobal(productGlobalId);
  if (local === undefined) return null;

  const hit = data.tasks.find(t => taskProductExpressIds(t).includes(local));
  if (!hit) return null;

  const byGlobalId = new Map<string, ScheduleTaskInfo>();
  for (const task of data.tasks) byGlobalId.set(task.globalId, task);

  const ancestors: string[] = [];
  const seen = new Set<string>([hit.globalId]);
  let cursor = hit.parentGlobalId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    ancestors.unshift(cursor);
    const parent = byGlobalId.get(cursor);
    cursor = parent?.parentGlobalId;
  }

  return { taskGlobalId: hit.globalId, ancestorGlobalIds: ancestors };
}
