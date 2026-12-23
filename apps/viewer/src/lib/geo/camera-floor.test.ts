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

  it('a ground that turns out higher or lower than the floor in use does not make the camera jump', () => {
    for (const exact of [1668, 1652]) {
      const floor = new CameraFloor();
      const nearby = heights(floor, 1660, 10);
      const settled = heights(floor, exact, 10, 2000);
      assert.equal(settled[0], nearby.at(-1), 'the first frame with the exact height is where the last one was');
      assert.ok(largestStep(settled) < 0.03 * 8, `spread over a second, not ${largestStep(settled)} m in one frame`);
      assert.equal(settled.at(-1), exact);
    }
  });

  it('a new height of the model, which moves floor and camera together, moves nothing on screen', () => {
    const floor = new CameraFloor();
    heights(floor, 1660, 10);
    // OrthogonalHeight up by 1600 m: the viewer frame rises, so both heights in it fall by as much.
    assert.deepEqual(new Set(heights(floor, 60, -1590, 2000)), new Set([60]));
  });

  it('flying into a known floor is stopped at once', () => {
    const floor = new CameraFloor();
    heights(floor, 1660, 1700);
    assert.equal(1600 + floor.lift(1660, 1600, 2100), 1660);
  });
});
