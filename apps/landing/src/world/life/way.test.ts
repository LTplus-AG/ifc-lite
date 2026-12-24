/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Way } from './way.js';

// 1 km east, a tunnel of 500 m, 1 km north.
const way = new Way([[0, 0, 10, 0], [1000, 0, 10, 1], [1500, 0, 30, 0], [1500, 1000, 30, 0]]);

test('a place on the way comes back in level axes', () => {
  assert.equal(way.long, 2500);
  assert.deepEqual(way.at(500), [500, 10, -0, 1]);
  assert.deepEqual(way.at(2000), [1500, 30, -500, 1]);
});

test('nothing shines in a tunnel or beyond the ends', () => {
  assert.equal(way.at(1250)[3], 0);
  assert.equal(way.at(0)[3], 0);
  assert.equal(way.at(way.long + 50)[3], 0);
  assert.ok(way.at(1003)[3] > 0.5);
});

test('a distance that only grows begins again', () => {
  assert.equal(way.round(2600), 100);
  assert.equal(way.round(-100), 2400);
});
