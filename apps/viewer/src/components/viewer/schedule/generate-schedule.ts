/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Generate a `ScheduleExtraction` from an IFC model's spatial hierarchy.
 *
 * The UI lives in `GenerateScheduleDialog.tsx`; this module keeps the pure
 * logic so we can unit-test the schedule shape without mounting the UI.
 *
 * Strategies supported today:
 *   • `IfcBuildingStorey` — one task per storey, controlling its products.
 *   • `IfcBuilding` — one task per building, rolling up products below it.
 *     With session edits, both use the current containment and aggregation
 *     relationships instead of the parsed source group tables.
 *
 * All identifiers used downstream (globalIds, durations) are kept synthetic
 * but stable — re-running the generator with the same inputs produces the
 * same extraction so consumers don't see playback jitter.
 */

import type {
  ScheduleExtraction,
  ScheduleTaskInfo,
  ScheduleSequenceInfo,
  WorkScheduleInfo,
} from '@ifc-lite/parser';
import type { IfcDataStore } from '@ifc-lite/parser';
import { deterministicGlobalId } from '@ifc-lite/parser';
import type { MeshData } from '@ifc-lite/geometry';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { collectSpatialScheduleContainers } from './spatial-schedule-containers.js';
import { collectZSliceContainers } from './z-slice-schedule-containers.js';
import {
  MS_PER_DAY,
  MS_PER_HOUR,
  addMs,
  defaultStartDate,
  describeStrategy,
  emptyPreview,
  msToIso8601Duration,
  resolveActiveDataStore,
  toLocalIso,
} from './generate-schedule-helpers.js';
import { hasEffectiveScheduleContainers } from '@/lib/effective-spatial-groups';
import { isUnboundedStreamingStore } from '@/store/unboundedStreaming';

export { defaultStartDate, resolveActiveDataStore, toLocalIso };

// ─────────────────────────────────────────────────────────────────────────
// Public types
// ─────────────────────────────────────────────────────────────────────────

/**
 * Exposed strategy values use the exact IFC EXPRESS entity names per AGENTS.md
 * §1 (Mandatory Schema Compliance). UI layers map these to friendly labels.
 *
 * `IfcBuildingStorey` / `IfcBuilding` — trust the model's spatial hierarchy.
 * `IfcElement` — ignore spatial hierarchy, slice the model by the actual
 *   geometric Z elevation of each meshed element. A rescue hatch for IFCs
 *   with broken hierarchies (a common authoring issue where structural
 *   elements all end up assigned to the ground floor even though they're
 *   physically on floors 10-20).
 */
export type SpatialGroupStrategy = 'IfcBuildingStorey' | 'IfcBuilding' | 'IfcElement';
export type GenerateOrder = 'bottom-up' | 'top-down';

/**
 * For the `IfcElement` strategy, how to further subdivide elements that
 * fall into the same Z slice.
 *
 *   `none`  — one task per Z slice, every element inside it goes to that task.
 *   `class` — split each Z slice by IFC class (IfcWall, IfcSlab, …), so a
 *             20-floor model with 5 classes yields up to 100 tasks.
 *   `type`  — split by the element's resolved type name (IfcRelDefinesByType
 *             target's Name, or ObjectType attribute fallback).
 *   `name`  — split by the element's own Name attribute.
 */
export type ElementZSubgroup = 'none' | 'class' | 'type' | 'name';

export interface GenerateScheduleOptions {
  /** Which source to derive tasks from. */
  strategy: SpatialGroupStrategy;
  /** ISO 8601 datetime for the first task's start (e.g. "2024-05-01T08:00:00"). */
  startDate: string;
  /** Days per task. Each group gets the same duration. */
  daysPerGroup: number;
  /** Lag between groups in days (≥ 0). Applied both to dates and IfcLagTime. */
  lagDays: number;
  /**
   * Order to visit groups when the strategy allows it. "bottom-up" goes by
   * ascending elevation (site → G → 1 → …); "top-down" reverses.
   */
  order: GenerateOrder;
  /** Skip groups whose product count is zero. */
  skipEmptyGroups: boolean;
  /** Create IfcRelSequence edges between consecutive groups. */
  linkSequences: boolean;
  /** Human name shown on the parent IfcWorkSchedule. */
  scheduleName: string;
  /** PredefinedType stamped on each task. */
  predefinedType: string;
  /**
   * `IfcElement` only: height of each Z slice in metres. Typical storey
   * heights are 3–4 m, so 3.0 is a sensible default. Must be positive.
   * Ignored by spatial strategies.
   */
  heightTolerance: number;
  /**
   * `IfcElement` only: how to subdivide elements sharing a Z slice into
   * separate tasks. Ignored by spatial strategies.
   */
  elementZSubgroup: ElementZSubgroup;
}

export interface GeneratePreview {
  /** The extraction as it will be pushed into the viewer store. */
  extraction: ScheduleExtraction;
  /** Number of containers visited. */
  groupCount: number;
  /** Total products assigned across all groups. */
  productCount: number;
  /** ISO datetime of the overall schedule finish (after lag, last group end). */
  finishDate: string;
  /**
   * When true, the preview has no tasks: spatialHierarchy was missing/empty,
   * no group matched, or `datesOutOfRange` is set.
   */
  empty: boolean;
  /** Set (with `empty`) when the start or finish falls outside years 0000-9999. */
  datesOutOfRange?: true;
}

export const DEFAULT_OPTIONS: GenerateScheduleOptions = {
  strategy: 'IfcBuildingStorey',
  startDate: defaultStartDate(),
  daysPerGroup: 5,
  lagDays: 0,
  order: 'bottom-up',
  skipEmptyGroups: true,
  linkSequences: true,
  scheduleName: 'Construction schedule',
  predefinedType: 'CONSTRUCTION',
  heightTolerance: 3.0,
  elementZSubgroup: 'none',
};

export interface StoredElementHeightBand {
  localId: number;
  minY: number;
  maxY: number;
  ifcType: string;
}

/**
 * Optional geometry context the `IfcElement` strategy needs to partition
 * elements by their actual Z elevation. Meshes carry GLOBAL expressIds
 * (post-federation offset); the generator converts back to LOCAL ids
 * using `idOffset` so downstream task.productExpressIds match the
 * animator's local-space expectations.
 */
export interface GenerateModelContext {
  meshes: MeshData[];
  idOffset: number;
  /** Stored flat elements of a model reopened from OPFS (#14770), in render Y-up coordinates. */
  storedElements?: readonly StoredElementHeightBand[];
  /** Set when a reopened model's stored shapes cannot be placed (e.g. turned model). */
  geometryUnavailableReason?: string;
}

function hasUsableGeometry(modelContext?: GenerateModelContext | null): boolean {
  return Boolean(
    modelContext
    && !modelContext.geometryUnavailableReason
    && ((modelContext.meshes?.length ?? 0) > 0 || (modelContext.storedElements?.length ?? 0) > 0),
  );
}

// ─────────────────────────────────────────────────────────────────────────
// Core
// ─────────────────────────────────────────────────────────────────────────

export function canGenerateScheduleFrom(
  store: IfcDataStore | null | undefined,
  /** Geometry is required only for the `IfcElement` strategy. */
  modelContext?: GenerateModelContext | null,
  mutationView?: MutablePropertyView | null,
): boolean {
  // A streamed model has storeys, but no element lists or meshes to put into tasks (#14751).
  if (!store || isUnboundedStreamingStore(store)) return false;
  if (mutationView?.hasPendingChanges()) {
    return hasEffectiveScheduleContainers(store, mutationView)
      || hasUsableGeometry(modelContext);
  }
  // @raw-entity-enumeration-ok this branch has no pending mutation view; parser groups are the current session's groups
  const byStorey = store.spatialHierarchy?.byStorey;
  // @raw-entity-enumeration-ok this branch has no pending mutation view; parser groups are the current session's groups
  const byBuilding = store.spatialHierarchy?.byBuilding;
  const hasSpatial = (byStorey?.size ?? 0) > 0 || (byBuilding?.size ?? 0) > 0;
  return hasSpatial || hasUsableGeometry(modelContext);
}

/**
 * Build a schedule extraction from the model's spatial hierarchy *or* (when
 * the strategy is `IfcElement`) from element geometry Z slices. Returns an
 * `empty` preview when the chosen strategy has no data to work with.
 */
export function generateScheduleFromSpatialHierarchy(
  store: IfcDataStore | null | undefined,
  options: GenerateScheduleOptions,
  /** Required when `options.strategy === 'IfcElement'`. */
  modelContext?: GenerateModelContext | null,
  mutationView?: MutablePropertyView | null,
): GeneratePreview {
  if (!store) {
    return emptyPreview(options);
  }
  if (options.strategy !== 'IfcElement' && !canGenerateScheduleFrom(store, modelContext, mutationView)) {
    return emptyPreview(options);
  }
  if (options.strategy === 'IfcElement' && !hasUsableGeometry(modelContext)) {
    return emptyPreview(options);
  }

  const containers = options.strategy === 'IfcElement'
    ? collectZSliceContainers(store, modelContext!, options)
    : collectSpatialScheduleContainers(store, options, mutationView);

  if (containers.length === 0) {
    return emptyPreview(options);
  }

  // Deterministic seeds: every generated GlobalId hashes the strategy + the
  // involved containers' real IFC GlobalIds, so two models never collide.
  const generatedSeed = `gen-${options.strategy}`;
  const taskGlobalIdFor = (group: GroupEntry) =>
    deterministicGlobalId(`${generatedSeed}|task|${group.sourceGlobalId}`);
  const sequenceGlobalIdFor = (predecessor: GroupEntry, successor: GroupEntry) =>
    deterministicGlobalId(
      `${generatedSeed}|seq|${predecessor.sourceGlobalId}|${successor.sourceGlobalId}`,
    );
  const scheduleGlobalIdFor = (groups: GroupEntry[]) =>
    deterministicGlobalId(
      `${generatedSeed}|schedule|${groups.map(g => g.sourceGlobalId).join('|')}`,
    );

  // Layout the tasks on a calendar. The first group starts at `startDate`;
  // every subsequent group begins `daysPerGroup + lagDays` after the prior
  // group's start.
  //
  // Work in milliseconds and derive *everything else* (task dates, ISO
  // durations, `timeLagSeconds`) from those same ms values. Earlier iterations
  // computed `timeLagSeconds` exactly (`lagDays * 86_400`) while the ISO
  // string rounded fractional days to hours — a 0.3-day lag came out as 25920
  // seconds next to `PT7H` (25200 seconds). Using one ms quantity everywhere
  // keeps the schedule dates and IFC durations byte-consistent.
  const durationMs = Math.max(MS_PER_HOUR, Math.round(options.daysPerGroup * MS_PER_DAY));
  const lagMs = Math.max(0, Math.round(options.lagDays * MS_PER_DAY));
  const strideMs = durationMs + lagMs;
  const durationIso = msToIso8601Duration(durationMs);
  const lagIso = lagMs > 0 ? msToIso8601Duration(lagMs) : undefined;

  // Every task date lies between the start and the finish, so once both are
  // representable every `addMs` below is too. The start is also copied as
  // written into the work schedule, so an expanded `+00YYYY` year is refused.
  const scheduleFinish = addMs(options.startDate, Math.max(0, containers.length - 1) * strideMs + durationMs);
  if (scheduleFinish === null || addMs(options.startDate, 0) === null || !/^\d{4}-/.test(options.startDate)) {
    return { ...emptyPreview(options), datesOutOfRange: true };
  }

  const tasks: ScheduleTaskInfo[] = [];
  const sequences: ScheduleSequenceInfo[] = [];
  let productCount = 0;
  let prevGroup: GroupEntry | null = null;
  let prevTaskGlobalId: string | null = null;

  containers.forEach((group, index) => {
    const groupStart = addMs(options.startDate, index * strideMs)!;
    const groupFinish = addMs(groupStart, durationMs)!;
    const taskGlobalId = taskGlobalIdFor(group);

    tasks.push({
      expressId: 0,
      globalId: taskGlobalId,
      name: group.name,
      identification: group.identification,
      longDescription: group.description,
      objectType: 'Generated',
      isMilestone: false,
      predefinedType: options.predefinedType,
      taskTime: {
        scheduleStart: groupStart,
        scheduleFinish: groupFinish,
        scheduleDuration: durationIso,
        durationType: 'WORKTIME',
      },
      childGlobalIds: [],
      productExpressIds: group.productExpressIds,
      productGlobalIds: group.productGlobalIds,
      controllingScheduleGlobalIds: [],
    });

    productCount += group.productExpressIds.length;

    if (options.linkSequences && prevGroup && prevTaskGlobalId) {
      sequences.push({
        globalId: sequenceGlobalIdFor(prevGroup, group),
        relatingTaskGlobalId: prevTaskGlobalId,
        relatedTaskGlobalId: taskGlobalId,
        sequenceType: 'FINISH_START',
        timeLagSeconds: lagMs > 0 ? Math.round(lagMs / 1000) : undefined,
        timeLagDuration: lagIso,
      });
    }
    prevGroup = group;
    prevTaskGlobalId = taskGlobalId;
  });

  const scheduleGlobalId = scheduleGlobalIdFor(containers);
  const taskGlobalIds = tasks.map(t => t.globalId);
  for (const task of tasks) task.controllingScheduleGlobalIds = [scheduleGlobalId];

  const workSchedule: WorkScheduleInfo = {
    expressId: 0,
    globalId: scheduleGlobalId,
    kind: 'WorkSchedule',
    name: options.scheduleName,
    description: describeStrategy(options),
    // Deterministic — exports must be reproducible. Anchoring on `startDate`
    // reflects "this schedule was authored for that start" without smearing a
    // `new Date()` wall-clock stamp across re-runs.
    creationDate: options.startDate,
    startTime: options.startDate,
    finishTime: scheduleFinish,
    predefinedType: 'PLANNED',
    taskGlobalIds,
  };

  return {
    extraction: {
      workSchedules: [workSchedule],
      tasks,
      sequences, workCalendars: [],
      hasSchedule: true,
    },
    groupCount: containers.length,
    productCount,
    finishDate: scheduleFinish,
    empty: false,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Container collection
// ─────────────────────────────────────────────────────────────────────────

export interface GroupEntry {
  /** Display name from the spatial entity's Name attribute. */
  name: string;
  /** Falls back to '—' when absent. */
  identification?: string;
  /** Longer description, if the spatial hierarchy knows it. */
  description?: string;
  /** Local expressIds of all products contained by this group. */
  productExpressIds: number[];
  /** globalIds aligned with expressIds (empty string when unknown). */
  productGlobalIds: string[];
  /**
   * The spatial container's own IFC GlobalId (falls back to `type#expressId`).
   * Seeds the deterministic generated GlobalIds so two different models never
   * emit colliding task IDs.
   */
  sourceGlobalId: string;
}
