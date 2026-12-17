/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import { inScheduleYearRange } from '@/lib/schedule/date-range';
import type {
  GeneratePreview,
  GenerateScheduleOptions,
} from './generate-schedule.js';

export const MS_PER_DAY = 86_400_000;
export const MS_PER_HOUR = 3_600_000;

/**
 * Compute a reasonable default start time — today at 08:00 local — evaluated
 * at call time (not module load) so dialog re-opens reflect the current day.
 */
export function defaultStartDate(): string {
  const d = new Date();
  d.setHours(8, 0, 0, 0);
  return toLocalIso(d);
}

/** Emit a local-timezone ISO datetime without the trailing Z. */
export function toLocalIso(d: Date): string {
  const pad = (n: number) => n.toString().padStart(2, '0');
  return (
    `${d.getFullYear().toString().padStart(4, '0')}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

/** `iso` moved by `ms`, in the same form, or null when the result is not a date in years 0000-9999. */
export function addMs(iso: string, ms: number): string | null {
  const zoned = /^\d{4}-\d{2}-\d{2}$/.test(iso) || /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso);
  // Millisecond arithmetic preserves fractional days — `setDate()` with a
  // fractional argument silently truncates.
  const d = new Date(new Date(iso).getTime() + ms);
  const year = zoned ? d.getUTCFullYear() : d.getFullYear();
  if (!inScheduleYearRange(year)) return null;
  return zoned ? d.toISOString() : toLocalIso(d);
}

/**
 * Format a millisecond duration as ISO 8601. Prefers whole days when the
 * value divides cleanly, then whole hours, else whole minutes, else
 * whole seconds. Crucially, the *input* and the returned string describe
 * the same number of milliseconds — so callers that emit `timeLagSeconds`
 * alongside this string (the IfcRelSequence → IfcLagTime chain) never
 * drift when `durationDays` / `lagDays` is fractional.
 */
export function msToIso8601Duration(ms: number): string {
  if (ms <= 0) return 'PT0S';
  if (ms % MS_PER_DAY === 0) return `P${ms / MS_PER_DAY}D`;
  if (ms % MS_PER_HOUR === 0) return `PT${ms / MS_PER_HOUR}H`;
  if (ms % 60_000 === 0) return `PT${ms / 60_000}M`;
  return `PT${Math.round(ms / 1000)}S`;
}

/**
 * Resolve the active IfcDataStore in federation-aware order:
 *   1. explicit legacy single-model `ifcDataStore`
 *   2. the user's current `activeModelId` selection
 *   3. only when exactly one model is loaded → take it
 * Declines to guess in ambiguous multi-model cases so we never operate on
 * an arbitrary insertion-order pick.
 */
export function resolveActiveDataStore(
  ifcDataStore: IfcDataStore | null | undefined,
  activeModelId: string | null | undefined,
  models: Map<string, { ifcDataStore: IfcDataStore | null }>,
): IfcDataStore | null {
  if (ifcDataStore) return ifcDataStore;
  if (activeModelId) {
    const active = models.get(activeModelId);
    if (active?.ifcDataStore) return active.ifcDataStore;
  }
  if (models.size === 1) {
    return models.values().next().value?.ifcDataStore ?? null;
  }
  return null;
}

export function describeStrategy(options: GenerateScheduleOptions): string {
  switch (options.strategy) {
    case 'IfcBuildingStorey':
      return 'Generated from building storeys';
    case 'IfcBuilding':
      return 'Generated from buildings';
    case 'IfcElement': {
      const subBy = options.elementZSubgroup === 'none'
        ? ''
        : `, grouped by ${options.elementZSubgroup}`;
      return `Generated from element Z slices (${options.heightTolerance} m bands${subBy})`;
    }
  }
}

export function emptyPreview(options: GenerateScheduleOptions): GeneratePreview {
  return {
    extraction: {
      workSchedules: [],
      tasks: [],
      sequences: [], workCalendars: [],
      hasSchedule: false,
    },
    groupCount: 0,
    productCount: 0,
    finishDate: options.startDate,
    empty: true,
  };
}
