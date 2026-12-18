/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, click, render } from '@/test/render.js';
import { CityCoverage, type CityCoverageLocation } from './CityCoverage';

afterEach(cleanup);

test('#14151: picking Paris passes a map start and the city context coordinate systems', () => {
  const selections: CityCoverageLocation[] = [];
  const host = render(<CityCoverage onPick={city => selections.push(city)} />);
  const paris = [...host.querySelectorAll('button')].find(button => button.textContent?.startsWith('Paris'));
  assert.ok(paris);
  assert.match(paris.textContent ?? '', /Terrain.*Buildings/);
  assert.match(paris.textContent ?? '', /Height reference EPSG:5720/);
  click(paris);
  assert.deepEqual(selections, [{ name: 'Paris', lat: 48.8584, lon: 2.2945, epsg: 2154, verticalCrs: 'EPSG:5720' }]);
});

test('#14151: the coverage list identifies Manhattan as a service-dependent global example', () => {
  const host = render(<CityCoverage />);
  const manhattan = [...host.querySelectorAll('li')].find(row => row.textContent?.includes('Manhattan'));
  assert.match(manhattan?.textContent ?? '', /Global terrain and footprints.*needs configured services/);
  assert.match(host.textContent ?? '', /Other catalogued sources.*plateau/);
  assert.equal(host.querySelectorAll('button').length, 0);
});
