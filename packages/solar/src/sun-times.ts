/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sunrise / sunset / solar-noon times, derived from the same NOAA solar
 * geometry as {@link sunPosition}. Returned as absolute `Date` instants (UTC)
 * so callers can format them in whatever timezone the site uses.
 */

import { solarGeometry, sunPosition } from './solar-position.js';

/**
 * Altitude of the sun's centre at sunrise and sunset. NOAA uses a zenith of
 * 90.833 degrees: refraction and the radius of the sun's disc.
 */
const HORIZON_ALTITUDE = -0.833;

const MINUTE_MS = 60_000;
const HALF_DAY_MS = 43_200_000;

export interface SunTimes {
  /** Sunrise in the half day before solar noon, or null if the sun does not rise in it. */
  sunrise: Date | null;
  /** Sunset in the half day after solar noon, or null if the sun does not set in it. */
  sunset: Date | null;
  /** Solar noon (sun crosses the local meridian). Always defined. */
  solarNoon: Date;
  /** True if the sun stays above the horizon from 12 hours before to 12 hours after solar noon. */
  alwaysUp: boolean;
  /** True if the sun is below the horizon at solar noon. */
  alwaysDown: boolean;
}

/** The instant between `down` (sun below the horizon) and `up` (above it) at which it crosses, to the millisecond. */
function crossing(down: number, up: number, isUp: (ms: number) => boolean): Date {
  while (Math.abs(up - down) > 1) {
    const mid = Math.round((down + up) / 2);
    if (isUp(mid)) up = mid;
    else down = mid;
  }
  return new Date(up);
}

/**
 * Compute sunrise, sunset and solar noon of one solar day at the given site.
 *
 * The UTC calendar day of `date` names the solar day: its noon is 12:00 local
 * mean solar time on that date. Near the date line, noon and its sunrise or
 * sunset can therefore fall on the UTC day before or after.
 *
 * Each event uses the sun's position at the event itself. At the start and end
 * of the midnight sun a day can have a sunrise without a sunset, or the reverse.
 *
 * @param date      Any instant within the desired UTC day.
 * @param latitude  Site latitude in degrees (north positive).
 * @param longitude Site longitude in degrees (east positive).
 */
export function sunTimes(date: Date, latitude: number, longitude: number): SunTimes {
  const dayStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const meanNoon = dayStart + (720 - 4 * longitude) * MINUTE_MS;
  // The equation of time changes by at most 30 seconds a day, so the second pass is exact to the millisecond.
  let noon = meanNoon;
  for (let pass = 0; pass < 2; pass++) {
    noon = meanNoon - solarGeometry(new Date(noon)).equationOfTime * MINUTE_MS;
  }
  noon = Math.round(noon);
  const solarNoon = new Date(noon);

  const isUp = (ms: number) => sunPosition(new Date(ms), latitude, longitude).altitude >= HORIZON_ALTITUDE;
  if (!isUp(noon)) {
    return { sunrise: null, sunset: null, solarNoon, alwaysUp: false, alwaysDown: true };
  }
  // At a pole the sun circles at one height. It rises and sets once a year, not in a daily event.
  const atPole = Math.abs(latitude) === 90;
  const before = noon - HALF_DAY_MS;
  const after = noon + HALF_DAY_MS;
  const sunrise = atPole || isUp(before) ? null : crossing(before, noon, isUp);
  const sunset = atPole || isUp(after) ? null : crossing(after, noon, isUp);
  return { sunrise, sunset, solarNoon, alwaysUp: sunrise === null && sunset === null, alwaysDown: false };
}
