/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Quantitative zoom unstickability, cursor-anchor fidelity, interior push-through,
 * double-sided wall grace, smoother slice invariance, and 10,000-sequence
 * adversarial fuzz suite. Imports only main entry points for revert-oracle compliance.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Camera } from './camera.js';
import { viewBasis } from './math.js';
import { MAX_RTE_SOURCE_ABS_METRES } from './relative-to-eye.js';
import type { Vec3 } from './types.js';

const W = 1280;
const H = 720;

const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (v: Vec3): number => Math.hypot(v.x, v.y, v.z);

function cameraBasis(camera: Camera) {
  const b = viewBasis(camera.getPosition(), camera.getTarget(), camera.getUp());
  return { right: b.right, up: b.up, forward: b.forward };
}

function finishPreset(camera: Camera, view: 'top' | 'bottom' | 'front' | 'right', bounds?: { min: Vec3; max: Vec3 }): void {
  const originalNow = Date.now;
  const hadRaf = Object.prototype.hasOwnProperty.call(globalThis, 'requestAnimationFrame');
  const originalRaf = Reflect.get(globalThis, 'requestAnimationFrame');
  let now = 10_000;
  Date.now = () => now;
  Reflect.set(globalThis, 'requestAnimationFrame', () => 0);
  try {
    camera.setPresetView(view, bounds);
    now += 1_000;
    camera.update(0);
  } finally {
    Date.now = originalNow;
    if (hadRaf) Reflect.set(globalThis, 'requestAnimationFrame', originalRaf);
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('Zoom unstickability, cursor anchor, push-through, and 10,000-sequence adversarial fuzz', () => {
  it('approaches a facade within <= 1.5 px cursor anchor, pushes through on continued scroll-in, and recovers in <= 25 notches', () => {
    const sceneBounds = { min: { x: -10, y: 0, z: -10 }, max: { x: 10, y: 10, z: 10 } };
    const sceneRadius = len(sub(sceneBounds.max, sceneBounds.min)) / 2;
    const camera = new Camera();
    camera.setAspect(W / H);
    camera.setSceneBounds(sceneBounds);
    camera.setPosition(0, 4, 25);
    camera.setTarget(0, 4, 0);

    const wallZ = 10;
    const hit: Vec3 = { x: 1.5, y: 4.5, z: wallZ };
    const cursor0 = camera.projectToScreen(hit, W, H)!;
    assert.ok(cursor0, 'wall hit starts on screen');

    let maxAnchorDriftPx = 0;
    let passedThroughAtNotch = -1;
    let minTargetDepth = Infinity;

    for (let i = 0; i < 120; i++) {
      const inFront = camera.getPosition().z > wallZ;
      camera.zoom(-100, false, cursor0.x, cursor0.y, W, H, false, inFront ? hit : undefined);
      const afterPos = camera.getPosition();
      minTargetDepth = Math.min(minTargetDepth, camera.getDistance());
      if (inFront && afterPos.z > wallZ + 0.05) {
        const s = camera.projectToScreen(hit, W, H);
        if (s) maxAnchorDriftPx = Math.max(maxAnchorDriftPx, Math.hypot(s.x - cursor0.x, s.y - cursor0.y));
      }
      if (passedThroughAtNotch === -1 && afterPos.z < wallZ) passedThroughAtNotch = i;
    }

    assert.ok(maxAnchorDriftPx <= 1.5, `cursor anchor drifted ${maxAnchorDriftPx} px > 1.5 px`);
    assert.ok(passedThroughAtNotch > 5 && passedThroughAtNotch < 120, `push-through at notch ${passedThroughAtNotch}`);
    assert.ok(minTargetDepth >= 0.05, `target depth collapsed (${minTargetDepth} m)`);

    const closePos = camera.getPosition();
    let recoveredNotch = -1;
    for (let i = 1; i <= 25; i++) {
      camera.zoom(100, false, W / 2, H / 2, W, H);
      if (camera.getDistance() >= 0.5 * sceneRadius && len(sub(camera.getPosition(), closePos)) >= 0.4 * sceneRadius) {
        recoveredNotch = i;
        break;
      }
    }
    assert.ok(recoveredNotch !== -1, `failed <=25-notch recovery (dist=${camera.getDistance()})`);
  });

  it('near-pixel surfaceProbe hit does not collapse target onto near plane or lock zoom', () => {
    const sceneBounds = { min: { x: -15, y: 0, z: -15 }, max: { x: 15, y: 12, z: 15 } };
    const sceneRadius = len(sub(sceneBounds.max, sceneBounds.min)) / 2;
    const camera = new Camera();
    camera.setAspect(W / H);
    camera.setSceneBounds(sceneBounds);
    camera.setPosition(0, 4, 20);
    camera.setTarget(0, 4, 0);

    const nearHit: Vec3 = { x: 0, y: 4, z: 19.985 };
    for (let i = 0; i < 10; i++) camera.zoom(-100, false, W / 2, H / 2, W, H, false, nearHit);
    assert.ok(camera.getDistance() >= 0.05, `near-plane hit collapsed distance to ${camera.getDistance()} m`);

    const startOut = camera.getPosition();
    for (let i = 0; i < 25; i++) camera.zoom(100, false, W / 2, H / 2, W, H);
    assert.ok(camera.getDistance() >= 0.5 * sceneRadius);
    assert.ok(len(sub(camera.getPosition(), startOut)) >= 0.4 * sceneRadius);
  });

  it('traverses a double-sided thick IFC wall in one detent, matches across smoother sub-slices on re-pick, and falls back from degenerate orbit bounds', () => {
    const sceneBounds = { min: { x: -15, y: 0, z: -15 }, max: { x: 15, y: 12, z: 15 } };
    const outerFace = 10, innerFace = 9.7, interiorWall = 2;
    const pickTwoFace = (zEye: number) => zEye > outerFace
      ? { x: 0, y: 4, z: outerFace, expressId: 1, normal: { x: 0, y: 0, z: 1 } }
      : zEye > innerFace
        ? { x: 0, y: 4, z: innerFace, expressId: 1, normal: { x: 0, y: 0, z: -1 } }
        : { x: 0, y: 4, z: interiorWall, expressId: 2, normal: { x: 0, y: 0, z: 1 } };

    // Compare slice sizes directly across the entry->exit two-face re-pick at equal delivered budget
    // (including a follow-up re-pick notch so 1-slice deferred residual budget reconciles identically).
    const runTwoFaceAtPressure = (subSlices: number) => {
      const c = new Camera();
      c.setAspect(W / H);
      c.setSceneBounds(sceneBounds);
      c.setPosition(0, 4, outerFace + 0.08);
      c.setTarget(0, 4, 0);
      // Load 0.34 pressure against outerFace, then deliver 0.02 across sub-slices + 0.01 re-pick notch
      // (staying strictly between entry and exit faces so exitClear clamping cannot mask slice drift).
      for (let i = 0; i < 3; i++) c.zoom(-100, false, W / 2, H / 2, W, H, false, pickTwoFace(c.getPosition().z));
      c.zoom(-40, false, W / 2, H / 2, W, H, false, pickTwoFace(c.getPosition().z));
      for (let i = 0; i < subSlices; i++) c.zoom(-20 / subSlices, false, W / 2, H / 2, W, H, false, pickTwoFace(c.getPosition().z));
      c.zoom(-10, false, W / 2, H / 2, W, H, false, pickTwoFace(c.getPosition().z));
      return c.getPosition().z;
    };
    const z1 = runTwoFaceAtPressure(1), z2 = runTwoFaceAtPressure(2), z4 = runTwoFaceAtPressure(4);
    assert.ok(z1 < outerFace - 0.1 && z1 > innerFace, `expected unclamped mid-wall travel (z1=${z1})`);
    assert.ok(Math.abs(z1 - z2) < 1e-6 && Math.abs(z1 - z4) < 1e-6, `two-face slice drift: ${z1} / ${z2} / ${z4}`);

    const c = new Camera();
    c.setAspect(W / H);
    c.setSceneBounds(sceneBounds);
    c.setPosition(0, 4, 15);
    c.setTarget(0, 4, 0);
    let crossedOuterAt = -1, crossedInnerAt = -1;
    for (let i = 0; i < 80; i++) {
      c.zoom(-100, false, W / 2, H / 2, W, H, false, pickTwoFace(c.getPosition().z));
      const zAfter = c.getPosition().z;
      if (crossedOuterAt === -1 && zAfter < outerFace) crossedOuterAt = i;
      if (crossedInnerAt === -1 && zAfter < innerFace) crossedInnerAt = i;
    }
    assert.ok(crossedOuterAt > 10, `must hold at outer facade (crossed at ${crossedOuterAt})`);
    assert.ok(crossedInnerAt !== -1 && crossedInnerAt - crossedOuterAt <= 2,
      `double-sided exit face must not trigger a second detent (outer=${crossedOuterAt}, inner=${crossedInnerAt})`);
    assert.ok(c.getPosition().z > interiorWall, `must stop cleanly before interior wall (z=${c.getPosition().z})`);

    // Point-sized orbitAnchorBounds must fall back to sceneBounds rather than unknown-scene scale.
    const deg = new Camera();
    deg.setAspect(W / H);
    deg.setSceneBounds({ min: { x: -100, y: 0, z: -100 }, max: { x: 100, y: 50, z: 100 } });
    deg.setOrbitAnchorBounds({ min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } });
    deg.setPosition(0, 10, 10);
    deg.setTarget(0, 10, 0);
    for (let i = 0; i < 120; i++) deg.zoom(-100, false, W / 2, H / 2, W, H);
    assert.ok(deg.getDistance() >= 0.49, `point-sized orbitAnchorBounds must fall back to sceneBounds floor (dist=${deg.getDistance()})`);
  });

  it('10,000 randomized adversarial gesture sequences: <= 25 notches always recover, 0 deadlocks, finite orthonormal matrices', () => {
    const rng = mulberry32(0xC0FFEE42);
    const SEQUENCES = 10_000;
    const scales = [
      { name: 'null-bounds', radius: 1.0, offset: 0, setBounds: false },
      { name: 'small', radius: 0.25, offset: 0, setBounds: true },
      { name: 'house', radius: 15, offset: 0, setBounds: true },
      { name: 'tower', radius: 150, offset: 0, setBounds: true },
      { name: 'campus', radius: 2000, offset: 0, setBounds: true },
      { name: 'georef-500km', radius: 25, offset: 500_000, setBounds: true },
      { name: 'georef-900Mm', radius: 50, offset: 900_000_000, setBounds: true },
    ] as const;

    let maxRecoveryNotches = 0, recoveryTrials = 0, recoveryFailures = 0, deadlockCount = 0, nonFiniteCount = 0;
    let worstSample = '';

    for (let seq = 0; seq < SEQUENCES; seq++) {
      const sc = scales[seq % scales.length]!;
      const R = sc.radius, ox = sc.offset, oy = sc.offset * 0.1, oz = -sc.offset * 0.5;
      const half = R / Math.sqrt(3);
      const bounds = { min: { x: ox - half, y: oy - half, z: oz - half }, max: { x: ox + half, y: oy + half, z: oz + half } };

      const camera = new Camera();
      camera.setAspect(W / H);
      if (sc.setBounds) { camera.setSceneBounds(bounds); camera.fitToBounds(bounds.min, bounds.max); }
      else { camera.setPosition(0, 0.8, 2.0); camera.setTarget(0, 0, 0); }

      const modeKind = Math.floor(seq / scales.length) % 5;
      const steps = modeKind === 0 ? 200 : 25 + Math.floor(rng() * 40);
      const wallPoint: Vec3 = { x: ox + (rng() - 0.5) * half, y: oy + (rng() - 0.5) * half, z: oz + (rng() - 0.5) * half };

      let stepCorrupt = false;
      for (let s = 0; s < steps; s++) {
        const roll = rng();
        if (modeKind === 0 || roll < 0.65) {
          let surf: Vec3 | undefined;
          if (rng() < 0.65) {
            if (rng() < 0.25) {
              const p = camera.getPosition(), b = cameraBasis(camera), dNear = 0.005 + rng() * 0.03;
              surf = { x: p.x + b.forward.x * dNear, y: p.y + b.forward.y * dNear, z: p.z + b.forward.z * dNear };
            } else surf = wallPoint;
          }
          camera.zoom(rng() < 0.15 ? -20 : -100, false, rng() * W, rng() * H, W, H, rng() < 0.1, surf);
        } else if (roll < 0.78) {
          camera.setOrbitCenter(rng() < 0.5 ? wallPoint : null);
          camera.orbit((rng() - 0.5) * 160, (rng() - 0.5) * 200);
        } else if (roll < 0.88) {
          camera.pan((rng() - 0.5) * 80, (rng() - 0.5) * 80);
        } else if (roll < 0.94) {
          camera.toggleProjectionMode();
        } else {
          const views = ['top', 'bottom', 'front', 'right'] as const;
          finishPreset(camera, views[Math.floor(rng() * views.length)]!, sc.setBounds ? bounds : undefined);
        }
        const vp = camera.getViewProjMatrix().m, b = cameraBasis(camera);
        if (!vp.every(Number.isFinite) || Math.abs(dot(b.right, b.up)) >= 1e-6 || b.up.y < -1e-6) {
          stepCorrupt = true;
          nonFiniteCount++;
          if (!worstSample) worstSample = `seq=${seq} step=${s} (${sc.name}): invalid matrix/basis`;
          break;
        }
      }
      if (stepCorrupt) continue;

      const isOrtho = camera.getProjectionMode() === 'orthographic';
      const startDist = camera.getDistance(), startOrtho = camera.getOrthoSize();
      if (!(isOrtho ? startOrtho < 0.5 * R : startDist < 0.5 * R)) continue;
      recoveryTrials++;

      const pos0 = camera.getPosition(), f0 = cameraBasis(camera).forward;
      const requiredAxial = Math.max(0, 0.5 * R - startDist) - 1e-3;
      let notches = 0, recovered = false, stuckSteps = 0;
      for (let n = 1; n <= 25; n++) {
        notches = n;
        const prevDist = camera.getDistance(), prevOrtho = camera.getOrthoSize(), prevPos = camera.getPosition();
        camera.zoom(100, false, W / 2, H / 2, W, H);
        const nowDist = camera.getDistance(), nowOrtho = camera.getOrthoSize(), nowPos = camera.getPosition();
        if (isOrtho) {
          if (nowOrtho <= prevOrtho + 1e-9) stuckSteps++;
          if (nowOrtho >= 0.5 * R) { recovered = true; break; }
        } else {
          const maxCoord = Math.max(Math.abs(nowPos.x), Math.abs(nowPos.y), Math.abs(nowPos.z),
            Math.abs(camera.getTarget().x), Math.abs(camera.getTarget().y), Math.abs(camera.getTarget().z));
          if (maxCoord < MAX_RTE_SOURCE_ABS_METRES * 0.95 && len(sub(nowPos, prevPos)) < Math.min(1e-3, R * 1e-4) && nowDist <= prevDist + 1e-9) stuckSteps++;
          if (nowDist >= 0.5 * R && -dot(sub(nowPos, pos0), f0) >= requiredAxial) { recovered = true; break; }
        }
      }
      if (stuckSteps > 0) deadlockCount++;
      if (recovered) maxRecoveryNotches = Math.max(maxRecoveryNotches, notches);
      else {
        recoveryFailures++;
        if (!worstSample) worstSample = `seq=${seq} (${sc.name}, ${isOrtho ? 'ortho' : 'persp'}, startDist=${startDist.toExponential(2)}, endDist=${camera.getDistance().toExponential(2)})`;
      }
    }

    if (process.env.CAMERA_TELEMETRY_REPORT === '1') {
      console.log('[TELEMETRY:fuzz-10k]', JSON.stringify({ sequences: SEQUENCES, recoveryTrials, maxRecoveryNotches, recoveryFailures, deadlockCount, nonFiniteCount, worstSample }));
    }
    assert.ok(recoveryTrials >= 2000, `too few recovery trials exercised (${recoveryTrials}/${SEQUENCES})`);
    assert.equal(nonFiniteCount, 0, `non-finite/non-orthonormal poses: ${nonFiniteCount} (${worstSample})`);
    assert.equal(deadlockCount, 0, `deadlocked sequences: ${deadlockCount} (${worstSample})`);
    assert.equal(recoveryFailures, 0, `recovery failures: ${recoveryFailures}/${SEQUENCES} (${worstSample})`);
    assert.ok(maxRecoveryNotches <= 25, `maxRecoveryNotches=${maxRecoveryNotches}`);
  });
});
