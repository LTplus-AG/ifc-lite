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

  it('preserves wall-thickness grace across a probe miss for same wall, stops at distinct column, and clears on zoom-out (#13193)', () => {
    const bounds = { min: { x: -10, y: 0, z: -10 }, max: { x: 10, y: 10, z: 10 } };
    const outerFace = { x: 0, y: 0, z: 2, expressId: 10, normal: { x: 0, y: 0, z: 1 } };
    const innerFace = { x: 0, y: 0, z: 1.65, expressId: 10, normal: { x: 0, y: 0, z: -1 } };
    const crossOuter = () => {
      const c = camera();
      c.setSceneBounds(bounds);
      c.setPosition(0, 0, 2.06);
      c.setTarget(0, 0, 0);
      for (let i = 0; i < 3; i++) c.zoom(-100, false, undefined, undefined, undefined, undefined, false, outerFace);
      c.zoom(-80, false, undefined, undefined, undefined, undefined, false, outerFace);
      return c;
    };

    const c = crossOuter();
    assert.ok(c.getPosition().z < outerFace.z && c.getPosition().z > innerFace.z, `expected eye inside wall (z=${c.getPosition().z})`);
    // Transient depth-probe miss: one plain inward notch decrements grace without wiping it.
    c.zoom(-50);
    assert.ok(c.getPosition().z > innerFace.z, `transient miss should leave inner face ahead (z=${c.getPosition().z})`);
    // Same wall's exit face glides through without starting a second detent.
    c.zoom(-100, false, undefined, undefined, undefined, undefined, false, innerFace);
    assert.ok(c.getPosition().z < innerFace.z, `same-wall exit face triggered a second detent (z=${c.getPosition().z})`);

    // Distinct surface behind an identified exterior wall (different expressId, unidentified
    // 0.35 m behind with or without a back-facing normal, or unidentified 0.10 m ahead) must stop.
    const insideZ = crossOuter().getPosition().z;
    for (const column of [
      { x: 0, y: 0, z: 1.65, expressId: 20, normal: { x: 0, y: 0, z: 1 } },
      { x: 0, y: 0, z: 1.65 },
      { x: 0, y: 0, z: 1.65, normal: { x: 0, y: 0, z: -1 } },
      { x: 0, y: 0, z: insideZ - 0.10 },
    ]) {
      const cc = crossOuter();
      cc.zoom(-100, false, undefined, undefined, undefined, undefined, false, column);
      assert.ok(cc.getPosition().z > column.z, `distinct surface behind wall must not be jumped past (z=${cc.getPosition().z}, col=${column.z})`);
    }

    // Zoom-out after crossing clears grace.
    const cOut = crossOuter();
    cOut.zoom(100);
    const ahead = { x: 0, y: 0, z: cOut.getPosition().z - 0.25, expressId: 10, normal: { x: 0, y: 0, z: -1 } };
    cOut.zoom(-100, false, undefined, undefined, undefined, undefined, false, ahead);
    assert.ok(cOut.getPosition().z > ahead.z, 'zoom-out must clear grace');
  });

  it('guards visible near walls, anchor mismatch on stray near hits, roll-only invalidation, and rejected setters (#13193)', async () => {
    // Visible wall at 1.05 m when eye is 1000 m from target (near = 1.0 m) AND visible on-axis
    // wall at 10.5 mm when near = 0.01 m must NOT fall back to plain zoom and cross in one notch.
    const far = new Camera();
    far.setAspect(16 / 9);
    far.setPosition(0, 0, 1000);
    far.setTarget(0, 0, 0);
    far.zoom(-100, false, 800, 450, 1600, 900, false, { x: 0, y: 0, z: 998.95 });
    assert.ok(far.getPosition().z > 998.95, `visible wall at 1.05 m was crossed in one notch (z=${far.getPosition().z})`);

    const nearWallCam = camera();
    nearWallCam.setPosition(0, 0, 2.0105);
    nearWallCam.setTarget(0, 0, 0);
    const nearWall = { x: 0, y: 0, z: 2 };
    nearWallCam.zoom(-100, false, 400, 300, W, H, false, nearWall);
    assert.ok(nearWallCam.getPosition().z > nearWall.z, `visible 10.5 mm wall was crossed in one notch (z=${nearWallCam.getPosition().z})`);
    assert.ok(nearWallCam.getDistance() >= 0.05 - 1e-6, `near wall collapsed target distance (${nearWallCam.getDistance()})`);

    // Helper: bring camera to 0.30 detent pressure at standoff against wall (z=2).
    const wall = { x: 0, y: 0, z: WALL_Z };
    const atDetent = () => {
      const c = camera();
      c.setPosition(0, 0, WALL_Z + 0.02);
      c.setTarget(0, 0, 0);
      for (let i = 0; i < 3; i++) c.zoom(-100, false, undefined, undefined, undefined, undefined, false, wall);
      return c;
    };

    // Unrelated 10.5 mm hit 20 cm from detent anchor must start a fresh detent (never reusing
    // old pressure or falling back to plain dolly to cross the surface).
    const cNear = atDetent();
    const fresh = camera();
    const p0 = cNear.getPosition(), t0 = cNear.getTarget();
    fresh.setPosition(p0.x, p0.y, p0.z);
    fresh.setTarget(t0.x, t0.y, t0.z);
    const stray = { x: 0.2, y: 0, z: p0.z - 0.0105 };
    cNear.zoom(-100, false, undefined, undefined, undefined, undefined, false, stray);
    fresh.zoom(-100, false, undefined, undefined, undefined, undefined, false, stray);
    assert.deepEqual(cNear.getPosition(), fresh.getPosition(), 'unrelated near hit must behave identically to fresh tracker');
    assert.ok(cNear.getPosition().z > stray.z, `unrelated near hit must hold in front instead of plain-dolly crossing (z=${cNear.getPosition().z})`);

    // Roll-only animateToWithUp(duration=0) invalidates detent pressure (1 more notch holds, does not cross).
    const cRoll = atDetent();
    await cRoll.animateToWithUp(cRoll.getPosition(), cRoll.getTarget(), { x: 1, y: 0, z: 0 }, 0);
    cRoll.zoom(-100, false, undefined, undefined, undefined, undefined, false, wall);
    assert.ok(cRoll.getPosition().z > wall.z, 'roll-only animateToWithUp must reset detent pressure');

    // Rejected fitToBounds (inverted) and rejected setRotation (NaN) must preserve detent pressure (next notch crosses).
    const cFit = atDetent();
    cFit.fitToBounds({ x: 5, y: 5, z: 5 }, { x: 1, y: 1, z: 1 });
    cFit.zoom(-100, false, undefined, undefined, undefined, undefined, false, wall);
    assert.ok(cFit.getPosition().z < wall.z, 'rejected fitToBounds must preserve detent pressure');

    const cRot = atDetent();
    cRot.setRotation(Number.NaN, 0);
    cRot.zoom(-100, false, undefined, undefined, undefined, undefined, false, wall);
    assert.ok(cRot.getPosition().z < wall.z, 'rejected setRotation must preserve detent pressure');

    // Zero-delta zoom(0) is a true no-op and must preserve accumulated detent pressure (#13193).
    const cZero = atDetent();
    cZero.zoom(0);
    cZero.zoom(-100, false, undefined, undefined, undefined, undefined, false, wall);
    assert.ok(cZero.getPosition().z < wall.z, 'zoom(0) must preserve detent pressure');

    // Nearby face belonging to a different expressId or modelIndex must NOT inherit
    // accumulated detent pressure, whereas the same entity still breaks through (#13193).
    const atIdentifiedDetent = () => {
      const c = camera();
      c.setPosition(0, 0, WALL_Z + 0.02);
      c.setTarget(0, 0, 0);
      const faceA = { x: 0, y: 0, z: WALL_Z, expressId: 10, modelIndex: 0 };
      for (let i = 0; i < 3; i++) c.zoom(-100, false, undefined, undefined, undefined, undefined, false, faceA);
      return c;
    };
    for (const [label, otherFace] of [
      ['different expressId (15 mm ahead)', { x: 0, y: 0, z: 2.005, expressId: 20, modelIndex: 0 }],
      ['different expressId (10 mm near hit)', { x: 0, y: 0, z: 2.01, expressId: 20, modelIndex: 0 }],
      ['different expressId (8 mm sub-near hit)', { x: 0, y: 0, z: 2.012, expressId: 20, modelIndex: 0 }],
      ['different modelIndex', { x: 0, y: 0, z: 2.005, expressId: 10, modelIndex: 1 }],
      ['omitted modelIndex vs modelIndex 0', { x: 0, y: 0, z: 2.005, expressId: 10 }],
      ['unidentified nearby face', { x: 0, y: 0, z: 2.005 }],
    ] as const) {
      const cOther = atIdentifiedDetent();
      cOther.zoom(-100, false, undefined, undefined, undefined, undefined, false, otherFace);
      assert.ok(cOther.getPosition().z > otherFace.z, `${label} nearby face must hold at fresh detent without crossing (z=${cOther.getPosition().z})`);
    }
    // Symmetric check: pressure accumulated with omitted modelIndex must not transfer to modelIndex: 0 (#13193).
    const cOmittedModel = camera();
    cOmittedModel.setPosition(0, 0, WALL_Z + 0.02);
    cOmittedModel.setTarget(0, 0, 0);
    for (let i = 0; i < 3; i++) cOmittedModel.zoom(-100, false, undefined, undefined, undefined, undefined, false, { x: 0, y: 0, z: WALL_Z, expressId: 7 });
    cOmittedModel.zoom(-100, false, undefined, undefined, undefined, undefined, false, { x: 0, y: 0, z: 2.005, expressId: 7, modelIndex: 0 });
    assert.ok(cOmittedModel.getPosition().z > 2.005, `omitted modelIndex must not merge with modelIndex 0 (z=${cOmittedModel.getPosition().z})`);
    const cSame = atIdentifiedDetent();
    cSame.zoom(-100, false, undefined, undefined, undefined, undefined, false, { x: 0, y: 0, z: 2.005, expressId: 10, modelIndex: 0 });
    assert.ok(cSame.getPosition().z < 2.005, `same entity nearby face should still break detent (z=${cSame.getPosition().z})`);

    // Distinct unidentified face 1 cm closer (z=2.01 vs z=2.00) must NOT inherit pressure,
    // while lateral touch-pinch jitter (±5 mm in X/Y on the same z=2 wall) and repeated
    // hits on the same unidentified face still accumulate pressure and push through (#13193).
    const cUnidDistinct = atDetent();
    cUnidDistinct.zoom(-100, false, undefined, undefined, undefined, undefined, false, { x: 0, y: 0, z: 2.01 });
    assert.ok(cUnidDistinct.getPosition().z > 2.01, `distinct unidentified face at z=2.01 inherited detent pressure (z=${cUnidDistinct.getPosition().z})`);
    const cUnidLateral = camera();
    cUnidLateral.setPosition(0, 0, WALL_Z + 0.02);
    cUnidLateral.setTarget(0, 0, 0);
    for (const hit of [
      { x: 0.0, y: 0.0, z: WALL_Z },
      { x: 0.005, y: -0.004, z: WALL_Z },
      { x: -0.004, y: 0.005, z: WALL_Z },
      { x: 0.003, y: 0.002, z: WALL_Z },
    ]) {
      cUnidLateral.zoom(-100, false, undefined, undefined, undefined, undefined, false, hit);
    }
    assert.ok(cUnidLateral.getPosition().z < WALL_Z, `lateral pinch jitter on same xyz-only wall should still push through (z=${cUnidLateral.getPosition().z})`);
    const cUnidSame = atDetent();
    cUnidSame.zoom(-100, false, undefined, undefined, undefined, undefined, false, wall);
    assert.ok(cUnidSame.getPosition().z < wall.z, `same unidentified face at z=2 should still break detent (z=${cUnidSame.getPosition().z})`);

    // Crossing an unidentified face must NOT grant wall-exit grace to an unrelated
    // unidentified back-facing surface behind it (#13193).
    const cUnidCross = atDetent();
    cUnidCross.setSceneBounds({ min: { x: -10, y: 0, z: -10 }, max: { x: 10, y: 10, z: 10 } });
    cUnidCross.setPosition(0, 0, 2.06);
    cUnidCross.setTarget(0, 0, 0);
    const unidEntry = { x: 0, y: 0, z: 2, normal: { x: 0, y: 0, z: 1 } };
    for (let i = 0; i < 4; i++) cUnidCross.zoom(-100, false, undefined, undefined, undefined, undefined, false, unidEntry);
    assert.ok(cUnidCross.getPosition().z < 2, `expected crossing unidentified entry face (z=${cUnidCross.getPosition().z})`);
    const unidBackCol = { x: 0, y: 0, z: 1.75, normal: { x: 0, y: 0, z: -1 } };
    cUnidCross.zoom(-100, false, undefined, undefined, undefined, undefined, false, unidBackCol);
    assert.ok(cUnidCross.getPosition().z > unidBackCol.z, `unidentified back-facing column behind unidentified face must not inherit exit grace (z=${cUnidCross.getPosition().z})`);

    // Switching projection mode (perspective -> orthographic -> perspective) or changing
    // aspect / FOV / lens shift / orthoSize / interaction mode without moving pose must reset detent pressure (#13193).
    for (const [label, mutate] of [
      ['projection round-trip', (c: Camera) => { c.setProjectionMode('orthographic'); c.setProjectionMode('perspective'); }],
      ['toggleProjectionMode round-trip', (c: Camera) => { c.toggleProjectionMode(); c.toggleProjectionMode(); }],
      ['setAspect resize', (c: Camera) => { c.setAspect(16 / 9); }],
      ['setAspect round-trip', (c: Camera) => { c.setAspect(16 / 9); c.setAspect(W / H); }],
      ['setFOV change', (c: Camera) => { c.setFOV(Math.PI / 3); }],
      ['setLensShift change', (c: Camera) => { c.setLensShift(0.1, 0); }],
      ['setOrthoSize change', (c: Camera) => { c.setOrthoSize(25); }],
      ['setInteractionMode round-trip', (c: Camera) => { c.setInteractionMode('orbit'); c.setInteractionMode('all'); }],
    ] as const) {
      const cm = atDetent();
      mutate(cm);
      cm.zoom(-100, false, undefined, undefined, undefined, undefined, false, wall);
      assert.ok(cm.getPosition().z > wall.z, `${label} must reset detent pressure (z=${cm.getPosition().z})`);
    }
    // Redundant or rejected setAspect must preserve detent pressure (#6882, #13193).
    const cSameAspect = atDetent();
    cSameAspect.setAspect(W / H);
    cSameAspect.setAspect(Number.NaN);
    cSameAspect.zoom(-100, false, undefined, undefined, undefined, undefined, false, wall);
    assert.ok(cSameAspect.getPosition().z < wall.z, 'redundant/rejected setAspect must preserve detent pressure');

    // Large-scale entry traversal stops right past the entry face for a fresh pick,
    // then exits the wall without skipping a distinct column behind it (#13193).
    const half = 100 / Math.sqrt(3);
    const large = new Camera();
    large.setAspect(W / H);
    large.setSceneBounds({ min: { x: -half, y: -half, z: -half }, max: { x: half, y: half, z: half } });
    large.setPosition(0, 0, 10.25);
    large.setTarget(0, 0, 0);
    const largeEntry = { x: 0, y: 0, z: 10, expressId: 1, normal: { x: 0, y: 0, z: 1 } };
    const largeExit = { x: 0, y: 0, z: 9.7, expressId: 1, normal: { x: 0, y: 0, z: -1 } };
    const largeCol = { x: 0, y: 0, z: 9.5, expressId: 2, normal: { x: 0, y: 0, z: 1 } };
    for (let i = 0; i < 3; i++) large.zoom(-100, false, undefined, undefined, undefined, undefined, false, largeEntry);
    assert.equal(large.getPosition().z, 10.25, '3 notches hold at 0.25 m standoff');
    large.zoom(-100, false, undefined, undefined, undefined, undefined, false, largeEntry);
    const zAfterEntry = large.getPosition().z;
    assert.ok(zAfterEntry < 10 && zAfterEntry > 9.7, `entry traversal must stop inside wall before re-pick (z=${zAfterEntry})`);
    large.zoom(-100, false, undefined, undefined, undefined, undefined, false, largeExit);
    const zAfterExit = large.getPosition().z;
    assert.ok(zAfterExit < 9.7 && zAfterExit > 9.5, `exit traversal must clear exit face without skipping column (z=${zAfterExit})`);
    large.zoom(-100, false, undefined, undefined, undefined, undefined, false, largeCol);
    assert.ok(large.getPosition().z > 9.5, `distinct column behind exit face must stop camera (z=${large.getPosition().z})`);
  });
});
