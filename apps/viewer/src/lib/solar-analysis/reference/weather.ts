/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Site, Weather } from '../types.js';

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const HEADERS = [
  'LOCATION', 'DESIGN CONDITIONS', 'TYPICAL/EXTREME PERIODS', 'GROUND TEMPERATURES',
  'HOLIDAYS/DAYLIGHT SAVINGS', 'COMMENTS 1', 'COMMENTS 2', 'DATA PERIODS',
];
const FIELDS = [
  ['ghi', 'GHI', 13, 0, 2000],
  ['dni', 'DNI', 14, 0, 2000],
  ['dhi', 'DHI', 15, 0, 2000],
  ['temperature', 'dry-bulb temperature', 6, -70, 70],
  ['wind', 'wind speed', 21, 0, 60],
] as const;

function readNumber(
  fields: string[], column: number, row: number, name: string, minimum: number, maximum: number,
): number {
  const raw = fields[column]?.trim();
  const value = raw && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)
    ? Number(raw) : NaN;
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`EPW row ${row}: missing or implausible ${name}`);
  }
  return value;
}

function stationDistance(site: Pick<Site, 'latitude' | 'longitude'>, latitude: number, longitude: number) {
  const radians = Math.PI / 180;
  const haversine = Math.sin((site.latitude - latitude) * radians / 2) ** 2
    + Math.cos(site.latitude * radians) * Math.cos(latitude * radians)
    * Math.sin((site.longitude - longitude) * radians / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, haversine)));
}

/** Read one complete year, indexed by local standard-time hour from January 1. */
export function parseWeather(text: string, site: Pick<Site, 'latitude' | 'longitude'>): Weather {
  if (!Number.isFinite(site.latitude) || Math.abs(site.latitude) > 90
    || !Number.isFinite(site.longitude) || Math.abs(site.longitude) > 180) {
    throw new Error('Invalid solar study site coordinates');
  }
  const lines = text.replace(/^\uFEFF/, '').trimEnd().split(/\r\n|\n|\r/);
  const headers = HEADERS.map((name, index) => {
    const fields = lines[index]?.split(',').map((field) => field.trim());
    if (fields?.[0].toUpperCase() !== name) {
      throw new Error(`EPW row ${index + 1}: expected ${name} header`);
    }
    return fields;
  });
  const location = headers[0];
  const station = location[1];
  if (!station) throw new Error('EPW row 1: missing station name');
  const latitude = readNumber(location, 6, 1, 'station latitude', -90, 90);
  const longitude = readNumber(location, 7, 1, 'station longitude', -180, 180);
  const offset = readNumber(location, 8, 1, 'standard UTC offset', -12, 14);
  readNumber(location, 9, 1, 'station elevation', -1000, 9999);
  const period = headers[7];
  if (period[1] !== '1' || period[2] !== '1' || !/^0?1\s*\/\s*0?1$/.test(period[5] ?? '')
    || !/^12\s*\/\s*31$/.test(period[6] ?? '')) {
    throw new Error('EPW row 8: expected one hourly data period from January 1 to December 31');
  }
  const distanceKm = stationDistance(site, latitude, longitude);
  if (distanceKm > 50) throw new Error(`EPW station is ${distanceKm.toFixed(1)} km from the site (limit 50 km)`);

  const weather: Weather = {
    station, latitude, longitude, offset, distanceKm, dni: [], dhi: [], ghi: [], temperature: [], wind: [],
  };
  let index = HEADERS.length;
  let minuteConvention: number | undefined;
  for (let month = 1; month <= DAYS.length; month++) {
    for (let day = 1; day <= DAYS[month - 1] + (month === 2 ? 1 : 0); day++) {
      if (month === 2 && day === 29) {
        const fields = lines[index]?.split(',', 3);
        if (Number(fields?.[1]) !== 2 || Number(fields?.[2]) !== 29) break;
      }
      for (let hour = 1; hour <= 24; hour++, index++) {
        const row = index + 1;
        const fields = lines[index]?.split(',');
        if (!fields || fields.length !== 35) {
          throw new Error(`EPW row ${row}: expected 35 fields in a complete hourly year (8760 or 8784 hours)`);
        }
        const year = readNumber(fields, 0, row, 'year', 1, 9999);
        if (!Number.isInteger(year)) throw new Error(`EPW row ${row}: expected an integer year`);
        // Typical meteorological years can splice months from different source years.
        readNumber(fields, 1, row, `month (expected ${month})`, month, month);
        readNumber(fields, 2, row, `day (expected ${day})`, day, day);
        readNumber(fields, 3, row, `hour (expected ${hour})`, hour, hour);
        const minute = readNumber(fields, 4, row, 'minute', 0, 60);
        minuteConvention ??= minute;
        if ((minute !== 0 && minute !== 60) || minute !== minuteConvention) {
          throw new Error(`EPW row ${row}: expected a consistent hourly minute of 0 or 60`);
        }
        for (const [key, name, column, min, max] of FIELDS) {
          weather[key].push(readNumber(fields, column, row, name, min, max));
        }
      }
    }
  }
  if (lines.length !== index) throw new Error(`EPW row ${index + 1}: unexpected data after ${weather.dni.length} hours`);
  return weather;
}
