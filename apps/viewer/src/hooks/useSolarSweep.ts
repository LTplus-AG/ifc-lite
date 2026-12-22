/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect } from 'react';
import { sunTimes } from '@ifc-lite/solar';
import { useViewerStore } from '@/store';
import {
  advanceSolarIntervals, advanceSolarYear, studyClock, MS_PER_MIN, MS_PER_DAY,
} from '@/lib/solar-time';
import type { SolarSunInfo } from '@/store/slices/solarSlice';

const TICK_MS = 80;
const DAY_STEP_MS = 8 * MS_PER_MIN;
const YEAR_STEP_DAYS = 2;

function daylightIntervals(
  bounds: [number, number],
  { latitude, longitude }: SolarSunInfo,
): [number, number][] {
  const [start, end] = bounds;
  const intervals: [number, number][] = [];
  let alwaysUp = true;
  // The UTC day passed to sunTimes identifies a solar transit. Its daylight
  // window can extend into an adjacent UTC day, including across the date line.
  const first = Math.floor(start / MS_PER_DAY) * MS_PER_DAY - 2 * MS_PER_DAY;
  for (let day = first; day < end + 2 * MS_PER_DAY; day += MS_PER_DAY) {
    const times = sunTimes(new Date(day), latitude, longitude);
    const noon = times.solarNoon.getTime();
    if (noon + MS_PER_DAY / 2 <= start || noon - MS_PER_DAY / 2 >= end) continue;
    alwaysUp &&= times.alwaysUp;
    if (times.alwaysDown) continue;
    const from = Math.max(start, Math.ceil(times.sunrise?.getTime() ?? noon - MS_PER_DAY / 2));
    const to = Math.min(end, Math.ceil(times.sunset?.getTime() ?? noon + MS_PER_DAY / 2));
    if (from >= to) continue;
    const previous = intervals.at(-1);
    if (previous && previous[1] >= from) previous[1] = Math.max(previous[1], to);
    else intervals.push([from, to]);
  }
  return alwaysUp ? [bounds] : intervals;
}

export function useSolarSweep(): void {
  const enabled = useViewerStore((s) => s.solarEnabled);
  const playing = useViewerStore((s) => s.solarPlaying);
  const sweepMode = useViewerStore((s) => s.solarSweepMode);

  useEffect(() => {
    if (!enabled || !playing) return;
    let yearProgress = 0;
    let yearTime: string | undefined;
    let lastInstant: number | undefined;
    let lastClock = '';
    const interval = setInterval(() => {
      const store = useViewerStore.getState();
      const current = store.solarDateMs;
      const clock = studyClock(store);
      const site = store.solarDaylightOnly ? store.solarSunInfo : null;
      const speed = Math.min(store.solarPlaybackSpeed, Number.MAX_SAFE_INTEGER / DAY_STEP_MS);
      let next: number;
      if (store.solarDaylightOnly && !site) {
        store.setSolarPlaying(false);
        return;
      }
      if (sweepMode === 'day') {
        const bounds = clock.bounds(current);
        const intervals = site ? daylightIntervals(bounds, site) : [bounds];
        next = advanceSolarIntervals(current, DAY_STEP_MS * speed, intervals);
      } else {
        const clockKey = JSON.stringify([
          store.solarClockMode, store.solarTimeZone, store.solarTimeZoneOverride,
          store.solarSunInfo?.longitude,
        ]);
        if (current !== lastInstant || clockKey !== lastClock) {
          yearTime = clock.time(current);
          yearProgress = 0;
          lastClock = clockKey;
          lastInstant = current;
        }
        yearProgress += YEAR_STEP_DAYS * speed;
        const days = Math.floor(yearProgress);
        yearProgress -= days;
        if (days === 0) return;
        const time = yearTime ?? clock.time(current);
        next = advanceSolarYear(clock, current, days, time);
        if (site) {
          // Search forward for the next day with daylight, bounded by one year.
          for (let day = 0; day < 366; day++) {
            const intervals = daylightIntervals(clock.bounds(next), site);
            if (intervals.length > 0) {
              next = advanceSolarIntervals(next, 0, intervals);
              break;
            }
            if (day === 365) next = current;
            else next = advanceSolarYear(clock, next, 1, time);
          }
        }
        lastInstant = next;
      }
      if (next !== current) store.setSolarDateMs(next);
    }, TICK_MS);
    return () => clearInterval(interval);
  }, [enabled, playing, sweepMode]);
}
