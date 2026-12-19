/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MS_PER_DAY, studyClock } from '../solar-time.js';
import type { StudyOptions } from './types.js';

export function calendarPeriod({ year, month }: StudyOptions): [number, number] {
  if (!Number.isInteger(year) || year < 100 || year > 9998 ||
      !Number.isInteger(month) || month < 0 || month > 12) {
    throw new RangeError('Invalid solar study year or month');
  }
  return month === 0
    ? [Date.UTC(year, 0, 1), Date.UTC(year + 1, 0, 1)]
    : [Date.UTC(year, month - 1, 1), Date.UTC(year, month, 1)];
}

// Walk contiguous spans of real time. A clock change can skip noon, skip a
// whole date, or briefly roll back into yesterday. Pad both UTC boundaries
// by a day to capture every offset, then select by the actual local date.
export function civilDays(options: StudyOptions): [number, number][] {
  const [first, last] = calendarPeriod(options);
  const from = new Date(first).toISOString().slice(0, 10);
  const until = new Date(last).toISOString().slice(0, 10);
  const clock = studyClock({
    solarClockMode: 'site', solarTimeZone: options.site.zone, solarTimeZoneOverride: null, solarSunInfo: null,
  });
  const days: [number, number][] = [];
  for (let cursor = first - MS_PER_DAY; cursor < last + MS_PER_DAY;) {
    const span = clock.bounds(cursor);
    if (!(span[1] > cursor)) throw new RangeError('Invalid civil day boundary');
    const date = clock.date(cursor);
    if (date >= from && date < until) days.push(span);
    cursor = span[1];
  }
  return days;
}
