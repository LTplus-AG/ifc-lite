/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The lag of a dependency (`IfcRelSequence.TimeLag`): read from an `IfcLagTime`
 * and written back as one. Both sides are here, so that every form the reader
 * takes is a form the writer gives back.
 */

import { formatStepReal } from '@ifc-lite/data';
import type { CostEntityReader } from './cost-reader.js';
import { parseIso8601Duration, secondsToIso8601Duration } from './iso8601-duration.js';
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

/** Read the value of `IfcRelSequence.TimeLag`. `LagValue` is a duration, or a ratio of the predecessor's duration. */
export function extractSequenceLag(reader: CostEntityReader, timeLag: unknown): SequenceLag {
  // IFC2X3 gives the lag as a number instead of a reference, and 0 is no lag.
  if (timeLag === null || timeLag === undefined || timeLag === 0) return {};
  const lagId = asRef(timeLag);
  const entity = lagId !== undefined ? reader.get(lagId) : undefined;
  if (entity?.type.toUpperCase() !== 'IFCLAGTIME') return { timeLagUnsupported: true };
  const attributes = entity.attributes || [];
  const lagValue = attributes[LAG_TIME_ATTR.LagValue];
  // A typed value such as ['IFCDURATION', 'P1D'], or a bare text. A bare number
  // is no ratio: a reference to another record arrives as one too.
  const [typeName, value] = Array.isArray(lagValue) && lagValue.length === 2
    ? [String(lagValue[0]).toUpperCase(), lagValue[1]]
    : [typeof lagValue === 'string' ? 'IFCDURATION' : undefined, lagValue];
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

/** The `IfcLagTime` record of a dependency, or `undefined` when it has no lag that can be written. */
export function buildLagTime(id: number, lag: SequenceLag): string | undefined {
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
  return value && `#${id}=IFCLAGTIME($,$,$,${value},.${lag.timeLagDurationType ?? 'WORKTIME'}.);`;
}
