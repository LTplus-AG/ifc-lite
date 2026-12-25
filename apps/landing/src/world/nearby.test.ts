/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Lost, wantedAt } from './nearby.js';

test('the nearest level comes first, then the one the camera is between, then the one ahead', () => {
  assert.deepEqual(wantedAt(3.2, 1, null), [3, 4]);
  assert.deepEqual(wantedAt(3.8, 1, null), [4, 3, 5]);
  assert.deepEqual(wantedAt(3.2, -1, null), [3, 4, 2]);
});

test('the loop end asks for the first level, and a flight for its goal', () => {
  assert.deepEqual(wantedAt(9.4, 1, null), [9, 0]);
  assert.deepEqual(wantedAt(9.7, 1, null), [0, 9, 1]);
  assert.deepEqual(wantedAt(2.1, 1, 6), [6, 2, 3]);
});

test('a lost level is left alone while the visitor is near, and the others still load', () => {
  const lost = new Lost();
  lost.add(5);
  for (const p of [4.6, 5, 5.4]) {
    const wanted = lost.among(wantedAt(p, 1, null));
    assert.ok(!wanted.includes(5) && wanted.length > 0, `p = ${p}`);
    assert.ok(lost.has(5));
  }
});

test('once the network is back it is tried again where the visitor stands', () => {
  const lost = new Lost();
  lost.add(5);
  lost.clear();
  assert.ok(lost.among(wantedAt(5, 1, null)).includes(5));
});

test('it is tried again when the visitor comes back, from either side and round the loop', () => {
  for (const [away, back] of [[7, 5.4], [3, 4.6], [17, 14.6]]) {
    const lost = new Lost();
    lost.add(5);
    lost.among(wantedAt(away, 1, null));
    assert.ok(!lost.has(5));
    assert.ok(lost.among(wantedAt(back, 1, null)).includes(5));
  }
});
