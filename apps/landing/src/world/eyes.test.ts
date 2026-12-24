/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HoverPoint } from './api.js';
import type { IfcFact } from './contract.js';
import { Eyes } from './eyes.js';

const thing = (expressId: number, value = ''): IfcFact =>
  ({ expressId, type: 'IfcWall', name: 'wall', globalId: 'x', properties: [{ set: 'a', name: 'b', value }] });
/** Left half of the picture is one wall, right half another, nothing below 100. */
const look = ({ x, y }: HoverPoint): IfcFact | null => (y > 100 ? null : thing(x < 50 ? 1 : 2));

function watched(): { eyes: Eyes; said: Array<number | null> } {
  const said: Array<number | null> = [];
  return { said, eyes: new Eyes((fact) => said.push(fact?.expressId ?? null)) };
}

test('a tapped thing stays on show while frames go by, and leaves when the view moves on', () => {
  const { eyes, said } = watched();
  eyes.tap({ x: 10, y: 10 }, 4, look);
  for (let now = 1000; now < 3000; now += 100) eyes.hover(now, null, 4.001, false, look);
  assert.deepEqual(said, [1]);
  eyes.hover(3100, null, 4.05, false, look);
  assert.deepEqual(said, [1, null]);
});

test('a tap elsewhere shows the other thing, a tap on nothing or on the same thing puts it away', () => {
  const { eyes, said } = watched();
  eyes.tap({ x: 10, y: 10 }, 4, look);
  eyes.tap({ x: 90, y: 10 }, 4, look);
  eyes.tap({ x: 90, y: 200 }, 4, look);
  eyes.tap({ x: 10, y: 10 }, 4, look);
  eyes.tap({ x: 12, y: 10 }, 4, look);
  assert.deepEqual(said, [1, 2, null, 1, null]);
});

test('a drag or a flight puts away what a tap showed', () => {
  const { eyes, said } = watched();
  eyes.tap({ x: 10, y: 10 }, 4, look);
  eyes.hover(1000, null, 4, true, look);
  assert.deepEqual(said, [1, null]);
});

test('hovering reports the same record again when its values differ', () => {
  const { eyes, said } = watched();
  const values = ['one', 'two', 'two'];
  values.forEach((value, i) => eyes.hover(1000 + i * 100, { x: i, y: 0 }, 9, false, () => thing(7, value)));
  assert.deepEqual(said, [7, 7]);
});

test('the keyboard finds something near the middle when the very middle is empty', () => {
  const { eyes, said } = watched();
  eyes.tapMiddle(200, 200, 4, ({ y }) => (y < 95 ? thing(3) : null));
  assert.deepEqual(said, [3]);
});
