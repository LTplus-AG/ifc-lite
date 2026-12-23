/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CameraFloor } from './camera-floor';

/** Camera heights over two seconds at 60 frames a second. */
function heights(floor: CameraFloor, ground: number | null, y: number, from = 0): number[] {
  return Array.from({ length: 121 }, (_, i) => y + floor.lift(ground, y, from + i * 1000 / 60));
}
const largestStep = (ys: number[]) => Math.max(...ys.slice(1).map((y, i) => Math.abs(y - ys[i])));

describe('camera floor', () => {
  it('holds from the first frame when the ground is known in time', () => {
    assert.deepEqual(new Set(heights(new CameraFloor(), 1660, 10)), new Set([1660]));
  });

  it('a ground height that arrives late does not make the camera jump', () => {
    const floor = new CameraFloor();
    assert.deepEqual(new Set(heights(floor, null, 10)), new Set([10]));
    const late = heights(floor, 1660, 10, 2000);
    assert.equal(late[0], 10, 'the first frame with the height is where the last one without it was');
    assert.ok(late.every((y, i) => i === 0 || y >= late[i - 1]), 'only upwards');
    assert.ok(largestStep(late) < 0.03 * 1650, `spread over a second, not ${largestStep(late)} m in one frame`);
    assert.equal(late.at(-1), 1660);
    assert.equal(1500 + floor.lift(1660, 1500, 9000), 1660, 'and then it holds like any other floor');
  });

  it('a camera already above the ground is left alone', () => {
    const floor = new CameraFloor();
    heights(floor, null, 50);
    assert.deepEqual(new Set(heights(floor, 20, 50, 2000)), new Set([50]));
  });
});
