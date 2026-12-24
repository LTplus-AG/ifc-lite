/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Camera } from './camera.js';

const MIN = { x: -5, y: 0, z: -5 }, MAX = { x: 5, y: 10, z: 5 };

/** A camera whose tweens run on a clock of the test, with their completion poll switched off. */
function setup(t: { mock: { method: typeof import('node:test').mock.method } }) {
  const had = 'requestAnimationFrame' in globalThis;
  if (!had) Reflect.set(globalThis, 'requestAnimationFrame', () => 0);
  t.mock.method(globalThis, 'requestAnimationFrame', () => 0);
  const camera = new Camera();
  let now = 1000;
  camera.setAnimationClock(() => now);
  const finish = () => { for (let i = 0; i < 100; i++) { now += 50; camera.update(0.05); } };
  return { camera, finish };
}

const POSE = { position: { x: 9, y: 9, z: 9 }, target: { x: 1, y: 1, z: 1 }, up: { x: 0, y: 1, z: 0 } };
const BOUNDS = { min: MIN, max: MAX };

/** Every method that moves the camera. */
const MOVES: Record<string, (camera: Camera) => unknown> = {
  setPosition: (c) => c.setPosition(1, 2, 3),
  setTarget: (c) => c.setTarget(1, 2, 3),
  setUp: (c) => c.setUp(0, 0, 1),
  setFOV: (c) => c.setFOV(c.getFOV() / 2),
  setRotation: (c) => c.setRotation(10, 20),
  setOrthoSize: (c) => c.setOrthoSize(c.getOrthoSize() * 2),
  setProjectionMode: (c) => c.setProjectionMode('orthographic'),
  toggleProjectionMode: (c) => c.toggleProjectionMode(),
  orbit: (c) => c.orbit(40, 10),
  pan: (c) => c.pan(30, 0),
  zoom: (c) => c.zoom(-50),
  moveFirstPerson: (c) => { c.enableFirstPersonMode(true); c.moveFirstPerson(1, 0, 0); },
  fitToBounds: (c) => c.fitToBounds(MIN, MAX),
  fitBoundsAdaptive: (c) => c.fitBoundsAdaptive(BOUNDS),
  snapToFitPolicy: (c) => c.snapToFitPolicy(new Camera().fitBoundsAdaptive(BOUNDS)),
  applyFitPolicy: (c) => c.applyFitPolicy(new Camera().fitBoundsAdaptive(BOUNDS)),
  framePoint: (c) => c.framePoint(POSE.target),
  frameBounds: (c) => c.frameBounds(MIN, MAX),
  zoomExtent: (c) => c.zoomExtent(MIN, MAX),
  animateTo: (c) => c.animateTo(POSE.position, POSE.target),
  animateToWithUp: (c) => c.animateToWithUp(POSE.position, POSE.target, POSE.up),
  setPresetView: (c) => c.setPresetView('top', BOUNDS),
  setPresetDirection: (c) => c.setPresetDirection({ x: 1, y: 1, z: 1 }, BOUNDS),
};

/** Every other method that is not a getter, called in a way that would show if it counted. */
const STILL: Record<string, (camera: Camera) => unknown> = {
  setAspect: (c) => c.setAspect(2),
  setLensShift: (c) => c.setLensShift(0.1, 0.1),
  setSceneBounds: (c) => c.setSceneBounds(BOUNDS),
  setDepthOnlyBounds: (c) => c.setDepthOnlyBounds(BOUNDS),
  setOrbitAnchorBounds: (c) => c.setOrbitAnchorBounds(BOUNDS),
  setOrbitCenter: (c) => c.setOrbitCenter(POSE.target),
  setInteractionMode: (c) => c.setInteractionMode('orbit'),
  setAnimationClock: (c) => c.setAnimationClock(() => 0),
  enableFirstPersonMode: (c) => c.enableFirstPersonMode(true),
  isTweening: (c) => c.isTweening(),
  projectToScreen: (c) => c.projectToScreen(POSE.target, 800, 600),
  unprojectToRay: (c) => c.unprojectToRay(1, 1, 800, 600),
  stopInertia: (c) => c.stopInertia(),
  reset: (c) => c.reset(),
  update: (c) => c.update(0.05),
};
/** Private in TypeScript, but present on the class: reached through the methods above. */
const INTERNAL = ['constructor', 'updateMatrices', 'zoomTowardSurface'];

describe('Camera.getMoveCount (#14750)', () => {
  it('has every method of Camera sorted into those that move it and those that do not', () => {
    const known = new Set([...Object.keys(MOVES), ...Object.keys(STILL), ...INTERNAL]);
    const methods = Object.getOwnPropertyNames(Camera.prototype).filter((name) => !name.startsWith('get'));
    assert.deepEqual(methods.filter((name) => !known.has(name)), [], 'add the new method to MOVES or STILL');
    assert.deepEqual([...known].filter((name) => !methods.includes(name)), [], 'no longer a method of Camera');
  });

  for (const [name, move] of Object.entries(MOVES)) {
    it(`rises with ${name}, also while an animation is running`, (t) => {
      for (const during of [false, true]) {
        const { camera } = setup(t);
        if (during) void camera.animateTo({ x: 50, y: 50, z: 50 }, { x: 1, y: 2, z: 1 });
        const before = camera.getMoveCount();
        void move(camera);
        assert.ok(camera.getMoveCount() > before);
      }
    });
  }

  for (const [name, call] of Object.entries(STILL)) {
    it(`does not rise with ${name}`, (t) => {
      const { camera } = setup(t);
      const before = camera.getMoveCount();
      call(camera);
      assert.equal(camera.getMoveCount(), before);
    });
  }

  it('does not rise while an animation runs and ends', (t) => {
    const { camera, finish } = setup(t);
    camera.setPresetView('top', { min: MIN, max: MAX });
    const started = camera.getMoveCount();
    finish();
    assert.equal(camera.isTweening(), false);
    assert.equal(camera.getMoveCount(), started);
  });

  it('does not rise while inertia runs out', (t) => {
    const { camera, finish } = setup(t);
    camera.orbit(40, 10, true);
    const turned = camera.getMoveCount(), before = camera.getPosition();
    finish();
    assert.notDeepEqual(camera.getPosition(), before, 'inertia has moved the camera');
    assert.equal(camera.getMoveCount(), turned);
  });

  for (const duration of [Number.NaN, Number.POSITIVE_INFINITY]) {
    it(`applies the pose at once and counts it once for a duration of ${duration}`, async (t) => {
      for (const move of [
        (c: Camera) => c.animateTo(POSE.position, POSE.target, duration),
        (c: Camera) => c.animateToWithUp(POSE.position, POSE.target, POSE.up, duration),
      ]) {
        const { camera } = setup(t);
        const before = camera.getMoveCount();
        let done = false;
        void move(camera).then(() => { done = true; });
        await setImmediate();
        assert.equal(done, true, 'it does not wait for an animation that never runs');
        assert.equal(camera.isTweening(), false);
        assert.deepEqual([camera.getPosition(), camera.getTarget()], [POSE.position, POSE.target]);
        assert.equal(camera.getMoveCount(), before + 1);
        void move(camera);
        assert.equal(camera.getMoveCount(), before + 1, 'the same pose again is no move');
      }
    });
  }

  it('takes 0 and -0, and an unusable value set again, for the same', (t) => {
    const { camera } = setup(t);
    camera.setTarget(0, 1, 0);
    const before = camera.getMoveCount();
    camera.setTarget(-0, 1, -0);
    assert.equal(camera.getMoveCount(), before);
    camera.setTarget(Number.NaN, 1, 0);
    assert.equal(camera.getMoveCount(), before + 1);
    camera.setTarget(Number.NaN, 1, 0);
    assert.equal(camera.getMoveCount(), before + 1);
  });

  it('does not rise when the view stays the same', (t) => {
    const { camera } = setup(t);
    const before = camera.getMoveCount(), { x, y, z } = camera.getPosition();
    camera.setPosition(x, y, z);
    camera.setFOV(camera.getFOV());
    camera.setProjectionMode(camera.getProjectionMode());
    assert.equal(camera.getMoveCount(), before);
  });
});
