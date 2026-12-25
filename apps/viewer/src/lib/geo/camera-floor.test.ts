/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ViewerHeightFrame } from './viewer-up-scale';
import { CameraFloor } from './camera-floor';

/** Camera heights over two seconds at 60 frames a second. */
function heights(floor: CameraFloor, ground: number | null, y: number, from = 0, frame?: ViewerHeightFrame): number[] {
  return Array.from({ length: 121 }, (_, i) => y + floor.lift(ground, y, from + i * 1000 / 60, frame));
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
    const frame = { placementHeight: 1600, modelCenterY: 0, viewerUpScale: 1 };
    assert.deepEqual(new Set(heights(floor, 60, -1590, 2000, frame)), new Set([60]));
  });

  it('flying into a known floor is stopped at once', () => {
    const floor = new CameraFloor();
    heights(floor, 1660, 1700);
    assert.equal(1600 + floor.lift(1660, 1600, 2100), 1660);
  });

  it('#14679 a dive on a correction frame stops at the previous effective floor', () => {
    const floor = new CameraFloor();
    assert.equal(floor.lift(1660, 1700, 0), 0);
    assert.equal(1600 + floor.lift(1668, 1600, 100), 1660);
    assert.equal(floor.lift(1668, 1700, 600), 0);
    assert.equal(1600 + floor.lift(1672, 1600, 600), 1664, 'halfway through the first correction');
    assert.equal(1600 + floor.lift(1672, 1600, 1600), 1672);
  });

  /** 1660 m from afar, corrected to `exact`: the camera at 10 m is on its way there for a tenth of a second. */
  function correcting(exact: number, late = false): CameraFloor {
    const floor = new CameraFloor();
    heights(floor, late ? null : 1660, 10);
    for (let now = 2000; now <= 2100; now += 20) floor.lift(exact, 10, now);
    return floor;
  }

  it('a camera that flies up while the floor glides is drawn where it is', () => {
    assert.equal(1700 + correcting(1668).lift(1668, 1700, 2100), 1700);
    assert.equal(1700 + correcting(1660, true).lift(1660, 1700, 2100), 1700);
    const floor = new CameraFloor();
    heights(floor, 1660, 10);
    assert.equal(1700 + floor.lift(1668, 1700, 2000), 1700, 'also in the frame that brings the correction');
  });

  it('a camera that dives while the floor glides stays on the floor', () => {
    const drawn = -90 + correcting(1668).lift(1668, -90, 2100);
    assert.ok(drawn >= 1660 && drawn <= 1668, `between the two floors, not at ${drawn} m`);
    const floor = new CameraFloor();
    heights(floor, 1660, 10);
    const first = -90 + floor.lift(1668, -90, 2000);
    assert.ok(first >= 1660 && first <= 1668, `also in the frame that brings the correction, not at ${first} m`);
  });

  it('corrections that follow each other within a second stay smooth and end on the last floor', () => {
    const floor = new CameraFloor();
    heights(floor, null, 10);
    const drawn = [10];
    for (let i = 0; i <= 150; i++) {
      const now = 2000 + i * 1000 / 60;
      const ground = now < 2300 ? 1660 : now < 2600 ? 1668 : 1652;
      drawn.push(10 + floor.lift(ground, 10, now));
    }
    assert.ok(largestStep(drawn) < 0.03 * 1660, `spread out, not ${largestStep(drawn)} m in one frame`);
    assert.equal(drawn.at(-1), 1652);
  });

  it('a new height of the model during a glide moves nothing on screen either', () => {
    const floor = correcting(1668), still = correcting(1668);
    const frame = { placementHeight: 1600, modelCenterY: 0, viewerUpScale: 1 };
    const above = floor.lift(68, -1590, 2120, frame) - 1590 - 68, expected = still.lift(1668, 10, 2120) + 10 - 1668;
    assert.ok(Math.abs(above - expected) < 0.5, `${above} m from the floor, not ${expected}`);
  });

  // A scale of 1.2 can round-trip 1000 to 1000.0000000000001 m.
  // The original glide must still finish at 1000 ms, including its 5 cm clearance.
  for (const [start, goal] of [[null, 1000], [null, 1668], [1660, 1668]] as const) {
    it(`a scale edit keeps the glide from ${start ?? 'no floor'} to ${goal} m on time (#14679)`, () => {
      for (const scale of [2, 1.2]) {
        const floor = new CameraFloor(0.05);
        floor.lift(start, 10, -20);
        let drawn = 0;
        for (let now = 0; now <= 1000; now += 20) {
          const s = now < 500 ? 1 : scale;
          const frame = { placementHeight: 200, modelCenterY: 30, viewerUpScale: s };
          const y = (height: number) => 30 + (height - 200) / s;
          drawn = 10 + s * floor.lift(y(goal), y(10), now, frame);
          if (now === 500) {
            const from = start === null ? 10 : start + 0.05;
            assert.ok(Math.abs(drawn - (from + goal + 0.05) / 2) < 1e-8, `midpoint at scale ${s}: ${drawn} m`);
          }
        }
        assert.ok(Math.abs(drawn - (goal + 0.05)) < 1e-8, `deadline at scale ${scale}: ${drawn} m`);
      }
    });
  }

  it('a millimetre correction still glides after a scale edit (#14679)', () => {
    const floor = new CameraFloor();
    floor.lift(1000, 10, 0);
    const frame = { placementHeight: 200, modelCenterY: 30, viewerUpScale: 1.2 };
    const drawn = (now: number) => 10 + 1.2 * floor.lift(30 + 800.001 / 1.2, 30 - 190 / 1.2, now, frame);
    assert.ok(Math.abs(drawn(100) - 1000) < 1e-8);
    assert.ok(Math.abs(drawn(600) - 1000.0005) < 1e-8);
    assert.ok(Math.abs(drawn(1100) - 1000.001) < 1e-8);
  });

  it('a second correction during the glide continues from where the floor is at that moment', () => {
    const floor = correcting(1668, true);
    const before = 10 + floor.lift(1668, 10, 2400);
    assert.ok(before > 100 && before < 1600, `on its way, at ${before} m`);
    assert.ok(Math.abs(10 + floor.lift(1652, 10, 2400) - before) < 1e-6);
    const drawn = heights(floor, 1652, 10, 2400);
    assert.ok(drawn.every((y, i) => i === 0 || y >= drawn[i - 1]), 'and only upwards from there');
    assert.equal(drawn.at(-1), 1652);
  });

  it('a floor that drops never pulls the camera below the height the user chose', () => {
    const floor = new CameraFloor();
    heights(floor, 1660, 1655);
    const drawn = heights(floor, 1000, 1655, 2000);
    assert.equal(drawn[0], 1660, 'from where it was');
    assert.ok(drawn.every((y) => y >= 1655));
    assert.equal(drawn.at(-1), 1655);
    const flying = new CameraFloor();
    heights(flying, 1660, 10);
    flying.lift(1000, 10, 2000);
    assert.equal(1300 + flying.lift(1000, 1300, 2900), 1300, 'also when it is moved up on the way down');
  });

  it('a floor that goes away and comes back never makes the camera jump', () => {
    const floor = new CameraFloor();
    heights(floor, 1660, 10);
    const drawn = [1660];
    for (let i = 0; i <= 200; i++) {
      const now = 2000 + i * 1000 / 60;
      drawn.push(10 + floor.lift(now < 2400 ? null : 1500, 10, now));
    }
    assert.equal(drawn[1], 1660, 'from where it was');
    assert.ok(largestStep(drawn) < 0.03 * 1650, `spread out, not ${largestStep(drawn)} m in one frame`);
    assert.equal(drawn.at(-1), 1500);
  });

  it('a floor that goes away for good lets the camera down to the height the user chose', () => {
    const floor = new CameraFloor();
    heights(floor, 1660, 10);
    const drawn = heights(floor, null, 10, 2000);
    assert.equal(drawn[0], 1660);
    assert.ok(drawn.every((y, i) => i === 0 || y <= drawn[i - 1]), 'only downwards');
    assert.ok(largestStep(drawn) < 0.03 * 1650, `spread over a second, not ${largestStep(drawn)} m in one frame`);
    assert.equal(drawn.at(-1), 10);
    assert.equal(floor.lift(null, -500, 9000), 0, 'and holds it nowhere after that');
  });

  it('a camera that flies up while the floor goes away is drawn where it is', () => {
    const floor = new CameraFloor();
    heights(floor, 1660, 10);
    floor.lift(null, 10, 2000);
    assert.equal(1700 + floor.lift(null, 1700, 2100), 1700);
    const above = new CameraFloor();
    heights(above, 1660, 1700);
    assert.deepEqual(new Set(heights(above, null, 1700, 2000)), new Set([1700]), 'one that was above it stays where it is');
  });
});
