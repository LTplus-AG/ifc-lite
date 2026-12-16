/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { solarEvents } from './solar-events.js';
import { studyClock } from './solar-time.js';

function siteClock(zone: string) {
  return studyClock({
    solarClockMode: 'site', solarTimeZone: zone, solarTimeZoneOverride: null, solarSunInfo: null,
  });
}

it('reports the same solar events on both UTC dates of a date-line civil day', () => {
  const clock = siteClock('Pacific/Kiritimati');
  const early = Date.parse('2026-03-19T12:00Z');
  const late = Date.parse('2026-03-20T05:00Z');
  const bounds = clock.bounds(early);
  const events = solarEvents(early, 1.87, -157.4, bounds);
  assert.deepEqual(solarEvents(late, 1.87, -157.4, clock.bounds(late)), events);
  const { sunriseMs, solarNoonMs, sunsetMs } = events;
  assert.ok(sunriseMs !== null && sunriseMs >= bounds[0] && sunriseMs < solarNoonMs);
  assert.ok(sunsetMs !== null && sunsetMs > solarNoonMs && sunsetMs < bounds[1]);
  assert.equal(clock.date(solarNoonMs), '2026-03-20');
});

it('uses the DST-shortened day and excludes events at its end boundary', () => {
  const ms = Date.parse('2026-03-29T12:00Z');
  const [start, end] = siteClock('Europe/Zurich').bounds(ms);
  assert.equal(end - start, 23 * 3_600_000);
  const { sunriseMs, sunsetMs } = solarEvents(ms, 47.38, 8.54, [start, end]);
  assert.ok(sunriseMs !== null && sunriseMs >= start);
  assert.ok(sunsetMs !== null && sunsetMs < end);
  assert.equal(solarEvents(ms, 47.38, 8.54, [start, sunsetMs]).sunsetMs, null);
});

it('keeps polar day and night sunrise and sunset absent', () => {
  for (const day of ['2026-06-21', '2026-12-21']) {
    const start = Date.parse(day);
    const end = start + 86_400_000;
    const { sunriseMs, sunsetMs, solarNoonMs } = solarEvents(start, 80, 15, [start, end]);
    assert.equal(sunriseMs, null);
    assert.equal(sunsetMs, null);
    assert.ok(solarNoonMs >= start && solarNoonMs < end);
  }
});

it('uses the first sunrise when two occur on the same 25-hour day (#13845)', () => {
  const ms = Date.parse('2026-11-01T12:00Z');
  const [start, end] = siteClock('America/New_York').bounds(ms);
  const events = solarEvents(ms, 0, 20, [start, end]);
  const second = solarEvents(ms, 0, 20, [ms, end]).sunriseMs;
  assert.equal(end - start, 25 * 3_600_000);
  assert.ok(events.sunriseMs !== null && events.sunsetMs !== null && second !== null);
  assert.ok(start <= events.sunriseMs && events.sunriseMs < events.sunsetMs);
  assert.ok(events.sunsetMs < second && second < end);
});
