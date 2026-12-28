/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scale } from './length.ts';

test('smaller than life counts the metres in one, larger than life the times', () => {
  assert.equal(scale(46_412), '1:46,400');
  assert.equal(scale(15.52), '1:15.5');
  assert.equal(scale(2.381), '1:2.38');
  assert.equal(scale(0.291), '3.44:1');
  assert.equal(scale(0.00318), '314:1');
  assert.equal(scale(2.43e-6), '412,000:1');
});

test('life size is 1:1 from both sides', () => {
  assert.equal(scale(1), '1:1');
  assert.equal(scale(0.997), '1:1');
  assert.equal(scale(1.004), '1:1');
});
