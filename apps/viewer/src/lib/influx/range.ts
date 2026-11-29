/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { InfluxRange } from './config';

export type RangeResult = { range: InfluxRange } | { error: 'influx.error.range' | 'influx.error.rangeEmpty' };

/** Turn the panel's `datetime-local` values (browser local time) into RFC 3339 instants.
 * Both blank keeps the default last hour; a blank end means "until now". */
export function parseLocalRange(start: string, end: string): RangeResult {
  if (!start && !end) return { range: {} };
  const from = start ? new Date(start) : null;
  const to = end ? new Date(end) : null;
  if (!from || Number.isNaN(from.getTime()) || (to && Number.isNaN(to.getTime()))) return { error: 'influx.error.range' };
  if (to && from.getTime() >= to.getTime()) return { error: 'influx.error.rangeEmpty' };
  return { range: { start: from.toISOString(), ...(to ? { end: to.toISOString() } : {}) } };
}
