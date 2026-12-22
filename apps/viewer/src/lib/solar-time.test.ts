/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advanceSolarIntervals, advanceSolarYear, studyClock, MS_PER_MIN, MS_PER_DAY,
} from './solar-time.js';

const siteState = {
  solarClockMode: 'site' as const,
  solarTimeZone: 'America/New_York',
  solarTimeZoneOverride: null,
  solarSunInfo: null,
};
const site = studyClock(siteState);
const utc = studyClock({ ...siteState, solarClockMode: 'utc' });

test('clock modes use the site zone, an override, longitude or UTC', () => {
  const ms = Date.parse('2026-06-01T01:00:00Z');
  assert.equal(site.date(ms), '2026-05-31');
  assert.equal(site.time(ms), '21:00');
  assert.equal(site.label(ms), 'EDT');
  const override = studyClock({ ...siteState, solarTimeZoneOverride: 'Asia/Kathmandu' });
  assert.equal(override.time(ms), '06:45');
  assert.equal(utc.time(ms), '01:00');
  assert.equal(studyClock({ ...siteState, solarTimeZone: 'Unknown/Zone' }).label(ms), 'UTC');
  const solar = studyClock({
    ...siteState,
    solarClockMode: 'solar',
    solarSunInfo: { longitude: 82.5 },
  });
  assert.equal(solar.time(ms), '06:30');
  assert.equal(solar.compose('2026-06-01', '06:30'), ms);
});

test('compose rejects invalid dates, normalization and DST gaps', () => {
  for (const [date, time] of [
    ['2026-02-29', '12:00'], ['2026-04-31', '12:00'], ['2026-01-01', '24:00'],
    ['2026-01-01', '12:60'], ['2026-1-01', '12:00'], ['2026-01-01', '12:00:00'],
  ]) {
    assert.equal(utc.compose(date, time), null);
  }
  assert.equal(utc.compose('2024-02-29', '00:00'), Date.parse('2024-02-29T00:00:00Z'));
  assert.equal(site.compose('2026-03-08', '02:30'), null);
  assert.equal(site.compose('2026-11-01', '01:30'), Date.parse('2026-11-01T05:30:00Z'));
  assert.equal(site.label(Date.parse('2026-11-01T06:30:00Z')), 'EST');
});

test('day playback traverses the actual length of a civil day', () => {
  const spring = site.bounds(Date.parse('2026-03-08T12:00:00Z'));
  const fall = site.bounds(Date.parse('2026-11-01T12:00:00Z'));
  assert.deepEqual(spring, [Date.parse('2026-03-08T05:00:00Z'), Date.parse('2026-03-09T04:00:00Z')]);
  assert.equal(fall[1] - fall[0], 25 * 60 * MS_PER_MIN);
  assert.equal(site.time(advanceSolarIntervals(Date.parse('2026-03-08T06:56:00Z'), 8 * MS_PER_MIN, [spring])), '03:04');
  assert.equal(site.time(advanceSolarIntervals(Date.parse('2026-11-01T05:56:00Z'), 8 * MS_PER_MIN, [fall])), '01:04');
  assert.equal(advanceSolarIntervals(fall[1] - MS_PER_MIN, 2 * MS_PER_MIN, [fall]), fall[0] + MS_PER_MIN);
});

test('civil clock handles half-hour DST changes', () => {
  const lordHowe = studyClock({ ...siteState, solarTimeZone: 'Australia/Lord_Howe' });
  assert.equal(lordHowe.compose('2026-10-04', '02:15'), null);
  const afterGap = lordHowe.compose('2026-10-04', '02:30');
  assert.equal(afterGap, Date.parse('2026-10-03T15:30:00Z'));
  assert.ok(afterGap !== null);
  const [start, end] = lordHowe.bounds(afterGap);
  assert.equal(end - start, MS_PER_DAY - 30 * MS_PER_MIN);
});

test('day bounds handle skipped midnight and a skipped calendar date', () => {
  const midnightGap = studyClock({ ...siteState, solarTimeZone: 'America/Sao_Paulo' });
  const [start] = midnightGap.bounds(Date.parse('2018-11-04T12:00:00Z'));
  assert.equal(midnightGap.time(start), '01:00');
  const dateLine = studyClock({ ...siteState, solarTimeZone: 'Pacific/Apia' });
  const [before, after] = dateLine.bounds(Date.parse('2011-12-29T22:00:00Z'));
  assert.equal(after - before, MS_PER_DAY);
  assert.equal(dateLine.date(after), '2011-12-31');
});

test('year playback advances civil dates, preserves wall time and wraps in the civil year', () => {
  const beforeGap = Date.parse('2026-03-06T07:30:00Z');
  const gap = advanceSolarYear(site, beforeGap, 2, '02:30');
  assert.equal(gap, Date.parse('2026-03-08T07:00:00Z'));
  assert.equal(advanceSolarYear(site, gap, 2, '02:30'), Date.parse('2026-03-10T06:30:00Z'));

  const lastDay = Date.parse('2027-01-01T03:00:00Z');
  assert.equal(advanceSolarYear(site, lastDay, 2, '22:00'), Date.parse('2026-01-03T03:00:00Z'));
});

test('daylight playback advances across multiple sunlit intervals and wraps', () => {
  const intervals = [[10, 30], [60, 70]] as const;
  assert.equal(advanceSolarIntervals(25, 11, intervals), 66);
  assert.equal(advanceSolarIntervals(68, 5, intervals), 13);
  assert.equal(advanceSolarIntervals(42, 0, intervals), 60);
  assert.equal(advanceSolarIntervals(42, 5, []), 42);
});

test('reverse playback wraps within daylight and the selected calendar year (#13845)', () => {
  assert.equal(advanceSolarIntervals(10, -1, [[10, 30]]), 29);
  assert.equal(advanceSolarIntervals(10, -21, [[10, 20], [30, 40]]), 39);
  for (const year of [2024, 2026]) {
    const first = Date.parse(`${year}-01-01T12:00Z`);
    assert.equal(advanceSolarYear(utc, first, -1, '12:00'), Date.parse(`${year}-12-31T12:00Z`));
  }
});

test('#13845 rollback through midnight keeps each playback interval on its own date', () => {
  const clock = studyClock({ ...siteState, solarTimeZone: 'America/Goose_Bay' });
  const instant = (time: string) => Date.parse(`2010-11-07T${time}:00Z`);
  for (const time of ['04:15', '03:30', '03:00', '02:59', '03:30', '04:15']) {
    const ms = instant(time);
    const [start, end] = clock.bounds(ms);
    assert.ok(start <= ms && ms < end);
    assert.equal(clock.date(start), clock.date(ms));
    assert.equal(clock.date(end - 1), clock.date(ms));
    assert.notEqual(clock.date(start - 1), clock.date(ms));
    assert.notEqual(clock.date(end), clock.date(ms));
  }
  assert.deepEqual(clock.bounds(instant('03:30')), [instant('03:01'), instant('04:00')]);
});

test('#13845 reverse playback crosses the missing Apia date without stalling', () => {
  const clock = studyClock({ ...siteState, solarTimeZone: 'Pacific/Apia' });
  const start = clock.compose('2011-12-31', '12:00')!;
  const previous = advanceSolarYear(clock, start, -1, '12:00');
  assert.equal(clock.date(previous), '2011-12-29');
  assert.equal(clock.time(previous), '23:59');
  assert.equal(advanceSolarYear(clock, previous, -1, '12:00'), clock.compose('2011-12-28', '12:00'));
  assert.equal(advanceSolarYear(clock, previous, 1, '12:00'), clock.compose('2011-12-31', '00:00'));
});

test('#13845 skipped New Year’s Eve wraps both playback directions within the selected year', () => {
  const clock = studyClock({ ...siteState, solarTimeZone: 'Pacific/Kiritimati' });
  const noon = clock.compose('1994-12-30', '12:17')!;
  const wrapped = advanceSolarYear(clock, noon, 1, '12:17');
  assert.equal(wrapped, clock.compose('1994-01-01', '00:00'));
  assert.equal(advanceSolarYear(clock, wrapped, 1, '12:17'), clock.compose('1994-01-02', '12:17'));
  assert.equal(advanceSolarYear(clock, wrapped, -1, '12:17'), clock.compose('1994-12-30', '23:59'));
});

test('#13845 annual playback advances and wraps in year 9999', () => {
  const zurich = studyClock({ ...siteState, solarTimeZone: 'Europe/Zurich' });
  for (const clock of [zurich, utc, site]) {
    for (const [from, days, to] of [
      ['9999-06-01', 1, '9999-06-02'],
      ['9999-12-31', 1, '9999-01-01'],
      ['9999-01-01', -1, '9999-12-31'],
    ] as const) {
      const start = clock.compose(from, '12:00')!;
      const next = advanceSolarYear(clock, start, days, '12:00');
      assert.equal(clock.date(next), to);
      assert.equal(clock.time(next), '12:00');
    }
  }
});
