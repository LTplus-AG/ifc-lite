/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/i18n/catalogues/influx.register';
import type { InfluxRange } from './config';

export type RangeResult = { range: InfluxRange } | { error: 'influx.error.range' | 'influx.error.rangeEmpty' };

/** Turn the panel's `datetime-local` values (browser local time) into RFC 3339 instants.
 * Both blank keeps the default last hour; a blank end means "until now", so a start in the
 * future is an empty range. `bad` marks a control the browser holds an unparseable entry for:
 * its `value` reads blank, which must not be taken for an intentional blank. */
export function parseLocalRange(start: string, end: string, bad: { start?: boolean; end?: boolean } = {}): RangeResult {
  if (bad.start || bad.end) return { error: 'influx.error.range' };
  if (!start && !end) return { range: {} };
  const from = start ? new Date(start) : null;
  const to = end ? new Date(end) : null;
  if (!from || !queryable(from) || (to && !queryable(to))) return { error: 'influx.error.range' };
  if (from.getTime() >= (to ? to.getTime() : Date.now())) return { error: 'influx.error.rangeEmpty' };
  return { range: { start: from.toISOString(), ...(to ? { end: to.toISOString() } : {}) } };
}

/** Mirrors `instant()` in flow-nodes influx-query.ts (UTC years 1000..9999), so the user sees the range error instead of a config error. */
function queryable(date: Date): boolean {
  const year = date.getUTCFullYear();
  return year >= 1000 && year <= 9999;
}
