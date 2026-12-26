/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { Faults, LONG, ROW } from './faults.js';

const bad = (): void => { throw new Error('no draw'); };
const good = (): void => undefined;
let now = 0;
beforeEach((t) => {
  now = 5000;
  mock.method(console, 'error', () => undefined);
  mock.method(performance, 'now', () => now);
  if ('after' in t) t.after(() => mock.restoreAll());
});

test('when every frame breaks the picture is given up, after two seconds and not before', () => {
  const told: string[] = [];
  const faults = new Faults((reason) => told.push(reason));
  for (const end = now + LONG; now < end; now += 16) assert.equal(faults.during(bad), true);
  assert.deepEqual(told, []);
  now = 5000 + LONG;
  assert.equal(faults.during(bad), false);
  assert.equal(told.length, 1);
  assert.match(told[0], /no draw/);
});

test('on a slow machine two seconds are not enough, it takes three frames', () => {
  const told: string[] = [];
  const faults = new Faults((reason) => told.push(reason));
  for (let i = 1; i < ROW; i += 1, now += LONG) assert.equal(faults.during(bad), true);
  assert.deepEqual(told, []);
  assert.equal(faults.during(bad), false);
  assert.equal(told.length, 1);
});

test('whoever passes a level that cannot be drawn goes on: one good frame, and both counts begin again', () => {
  const told: string[] = [];
  const faults = new Faults((reason) => told.push(reason));
  for (let i = 0; i < 20; i += 1) {
    for (const end = now + LONG; now < end; now += 16) faults.during(bad);
    assert.equal(faults.during(good), false);
  }
  assert.deepEqual(told, []);
});
