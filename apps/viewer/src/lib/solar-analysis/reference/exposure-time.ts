/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { azimuthAltitudeToEnu, sunPosition } from '@ifc-lite/solar';
import { MS_PER_MIN } from '../../solar-time.js';
import { calendarPeriod, civilDays } from '../civil-days.js';
import type { Site, StudyOptions, Vec3, Weather } from '../types.js';

const HOUR = 60 * MS_PER_MIN;

export interface DaylightSample {
  direction: Vec3;
  hours: number;
}

export interface EnergySample {
  direction: Vec3 | null;
  hours: number;
  dni: number;
  dhi: number;
  ghi: number;
  temperature: number;
  wind: number;
}

function sunlight(instant: number, site: Site): Vec3 | null {
  const { azimuth, altitude } = sunPosition(new Date(instant), site.latitude, site.longitude);
  if (altitude <= 0) return null;
  const { e: east, n: north, u: up } = azimuthAltitudeToEnu(azimuth, altitude);
  return [
    east * site.east[0] + north * site.north[0],
    up,
    east * site.east[2] + north * site.north[2],
  ];
}

function horizonCuts(from: number, to: number, site: Site, horizon = 0): number[] {
  const altitude = (time: number) => sunPosition(new Date(time), site.latitude, site.longitude).altitude;
  const above = (time: number) => altitude(time) > horizon;
  let middle = (from + to) / 2;
  const startLit = above(from);
  const endLit = above(to);
  let middleLit = above(middle);
  // Near the poles two crossings can occur within either half of a step.
  // Find the minimum on a lit step or the maximum on a dark step, as in Rust.
  if (Math.abs(site.latitude) > 65 && startLit === middleLit && startLit === endLit) {
    let low = from, high = to;
    const score = (time: number) => startLit ? -altitude(time) : altitude(time);
    while (high - low > 1) {
      const third = (high - low) / 3;
      if (score(low + third) < score(high - third)) low += third;
      else high -= third;
    }
    middle = (low + high) / 2;
    middleLit = above(middle);
  }
  const cuts = [from];
  function addCrossing(low: number, high: number, lit: boolean, endLit: boolean) {
    if (lit === endLit) return;
    while (high - low > 1) {
      const midpoint = (low + high) / 2;
      if (above(midpoint) === lit) low = midpoint;
      else high = midpoint;
    }
    const crossing = (low + high) / 2;
    if (crossing > cuts[cuts.length - 1] && crossing < to) cuts.push(crossing);
  }
  addCrossing(from, middle, startLit, middleLit);
  addCrossing(middle, to, middleLit, endLit);
  cuts.push(to);
  return cuts;
}

export function daylightSchedule(options: StudyOptions): DaylightSample[] {
  const { site, minutes } = options;
  const samples: DaylightSample[] = [];
  for (const [start, end] of civilDays(options)) {
    for (let from = start; from < end;) {
      const to = Math.min(end, from + minutes * MS_PER_MIN);
      const direction = sunlight((from + to) / 2, site);
      if (direction) samples.push({ direction, hours: (to - from) / HOUR });
      from = to;
    }
  }
  return samples;
}

export function energySchedule(options: StudyOptions, weather: Weather): EnergySample[] {
  const [first, last] = calendarPeriod(options);
  const { year, minutes, site } = options;
  const yearStart = Date.UTC(year, 0, 1);
  const leapDay = Date.UTC(year, 1, 29);
  const leapYear = new Date(leapDay).getUTCMonth() === 1;
  const length = weather.dni.length;
  if ((length !== 8760 && length !== 8784) ||
      [weather.dhi, weather.ghi, weather.temperature, weather.wind].some(values => values.length !== length) ||
      !Number.isFinite(weather.offset) || Math.abs(weather.offset) > 14) {
    throw new RangeError('Invalid hourly EPW coverage or standard offset');
  }
  const missingLeapDay = leapYear && length === 8760;
  const extraLeapDay = !leapYear && length === 8784;
  const samples: EnergySample[] = [];
  // Match Rust and the study guide: weather months are station standard-time
  // records. Only the geometry schedule uses site civil days and DST.
  for (let wall = first; wall < last; wall += HOUR) {
    // Repeat February 28 weather if the study needs a missing leap day.
    const row = (wall - yearStart) / HOUR
      - (missingLeapDay && wall >= leapDay ? 24 : 0)
      + (extraLeapDay && wall >= leapDay ? 24 : 0);
    const { dni, dhi, ghi, temperature, wind } = weather;
    const air = temperature[row];
    const speed = wind[row];
    if (![dni[row], dhi[row], ghi[row], air, speed].every(Number.isFinite) ||
        dni[row] < 0 || dhi[row] < 0 || ghi[row] < 0 || speed < 0) {
      throw new RangeError(`Invalid EPW values at hour ${row + 1}`);
    }
    if (dni[row] === 0 && dhi[row] === 0 && ghi[row] === 0) continue;
    const utcStart = wall - weather.offset * HOUR;
    const begin = samples.length;
    let sunlitHours = 0;
    for (let minute = 0; minute < 60;) {
      const end = Math.min(60, minute + minutes);
      const from = utcStart + minute * MS_PER_MIN;
      const to = utcStart + end * MS_PER_MIN;
      const cuts = dni[row] > 0 ? horizonCuts(from, to, site) : [from, to];
      for (let i = 1; i < cuts.length; i++) {
        const hours = (cuts[i] - cuts[i - 1]) / HOUR;
        const direction = dni[row] > 0 ? sunlight((cuts[i - 1] + cuts[i]) / 2, site) : null;
        if (direction) sunlitHours += hours;
        samples.push({ direction, hours, dni: 0, dhi: dhi[row], ghi: ghi[row], temperature: air, wind: speed });
      }
      minute = end;
    }
    // EPW radiation is Wh/m² per interval. Spread hourly beam over the
    // sampled sunlit duration. Diffuse and reflected energy use the whole hour.
    if (dni[row] > 0 && sunlitHours === 0) {
      // Feb 28 was already checked. A synthetic Feb 29 can have shorter daylight.
      if (missingLeapDay && wall >= leapDay && wall < leapDay + 24 * HOUR) continue;
      // A nearby station may already see sunrise or still see sunset.
      // Keep the site's beam at zero while preserving diffuse and global energy.
      const station = { ...site, latitude: weather.latitude, longitude: weather.longitude };
      // Match the 90.833° apparent sunrise zenith for measurements only.
      const horizon = -0.833;
      const cuts = horizonCuts(utcStart, utcStart + HOUR, station, horizon);
      if (cuts.some((end, i) => i > 0 && sunPosition(new Date((cuts[i - 1] + end) / 2),
        station.latitude, station.longitude).altitude > horizon)) continue;
      throw new RangeError(`Positive DNI during a fully dark hour at the study site (EPW hour ${row + 1})`);
    }
    if (sunlitHours > 0) {
      for (let i = begin; i < samples.length; i++) {
        if (samples[i].direction) samples[i].dni = dni[row] / sunlitHours;
      }
    }
  }
  return samples;
}
