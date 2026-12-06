/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import { Camera } from './camera.js';

// animateTo polls for completion with requestAnimationFrame; these tests drive update() themselves.
const hadRaf = Object.prototype.hasOwnProperty.call(globalThis, 'requestAnimationFrame');
const raf: unknown = Reflect.get(globalThis, 'requestAnimationFrame');
before(() => Reflect.set(globalThis, 'requestAnimationFrame', () => 0));
after(() => (hadRaf ? Reflect.set(globalThis, 'requestAnimationFrame', raf) : Reflect.deleteProperty(globalThis, 'requestAnimationFrame')));

/** A camera halfway through a 1000 ms tween from x=0 to x=20 on a clock it reads from `t`. */
function halfway() {
  const clock = { t: 10_000 };
  const camera = new Camera();
  camera.setPosition(0, 0, 10); camera.setTarget(0, 0, 0);
  camera.setAnimationClock(() => clock.t);
  void camera.animateTo({ x: 20, y: 0, z: 10 }, { x: 20, y: 0, z: 0 }, 1000);
  clock.t += 500;
  camera.update(0);
  return { camera, clock, x: camera.getPosition().x };
}

it('keeps a running tween where it was when the clock is replaced (#12438)', () => {
  const { camera, x } = halfway();
  const replacement = { t: 50_000 };
  camera.setAnimationClock(() => replacement.t);
  camera.update(0);
  assert.equal(camera.getPosition().x, x, 'the same progress on the new clock');
  replacement.t += 500;
  camera.update(0);
  assert.equal(camera.getPosition().x, 20, 'and it lands when the new clock reaches its end');
  assert.equal(camera.isTweening(), false);
});

it('keeps a tween\'s progress on a clock that reads behind its elapsed time (#12438)', () => {
  const { camera, x } = halfway();
  const replacement = { t: 1 }; // behind the 500 ms the tween has run
  camera.setAnimationClock(() => replacement.t);
  camera.update(0);
  assert.equal(camera.getPosition().x, x, 'no jump back to the start');
  replacement.t += 500;
  camera.update(0);
  assert.equal(camera.getPosition().x, 20, 'the tween still finishes');
  assert.equal(camera.isTweening(), false);
});

it('runs a tween started at clock time 0 (#12438)', () => {
  const clock = { t: 0 };
  const camera = new Camera();
  camera.setPosition(0, 0, 10); camera.setTarget(0, 0, 0);
  camera.setAnimationClock(() => clock.t);
  void camera.animateTo({ x: 20, y: 0, z: 10 }, { x: 20, y: 0, z: 0 }, 1000);
  assert.equal(camera.isTweening(), true);
  clock.t = 1000;
  camera.update(0);
  assert.equal(camera.getPosition().x, 20);
});
