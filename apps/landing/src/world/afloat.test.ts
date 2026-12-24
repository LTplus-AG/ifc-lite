/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { afloat, LAKE } from './afloat.js';
import { Composer, type View } from './composer.js';
import { STOPS } from './journey.js';
import { originOf } from './levels/building/house.js';
import { LAKE_LEVEL } from './levels/city/shading.js';

const composer = new Composer({ layer: () => null }, { get: () => null, view: () => null });
const viewAt = (p: number, aspect: number, elevation: number, y: number): View => ({
  p, aspect, orbit: { azimuth: 0, elevation }, nudge: { x: 0, y }, pointer: { x: 0, y: 0 }, time: 0, dt: 0, lap: 0,
  refine: 0, modeFrom: 'render', modeTo: 'render', wipe: 1,
});
/** Metres between the camera and the lake. */
function over(view: View): number {
  const { focus, distance, elevation } = composer.pose(2, view);
  return (focus[1] + distance * Math.sin((elevation * Math.PI) / 180)) * STOPS[2].unit + originOf('building').y - LAKE;
}

test('no tilt and no click takes the camera under the lake', () => {
  assert.equal(LAKE, LAKE_LEVEL);
  for (const aspect of [1.78, 0.46]) for (let p = 1; p < 3; p += 0.02) for (const elevation of [0, -1.6, -5, -11]) for (const y of [0, -0.1, -0.5]) {
    const view = viewAt(p, aspect, elevation, y);
    const [free, held] = [over(viewAt(p, aspect, 0, 0)), over({ ...view, ...afloat(view) })];
    assert.ok(held > Math.min(free * 0.55, 2.4), `${aspect}, p = ${p.toFixed(2)}, ${elevation} degrees, lean ${y}: ${held.toFixed(2)} m of ${free.toFixed(2)} m`);
  }
});

test('it sets in smoothly, and leaves turning up and the rest of the journey alone', () => {
  for (const aspect of [1.78, 0.46]) {
    const tilt = (p: number, elevation: number): number => afloat(viewAt(p, aspect, elevation, 0)).orbit.elevation;
    for (let e = -11; e < 11; e += 0.1) assert.ok(tilt(2, e + 0.1) > tilt(2, e) - 1e-9 && tilt(2, e + 0.1) - tilt(2, e) < 0.1 + 1e-9);
    for (const p of [0.5, 0.751, 2.999, 5, 10.751, 12.999]) assert.ok(Math.abs(tilt(p, -11) + 11) < 0.03, `p = ${p}: ${tilt(p, -11)}`);
    for (let p = 0.7; p < 3; p += 0.01) assert.ok(Math.abs(tilt(p + 0.01, -5) - tilt(p, -5)) < 0.6, `jumps at ${p}`);
  }
});

test('tilted by hand and then scrolled past the shore, the camera travels on without a jump or a jerk', () => {
  const step = 0.002;
  for (const aspect of [1.78, 0.46]) for (const tilt of [-1.6, -3, -5, -8, -11]) for (const [from, to] of [[1.7, 2.2], [0.8, 2.98]]) {
    const at = (p: number): number => afloat(viewAt(p, aspect, tilt, 0)).orbit.elevation;
    /** Degrees per stop. The route itself turns by up to 75 here. */
    const speed = (p: number): number => (at(p + step) - at(p)) / step;
    for (let p = from; p < to; p += step) {
      const where = `${aspect}, tilted ${tilt}, p = ${p.toFixed(3)}`;
      assert.ok(Math.abs(speed(p)) < 60, `${where}: jumps, ${speed(p).toFixed(1)}`);
      assert.ok(Math.abs(speed(p + step) - speed(p)) < 4, `${where}: jerks, ${speed(p).toFixed(1)} to ${speed(p + step).toFixed(1)}`);
    }
  }
});

test('a drag slows down gently before the water, and never stops dead', () => {
  for (const aspect of [1.78, 0.46]) for (const p of [1.7, 1.85, 2, 2.1, 2.2]) {
    const at = (elevation: number): number => afloat(viewAt(p, aspect, elevation, 0)).orbit.elevation;
    /** How much of a small move of the hand arrives, 1 being all of it. */
    const share = (elevation: number): number => (at(elevation) - at(elevation - 0.01)) / 0.01;
    assert.ok(share(0) > 0.99, `${aspect}, p = ${p}: starts at ${share(0)}`);
    for (let e = 0; e > -11; e -= 0.01) assert.ok(Math.abs(share(e) - share(e - 0.01)) < 0.08 && share(e) > -1e-9, `${aspect}, p = ${p}, ${e.toFixed(2)} degrees`);
  }
});
