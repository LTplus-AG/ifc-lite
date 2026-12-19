/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { civilDays } from './civil-days.js';

test('#13853 January 2000 covers all of Khartoum despite the skipped noon', () => {
  const days = civilDays({ year: 2000, month: 1, minutes: 30, step: 1,
    site: { latitude: 15.5, longitude: 32.5, zone: 'Africa/Khartoum', east: [1,0,0], north: [0,0,-1] } });
  // UTC+02 changed to UTC+03 at noon on January 15. Pin every boundary
  // independently of both the study clock and the reference scheduler.
  assert.equal(days.length, 31);
  let cursor = Date.UTC(1999, 11, 31, 22);
  for (const [index, [start, end]] of days.entries()) {
    assert.equal(start, cursor);
    cursor += (index === 14 ? 23 : 24) * 3_600_000;
    assert.equal(end, cursor);
  }
  assert.equal(cursor, Date.UTC(2000, 0, 31, 21));
});
