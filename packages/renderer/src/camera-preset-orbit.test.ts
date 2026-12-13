/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';

import { Camera } from './camera.js';
import type { Vec3 } from './types.js';

type PresetView = 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right';

function len(v: Vec3): number {
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

function clampUnit(value: number): number {
  return Math.max(-1, Math.min(1, value));
}

function phiFromCamera(camera: Camera): number {
  const position = camera.getPosition();
  const target = camera.getTarget();
  const dir = {
    x: position.x - target.x,
    y: position.y - target.y,
    z: position.z - target.z,
  };
  return Math.acos(clampUnit(dir.y / len(dir)));
}

function approxEqual(actual: number, expected: number, epsilon = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `expected ${actual} ~= ${expected} (diff ${Math.abs(actual - expected)})`,
  );
}

function finishPreset(camera: Camera, view: PresetView): void {
  const originalNow = Date.now;
  const hadRequestAnimationFrame = Object.prototype.hasOwnProperty.call(globalThis, 'requestAnimationFrame');
  const originalRequestAnimationFrame = Reflect.get(globalThis, 'requestAnimationFrame');
  let now = 1_000;

  Date.now = () => now;
  Reflect.set(globalThis, 'requestAnimationFrame', () => 0);

  try {
    camera.setPresetView(view);
    now += 400;
    camera.update(0);
  } finally {
    Date.now = originalNow;
    if (hadRequestAnimationFrame) {
      Reflect.set(globalThis, 'requestAnimationFrame', originalRequestAnimationFrame);
    } else {
      Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
    }
  }
}

describe('Camera preset orbit behavior', () => {
  it('top preset sits exactly on the pole with a horizontal up, and its first horizontal orbit spins smoothly in plan at 90.0° (#9501)', () => {
    const camera = new Camera();
    finishPreset(camera, 'top');

    approxEqual(phiFromCamera(camera), 0, 1e-12);
    approxEqual(camera.getUp().x, 0);
    approxEqual(camera.getUp().y, 0);
    approxEqual(camera.getUp().z, -1);

    camera.orbit(100, 0);
    approxEqual(phiFromCamera(camera), 0, 1e-9);
    approxEqual(camera.getUp().y, 0, 1e-9);
    assert.ok(Math.abs(camera.getUp().x) > 0.1, 'horizontal drag at top must spin the plan heading');
  });

  it('top preset honors off-axis click pivot without screen-space drift on vertical tilt', () => {
    const camera = new Camera();
    camera.setAspect(16 / 9);
    finishPreset(camera, 'top');
    const pivot = { x: 25, y: 0, z: -15 };
    camera.setOrbitCenter(pivot);
    const before = camera.projectToScreen(pivot, 1280, 720);
    assert.ok(before, 'clicked pivot must project on screen from top preset');

    camera.orbit(0, -50);

    const after = camera.projectToScreen(pivot, 1280, 720);
    assert.ok(after, 'clicked pivot must remain on screen after vertical tilt');
    assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 0.5, 'clicked pivot drifted on screen');
    assert.ok(Math.hypot(camera.getTarget().y, camera.getTarget().z) > 0.1, 'target must orbit rigidly around clicked pivot');
  });

  it('bottom preset sits exactly on the pole and its first horizontal orbit spins smoothly in plan at -90.0° (#9501)', () => {
    const camera = new Camera();
    finishPreset(camera, 'bottom');

    approxEqual(phiFromCamera(camera), Math.PI, 1e-12);
    approxEqual(camera.getUp().y, 0);
    approxEqual(Math.hypot(camera.getUp().x, camera.getUp().z), 1);

    const upBefore = { ...camera.getUp() };
    camera.orbit(100, 0);
    approxEqual(phiFromCamera(camera), Math.PI, 1e-9);
    approxEqual(camera.getUp().y, 0, 1e-9);
    const spinDot = upBefore.x * camera.getUp().x + upBefore.z * camera.getUp().z;
    assert.ok(spinDot < 0.99, `horizontal drag at bottom must spin the plan heading (dot=${spinDot})`);
  });

  it('side presets start at the horizon and do not lift on first horizontal orbit', () => {
    const sideViews: Array<'front' | 'back' | 'left' | 'right'> = ['front', 'back', 'left', 'right'];

    for (const view of sideViews) {
      const camera = new Camera();
      finishPreset(camera, view);
      const beforePhi = phiFromCamera(camera);
      approxEqual(beforePhi, Math.PI / 2, 1e-6);

      camera.orbit(100, 0);
      approxEqual(phiFromCamera(camera), beforePhi, 1e-6);
    }
  });
});
