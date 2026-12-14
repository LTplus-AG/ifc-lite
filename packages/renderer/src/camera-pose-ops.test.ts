/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Camera } from './camera.js';

describe('Camera pose, projection, bounds, and zoom helpers', () => {
  it('validates aspect, FOV clamping, and orthographic lens-shift masking', () => {
    const camera = new Camera();
    camera.setAspect(2);
    assert.equal(camera.getAspect(), 2);
    camera.setAspect(Number.NaN);
    camera.setAspect(0);
    camera.setAspect(-3);
    assert.equal(camera.getAspect(), 2);

    const prevFov = camera.getFOV();
    camera.setFOV(Number.NaN);
    assert.equal(camera.getFOV(), prevFov);
    camera.setFOV(0);
    assert.equal(camera.getFOV(), 0.01);
    camera.setFOV(10);
    assert.equal(camera.getFOV(), Math.PI - 0.01);

    camera.setLensShift(0.25, -0.5);
    assert.deepEqual(camera.getLensShift(), { x: 0.25, y: -0.5 });
    assert.deepEqual(camera.getActiveLensShift(), { x: 0.25, y: -0.5 });
    camera.setLensShift(Number.POSITIVE_INFINITY, 0);
    assert.deepEqual(camera.getLensShift(), { x: 0.25, y: -0.5 });

    camera.setProjectionMode('orthographic');
    assert.deepEqual(camera.getLensShift(), { x: 0.25, y: -0.5 });
    assert.deepEqual(camera.getActiveLensShift(), { x: 0, y: 0 });
  });

  it('derives orthographic half-height from perspective distance and preserves finite fallback on malformed poses', () => {
    const camera = new Camera();
    camera.setPosition(0, 0, 10);
    camera.setTarget(0, 0, 0);
    camera.setFOV(Math.PI / 2);

    camera.setProjectionMode('orthographic');
    assert.ok(Math.abs(camera.getOrthoSize() - 10) < 1e-6);

    camera.setOrthoSize(Number.NaN);
    camera.setOrthoSize(Number.POSITIVE_INFINITY);
    assert.ok(Math.abs(camera.getOrthoSize() - 10) < 1e-6);
    camera.setOrthoSize(-5);
    assert.equal(camera.getOrthoSize(), 0.01);
    camera.setOrthoSize(10);

    camera.setProjectionMode('perspective');
    camera.setPosition(Number.NaN, 0, 10);
    camera.setProjectionMode('orthographic');
    assert.ok(Number.isFinite(camera.getOrthoSize()));
    assert.ok(Math.abs(camera.getOrthoSize() - 10) < 1e-6);
  });

  it('guards fitBoundsAdaptive, scene bounds, and orthographic policy updates against unusable boxes', () => {
    const camera = new Camera();
    camera.setPosition(1, 2, 12);
    camera.setTarget(0, 0, 0);

    const inverted = camera.fitBoundsAdaptive({
      min: { x: 5, y: 0, z: 0 },
      max: { x: 1, y: 2, z: 2 },
    });
    assert.equal(inverted.kind, 'compact');
    assert.deepEqual(camera.getPosition(), { x: 1, y: 2, z: 12 });

    const validBounds = { min: { x: -10, y: -10, z: -10 }, max: { x: 10, y: 10, z: 10 } };
    camera.setSceneBounds(validBounds);
    assert.strictEqual(camera.getSceneBounds(), validBounds);
    camera.setSceneBounds({ min: { x: 5, y: 0, z: 0 }, max: { x: 1, y: 2, z: 2 } }); // inverted bounds ignored
    assert.strictEqual(camera.getSceneBounds(), validBounds);
    camera.setDepthOnlyBounds({ min: { x: 2, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } });

    camera.setProjectionMode('orthographic');
    const policy = camera.fitBoundsAdaptive(validBounds);
    assert.ok(policy.orthoSize !== undefined);
    assert.ok(Math.abs(camera.getOrthoSize() - policy.orthoSize) < 1e-6);
  });

  it('applies surface-aware zoom only in unrestricted perspective mode', () => {
    const camera = new Camera();
    camera.setPosition(0, 0, 20);
    camera.setTarget(0, 0, 0);
    camera.setUp(0, 1, 0);

    camera.zoom(-100, false, undefined, undefined, undefined, undefined, false, {
      x: 0,
      y: 0,
      z: 0,
    });
    const afterSurfaceZoom = camera.getPosition();
    assert.ok(afterSurfaceZoom.z < 20);

    camera.setInteractionMode('orbit');
    camera.zoom(-100, false, undefined, undefined, undefined, undefined, false, {
      x: 0,
      y: 0,
      z: 0,
    });
    assert.deepEqual(camera.getPosition(), afterSurfaceZoom);

    camera.setInteractionMode('all');
    camera.setProjectionMode('orthographic');
    const orthoBefore = camera.getOrthoSize();
    camera.zoom(-100, false, undefined, undefined, undefined, undefined, false, {
      x: 0,
      y: 0,
      z: 0,
    });
    assert.ok(camera.getOrthoSize() < orthoBefore);
  });
});
