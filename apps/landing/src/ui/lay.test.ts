/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lay } from './lay.ts';

const label = { width: 300, height: 142 };
const screens = [
  { room: { width: 1440, height: 900 }, panel: { left: 1001, top: 506, right: 1415, bottom: 875 } },
  { room: { width: 390, height: 844 }, panel: { left: 0, top: 655, right: 390, bottom: 844 } },
];

test('the label stays in the window and off the panel, wherever its point is on the picture', () => {
  for (const { room, panel } of screens) {
    for (let x = 0; x <= room.width; x += 15) {
      for (let y = 0; y <= room.height; y += 15) {
        const { left, top } = lay({ x, y }, label, room, panel);
        const over = left < panel.right && left + label.width > panel.left && top < panel.bottom && top + label.height > panel.top;
        assert.ok(!over, `over the panel at ${x}, ${y}`);
        assert.ok(left >= 0 && top >= 0 && left + label.width <= room.width && top + label.height <= room.height, `outside at ${x}, ${y}`);
      }
    }
  }
});

test('it stands to the right where there is room', () => {
  assert.equal(lay({ x: 300, y: 300 }, label, screens[0].room, screens[0].panel).side, 'right');
});
