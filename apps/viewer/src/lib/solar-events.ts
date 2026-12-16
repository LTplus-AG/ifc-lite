/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { sunTimes } from '@ifc-lite/solar';

const DAY_MS = 86_400_000;

/** Select the first occurrence of each event inside the displayed day's half-open interval. */
export function solarEvents(
  ms: number,
  latitude: number,
  longitude: number,
  [start, end]: [number, number],
): { sunriseMs: number | null; sunsetMs: number | null; solarNoonMs: number } {
  const midpoint = start + (end - start) / 2;
  let sunriseMs: number | null = null;
  let sunsetMs: number | null = null;
  let solarNoonMs: number | null = null;
  let nearestNoonMs = ms;
  let nearestDistance = Number.POSITIVE_INFINITY;

  function select(current: number | null, candidate: Date | null): number | null {
    const time = candidate?.getTime();
    if (time === undefined || time < start || time >= end) return current;
    // A 25-hour civil day can repeat a rise or set. The single shortcut
    // refers to the first occurrence. Playback uses all daylight windows.
    return current === null || time < current ? time : current;
  }

  // A solar cycle can straddle its UTC anchor by more than a day at high
  // latitudes near the date line. Evaluate every anchor that can contribute.
  for (let utcDay = Math.floor(start / DAY_MS) * DAY_MS - 2 * DAY_MS;
    utcDay < end + 2 * DAY_MS; utcDay += DAY_MS) {
    const times = sunTimes(new Date(utcDay), latitude, longitude);
    sunriseMs = select(sunriseMs, times.sunrise);
    sunsetMs = select(sunsetMs, times.sunset);
    solarNoonMs = select(solarNoonMs, times.solarNoon);
    const noon = times.solarNoon.getTime();
    const distance = Math.abs(noon - midpoint);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestNoonMs = noon;
    }
  }

  // A short civil day can omit the transit entirely. Keep noon defined by
  // returning the nearest transit in that case.
  return { sunriseMs, sunsetMs, solarNoonMs: solarNoonMs ?? nearestNoonMs };
}
