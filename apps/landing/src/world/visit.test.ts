/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seeds } from './test/visit.js';

test('SEED and SEEDS name the visits to make, and what would make none is refused', () => {
  assert.equal(seeds({}).length, 200);
  assert.deepEqual([seeds({ SEED: '17' }), seeds({ SEED: '201', SEEDS: '3' }), seeds({ SEEDS: '2' })], [[17], [201, 202, 203], [1, 2]]);
  for (const wrong of ['abc', '0', '', '-3', '1.5', '1e3', ' 4', 'Infinity']) {
    assert.throws(() => seeds({ SEED: wrong }), /SEED=/, `SEED=${wrong}`);
    assert.throws(() => seeds({ SEEDS: wrong }), /SEEDS=/, `SEEDS=${wrong}`);
  }
});
