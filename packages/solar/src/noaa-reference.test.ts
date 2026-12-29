/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Checks against values published by the NOAA Global Monitoring Laboratory.
 * Everything here can be looked up again:
 *
 * - Position: the "Open Office, Day" spreadsheet linked from
 *   https://gml.noaa.gov/grad/solcalc/calcdetails.html, as downloaded. It is
 *   filled in for latitude 40, longitude -105, 21 June 2010, time zone -7.
 * - Times: the yearly tables for 2026, for example
 *   https://gml.noaa.gov/grad/solcalc/table.php?lat=61.22&lon=-149.9&year=2026
 *   They are in local time, rounded to the minute.
 */

import { describe, it, expect } from 'vitest';
import { sunPosition } from './solar-position.js';
import { sunTimes } from './sun-times.js';

describe('NOAA spreadsheet, latitude 40, longitude -105, 21 June 2010', () => {
  // Columns "Solar Elevation Angle", "Solar Azimuth Angle", "Sun Declin" and "Eq of Time".
  it.each([
    ['06:00', '2010-06-21T13:00:00Z', 14.4925109812213, 71.3721272242721, 23.4384720400425, -1.76880330285007],
    ['12:00', '2010-06-21T19:00:00Z', 73.4336789718745, 178.533230037881, 23.4381481561729, -1.82311100828435],
    ['18:00', '2010-06-22T01:00:00Z', 15.154576483904, 288.099272917031, 23.4373937095308, -1.8773786081661],
  ])('gives the published position at %s local time', (_local, instant, elevation, azimuth, declination, equationOfTime) => {
    const position = sunPosition(new Date(instant), 40, -105);
    expect(position.altitude).toBeCloseTo(elevation, 8);
    expect(position.azimuth).toBeCloseTo(azimuth, 8);
    expect(position.declination).toBeCloseTo(declination, 8);
    expect(position.equationOfTime).toBeCloseTo(equationOfTime, 8);
  });
});

/** Seconds between a computed event and a published one. */
const seconds = (event: Date | null, published: string) =>
  Math.abs((event?.getTime() ?? Number.NaN) - Date.parse(published)) / 1000;

describe('NOAA sunrise and sunset tables for 2026', () => {
  // The published minute is rounded, so an exact match can still differ by 30 s.
  // With the sun's position at 12:00 UTC, the first three rows are off by 71 to 165 s.
  it.each([
    ['Anchorage, far west', 61.22, -149.9, '2026-08-30', '2026-08-30T06:47-08:00', '2026-08-30T21:11-08:00', 35],
    ['Anchorage, far west', 61.22, -149.9, '2026-02-19', '2026-02-19T08:29-09:00', '2026-02-19T17:58-09:00', 35],
    ['Auckland, far east', -36.85, 174.76, '2026-10-12', '2026-10-12T06:42+13:00', '2026-10-12T19:34+13:00', 35],
    ['Boulder', 40, -105, '2026-12-21', '2026-12-21T07:18-07:00', '2026-12-21T16:38-07:00', 35],
    // Next to the days without sunrise or sunset the sun almost follows the horizon.
    // NOAA states 10 minutes beyond latitude 72 degrees, and 1 minute below it.
    ['Tromsø, last sunset before the midnight sun', 69.65, 18.96, '2026-05-17', '2026-05-17T01:17+02:00', '2026-05-18T00:28+02:00', 90],
    ['Tromsø, last day before the polar night', 69.65, 18.96, '2026-11-27', '2026-11-27T11:21+01:00', '2026-11-27T11:41+01:00', 90],
    ['Longyearbyen, last sunset before the midnight sun', 78.22, 15.65, '2026-04-17', '2026-04-17T02:07+02:00', '2026-04-18T00:12+02:00', 90],
  ])('%s: %f, %f on %s', (_site, latitude, longitude, day, sunrise, sunset, tolerance) => {
    const times = sunTimes(new Date(day), latitude, longitude);
    expect(seconds(times.sunrise, sunrise)).toBeLessThan(tolerance);
    expect(seconds(times.sunset, sunset)).toBeLessThan(tolerance);
    expect(times.alwaysUp || times.alwaysDown).toBe(false);
  });

  // The tables print 00:00 when there is no event.
  it.each([
    ['Tromsø', 69.65, 18.96, '2026-06-21', true],
    ['Tromsø', 69.65, 18.96, '2026-12-21', false],
    ['Tromsø', 69.65, 18.96, '2026-11-28', false],
    ['Longyearbyen', 78.22, 15.65, '2026-04-19', true],
  ])('%s has no sunrise or sunset: %f, %f on %s', (_site, latitude, longitude, day, up) => {
    const times = sunTimes(new Date(day), latitude, longitude);
    expect([times.sunrise, times.sunset]).toEqual([null, null]);
    expect([times.alwaysUp, times.alwaysDown]).toEqual([up, !up]);
  });

  it('reports the first day of the midnight sun: a sunrise, and no sunset', () => {
    // Longyearbyen, 18 April: sunrise 01:39, sunset 00:00 in the table.
    const times = sunTimes(new Date('2026-04-18'), 78.22, 15.65);
    expect(seconds(times.sunrise, '2026-04-18T01:39+02:00')).toBeLessThan(90);
    expect(times.sunset).toBeNull();
    expect([times.alwaysUp, times.alwaysDown]).toEqual([false, false]);
  });

  it('keeps the solar day of the date on both sides of the date line', () => {
    // Kiritimati lies at 157.4° west and keeps UTC+14, so its 20 March is the solar day of 19 March.
    const kiritimati = sunTimes(new Date('2026-03-19'), 1.87, -157.4);
    expect(seconds(kiritimati.sunrise, '2026-03-20T06:34+14:00')).toBeLessThan(60);
    expect(seconds(kiritimati.sunset, '2026-03-20T18:40+14:00')).toBeLessThan(60);

    for (const longitude of [-180, -179.9, 179.9, 180]) {
      const { sunrise, solarNoon, sunset } = sunTimes(new Date('2026-03-20T23:59:59Z'), 0, longitude);
      const localNoon = Date.parse('2026-03-20T12:00Z') - longitude * 240_000;
      expect(Math.abs(solarNoon.getTime() - localNoon)).toBeLessThan(17 * 60_000);
      expect(sunrise!.getTime()).toBeLessThan(solarNoon.getTime());
      expect(sunset!.getTime()).toBeGreaterThan(solarNoon.getTime());
      expect(sunset!.getTime() - sunrise!.getTime()).toBeLessThan(13 * 3_600_000);
    }
  });
});
