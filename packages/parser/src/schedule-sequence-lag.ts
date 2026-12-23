/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The lag of a dependency (`IfcRelSequence.TimeLag`), read and written: an
 * `IfcLagTime` in IFC4 and later, a number in IFC2X3. Both sides are here, so
 * that every form the reader takes is a form the writer gives back.
 */

import { formatStepReal } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import type { CostEntityReader } from './cost-reader.js';
import { parseIso8601Duration, secondsToIso8601Duration } from './iso8601-duration.js';
import { extractProjectUnits } from './project-units.js';
import { escStr } from './schedule-serializer-builders.js';
import { asEnum, asRef, durationTypeFromString, type ScheduleSequenceInfo } from './schedule-types.js';

const LAG_TIME_ATTR = {
  LagValue: 3,
  DurationType: 4,
} as const;

type SequenceLag = Pick<
  ScheduleSequenceInfo,
  'timeLagSeconds' | 'timeLagDuration' | 'timeLagRatio' | 'timeLagDurationType' | 'timeLagUnsupported'
>;

/** Seconds in the time unit of the project, in which IFC2X3 gives a lag. */
export function projectTimeUnitSeconds(store: Pick<IfcDataStore, 'source' | 'entityIndex'>): number {
  if (!store.source?.length) return 1;
  return extractProjectUnits(store.source, store.entityIndex).resolvedForUnitType('TIMEUNIT')?.siScale ?? 1;
}

/**
 * Read the value of `IfcRelSequence.TimeLag`: a number in IFC2X3 (pass
 * `timeUnitSeconds` for such a file), else a reference to an `IfcLagTime` whose
 * `LagValue` is a duration, or a ratio of the predecessor's duration.
 */
export function extractSequenceLag(reader: CostEntityReader, timeLag: unknown, timeUnitSeconds?: number): SequenceLag {
  if (timeLag === null || timeLag === undefined || timeLag === 0) return {};
  const lagId = asRef(timeLag);
  const entity = lagId !== undefined ? reader.get(lagId) : undefined;
  if (entity?.type.toUpperCase() !== 'IFCLAGTIME') {
    return timeUnitSeconds !== undefined && typeof timeLag === 'number' && Number.isFinite(timeLag)
      ? { timeLagSeconds: timeLag * timeUnitSeconds }
      : { timeLagUnsupported: true };
  }
  const attributes = entity.attributes || [];
  const lagValue = attributes[LAG_TIME_ATTR.LagValue];
  // A typed value such as ['IFCDURATION', 'P1D'], or the bare value.
  const [typeName, value] = Array.isArray(lagValue) && lagValue.length === 2
    ? [String(lagValue[0]).toUpperCase(), lagValue[1]]
    : [typeof lagValue === 'string' ? 'IFCDURATION' : 'IFCRATIOMEASURE', lagValue];
  const durationType = durationTypeFromString(asEnum(attributes[LAG_TIME_ATTR.DurationType]));
  const typed = durationType !== undefined ? { timeLagDurationType: durationType } : {};
  if (typeName === 'IFCDURATION' && typeof value === 'string' && value.trim() !== '') {
    return { timeLagSeconds: parseIso8601Duration(value), timeLagDuration: value, ...typed };
  }
  if (typeName === 'IFCRATIOMEASURE' && typeof value === 'number' && Number.isFinite(value)) {
    return { timeLagRatio: value, ...typed };
  }
  return { timeLagUnsupported: true };
}

/** Seconds of a lag. `exact` is false for a duration in years or months, which have no fixed length. */
function lagSeconds(lag: SequenceLag): { seconds: number | undefined; exact: boolean } {
  const seconds = lag.timeLagSeconds ?? (lag.timeLagDuration ? parseIso8601Duration(lag.timeLagDuration) : undefined);
  return { seconds, exact: !/^[^T]*[YM]/i.test(lag.timeLagDuration ?? '') };
}

/** A lag as STEP: the value of `TimeLag`, or the record it refers to. `kept` is false when a part of the lag is lost. */
interface WrittenLag {
  readonly value: string;
  readonly record?: string;
  readonly kept: boolean;
}

/** The lag in the form of IFC2X3: a number in the time unit of the project, always given. */
export function buildTimeLagNumber(lag: SequenceLag, timeUnitSeconds: number): WrittenLag {
  const { seconds, exact } = lagSeconds(lag);
  if (seconds === undefined || !Number.isFinite(seconds)) {
    return { value: '0.', kept: !lag.timeLagUnsupported && !lag.timeLagRatio && !lag.timeLagDuration };
  }
  // 15 digits hide the rounding of the way from the time unit to seconds and back.
  const value = Number((seconds / timeUnitSeconds).toPrecision(15));
  return { value: formatStepReal(value), kept: exact && (lag.timeLagDurationType !== 'ELAPSEDTIME' || seconds === 0) };
}

/** The lag in the form of IFC4 and later: an `IfcLagTime` with the number `id`, or none. */
export function buildLagTime(lag: SequenceLag, id: number): WrittenLag {
  // Keep a lag or lead of which only the seconds are known, for example in a
  // schedule built in memory. A lead is written in the signed form (`-P2D`),
  // see `iso8601-duration.ts`.
  const duration = lag.timeLagDuration
    ?? (lag.timeLagSeconds !== undefined ? secondsToIso8601Duration(lag.timeLagSeconds) : undefined);
  const value = duration
    ? `IFCDURATION('${escStr(duration)}')`
    : lag.timeLagRatio !== undefined && Number.isFinite(lag.timeLagRatio)
      ? `IFCRATIOMEASURE(${formatStepReal(lag.timeLagRatio)})`
      : undefined;
  if (value === undefined) return { value: '$', kept: !lag.timeLagUnsupported };
  return { value: `#${id}`, record: `#${id}=IFCLAGTIME($,$,$,${value},.${lag.timeLagDurationType ?? 'WORKTIME'}.);`, kept: true };
}
