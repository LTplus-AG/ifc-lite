/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseWeather } from './reference/weather.js';

const site = { latitude: 0, longitude: -179.9 };
const header = [
  'LOCATION,Test Station,,,TMY,0,0,179.9,5.75,0',
  'DESIGN CONDITIONS,0', 'TYPICAL/EXTREME PERIODS,0', 'GROUND TEMPERATURES,0',
  'HOLIDAYS/DAYLIGHT SAVINGS,No,3/1,10/31,0', 'COMMENTS 1,Test', 'COMMENTS 2,',
  'DATA PERIODS,1,1,Data,Sunday,1/1,12/31',
];
const rows = Array.from({ length: 8760 }, (_, index) => {
  const date = new Date(Date.UTC(2025, 0, 1, index));
  const fields = Array<string>(35).fill('0');
  fields.splice(0, 7, date.getUTCMonth() === 0 ? '1998' : '2004',
    String(date.getUTCMonth() + 1), String(date.getUTCDate()), String(date.getUTCHours() + 1), '60', '?', '-3');
  fields[13] = '500';
  fields[14] = String(index % 1000);
  fields[15] = '100';
  fields[21] = '1.25';
  return fields.join(',');
});

test('EPW preserves source hourly order and fractional standard offset across mixed source years', () => {
  const result = parseWeather('\uFEFF' + [...header, ...rows].join('\r\n') + '\r\n', site);
  assert.equal(result.station, 'Test Station');
  assert.equal(result.offset, 5.75);
  assert.ok(result.distanceKm > 22 && result.distanceKm < 23);
  assert.deepEqual([result.ghi[0], result.dni[24], result.dhi[0], result.temperature[0], result.wind[0]],
    [500, 24, 100, -3, 1.25]);
  assert.equal(result.dni.length, 8760);
  assert.equal(result.dni.at(-1), 759);
});

test('EPW rejects missing or extra hours, calendar gaps, and incomplete leap days', () => {
  assert.throws(() => parseWeather([...header, ...rows.slice(0, -1)].join('\n'), site), /complete hourly year/);
  assert.throws(() => parseWeather([...header, ...rows, rows[0]].join('\n'), site), /unexpected data/);
  assert.throws(() => parseWeather([...header, rows[1], ...rows.slice(1)].join('\n'), site), /row 9.*hour/);
  const leapDay = 59 * 24;
  const leap = rows.slice();
  leap[leapDay] = leap[leapDay].replace('2004,3,1,1', '2004,2,29,1');
  assert.throws(() => parseWeather([...header, ...leap].join('\n'), site), /month \(expected 2\)/);
});

test('EPW reports field and row for missing data, implausible offset and mixed minute conventions', () => {
  for (const [column, invalid, field] of [
    [14, '9999', /row 10.*DNI/], [13, '', /row 10.*GHI/], [15, '-1', /row 10.*DHI/],
    [21, '999', /row 10.*wind/], [6, '99.9', /row 10.*temperature/], [4, '0', /row 10.*minute/],
  ] as const) {
    const fields = rows[1].split(',');
    fields[column] = invalid;
    assert.throws(() => parseWeather([...header, rows[0], fields.join(','), ...rows.slice(2)].join('\n'), site), field);
  }
  assert.throws(() => parseWeather([header[0].replace('5.75', '99'), ...header.slice(1), ...rows].join('\n'), site),
    /row 1.*UTC offset/);
  assert.throws(() => parseWeather([...header, ...rows].join('\n'), { latitude: 1, longitude: 179.9 }), /limit 50 km/);
});

test('#13849 EPW retains a complete February 29 in calendar order', () => {
  const firstMarch = 59 * 24;
  const february29 = rows.slice(firstMarch - 24, firstMarch)
    .map((row, hour) => {
      const fields = row.split(',');
      fields[2] = '29';
      fields[14] = String(700 + hour);
      return fields.join(',');
    });
  const result = parseWeather([...header, ...rows.slice(0, firstMarch), ...february29,
    ...rows.slice(firstMarch)].join('\n'), site);
  assert.equal(result.dni.length, 8784);
  assert.equal(result.dni[firstMarch - 1], (firstMarch - 1) % 1000);
  assert.deepEqual(Array.from(result.dni.slice(firstMarch, firstMarch + 24)),
    Array.from({length:24}, (_, hour) => 700 + hour));
  assert.equal(result.dni[firstMarch + 24], firstMarch % 1000);
});
