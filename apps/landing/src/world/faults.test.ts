/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { Faults, ROW } from './faults.js';

const bad = (): void => { throw new Error('no draw'); };
const good = (): void => undefined;
beforeEach((t) => { mock.method(console, 'error', () => undefined); if ('after' in t) t.after(() => mock.restoreAll()); });

test('a frame that breaks is followed by another try, and the picture is given up after three in a row', () => {
  const told: string[] = [];
  const faults = new Faults((reason) => told.push(reason));
  for (let i = 1; i < ROW; i += 1) assert.equal(faults.during(bad), true);
  assert.deepEqual(told, []);
  assert.equal(faults.during(bad), false);
  assert.equal(told.length, 1);
  assert.match(told[0], /no draw/);
});

test('one good frame in between, and the count begins again', () => {
  const told: string[] = [];
  const faults = new Faults((reason) => told.push(reason));
  for (let i = 0; i < 20; i += 1) {
    faults.during(bad);
    faults.during(bad);
    assert.equal(faults.during(good), false);
  }
  assert.deepEqual(told, []);
});
