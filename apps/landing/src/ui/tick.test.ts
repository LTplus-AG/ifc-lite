/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tick } from './tick.js';

test('the button of a way of drawing that cannot be had goes back', () => {
  let sets = 0;
  const button = (value: string, on: boolean) => ({ value, get checked() { return on; }, set checked(next: boolean) { sets += 1; on = next; } });
  const buttons = [button('render', false), button('drawing', true)];
  tick(buttons, 'drawing');
  assert.equal(sets, 0, 'the one that was clicked is left alone');
  tick(buttons, 'render');
  assert.equal(buttons[0].checked, true);
});
