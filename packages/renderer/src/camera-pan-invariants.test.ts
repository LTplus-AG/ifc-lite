/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Quantitative invariants for 1:1 cursor-locked adaptive surface panning across
 * perspective scales (0.2 m / 15 m / 500 m), orthographic scales (0.2 m / 50 m),
 * FOV / aspect / lens-shift / rolled-up / plan-view / georeferenced poses,
 * scale-invariant pan inertia, empty-sky & near-plane guards, `#7493` RTE
 * envelope safety, `#2441` malformed inputs, and 5,000-sequence adversarial fuzz.
 * Imports only main entry points for revert-oracle compliance.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Camera } from './camera.js';
import { viewBasis } from './math.js';
import { MAX_RTE_SOURCE_ABS_METRES as LIMIT } from './relative-to-eye.js';
import type { Vec3 } from './types.js';

const W = 1280;
const H = 720;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function measureScreenDrift(
  camera: Camera, surfacePoint: Vec3, dx: number, dy: number, width = W, height = H, steps = 1,
): { driftPx: number; speedRatio: number } {
  const s0 = camera.projectToScreen(surfacePoint, width, height);
  assert.ok(s0, 'grabbed surface point must project on screen before pan');
  for (let i = 0; i < steps; i++) {
    camera.pan(dx / steps, dy / steps, false, { canvasWidth: width, canvasHeight: height, surfacePoint });
  }
  const s1 = camera.projectToScreen(surfacePoint, width, height);
  assert.ok(s1, 'grabbed surface point must remain projectable after pan');
  const actualDx = s1.x - s0.x, actualDy = s1.y - s0.y;
  return { driftPx: Math.hypot(actualDx - dx, actualDy - dy), speedRatio: Math.hypot(actualDx, actualDy) / (Math.hypot(dx, dy) || 1) };
}

function finishPreset(camera: Camera, view: 'top' | 'bottom', bounds: { min: Vec3; max: Vec3 }): void {
  const originalNow = Date.now;
  const hadRaf = Object.prototype.hasOwnProperty.call(globalThis, 'requestAnimationFrame');
  const originalRaf = Reflect.get(globalThis, 'requestAnimationFrame');
  let now = 10_000;
  Date.now = () => now;
  Reflect.set(globalThis, 'requestAnimationFrame', () => 0);
  try { camera.setPresetView(view, bounds); now += 1_000; camera.update(0); }
  finally {
    Date.now = originalNow;
    if (hadRaf) Reflect.set(globalThis, 'requestAnimationFrame', originalRaf);
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  }
}

describe('Adaptive 1:1 surface panning invariants', () => {
  it('locks grabbed surface <= 0.5 px across 0.2 m / 15 m / 500 m perspective, FOVs, viewports, lens shift, and rolled up', () => {
    const cases: Array<{ name: string; w?: number; h?: number; setup: (c: Camera) => void; surfacePoint: Vec3; dx: number; dy: number; steps?: number }> = [
      { name: 'close-up 0.2 m (target 0.5 m floor)', setup: (c) => { c.setPosition(0, 0, 0.5); c.setTarget(0, 0, 0); }, surfacePoint: { x: 0.02, y: 0.01, z: 0.3 }, dx: 120, dy: -60, steps: 10 },
      { name: 'close-up 0.2 m (target 15 m deep)', setup: (c) => { c.setPosition(0, 0, 15); c.setTarget(0, 0, 0); }, surfacePoint: { x: 0.03, y: -0.02, z: 14.8 }, dx: 140, dy: -75, steps: 12 },
      { name: 'mid 15 m off-center corner', setup: (c) => { c.setPosition(8, 6, 15); c.setTarget(0, 2, 0); }, surfacePoint: { x: 2.5, y: 3.1, z: 2.0 }, dx: -180, dy: 95, steps: 8 },
      { name: 'far 500 m campus scale', setup: (c) => { c.setPosition(0, 120, 500); c.setTarget(0, 0, 0); }, surfacePoint: { x: 40, y: 15, z: 10 }, dx: 160, dy: -80, steps: 6 },
      { name: 'telephoto FOV 20 deg at 15 m', setup: (c) => { c.setFOV((20 * Math.PI) / 180); c.setPosition(0, 0, 15); c.setTarget(0, 0, 0); }, surfacePoint: { x: 0.4, y: -0.3, z: 0 }, dx: 100, dy: 80 },
      { name: 'wide FOV 75 deg portrait phone', w: 390, h: 844, setup: (c) => { c.setFOV((75 * Math.PI) / 180); c.setPosition(0, 2, 12); c.setTarget(0, 2, 0); }, surfacePoint: { x: -0.8, y: 1.5, z: 3.0 }, dx: 70, dy: -110, steps: 5 },
      { name: 'two-point architectural lens shift (#8688)', setup: (c) => { c.setLensShift(0.2, -0.35); c.setPosition(0, 4, 18); c.setTarget(0, 4, 0); }, surfacePoint: { x: 1.2, y: 5.0, z: 6.0 }, dx: 130, dy: -90, steps: 4 },
      { name: 'rolled BCF camera.up', setup: (c) => { c.setPosition(0, 0, 15); c.setTarget(0, 0, 0); c.setUp(0.6, 0.8, 0); }, surfacePoint: { x: 1.0, y: 0.5, z: 5.0 }, dx: 110, dy: -55, steps: 5 },
      { name: 'georeferenced 900 Mm close-up 0.2 m', setup: (c) => { const o = 900_000_000; c.setPosition(o, o, o + 15); c.setTarget(o, o, o); }, surfacePoint: { x: 900_000_000.02, y: 900_000_000.01, z: 900_000_014.8 }, dx: 120, dy: -60, steps: 6 },
    ];
    for (const tc of cases) {
      const w = tc.w ?? W, h = tc.h ?? H;
      const camera = new Camera();
      camera.setAspect(w / h);
      tc.setup(camera);
      const { driftPx, speedRatio } = measureScreenDrift(camera, tc.surfacePoint, tc.dx, tc.dy, w, h, tc.steps ?? 1);
      assert.ok(driftPx <= 0.5, `${tc.name}: drift ${driftPx.toFixed(4)} px > 0.5 px (ratio=${speedRatio.toFixed(4)})`);
    }
  });

  it('locks orthographic pan <= 0.5 px at orthoSize 0.2 m and 50 m independent of camera distance, including zero-tilt plans (#9501)', () => {
    for (const orthoSize of [0.2, 5, 50]) {
      for (const dist of [10, 50, 500]) {
        const camera = new Camera();
        camera.setAspect(W / H);
        camera.setPosition(0, 0, dist); camera.setTarget(0, 0, 0);
        camera.setProjectionMode('orthographic'); camera.setOrthoSize(orthoSize);
        const { driftPx } = measureScreenDrift(camera, { x: orthoSize * 0.1, y: -orthoSize * 0.05, z: 0 }, 120, -60, W, H, 6);
        assert.ok(driftPx <= 0.5, `orthoSize=${orthoSize} dist=${dist}: drift=${driftPx}`);
      }
    }
    const orthoNear = new Camera();
    orthoNear.setPosition(0, 0, 50); orthoNear.setTarget(0, 0, 0);
    orthoNear.setProjectionMode('orthographic'); orthoNear.setOrthoSize(0.2);
    const p0 = orthoNear.getPosition();
    orthoNear.pan(20, 0);
    const movedNear = Math.hypot(orthoNear.getPosition().x - p0.x, orthoNear.getPosition().y - p0.y, orthoNear.getPosition().z - p0.z);
    assert.ok(movedNear < 0.05, `legacy ortho close-up pan must scale with orthoSize (0.2 m), moved ${movedNear} m`);

    const bounds = { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 4, z: 5 } };
    for (const view of ['top', 'bottom'] as const) {
      const camera = new Camera();
      camera.setAspect(W / H); camera.setSceneBounds(bounds);
      camera.setProjectionMode('orthographic'); camera.setOrthoSize(2.0);
      finishPreset(camera, view, bounds);
      const { driftPx } = measureScreenDrift(camera, { x: 0.5, y: 1.0, z: -0.3 }, 90, -45, W, H, 4);
      const tilt = Math.hypot(camera.getPosition().x - camera.getTarget().x, camera.getPosition().z - camera.getTarget().z);
      assert.ok(driftPx <= 0.5, `plan ${view} pan drifted ${driftPx} px`);
      assert.ok(tilt < 1e-9, `plan ${view} tilted after pan (${tilt})`);
    }
  });

  it('bounds empty-sky fallback by scene scale and rejects near-plane / behind-eye / malformed surface options safely', () => {
    const bounds = { min: { x: -10, y: 0, z: -10 }, max: { x: 10, y: 10, z: 10 } };
    const camera = new Camera();
    camera.setAspect(W / H); camera.setSceneBounds(bounds);
    camera.setPosition(0, 5, 12); camera.setTarget(0, 5, -488);
    const before = camera.getPosition();
    camera.pan(100, 0, false, { canvasWidth: W, canvasHeight: H });
    const moved = Math.abs(camera.getPosition().x - before.x);
    assert.ok(moved > 0.5 && moved < 6, `empty-sky fallback must stay bounded to scene depth, moved ${moved} m`);

    const deg = new Camera();
    deg.setAspect(W / H); deg.setSceneBounds(bounds);
    deg.setOrbitAnchorBounds({ min: { x: 0, y: 5, z: -200 }, max: { x: 0, y: 5, z: -200 } });
    deg.setPosition(0, 5, 12); deg.setTarget(0, 5, -488);
    deg.pan(100, 0, false, { canvasWidth: W, canvasHeight: H });
    assert.ok(Math.abs(Math.abs(deg.getPosition().x) - moved) < 1e-6, 'point-sized orbitAnchorBounds must fall back to sceneBounds');

    const refCam = new Camera();
    refCam.setAspect(W / H); refCam.setPosition(0, 5, 12); refCam.setTarget(0, 5, 0);
    refCam.pan(60, -30, false, { canvasWidth: W, canvasHeight: H });
    const refPos = refCam.getPosition();

    const rejectedSurfaceOpts = [
      { canvasWidth: W, canvasHeight: H, surfacePoint: { x: 0, y: 5, z: 11.999 } },
      { canvasWidth: W, canvasHeight: H, surfacePoint: { x: 0, y: 5, z: 20 } },
      { canvasWidth: W, canvasHeight: H, surfacePoint: { x: Number.NaN, y: 0, z: 0 } },
    ];
    for (const opts of rejectedSurfaceOpts) {
      const c = new Camera();
      c.setAspect(W / H); c.setPosition(0, 5, 12); c.setTarget(0, 5, 0);
      c.pan(60, -30, false, opts);
      const p1 = c.getPosition();
      assert.ok(Math.hypot(p1.x - refPos.x, p1.y - refPos.y, p1.z - refPos.z) < 1e-9, `must fall back to dist depth for ${JSON.stringify(opts)}`);
    }
    const badExtents = new Camera();
    badExtents.setAspect(W / H); badExtents.setPosition(0, 5, 12); badExtents.setTarget(0, 5, 0);
    badExtents.pan(60, -30, false, { canvasWidth: Number.NaN, canvasHeight: -5, depth: Number.POSITIVE_INFINITY });
    const pBad = badExtents.getPosition();
    assert.ok([pBad.x, pBad.y, pBad.z].every(Number.isFinite) && pBad.x < -0.1 && pBad.y < 4.9, 'malformed extents/depth must pan safely in drag direction');
  });

  it('keeps pan inertia continuous and scale-invariant across 0.2 m / 15 m / 500 m and orthographic modes', () => {
    const measureCoastPx = (setup: (c: Camera) => void, surfacePoint: Vec3): number => {
      const c = new Camera();
      c.setAspect(W / H); setup(c);
      c.pan(40, 0, true, { canvasWidth: W, canvasHeight: H, surfacePoint });
      const sRelease = c.projectToScreen(surfacePoint, W, H)!;
      assert.ok(sRelease, 'point visible at release');
      let ticks = 0;
      while (c.update(16.6667) && ticks < 300) ticks++;
      assert.ok(ticks > 5 && ticks < 200, `inertia should coast smoothly and settle (ticks=${ticks})`);
      const sEnd = c.projectToScreen(surfacePoint, W, H)!;
      assert.ok(sEnd, 'point visible after inertia coast');
      return sEnd.x - sRelease.x;
    };
    const midPx = measureCoastPx((c) => { c.setPosition(0, 0, 15); c.setTarget(0, 0, 0); }, { x: 0, y: 0, z: 0 });
    const samples: Array<[string, number]> = [
      ['persp-0.2m', measureCoastPx((c) => { c.setPosition(0, 0, 15); c.setTarget(0, 0, 0); }, { x: 0, y: 0, z: 14.8 })],
      ['persp-15m', midPx],
      ['persp-500m', measureCoastPx((c) => { c.setPosition(0, 0, 500); c.setTarget(0, 0, 0); }, { x: 0, y: 0, z: 0 })],
      ['ortho-0.2m', measureCoastPx((c) => { c.setPosition(0, 0, 50); c.setTarget(0, 0, 0); c.setProjectionMode('orthographic'); c.setOrthoSize(0.2); }, { x: 0, y: 0, z: 0 })],
      ['ortho-50m', measureCoastPx((c) => { c.setPosition(0, 0, 50); c.setTarget(0, 0, 0); c.setProjectionMode('orthographic'); c.setOrthoSize(50); }, { x: 0, y: 0, z: 0 })],
    ];
    for (const [label, px] of samples) {
      assert.ok(px > 20 && px < 80, `${label} inertia coast ${px.toFixed(2)} px out of range`);
      assert.ok(Math.abs(px - midPx) < 1.0, `${label} coast ${px.toFixed(2)} px diverged from mid ${midPx.toFixed(2)} px`);
    }
  });

  it('preserves #7493 RTE coordinate envelope atomically during pan and pan inertia, and permits recovery inward', () => {
    const camera = new Camera();
    camera.setAspect(W / H);
    camera.setPosition(LIMIT - 2, 0, 100); camera.setTarget(LIMIT - 2, 0, 0);
    camera.setOrbitCenter({ x: LIMIT - 2, y: 0, z: 0 });
    const before = { pos: camera.getPosition(), target: camera.getTarget() };
    camera.pan(-500, 0, true, { canvasWidth: W, canvasHeight: H });
    assert.deepEqual(camera.getPosition(), before.pos, 'out-of-envelope pan must leave position unchanged');
    assert.deepEqual(camera.getTarget(), before.target, 'out-of-envelope pan must leave target unchanged');
    assert.equal(camera.getRelativeToEyeFrame().isAvailable(), true, 'RTE frame stays available');
    assert.equal(camera.update(16), false, 'rejected pan must not seed inertia');

    camera.pan(200, 0, false, { canvasWidth: W, canvasHeight: H });
    assert.ok(camera.getPosition().x < before.pos.x, 'inward pan must still move');
    assert.equal(camera.getRelativeToEyeFrame().isAvailable(), true);

    // Pose well inside envelope (LIMIT - 20) with orbitCenter near boundary (LIMIT - 1):
    // a -50 px pan (~+6.9 m) keeps position/target inside LIMIT while pushing orbitCenter past LIMIT (#13195).
    const pivoted = new Camera();
    pivoted.setAspect(W / H);
    pivoted.setPosition(LIMIT - 20, 0, 100); pivoted.setTarget(LIMIT - 20, 0, 0);
    pivoted.setOrbitCenter({ x: LIMIT - 1, y: 0, z: 0 });
    const pBefore = { pos: pivoted.getPosition(), target: pivoted.getTarget() };
    pivoted.pan(-50, 0, true, { canvasWidth: W, canvasHeight: H });
    assert.deepEqual(pivoted.getPosition(), pBefore.pos, 'pan pushing orbitCenter past RTE limit must be refused');
    assert.deepEqual(pivoted.getTarget(), pBefore.target);
    assert.equal(pivoted.update(16), false, 'refused orbitCenter-boundary pan must not seed inertia');
    pivoted.setOrbitCenter(null);
    pivoted.pan(-50, 0, false, { canvasWidth: W, canvasHeight: H });
    const controlDx = pivoted.getPosition().x - pBefore.pos.x;
    assert.ok(controlDx > 1 && controlDx < 15, `control pan must stay inside LIMIT (dx=${controlDx.toFixed(2)} m)`);
    assert.ok(pivoted.getPosition().x < LIMIT, 'position stays strictly inside LIMIT without orbitCenter');
  });

  it('5,000 randomized adversarial pan/orbit/zoom/projection sequences: <= 0.5 px surface drift, 0 non-finite/RTE violations', () => {
    const rng = mulberry32(0xFA11C0DE);
    let maxDriftPx = 0, driftSamples = 0;
    for (let seq = 0; seq < 5_000; seq++) {
      const camera = new Camera();
      const w = 360 + Math.floor(rng() * 1600), h = 360 + Math.floor(rng() * 900);
      camera.setAspect(w / h);
      camera.setFOV(((20 + rng() * 65) * Math.PI) / 180);
      const radius = [0.25, 2, 15, 150, 500][seq % 5]!;
      const offset = seq % 7 === 0 ? 500_000 : seq % 11 === 0 ? 800_000_000 : 0;
      camera.setSceneBounds({ min: { x: offset - radius, y: -radius, z: -radius }, max: { x: offset + radius, y: radius, z: radius } });
      const dist = Math.max(0.2, radius * (0.3 + rng() * 3));
      camera.setPosition(offset + (rng() - 0.5) * dist, (rng() - 0.5) * dist * 0.5, dist);
      camera.setTarget(offset, 0, 0);
      if (rng() < 0.35) { camera.setProjectionMode('orthographic'); camera.setOrthoSize(0.2 + rng() * radius * 2); }
      if (rng() < 0.15) camera.setLensShift((rng() - 0.5) * 0.6, (rng() - 0.5) * 0.6);

      const b = viewBasis(camera.getPosition(), camera.getTarget(), camera.getUp());
      const p = camera.getPosition();
      const surfDepth = camera.getProjectionMode() === 'orthographic'
        ? dist : Math.max(camera.getDistance() * 0.002 + 0.05, 0.2 + rng() * Math.min(dist * 1.5, 500));
      const latMax = camera.getProjectionMode() === 'orthographic'
        ? camera.getOrthoSize() * 0.3 : surfDepth * Math.tan(camera.getFOV() * 0.5) * 0.3;
      const lx = (rng() - 0.5) * latMax, ly = (rng() - 0.5) * latMax;
      const surf: Vec3 = {
        x: p.x + b.forward.x * surfDepth + b.right.x * lx + b.up.x * ly,
        y: p.y + b.forward.y * surfDepth + b.right.y * lx + b.up.y * ly,
        z: p.z + b.forward.z * surfDepth + b.right.z * lx + b.up.z * ly,
      };
      const s0 = camera.projectToScreen(surf, w, h);
      const dx = (rng() - 0.5) * 160, dy = (rng() - 0.5) * 160;
      camera.pan(dx, dy, false, { canvasWidth: w, canvasHeight: h, surfacePoint: surf });
      const s1 = camera.projectToScreen(surf, w, h);

      assert.ok(camera.getViewProjMatrix().m.every(Number.isFinite), `seq=${seq}: non-finite viewProj`);
      assert.equal(camera.getRelativeToEyeFrame().isAvailable(), true, `seq=${seq}: RTE unavailable`);
      if (s0 && s1) {
        const drift = Math.hypot((s1.x - s0.x) - dx, (s1.y - s0.y) - dy);
        maxDriftPx = Math.max(maxDriftPx, drift); driftSamples++;
        assert.ok(drift <= 0.5, `seq=${seq}: drift=${drift} px`);
      }
    }
    assert.ok(driftSamples > 4_000, `expected >4000 valid projection samples, got ${driftSamples}`);
    assert.ok(maxDriftPx <= 0.5, `maxDriftPx=${maxDriftPx}`);
  });
});
