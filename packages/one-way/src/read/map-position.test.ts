/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { houseText } from '../../contract/house.js';
import { makeAlignment } from '../core/alignment.js';
import { placeOwn, placeParts } from '../core/between.js';
import { open } from '../index.js';
import { positionOf } from './map-position.js';
import { fileOf } from '../model.js';

const model = (values = '', crs = 'EPSG:2056', vertical = 'LN02', projectMM = false) => {
  const records = values ? `#70=IFCPROJECTEDCRS('${crs}',$,$,'${vertical}',$,$,#71);
#71=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#72=IFCMAPCONVERSION(#5,#70,${values});` : '';
  let text = houseText().replace('ENDSEC;\nEND-ISO', records + '\nENDSEC;\nEND-ISO');
  if (projectMM) text = text.replace('.LENGTHUNIT.,$', '.LENGTHUNIT.,.MILLI.');
  return open(new TextEncoder().encode(text), { shapes: 'none' });
};

// #16136
it('converts project millimetres to map metres and gives the turn in radians', async () => {
  const source = await model('100.,200.,30.,0.,1.,0.002', undefined, undefined, true);
  expect(await source.mapPosition()).toEqual({
    system: 'EPSG:2056', east: 100, north: 200, height: 30, rotation: Math.PI / 2,
    scale: { x: 2, y: 2, height: 2 },
  });
  expect(await (await model()).mapPosition()).toBeNull();
});

it('turns and scales through both map positions, respecting an earlier alignment exactly once', async () => {
  const other = fileOf(await model('100.,200.,30.,0.,1.,2.'));
  const base = fileOf(await model('90.,200.,20.,1.,0.,0.5'));
  const { alignment, problems } = await placeParts(other, base);
  expect(problems).toEqual([]);
  const own = { x: 1, y: 2, height: 3 };
  const there = { x: 12, y: 4, height: 32 };
  expect(alignment.toShared(own)).toEqual({ ...there, y: expect.closeTo(4, 10) });
  expect(alignment.toOwn(there).x).toBeCloseTo(1);
  expect(alignment.volumeScale).toBe(64);
  const moved = makeAlignment({ move: { x: 1, y: 1, height: 1 }, rotation: 0, scale: { x: 2, y: 3, height: 1 } });
  const placed = await placeParts({ ...other, alignment: Promise.resolve(alignment) }, { ...base, alignment: Promise.resolve(moved) });
  expect(placed.alignment.toShared(there)).toEqual({ x: expect.closeTo(25, 10), y: expect.closeTo(13, 10), height: 33 });
  const n = placed.alignment.normalToShared({ x: 1, y: 1, height: 0 });
  const d = placed.alignment.directionToShared({ x: 1, y: -1, height: 0 });
  expect(n.x * d.x + n.y * d.y).toBeCloseTo(0);
});

it('leaves coordinates alone and says why when the map or a common height is missing', async () => {
  const values = '90.,200.,20.,1.,0.,1.';
  const base = fileOf(await model(values));
  for (const other of [await model(), await model(values, 'EPSG:3006'), await model(values, undefined, 'Other'),
    await model('90.,200.,$,1.,0.,1.'), await model('90.,200.,0.,0.,0.,1.')]) {
    const { alignment, problems } = await placeParts(fileOf(other), base);
    expect(problems).toMatchObject([{ code: 'not-aligned' }]);
    const own = { x: 1, y: 2, height: 3 };
    expect(alignment.toShared(own)).toEqual(own);
  }
});

it('uses a common unnamed height reference but calls out a datum on just one side', async () => {
  const values = '90.,200.,20.,1.,0.,1.';
  const source = fileOf(await model(values, undefined, ''));
  const target = fileOf(await model('80.,200.,20.,1.,0.,1.', undefined, ''));
  const both = await placeParts(source, target);
  expect(both.problems).toEqual([]);
  expect(both.alignment.toShared({ x: 0, y: 0, height: 0 }).x).toBe(10);
  const one = await placeParts(fileOf(await model(values)), target);
  expect(one.problems).toMatchObject([{ code: 'unclear' }]);
  expect(one.alignment.toShared({ x: 0, y: 0, height: 0 }).x).toBe(10);
});

it('does not substitute a unit scale for an explicit zero', async () => {
  const bad = await model('90.,200.,20.,1.,0.,0.');
  expect(await bad.mapPosition()).toBeNull();
  expect((await fileOf(bad).now()).reports.soFar()).toMatchObject([{ code: 'not-read', ids: [] }]);
});

it('uses the base alignment during opening and leaves already aligned parts in place', async () => {
  const other = fileOf(await model('100.,200.,30.,0.,1.,2.'));
  const base = fileOf(await model('90.,200.,20.,1.,0.,0.5'));
  const pos = positionOf(await other.now());
  const own = await placeOwn(pos, base);
  const placed = await placeParts({ ...other, alignment: Promise.resolve(own.alignment) }, base);
  expect(placed.problems).toEqual([]);
  expect(placed.alignment.toShared({ x: 1, y: 2, height: 3 })).toEqual({ x: 1, y: 2, height: 3 });
  expect((await placeOwn(null, base)).problems).toMatchObject([{ code: 'not-aligned' }]);
});
