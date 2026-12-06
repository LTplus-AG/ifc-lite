/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { Engine } from '@meimu/mutracer';
import { PhotorealNavigationSync } from './photoreal-navigation.js';

it('a camera edit keeps Render navigating until the idle time passes (#12386)', (t) => {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const navigation = new PhotorealNavigationSync({} as Engine);
  assert.equal(navigation.active, false, 'no edit yet: the final render may run');
  navigation.moved(120);
  now += 119;
  assert.equal(navigation.active, true, 'edits slower than the loop still count as one drag');
  navigation.moved(120);
  now += 119;
  assert.equal(navigation.active, true, 'each edit extends the drag');
  now += 2;
  assert.equal(navigation.active, false, 'the camera rested: the final render starts');
});
