/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cellPoints } from './reference/cell-points.js';
import { calculate } from './reference/exposure.js';
import { daylightSchedule, energySchedule } from './reference/exposure-time.js';
import type { Face, Source, StudyOptions, Weather } from './types.js';

const face: Face = {
  key: 'roof', id: 1, model: 'm', guid: 'roof', name: 'Roof',
  origin: [0, 0, 0], u: [1, 0, 0], v: [0, 0, -1], normal: [0, 1, 0],
  width: 1, height: 1, nx: 1, ny: 1, areas: [1],
  triangles: [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1],
};
const options: StudyOptions = {
  year: 2025, month: 3, step: 1, minutes: 30,
  site: { latitude: 0, longitude: 0, east: [1, 0, 0], north: [0, 0, -1], zone: 'UTC' },
};

function source(triangles: number[]): Source {
  return { id: 1, model: 'm', guid: 'roof', name: 'Roof', receiver: true, triangles: Float32Array.from(triangles) };
}

function epw(hours = 8760): Weather {
  const year = (value: number) => new Array<number>(hours).fill(value);
  return {
    station: 'Fixture', latitude: 0, longitude: 0, offset: 0, distanceKm: 0,
    dni: year(0), dhi: year(0), ghi: year(0), temperature: year(25), wind: year(0),
  };
}

function close(actual: number | undefined, expected: number, tolerance = 1e-9) {
  assert.ok(actual !== undefined && Math.abs(actual - expected) <= tolerance, `${actual} ≈ ${expected}`);
}

test('clipped representatives stay on a disconnected receiving patch', () => {
  const clipped = { ...face, areas: [0.025], triangles: [0, 0, 0.2, 0, 0, 0.2, 1, 1, 0.9, 1, 1, 0.9] };
  const [x, y] = cellPoints(clipped, 1);
  assert.ok(x > 0 && y > 0 && x + y < 0.2);
});

test('only real forward triangle hits create shadows, including on the receiving source', () => {
  const roof = [0, 0, 0, 1, 0, 0, 1, 0, -1];
  // This triangle's box contains the receiver's vertical projection, but its
  // triangle misses the receiver. A second canopy covers the entire sky cone.
  const miss = [-10, 0.001, -10, -10, 0.001, 1, 1, 0.001, -10];
  const canopy = [-10000, 1, -10000, 10000, 1, -10000, 0, 1, 10000];
  const [clear] = calculate([source([...roof, ...miss])], [face], options, () => {});
  const steps: number[] = [];
  const [covered] = calculate([source([...roof, ...canopy])], [face], options, step => steps.push(step));
  assert.ok(clear.values.hours[0] > 350);
  close(clear.values.shadow[0], 0);
  close(covered.values.hours[0], 0);
  close(covered.values.shadow[0], clear.values.hours[0]);
  assert.deepEqual(steps, [0, 1]);
});

test('sun hours use elapsed civil time across a spring clock change near the pole', () => {
  const polar = { ...options, month: 10, minutes: 73,
    site: { ...options.site, latitude: -90, zone: 'Australia/Sydney' } };
  close(daylightSchedule(polar).reduce((sum, sample) => sum + sample.hours, 0), 31 * 24 - 1);
});

test('EPW offsets map intervals to instants and substeps preserve hourly input energy', () => {
  const weather = epw();
  weather.offset = 5.5;
  // 12:00 standard is 06:30 UTC. Pick longitude so the hour crosses sunrise.
  const row = (31 + 28 + 19) * 24 + 12;
  weather.dni[row] = 400;
  weather.dhi[row] = 100;
  weather.ghi[row] = 200;
  const samples = energySchedule({
    ...options, minutes: 17, site: { ...options.site, longitude: -10 },
  }, weather);
  close(samples.reduce((sum, sample) => sum + sample.hours, 0), 1);
  assert.ok(samples.some(sample => sample.direction === null));
  assert.ok(samples.some(sample => sample.direction !== null));
  close(samples.reduce((sum, sample) => sum + sample.dni * sample.hours, 0), 400);
  close(samples.reduce((sum, sample) => sum + sample.dhi * sample.hours, 0), 100);
  close(samples.reduce((sum, sample) => sum + sample.ghi * sample.hours, 0), 200);
});

test('repeating February 28 fills the missing leap day without shifting non-leap weather rows', () => {
  const weather = epw();
  weather.dhi[59 * 24] = 123;
  const leap = { ...options, year: 2024, minutes: 60 };
  weather.dhi[58 * 24] = 40;
  close(energySchedule({ ...leap, month: 2 }, weather).reduce((s, x) => s + x.hours * x.dhi, 0), 80);
  assert.equal(energySchedule(leap, weather)[0].dhi, 123);
});

test('#13849 preserves beam when sunrise follows the hourly midpoint', () => {
  for (const [month, dayIndex, latitude, longitude] of [[2, 31, 47.37, 8.54], [3, 79, 0, -10]]) {
    const weather = epw(8784);
    const row = dayIndex * 24 + 6;
    weather.dni[row] = 400;
    weather.dhi[row] = 100;
    weather.ghi[row] = 200;
    const samples = energySchedule({
      ...options, year: 2024, month, minutes: 60, site: { ...options.site, latitude, longitude },
    }, weather);
    assert.equal(samples.length, 2);
    assert.equal(samples[0].direction, null);
    assert.ok(samples[0].hours > 0.5);
    assert.ok((samples[1].direction?.[1] ?? 0) > 0);
    close(samples.reduce((sum, sample) => sum + sample.hours, 0), 1);
    close(samples.reduce((sum, sample) => sum + sample.dni * sample.hours, 0), 400);
    close(samples.reduce((sum, sample) => sum + sample.dhi * sample.hours, 0), 100);
    close(samples.reduce((sum, sample) => sum + sample.ghi * sample.hours, 0), 200);
  }
});

test('#13849 leap weather aligns February 29 and March 1 with the study calendar', () => {
  const weather = epw(8784);
  weather.dhi[59 * 24] = 29;
  weather.dhi[60 * 24] = 31;
  for (const year of [2024, 2025]) {
    const study = { ...options, year, minutes: 60 };
    assert.deepEqual(energySchedule({ ...study, month: 2 }, weather).map(sample => sample.dhi),
      year === 2024 ? [29] : []);
    assert.deepEqual(energySchedule(study, weather).map(sample => sample.dhi), [31]);
  }
});

test('unobstructed isotropic sky, ground reflection and PV use reference units', () => {
  const weather = epw();
  weather.dhi[59 * 24 + 12] = 800;
  weather.ghi[59 * 24 + 12] = 900;
  const [flat, vertical] = calculate([], [face, {
    ...face, key: 'wall', v: [0, 1, 0], normal: [0, 0, 1],
  }], { ...options, weather }, () => {});
  close(flat.values.direct?.[0], 0);
  close(flat.values.diffuse?.[0], 0.8);
  close(flat.values.total?.[0], 0.8);
  close(flat.values.ac?.[0], 0.8 * 430 * (1 - 0.0035 * (800 / 25)) * 0.9 * 0.96 / 1000);
  close(vertical.values.diffuse?.[0], 0.4);
  close(vertical.values.total?.[0], 0.49);

  const canopy = source([-10000, 1, -10000, 10000, 1, -10000, 0, 1, 10000]);
  const [covered] = calculate([canopy], [face], { ...options, weather }, () => {});
  close(covered.values.diffuse?.[0], 0, 0.001);
});

test('direct beam follows the site orientation and an intervening triangle blocks it', () => {
  const weather = epw();
  weather.dni[(31 + 28 + 19) * 24 + 8] = 600;
  const eastWall: Face = { ...face, u: [0, 0, 1], v: [0, 1, 0], normal: [1, 0, 0] };
  const rotated = { ...options.site, east: [-1, 0, 0] as const, north: [0, 0, 1] as const };
  const canopy = source([2, -100, -100, 2, 100, -100, 2, 0, 100]);
  // Force internal BVH traversal with triangles that are behind both faces.
  const background = Array.from({ length: 12 }, (_, i) =>
    [-i - 2, -1, 0, -i - 2, -1, 1, -i - 2, 1, 1]).flat();
  const [clear] = calculate([source(background)], [eastWall], { ...options, weather }, () => {});
  const [covered] = calculate([source(background), canopy], [eastWall], { ...options, weather }, () => {});
  const [backFacing] = calculate([], [eastWall], {
    ...options, weather, site: { ...rotated, east: [...rotated.east], north: [...rotated.north] },
  }, () => {});
  const direct = clear.values.direct?.[0] ?? 0;
  assert.ok(direct > 0.45 && direct < 0.51);
  close(covered.values.direct?.[0], 0);
  close(backFacing.values.direct?.[0], 0);
});

test('#13854 rejects a day-long single midpoint', () => {
  assert.throws(() => calculate([], [face], { ...options, minutes: 1440 }, () => {}), /duration/);
});

test('#13854 stored cell size determines sample positions', () => {
  const surface = { ...face, cellSize: 1 };
  // The canopy ends between the two candidate centres at x=0.25 and x=0.5.
  const shade = [-20,0.01,-20, 0.375,0.01,-20, 0.375,0.01,20, -20,0.01,-20, 0.375,0.01,20, -20,0.01,20];
  const run = (step: number, grid: Face) =>
    calculate([source(shade)], [grid], { ...options, step }, () => {})[0].values.hours[0];
  const full = run(1, surface);
  assert.ok(full > 0);
  assert.ok(run(0.5, face) < full / 2);
  assert.equal(run(0.5, surface), full);
});

test('#13854 June EPW energy uses station standard time even during Tromsø midnight sun', () => {
  const weather = epw();
  weather.offset = 1;
  const june = 151 * 24;
  const july = june + 30 * 24;
  weather.dhi[june - 1] = 10;
  weather.dhi[june] = 20;
  weather.dhi[july - 1] = 40;
  weather.dhi[july] = 80;
  const samples = energySchedule({ ...options, month: 6,
    site: { ...options.site, zone: 'Europe/Oslo', latitude: 69.65, longitude: 18.96 },
  }, weather);
  close(samples.reduce((sum, s) => sum + s.hours * s.dhi, 0), 60);
});

test('#13854 midnight beam is inconsistent with a fully dark hour', () => {
  const weather = epw();
  weather.dni[(31 + 28 + 19) * 24] = 400;
  assert.throws(() => energySchedule(options, weather), /fully dark hour/);
});

test('#13854 splits a brief polar night before the hourly midpoint', () => {
  // Same 2024-06-21 00:00 UTC interval as the Rust schedule regression.
  const weather = epw(8784);
  weather.dni[172 * 24] = 100;
  const samples = energySchedule({
    ...options, year: 2024, month: 6, minutes: 60,
    site: { ...options.site, latitude: 66.56, longitude: -3.3 },
  }, weather);
  assert.deepEqual(samples.map(s => s.direction !== null), [true, false, true]);
  assert.ok(samples[1].hours > 0 && samples[2].hours > 0.5);
  assert.equal(samples[1].dni, 0);
  close(samples.reduce((sum, s) => sum + s.hours * s.dni, 0), 100);
});

test('#13854 a polar-day receiver samples every hour of the Khartoum January 2000 clock', () => {
  // Continuous daylight makes the sample count independent of sunrise rounding.
  const samples = daylightSchedule({ ...options, year: 2000, month: 1, minutes: 30,
    site: { ...options.site, latitude: -89, zone: 'Africa/Khartoum' } });
  assert.equal(samples.length, 743 * 2);
  assert.equal(samples.reduce((hours, sample) => hours + sample.hours, 0), 743);
});
