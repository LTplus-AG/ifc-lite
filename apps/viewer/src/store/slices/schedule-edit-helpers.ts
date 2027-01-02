/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure helpers for the schedule edit pipeline: ISO-8601 date / duration
 * math, deep-clone of the extraction, and federation-id helpers. Extracted
 * from scheduleSlice.ts so the slice file focuses on state + mutators and
 * these functions can be unit-tested in isolation.
 *
 * No Zustand imports here — every function is pure (or state-less enough
 * to accept raw inputs).
 */

import type { ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';
import { epochToIsoInRange } from '@/lib/schedule/date-range';

// ═════════════════════════════════════════════════════════════════════
// ISO-8601 date/time helpers
// ═════════════════════════════════════════════════════════════════════

const ISO_TZ_SUFFIX = /(Z|[+-]\d{2}:?\d{2})$/;
const ISO_NUMERIC_OFFSET = /([+-])(\d{2}):?(\d{2})$/;

/** Explicit trailing timezone designator (`Z`, `+HH:MM`, `+HHMM`), or empty string. */
export function extractIsoOffset(value: string | undefined): string {
  if (!value) return '';
  return value.match(ISO_TZ_SUFFIX)?.[1] ?? '';
}

function formatEpochWithStartOffset(
  ms: number,
  startIso: string | undefined,
  keepSubseconds: boolean,
): string | undefined {
  const utc = epochToIsoInRange(ms);
  if (utc === null) return undefined;
  const match = startIso?.match(ISO_NUMERIC_OFFSET);
  if (!match) {
    return keepSubseconds ? utc.replace(/(?:\.000)?Z$/, '') : utc.slice(0, 19);
  }
  const hours = Number(match[2]);
  const mins = Number(match[3]);
  if (hours > 23 || mins > 59) return undefined;
  const sign = match[1] === '-' ? -1 : 1;
  const local = epochToIsoInRange(ms + sign * (hours * 60 + mins) * 60_000);
  if (local === null) return undefined;
  const base = keepSubseconds ? local.replace(/(?:\.000)?Z$/, '') : local.slice(0, 19);
  return `${base}${match[0]}`;
}

/**
 * Convert an ISO 8601 datetime string to epoch ms. Returns undefined when
 * the input is missing or unparseable.
 *
 * `IfcDateTime` values produced by authoring tools are typically written
 * without a timezone designator (e.g. `2024-05-01T08:00:00`). `Date.parse`
 * treats those as *local* time, so the same IFC opened on machines in
 * different timezones would yield different epoch values — shifting the
 * Gantt and breaking equality with exported STEP strings. We normalize
 * TZ-less inputs to UTC (append `Z`) so playback stays stable across
 * machines and STEP round-trips.
 */
export function parseIsoDate(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const hasTz = ISO_TZ_SUFFIX.test(value);
  const normalized = hasTz ? value : `${value}Z`;
  const t = Date.parse(normalized);
  return Number.isNaN(t) ? undefined : t;
}

/** Emit an ISO 8601 P…T… duration from a millisecond quantity. */
export function msToIsoDuration(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  if (clamped === 0) return 'PT0S';
  const days = Math.floor(clamped / 86_400_000);
  const remAfterDays = clamped - days * 86_400_000;
  const hours = Math.floor(remAfterDays / 3_600_000);
  const remAfterHours = remAfterDays - hours * 3_600_000;
  const mins = Math.floor(remAfterHours / 60_000);
  const secs = Math.floor((remAfterHours - mins * 60_000) / 1000);
  let out = 'P';
  if (days > 0) out += `${days}D`;
  if (hours > 0 || mins > 0 || secs > 0) {
    out += 'T';
    if (hours > 0) out += `${hours}H`;
    if (mins > 0) out += `${mins}M`;
    if (secs > 0) out += `${secs}S`;
  }
  return out === 'P' ? 'P0D' : out;
}

/**
 * Add an ISO 8601 duration to an epoch (ms). Whole years and months are
 * calendar arithmetic in UTC, applied first and clamped to the target
 * month's last day (XML Schema's date + duration, which IfcDuration
 * follows): 2024-01-31 + P1M is 2024-02-29, and 2024-01-01 + P1M is
 * 2024-02-01 rather than a 30.44-day average (#6803). Fractional years or
 * months, and the W/D/H/M/S components, add as fixed lengths. Returns
 * undefined for a string that is not a duration.
 */
export function addIsoDurationToEpoch(start: number, iso: string): number | undefined {
  const match = iso.match(
    /^P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/,
  );
  if (!match) return undefined;
  const [, y, mo, w, d, h, mi, s] = match;
  const years = y ? parseFloat(y) : 0;
  const months = mo ? parseFloat(mo) : 0;
  const wholeMonths = Math.trunc(years) * 12 + Math.trunc(months);
  const date = new Date(start);
  if (wholeMonths !== 0) {
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + wholeMonths);
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, lastDay));
  }
  const yearMs = 365.2425 * 86_400_000;
  const total =
    (years % 1) * yearMs +
    (months % 1) * (yearMs / 12) +
    (w ? parseFloat(w) * 7 * 86_400_000 : 0) +
    (d ? parseFloat(d) * 86_400_000 : 0) +
    (h ? parseFloat(h) * 3_600_000 : 0) +
    (mi ? parseFloat(mi) * 60_000 : 0) +
    (s ? parseFloat(s) * 1000 : 0);
  return date.getTime() + total;
}

/** Compare fixed-length durations without equating calendar months or years to days. */
export function sameTaskDuration(previous: string | undefined, next: string | undefined): boolean {
  if (previous === next) return true;
  if (!previous || !next || /^[^T]*[YM]/.test(previous) || /^[^T]*[YM]/.test(next)) return false;
  const previousMs = addIsoDurationToEpoch(0, previous);
  return Number.isFinite(previousMs) && previousMs === addIsoDurationToEpoch(0, next);
}

/**
 * Epoch ms → ISO-8601 UTC (no milliseconds), matching the extractor, or
 * undefined when `ms` is not a time in years 0000-9999 (#13128): writing it
 * anyway gave `NaN-NaN-…` or an unparseable `10239-…`.
 */
export function toIsoUtc(ms: number): string | undefined {
  return epochToIsoInRange(ms)?.slice(0, 19);
}

/**
 * A supplied start or finish that cannot be stored as a 4-digit IfcDateTime
 * (#13128): it does not parse (a typed `10239-…`), has an expanded
 * `+010000-…` / `-000001-…` year, or its UTC instant falls outside years
 * 0000-9999. An empty value clears the date and is allowed.
 */
export function isUnwritableTaskDate(iso: string | undefined): boolean {
  if (!iso) return false;
  const ms = parseIsoDate(iso);
  return ms === undefined || !/^\d{4}-/.test(iso) || toIsoUtc(ms) === undefined;
}

/** Today at 08:00 UTC, ISO-8601 no milliseconds — a friendly default. */
export function isoNowAt8(): string {
  const d = new Date();
  d.setUTCHours(8, 0, 0, 0);
  return d.toISOString().slice(0, 19);
}

/**
 * Reconcile scheduleStart / scheduleFinish / scheduleDuration so any
 * two-of-three the caller supplies produce a consistent third.
 *   • If start + finish supplied → derive duration from their delta, unless
 *     the edit supplies a duration and leaves the finish to be derived.
 *   • If start + duration → derive finish.
 *   • If finish + duration (no start) → leave as-is; no start to anchor.
 *   • Otherwise return patched merge as-is.
 * Returns null for a reversed window, or for a derived finish that is invalid
 * or outside years 0000-9999.
 */
export function reconcileTaskTime(
  merged: { scheduleStart?: string; scheduleFinish?: string; scheduleDuration?: string }
    & Record<string, unknown>,
  preferDuration = false,
): typeof merged | null {
  const start = parseIsoDate(merged.scheduleStart as string | undefined);
  if (preferDuration && start !== undefined && merged.scheduleDuration !== undefined) {
    const finishMs = addIsoDurationToEpoch(start, merged.scheduleDuration);
    if (finishMs === undefined || finishMs < start) return null;
    const finish = formatEpochWithStartOffset(finishMs, merged.scheduleStart, true);
    if (finish === undefined) return null;
    merged.scheduleFinish = finish;
    return merged;
  }
  const finish = parseIsoDate(merged.scheduleFinish as string | undefined);
  if (start !== undefined && finish !== undefined && finish < start) return null;

  if (start !== undefined && finish !== undefined) {
    merged.scheduleDuration = msToIsoDuration(finish - start);
  } else if (start !== undefined && merged.scheduleDuration) {
    const finishMs = addIsoDurationToEpoch(start, merged.scheduleDuration);
    if (finishMs !== undefined) {
      const finish = formatEpochWithStartOffset(finishMs, merged.scheduleStart, false);
      if (finish === undefined) return null;
      merged.scheduleFinish = finish;
    }
  }
  return merged;
}

// ═════════════════════════════════════════════════════════════════════
// Product assignment edits
// ═════════════════════════════════════════════════════════════════════

/**
 * Append products to a task's IfcRelAssignsToProcess inputs, deduped on the
 * local id and appended as index-aligned pairs. A product the task already
 * OUTPUTS (IfcRelAssignsToProduct, #6749) is already assigned; restating it
 * as an input would double-state it.
 */
export function addTaskInputProducts(
  task: ScheduleTaskInfo,
  products: ReadonlyArray<{ local: number; global: string }>,
): void {
  const assigned = new Set([...task.productExpressIds, ...(task.outputProductExpressIds ?? [])]);
  for (const { local, global } of products) {
    if (assigned.has(local)) continue;
    task.productExpressIds.push(local);
    task.productGlobalIds.push(global);
    assigned.add(local);
  }
}

/**
 * Remove products from a task's inputs AND its IfcRelAssignsToProduct
 * outputs (#6749), filtering each expressId/globalId list as index-aligned
 * pairs so a dropped product never leaves its partner behind. A pair goes
 * when either side matches: parsed globalIds are IFC GlobalIds, which the
 * renderer-space `globalsToDrop` never matches, while viewer-assigned ones
 * are renderer ids.
 */
export function dropTaskProducts(
  task: ScheduleTaskInfo,
  localsToDrop: ReadonlySet<number>,
  globalsToDrop: ReadonlySet<string>,
): void {
  const inputs = dropPairs(task.productExpressIds, task.productGlobalIds, localsToDrop, globalsToDrop);
  task.productExpressIds = inputs.expressIds;
  task.productGlobalIds = inputs.globalIds;
  if (!task.outputProductExpressIds?.length) return;
  const outputs = dropPairs(task.outputProductExpressIds, task.outputProductGlobalIds ?? [], localsToDrop, globalsToDrop);
  task.outputProductExpressIds = outputs.expressIds;
  task.outputProductGlobalIds = outputs.globalIds;
}

function dropPairs(
  expressIds: readonly number[],
  globalIds: readonly string[],
  localsToDrop: ReadonlySet<number>,
  globalsToDrop: ReadonlySet<string>,
): { expressIds: number[]; globalIds: string[] } {
  const drop = (i: number) => localsToDrop.has(expressIds[i]) || globalsToDrop.has(globalIds[i]);
  return {
    expressIds: expressIds.filter((_, i) => !drop(i)),
    globalIds: globalIds.filter((_, i) => !drop(i)),
  };
}

// ═════════════════════════════════════════════════════════════════════
// Extraction clone
// ═════════════════════════════════════════════════════════════════════

/** Deep-clone an extraction so snapshots don't share mutable refs. */
export function cloneExtraction(src: ScheduleExtraction): ScheduleExtraction {
  // `structuredClone` is available in every runtime we target. Falls
  // back to JSON only if the environment is ancient — the tasks /
  // sequences are plain data so both paths round-trip cleanly.
  if (typeof structuredClone === 'function') return structuredClone(src);
  return JSON.parse(JSON.stringify(src)) as ScheduleExtraction;
}

/**
 * Normalize the Gantt's task filter to an IfcWorkSchedule globalId. Passing
 * `undefined` chooses the first schedule; an explicit empty string means all
 * tasks. IfcWorkPlan is deliberately excluded because it only groups schedules.
 */
export function resolveWorkScheduleFilter(
  data: ScheduleExtraction | null,
  requested?: string,
): string {
  if (requested === '') return '';
  if (requested) {
    return data?.workSchedules.some(
      item => item.kind === 'WorkSchedule' && item.globalId === requested,
    ) ? requested : '';
  }
  return data?.workSchedules.find(item => item.kind === 'WorkSchedule')?.globalId ?? '';
}

// ═════════════════════════════════════════════════════════════════════
// Federation helpers — translate renderer globals ↔ local expressIds
// ═════════════════════════════════════════════════════════════════════

/** Pick the only model when running single-model; null otherwise. */
export function resolveSingleModelId(
  state: { models?: ReadonlyMap<string, unknown> },
): string | null {
  const models = state.models;
  if (!models || models.size !== 1) return null;
  const firstKey = models.keys().next().value;
  return typeof firstKey === 'string' ? firstKey : null;
}

/**
 * Resolve renderer ids to the schedule source model's local express ids
 * (#12219). An IfcTask can only reference entities in its own file, so an id
 * that model does not own (a product of another federated model) is counted in
 * `skippedForeign`, never translated with the source model's offset. A
 * schedule with no source yet (purely parsed) falls back to the only model.
 * With no models loaded (legacy single-store mode) global === express.
 */
export function resolveScheduleProducts(
  state: {
    scheduleSourceModelId: string | null;
    models?: Map<string, unknown>;
    resolveGlobalIdInModel?: (modelId: string, globalId: number) => { expressId: number } | null;
  },
  globalIds: readonly number[],
): { products: Array<{ local: number; global: string }>; skippedForeign: number } {
  if (!state.models?.size) {
    return { products: globalIds.map(g => ({ local: g, global: String(g) })), skippedForeign: 0 };
  }
  const sourceModelId = state.scheduleSourceModelId ?? resolveSingleModelId(state);
  const products: Array<{ local: number; global: string }> = [];
  for (const g of globalIds) {
    const ref = sourceModelId ? state.resolveGlobalIdInModel?.(sourceModelId, g) : null;
    if (ref) products.push({ local: ref.expressId, global: String(g) });
  }
  return { products, skippedForeign: globalIds.length - products.length };
}

/**
 * Standard "which model does this schedule attach to?" resolution: prefer
 * the currently-active model; fall back to the only model in single-model
 * sessions; otherwise return `emptyFallback` (defaults to `''`).
 *
 * Extracted so every schedule-pipeline site uses the same rule — previously
 * the `activeModelId ?? (models.size === 1 ? ... : '')` snippet was
 * duplicated across 6 files, inviting drift.
 */
export function resolveScheduleSourceModelId<M>(
  models: ReadonlyMap<string, M>,
  activeModelId: string | null | undefined,
  emptyFallback: string = '',
): string {
  if (activeModelId) return activeModelId;
  if (models.size === 1) {
    const first = models.keys().next().value;
    return typeof first === 'string' ? first : emptyFallback;
  }
  return emptyFallback;
}

/**
 * Count tasks that the user generated locally — tasks with no existing
 * `expressId` in the host STEP file. These are the "pending schedule
 * edits" equivalent of property mutations: they need to be serialized
 * and spliced into the STEP on export.
 *
 * Matches the partitioning rule in `export-adapter.injectScheduleIntoStep`
 * so the count, dirty flag, and export path agree on what counts.
 */
export function countGeneratedTasks(data: ScheduleExtraction | null | undefined): number {
  if (!data || data.tasks.length === 0) return 0;
  let n = 0;
  for (const t of data.tasks) {
    if (!t.expressId || t.expressId <= 0) n++;
  }
  return n;
}
