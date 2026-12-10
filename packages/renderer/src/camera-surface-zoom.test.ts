/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #5393: repeated wheel zoom toward an object under the cursor passed straight
 * through it. `Camera.zoom` anchored on the plane through the orbit target and
 * dollied the target forward by half of every step, unrelated to the surface.
 * With the picked surface point passed in, zooming in must approach the
 * surface asymptotically, never reach or pass it, and keep it under the cursor.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Camera } from './camera.js';
import type { Vec3 } from './types.js';

const W = 800, H = 600;
/** A thin wall: the plane z = 2, seen from z = 10 looking down -z. */
const WALL_Z = 2;
const HIT: Vec3 = { x: 1, y: 0.5, z: WALL_Z };

function camera(): Camera {
  const c = new Camera();
  c.setAspect(W / H);
  c.setPosition(0, 0, 10);
  c.setTarget(0, 0, 0);
  return c;
}

function wheel(c: Camera, notches: number, surface?: Vec3): number[] {
  const cursor = c.projectToScreen(HIT, W, H);
  assert.ok(cursor, 'the hit point is on screen');
  const zs: number[] = [];
  for (let i = 0; i < notches; i++) {
    c.zoom(-100, false, cursor.x, cursor.y, W, H, false, surface);
    zs.push(c.getPosition().z);
  }
  return zs;
}

describe('Camera.zoom toward a picked surface (#5393)', () => {
  it('plain zoom toward the cursor passes through the wall (the defect this guards)', () => {
    const zs = wheel(camera(), 60);
    assert.ok(Math.min(...zs) < WALL_Z, `plain zoom stayed in front: min z ${Math.min(...zs)}`);
  });

  it('never passes the surface, approaches it monotonically, and keeps it under the cursor', () => {
    const c = camera();
    const before = c.projectToScreen(HIT, W, H)!;
    const zs = wheel(c, 60, HIT);
    for (let i = 0; i < zs.length; i++) {
      assert.ok(zs[i] > WALL_Z, `notch ${i}: camera at z ${zs[i]} is at or behind the wall`);
      if (i > 0) assert.ok(zs[i] <= zs[i - 1], `notch ${i}: moved away from the surface`);
    }
    const dist = Math.hypot(c.getPosition().x - HIT.x, c.getPosition().y - HIT.y, c.getPosition().z - HIT.z);
    assert.ok(dist < 0.1, `60 notches got the camera close to the surface: ${dist}`);
    const after = c.projectToScreen(HIT, W, H)!;
    assert.ok(Math.abs(after.x - before.x) < 0.5 && Math.abs(after.y - before.y) < 0.5, `hit drifted from ${JSON.stringify(before)} to ${JSON.stringify(after)}`);
    // The orbit target stays ahead of the camera with a healthy forward depth floor
    // so zoom-out and pan never collapse into sub-millimetre crawl.
    assert.ok(c.getTarget().z < c.getPosition().z, `target z ${c.getTarget().z} must stay in front of eye ${c.getPosition().z}`);
    assert.ok(c.getDistance() >= 0.05 - 1e-6, `target depth must stay >= 0.05 m floor (got ${c.getDistance()})`);
  });

  it('falls back to plain zoom for an unusable surface point (behind, at the eye, non-finite)', () => {
    for (const [name, point] of [
      ['behind the camera', { x: 0, y: 0, z: 20 }],
      ['at the eye', { x: 0, y: 0, z: 10 }],
      ['non-finite', { x: NaN, y: 0, z: 0 }],
    ] as const) {
      const withPoint = camera();
      withPoint.zoom(-100, false, 400, 300, W, H, false, point);
      const plain = camera();
      plain.zoom(-100, false, 400, 300, W, H, false);
      assert.deepEqual(withPoint.getPosition(), plain.getPosition(), name);
    }
  });

  it('holds an off-axis point at the 2 cm standoff through the detent, then pushes through on sustained scroll', () => {
    // Depth along the view axis is what the near plane clips; for a 45° off-axis
    // point it is shallower than the straight distance, so the standoff is
    // enforced on depth during approach/detent before deliberate push-through.
    const c = camera();
    const point = { x: 5, y: 0, z: 5 };
    const depthOf = () => {
      const p = c.getPosition(), t = c.getTarget();
      const f = { x: t.x - p.x, y: t.y - p.y, z: t.z - p.z };
      const len = Math.hypot(f.x, f.y, f.z);
      return ((point.x - p.x) * f.x + (point.y - p.y) * f.y + (point.z - p.z) * f.z) / len;
    };
    // 55 notches reach and hold cleanly at the 2 cm depth standoff.
    for (let i = 0; i < 55; i++) c.zoom(-100, false, 400, 300, W, H, false, point);
    const heldDepth = depthOf();
    assert.ok(heldDepth > 0.019 && heldDepth < 0.021, `depth holds at the 2 cm standoff: ${heldDepth}`);
    assert.ok(c.getDistance() >= 0.05 - 1e-6, `healthy forward target depth at standoff: ${c.getDistance()}`);
    // Continuing past the tactile detent pushes cleanly past the surface plane.
    for (let i = 0; i < 6; i++) c.zoom(-100, false, 400, 300, W, H, false, point);
    assert.ok(depthOf() < 0, `sustained scroll must traverse past the surface (depth=${depthOf()})`);
    assert.ok(c.getDistance() >= 0.05 - 1e-6, `healthy forward target depth after traversal: ${c.getDistance()}`);
  });

  it('keeps the plain path for fast zoom, orthographic, and zooming out', () => {
    const cases = [
      { name: 'fast zoom', delta: -100, fast: true, ortho: false },
      { name: 'orthographic', delta: -100, fast: false, ortho: true },
      { name: 'zoom out', delta: 100, fast: false, ortho: false },
    ];
    for (const c of cases) {
      // The same call with and without the surface point must give the same pose.
      const run = (surface?: Vec3) => {
        const cam = camera();
        if (c.ortho) cam.setProjectionMode('orthographic');
        cam.zoom(c.delta, false, 400, 300, W, H, c.fast, surface);
        return cam.getPosition();
      };
      assert.deepEqual(run(HIT), run(), c.name);
    }
  });

  it('respects the interaction gate: an orbit-only viewer does not dolly', () => {
    const c = camera();
    c.setInteractionMode('orbit');
    wheel(c, 5, HIT);
    assert.equal(c.getPosition().z, 10);
  });

  it('preserves wall-thickness push-through grace across a transient probe miss, but clears on zoom-out (#13193)', () => {
    const outerFace = { x: 0, y: 0, z: 2 };
    const innerFace = { x: 0, y: 0, z: 1.7 };
    const c = camera();
    // Cross outer face via normal approach + detent break.
    let crossed = false;
    for (let i = 0; i < 80; i++) {
      c.zoom(-100, false, undefined, undefined, undefined, undefined, false, outerFace);
      if (c.getPosition().z < outerFace.z) { crossed = true; break; }
    }
    assert.ok(crossed, 'must cross outer wall face');
    assert.ok(c.getPosition().z > innerFace.z, `eye should still sit ahead of inner face (z=${c.getPosition().z})`);

    // Transient depth-probe miss: one plain inward notch must decrement grace without wiping it.
    c.zoom(-100);
    assert.ok(c.getPosition().z > innerFace.z, `transient plain notch should still leave inner face ahead (z=${c.getPosition().z})`);

    // Inner exit face now arrives: must glide straight past on this single notch (no second detent).
    c.zoom(-100, false, undefined, undefined, undefined, undefined, false, innerFace);
    assert.ok(c.getPosition().z < innerFace.z, `inner exit face triggered a second detent (z=${c.getPosition().z})`);

    // Control: zooming out after crossing must clear grace so the next inward surface hit stops normally.
    const cOut = camera();
    for (let i = 0; i < 80 && cOut.getPosition().z >= outerFace.z; i++) {
      cOut.zoom(-100, false, undefined, undefined, undefined, undefined, false, outerFace);
    }
    cOut.zoom(100);
    const ahead = { x: 0, y: 0, z: cOut.getPosition().z - 0.25 };
    cOut.zoom(-100, false, undefined, undefined, undefined, undefined, false, ahead);
    assert.ok(cOut.getPosition().z > ahead.z, `zoom-out failed to clear grace (z=${cOut.getPosition().z}, ahead=${ahead.z})`);
  });
});
