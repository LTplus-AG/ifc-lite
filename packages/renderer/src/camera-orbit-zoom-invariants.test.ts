/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Quantitative orbit zenith continuity + zoom unstickability invariant &
 * 10,000-sequence adversarial fuzz suite.
 *
 * Imports only public/main entry points so it runs unmodified against both
 * `main` (reproducing all 8 defect classes) and the fixed branch (proving
 * every hard target). Set `CAMERA_TELEMETRY_REPORT=1` to emit a JSON summary.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Camera } from './camera.js';
import { CAMERA_CONSTANTS as CC } from './constants.js';
import { viewBasis } from './math.js';
import { MAX_RTE_SOURCE_ABS_METRES } from './relative-to-eye.js';
import type { Vec3 } from './types.js';

const W = 1280;
const H = 720;

interface Basis3 {
  right: Vec3;
  up: Vec3;
  forward: Vec3;
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function len(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function cameraBasis(camera: Camera): Basis3 {
  const b = viewBasis(camera.getPosition(), camera.getTarget(), camera.getUp());
  return { right: b.right, up: b.up, forward: b.forward };
}

/**
 * Exact 3D rotation angle (radians) between two orthonormal camera bases,
 * plus the rotation axis expressed in `a`'s local frame (x=right, y=up, z=back).
 */
function basisDelta(a: Basis3, b: Basis3): { angleRad: number; localAxis: Vec3 } {
  const aCols: [Vec3, Vec3, Vec3] = [
    a.right,
    a.up,
    { x: -a.forward.x, y: -a.forward.y, z: -a.forward.z },
  ];
  const bCols: [Vec3, Vec3, Vec3] = [
    b.right,
    b.up,
    { x: -b.forward.x, y: -b.forward.y, z: -b.forward.z },
  ];
  // R = A^T * B
  const r = (i: number, j: number) => dot(aCols[i]!, bCols[j]!);
  const r00 = r(0, 0), r01 = r(0, 1), r02 = r(0, 2);
  const r10 = r(1, 0), r11 = r(1, 1), r12 = r(1, 2);
  const r20 = r(2, 0), r21 = r(2, 1), r22 = r(2, 2);
  const trace = r00 + r11 + r22;
  const angleRad = Math.acos(clamp((trace - 1) * 0.5, -1, 1));
  const sx = r21 - r12;
  const sy = r02 - r20;
  const sz = r10 - r01;
  const sLen = Math.hypot(sx, sy, sz);
  const localAxis = sLen > 1e-12
    ? { x: sx / sLen, y: sy / sLen, z: sz / sLen }
    : { x: 0, y: 0, z: 0 };
  return { angleRad, localAxis };
}

function wrapAngleDeg(delta: number): number {
  let d = ((delta + 180) % 360 + 360) % 360 - 180;
  if (d < -180) d += 360;
  return d;
}

function assertOrthonormalFinite(camera: Camera, label: string): void {
  const vp = camera.getViewProjMatrix().m;
  const p = camera.getProjMatrix().m;
  for (let i = 0; i < 16; i++) {
    assert.ok(Number.isFinite(vp[i]), `${label}: viewProj[${i}] is not finite`);
    assert.ok(Number.isFinite(p[i]), `${label}: proj[${i}] is not finite`);
  }
  const b = cameraBasis(camera);
  for (const [name, vec] of [['right', b.right], ['up', b.up], ['forward', b.forward]] as const) {
    assert.ok(Number.isFinite(vec.x) && Number.isFinite(vec.y) && Number.isFinite(vec.z), `${label}: ${name} non-finite`);
    assert.ok(Math.abs(len(vec) - 1) < 1e-6, `${label}: |${name}|=${len(vec)}`);
  }
  const dotRU = Math.abs(dot(b.right, b.up));
  const dotRF = Math.abs(dot(b.right, b.forward));
  const dotUF = Math.abs(dot(b.up, b.forward));
  assert.ok(dotRU < 1e-6, `${label}: |dot(right,up)|=${dotRU}`);
  assert.ok(dotRF < 1e-6, `${label}: |dot(right,forward)|=${dotRF}`);
  assert.ok(dotUF < 1e-6, `${label}: |dot(up,forward)|=${dotUF}`);
  // Horizon-locked Option B: camera never flips upside-down.
  assert.ok(b.up.y >= -1e-6, `${label}: camera flipped upside-down (screenUp.y=${b.up.y})`);
}

function finishPreset(camera: Camera, view: 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right', bounds?: { min: Vec3; max: Vec3 }, rotation?: number): void {
  const originalNow = Date.now;
  const hadRaf = Object.prototype.hasOwnProperty.call(globalThis, 'requestAnimationFrame');
  const originalRaf = Reflect.get(globalThis, 'requestAnimationFrame');
  let now = 10_000;
  Date.now = () => now;
  Reflect.set(globalThis, 'requestAnimationFrame', () => 0);
  try {
    camera.setPresetView(view, bounds, rotation);
    now += 1_000;
    camera.update(0);
  } finally {
    Date.now = originalNow;
    if (hadRaf) Reflect.set(globalThis, 'requestAnimationFrame', originalRaf);
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  }
}

/** Deterministic PRNG (Mulberry32). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface OrbitSweepMetrics {
  maxStepRatio: number;
  maxCrossAxisLeakage: number;
  maxPivotDriftPx: number;
  peakElevationDeg: number;
  minElevationDeg: number;
  zenithHorizLookNorm: number;
  nadirHorizLookNorm: number;
  planSpinElevationDriftDeg: number;
  planSpinTotalAngleDeg: number;
  nadirSpinElevationDriftDeg: number;
  nadirSpinTotalAngleDeg: number;
  zenithImmediateReversalDeg: number;
  nadirImmediateReversalDeg: number;
  maxViewCubeStepDeg: number;
  upsideDownFrames: number;
}

function measureOrbitSweep(opts: {
  initialAzimuthDeg: number;
  initialElevationDeg: number;
  pivot: Vec3 | null;
  projectionMode: 'perspective' | 'orthographic';
}): OrbitSweepMetrics {
  const camera = new Camera();
  camera.setAspect(W / H);
  camera.setSceneBounds({ min: { x: -15, y: 0, z: -15 }, max: { x: 15, y: 12, z: 15 } });
  camera.setTarget(0, 4, 0);
  camera.setPosition(0, 4, 30);
  camera.setRotation(opts.initialAzimuthDeg, opts.initialElevationDeg);
  if (opts.projectionMode === 'orthographic') {
    camera.setProjectionMode('orthographic');
  }
  if (opts.pivot) camera.setOrbitCenter(opts.pivot);

  const trackedPivot = opts.pivot ?? camera.getTarget();
  const s0 = camera.projectToScreen(trackedPivot, W, H);
  assert.ok(s0, 'tracked pivot must start on screen');

  let maxStepRatio = 0;
  let maxCrossAxisLeakage = 0;
  let maxPivotDriftPx = 0;
  let peakElevationDeg = -90;
  let minElevationDeg = 90;
  let maxViewCubeStepDeg = 0;
  let upsideDownFrames = 0;

  const stepAndMeasure = (dx: number, dy: number, checkVerticalAxis: boolean) => {
    const b0 = cameraBasis(camera);
    const rot0 = camera.getRotation();
    const expected = Math.hypot(dx, dy) * CC.ORBIT_SENSITIVITY;
    camera.orbit(dx, dy);
    assertOrthonormalFinite(camera, `orbit(${dx},${dy})`);
    const b1 = cameraBasis(camera);
    const rot1 = camera.getRotation();
    if (b1.up.y < -1e-6) upsideDownFrames++;
    peakElevationDeg = Math.max(peakElevationDeg, rot1.elevation);
    minElevationDeg = Math.min(minElevationDeg, rot1.elevation);

    const { angleRad, localAxis } = basisDelta(b0, b1);
    if (expected > 1e-9) {
      maxStepRatio = Math.max(maxStepRatio, angleRad / expected);
    }
    if (checkVerticalAxis && angleRad > 1e-4) {
      // Pure vertical drag must rotate around camera screenRight (local X = ±1).
      const leakage = Math.hypot(localAxis.y, localAxis.z);
      maxCrossAxisLeakage = Math.max(maxCrossAxisLeakage, leakage);
    }

    const s1 = camera.projectToScreen(trackedPivot, W, H);
    if (s1) {
      maxPivotDriftPx = Math.max(maxPivotDriftPx, Math.hypot(s1.x - s0.x, s1.y - s0.y));
    } else {
      maxPivotDriftPx = Infinity;
    }

    const expectedDeg = expected * (180 / Math.PI);
    const vcStep = Math.hypot(wrapAngleDeg(rot1.azimuth - rot0.azimuth), rot1.elevation - rot0.elevation);
    if (vcStep > expectedDeg * 1.1 + 0.05) {
      maxViewCubeStepDeg = Math.max(maxViewCubeStepDeg, vcStep);
    }
  };

  // Phase 1: drag vertically from initial elevation up through exact +90° zenith (with deliberate overshoot).
  for (let i = 0; i < 60; i++) stepAndMeasure(0, 4, true);
  const bAtZenith = cameraBasis(camera);
  const zenithHorizLookNorm = Math.hypot(bAtZenith.forward.x, bAtZenith.forward.z);

  // Phase 2: horizontal plan-spin at exact +90° zenith.
  let planSpinElevationDriftDeg = 0;
  let planSpinTotalAngleRad = 0;
  for (let i = 0; i < 40; i++) {
    const bPrev = cameraBasis(camera);
    stepAndMeasure(5, 0, false);
    const bNow = cameraBasis(camera);
    planSpinTotalAngleRad += basisDelta(bPrev, bNow).angleRad;
    planSpinElevationDriftDeg = Math.max(planSpinElevationDriftDeg, Math.abs(90 - camera.getRotation().elevation));
  }

  // Phase 3: tilt smoothly back down all the way through horizon to exact -90° nadir.
  const elevBeforeZenithLeave = camera.getRotation().elevation;
  stepAndMeasure(0, -4, true);
  const zenithImmediateReversalDeg = elevBeforeZenithLeave - camera.getRotation().elevation;
  for (let i = 1; i < 110; i++) stepAndMeasure(0, -4, true);
  const bAtNadir = cameraBasis(camera);
  const nadirHorizLookNorm = Math.hypot(bAtNadir.forward.x, bAtNadir.forward.z);

  // Phase 4: horizontal plan-spin at exact -90° nadir, then tilt back up immediately.
  let nadirSpinElevationDriftDeg = 0;
  let nadirSpinTotalAngleRad = 0;
  for (let i = 0; i < 20; i++) {
    const bPrev = cameraBasis(camera);
    stepAndMeasure(-5, 0, false);
    const bNow = cameraBasis(camera);
    nadirSpinTotalAngleRad += basisDelta(bPrev, bNow).angleRad;
    nadirSpinElevationDriftDeg = Math.max(nadirSpinElevationDriftDeg, Math.abs(-90 - camera.getRotation().elevation));
  }
  const elevBeforeNadirLeave = camera.getRotation().elevation;
  stepAndMeasure(0, 4, true);
  const nadirImmediateReversalDeg = camera.getRotation().elevation - elevBeforeNadirLeave;
  for (let i = 1; i < 30; i++) stepAndMeasure(0, 4, true);

  return {
    maxStepRatio,
    maxCrossAxisLeakage,
    maxPivotDriftPx,
    peakElevationDeg,
    minElevationDeg,
    zenithHorizLookNorm,
    nadirHorizLookNorm,
    planSpinElevationDriftDeg,
    planSpinTotalAngleDeg: (planSpinTotalAngleRad * 180) / Math.PI,
    nadirSpinElevationDriftDeg,
    nadirSpinTotalAngleDeg: (nadirSpinTotalAngleRad * 180) / Math.PI,
    zenithImmediateReversalDeg,
    nadirImmediateReversalDeg,
    maxViewCubeStepDeg,
    upsideDownFrames,
  };
}

describe('Orbit zenith continuity — Option B exact ±90° horizon-locked stop', () => {
  it('centered orbit: smooth horizon → exact +90° → plan-spin → exact -90° across azimuths', () => {
    const summary: Record<string, OrbitSweepMetrics> = {};
    for (const mode of ['perspective', 'orthographic'] as const) {
      for (const az of [0, 37, 123, 241]) {
        const m = measureOrbitSweep({
          initialAzimuthDeg: az,
          initialElevationDeg: 20,
          pivot: null,
          projectionMode: mode,
        });
        summary[`${mode}-az${az}`] = m;
        assert.ok(m.peakElevationDeg >= 89.999999, `${mode} az=${az}: did not reach exact +90° (peak=${m.peakElevationDeg})`);
        assert.ok(m.minElevationDeg <= -89.999999, `${mode} az=${az}: did not reach exact -90° (min=${m.minElevationDeg})`);
        assert.ok(m.zenithHorizLookNorm < 1e-12, `${mode} az=${az}: zenith look not exact -Y (horiz=${m.zenithHorizLookNorm})`);
        assert.ok(m.nadirHorizLookNorm < 1e-12, `${mode} az=${az}: nadir look not exact +Y (horiz=${m.nadirHorizLookNorm})`);
        assert.ok(m.maxStepRatio <= 1.05, `${mode} az=${az}: angular jump ratio ${m.maxStepRatio} > 1.05`);
        assert.ok(m.maxCrossAxisLeakage < 0.01, `${mode} az=${az}: cross-axis leakage ${m.maxCrossAxisLeakage} >= 1%`);
        assert.ok(m.maxPivotDriftPx <= 0.5, `${mode} az=${az}: pivot drift ${m.maxPivotDriftPx} px > 0.5 px`);
        assert.ok(m.planSpinElevationDriftDeg < 1e-3, `${mode} az=${az}: plan-spin elevation drift ${m.planSpinElevationDriftDeg}°`);
        assert.ok(Math.abs(m.planSpinTotalAngleDeg - (40 * 5 * CC.ORBIT_SENSITIVITY * 180) / Math.PI) < 0.5,
          `${mode} az=${az}: plan-spin total angle ${m.planSpinTotalAngleDeg}°`);
        assert.ok(m.nadirSpinElevationDriftDeg < 1e-3, `${mode} az=${az}: nadir plan-spin elevation drift ${m.nadirSpinElevationDriftDeg}°`);
        assert.ok(Math.abs(m.nadirSpinTotalAngleDeg - (20 * 5 * CC.ORBIT_SENSITIVITY * 180) / Math.PI) < 0.5,
          `${mode} az=${az}: nadir plan-spin total angle ${m.nadirSpinTotalAngleDeg}°`);
        const expectedStepDeg = (4 * CC.ORBIT_SENSITIVITY * 180) / Math.PI;
        assert.ok(Math.abs(m.zenithImmediateReversalDeg - expectedStepDeg) < 0.05,
          `${mode} az=${az}: zenith immediate reversal ${m.zenithImmediateReversalDeg}° vs ${expectedStepDeg}°`);
        assert.ok(Math.abs(m.nadirImmediateReversalDeg - expectedStepDeg) < 0.05,
          `${mode} az=${az}: nadir immediate reversal ${m.nadirImmediateReversalDeg}° vs ${expectedStepDeg}°`);
        assert.equal(m.maxViewCubeStepDeg, 0, `${mode} az=${az}: ViewCube jump ${m.maxViewCubeStepDeg}°`);
        assert.equal(m.upsideDownFrames, 0);
      }
    }
    if (process.env.CAMERA_TELEMETRY_REPORT === '1') {
      console.log('[TELEMETRY:centered-orbit]', JSON.stringify(summary));
    }
  });

  it('off-center clicked roof pivot: zero diagonal wobble, zero pivot drift, zero near-pole yank', () => {
    const roofPivots: ReadonlyArray<[string, Vec3]> = [
      ['roof-right-high', { x: 6, y: 9, z: -3 }],
      ['roof-left-front', { x: -5, y: 8, z: 4 }],
      ['corner-low', { x: 4, y: 1, z: 5 }],
      ['above-target', { x: 2, y: 10, z: -2 }],
    ];
    const summary: Record<string, OrbitSweepMetrics> = {};
    for (const [label, pivot] of roofPivots) {
      for (const az of [25, 145]) {
        const m = measureOrbitSweep({
          initialAzimuthDeg: az,
          initialElevationDeg: 25,
          pivot,
          projectionMode: 'perspective',
        });
        summary[`${label}-az${az}`] = m;
        assert.ok(m.peakElevationDeg >= 89.999999, `${label} az=${az}: peak=${m.peakElevationDeg}`);
        assert.ok(m.minElevationDeg <= -89.999999, `${label} az=${az}: min=${m.minElevationDeg}`);
        assert.ok(m.zenithHorizLookNorm < 1e-12, `${label} az=${az}: zenith look not exact -Y (horiz=${m.zenithHorizLookNorm})`);
        assert.ok(m.nadirHorizLookNorm < 1e-12, `${label} az=${az}: nadir look not exact +Y (horiz=${m.nadirHorizLookNorm})`);
        assert.ok(m.maxStepRatio <= 1.05, `${label} az=${az}: angular jump ratio ${m.maxStepRatio} > 1.05`);
        assert.ok(m.maxCrossAxisLeakage < 0.01, `${label} az=${az}: cross-axis leakage ${m.maxCrossAxisLeakage} >= 1%`);
        assert.ok(m.maxPivotDriftPx <= 0.5, `${label} az=${az}: pivot drift ${m.maxPivotDriftPx} px > 0.5 px`);
        assert.ok(m.planSpinElevationDriftDeg < 1e-3, `${label} az=${az}: plan-spin elevation drift ${m.planSpinElevationDriftDeg}°`);
        assert.ok(m.nadirSpinElevationDriftDeg < 1e-3, `${label} az=${az}: nadir plan-spin elevation drift ${m.nadirSpinElevationDriftDeg}°`);
        assert.equal(m.maxViewCubeStepDeg, 0, `${label} az=${az}: ViewCube jump ${m.maxViewCubeStepDeg}°`);
        assert.equal(m.upsideDownFrames, 0);
      }
    }
    if (process.env.CAMERA_TELEMETRY_REPORT === '1') {
      console.log('[TELEMETRY:offcenter-orbit]', JSON.stringify(summary));
    }
  });

  it('zero frame-1 snap out of top/bottom presets for both centered and off-center pivots', () => {
    const bounds = { min: { x: -10, y: 0, z: -10 }, max: { x: 10, y: 10, z: 10 } };
    for (const view of ['top', 'bottom'] as const) {
      for (const clicks of [1, 2, 3, 4]) {
        for (const buildingRotation of [0, 0.43]) {
          for (const pivot of [null, { x: 4, y: 5, z: -3 }] as Array<Vec3 | null>) {
            // 1) Pure horizontal drag on frame 1: must keep exact ±90° and rotate smoothly by 1 px.
            const cH = new Camera();
            cH.setAspect(W / H);
            for (let k = 0; k < clicks; k++) finishPreset(cH, view, bounds, buildingRotation);
            if (pivot) cH.setOrbitCenter(pivot);
            const pTrack = pivot ?? cH.getTarget();
            const sH0 = cH.projectToScreen(pTrack, W, H)!;
            const bH0 = cameraBasis(cH);
            cH.orbit(1, 0);
            assertOrthonormalFinite(cH, `${view} c${clicks} horiz`);
            const bH1 = cameraBasis(cH);
            const dH = basisDelta(bH0, bH1);
            assert.ok(dH.angleRad <= 1.05 * CC.ORBIT_SENSITIVITY + 1e-6,
              `${view} c${clicks} br=${buildingRotation} pivot=${!!pivot}: frame-1 horiz jump ${dH.angleRad} vs ${CC.ORBIT_SENSITIVITY}`);
            assert.ok(Math.abs(Math.abs(cH.getRotation().elevation) - 90) < 1e-4,
              `${view} c${clicks}: horizontal drag left ±90° (elev=${cH.getRotation().elevation})`);
            const sH1 = cH.projectToScreen(pTrack, W, H)!;
            assert.ok(Math.hypot(sH1.x - sH0.x, sH1.y - sH0.y) <= 0.5,
              `${view} c${clicks}: horiz pivot drift ${Math.hypot(sH1.x - sH0.x, sH1.y - sH0.y)} px`);

            // 2) Pure vertical tilt away from pole on frame 1: smooth tilt, zero cross-axis leakage, zero pivot drift.
            const cV = new Camera();
            cV.setAspect(W / H);
            for (let k = 0; k < clicks; k++) finishPreset(cV, view, bounds, buildingRotation);
            if (pivot) cV.setOrbitCenter(pivot);
            const sV0 = cV.projectToScreen(pTrack, W, H)!;
            const bV0 = cameraBasis(cV);
            const dy = view === 'top' ? -2 : 2;
            cV.orbit(0, dy);
            assertOrthonormalFinite(cV, `${view} c${clicks} vert`);
            const bV1 = cameraBasis(cV);
            const dV = basisDelta(bV0, bV1);
            const expectedV = Math.abs(dy) * CC.ORBIT_SENSITIVITY;
            assert.ok(dV.angleRad <= 1.05 * expectedV + 1e-6 && dV.angleRad >= 0.95 * expectedV - 1e-6,
              `${view} c${clicks} pivot=${!!pivot}: frame-1 vert step ${dV.angleRad} vs ${expectedV}`);
            const leakV = Math.hypot(dV.localAxis.y, dV.localAxis.z);
            assert.ok(leakV < 0.01, `${view} c${clicks} pivot=${!!pivot}: frame-1 vert cross-axis leakage ${leakV}`);
            const sV1 = cV.projectToScreen(pTrack, W, H)!;
            assert.ok(Math.hypot(sV1.x - sV0.x, sV1.y - sV0.y) <= 0.5,
              `${view} c${clicks} pivot=${!!pivot}: vert pivot drift ${Math.hypot(sV1.x - sV0.x, sV1.y - sV0.y)} px`);
          }
        }
      }
    }
  });

  it('orbit inertia coasts smoothly to exact ±90° without jumping or flipping', () => {
    const camera = new Camera();
    camera.setAspect(W / H);
    camera.setTarget(0, 0, 0);
    camera.setPosition(10, 20, 15);
    camera.setOrbitCenter({ x: 3, y: 4, z: -2 });
    const s0 = camera.projectToScreen({ x: 3, y: 4, z: -2 }, W, H)!;

    // Seed strong upward orbit velocity
    for (let i = 0; i < 8; i++) camera.orbit(5, 30, true);
    let maxDrift = 0;
    for (let f = 0; f < 120; f++) {
      const active = camera.update(16);
      assertOrthonormalFinite(camera, `inertia frame ${f}`);
      const s = camera.projectToScreen({ x: 3, y: 4, z: -2 }, W, H);
      assert.ok(s, `inertia frame ${f}: pivot lost`);
      maxDrift = Math.max(maxDrift, Math.hypot(s.x - s0.x, s.y - s0.y));
      if (!active) break;
    }
    assert.ok(maxDrift <= 0.5, `inertia pivot drift ${maxDrift} px > 0.5 px`);
  });

  it('rolled and inverted BCF poses orbit smoothly without 180° flips, and singular preset tweens stay orthonormal', () => {
    // 1. Rolled (30° and 90° side-roll) and inverted (180° upside-down) BCF poses.
    for (const [label, up] of [
      ['rolled-30deg', { x: 0.5, y: Math.sqrt(3) / 2, z: 0 }],
      ['side-roll-90deg', { x: 1, y: 0, z: 0 }],
      ['inverted-180deg', { x: 0, y: -1, z: 0 }],
    ] as const) {
      const c = new Camera();
      c.setAspect(W / H);
      c.setPosition(0, 0, 20);
      c.setTarget(0, 0, 0);
      c.setUp(up.x, up.y, up.z);
      for (const [dx, dy] of [[0, 10], [0, -10], [10, 0]] as const) {
        const b0 = cameraBasis(c);
        c.orbit(dx, dy);
        const b1 = cameraBasis(c);
        const expected = Math.hypot(dx, dy) * CC.ORBIT_SENSITIVITY;
        const { angleRad } = basisDelta(b0, b1);
        assert.ok(c.getViewProjMatrix().m.every(Number.isFinite), `${label}: finite VP`);
        assert.ok(Math.abs(dot(b1.right, b1.up)) < 1e-6, `${label}: orthonormal`);
        assert.ok(angleRad <= expected * 1.15 + 1e-6, `${label} (${dx},${dy}): no snap (got ${angleRad} vs ${expected})`);
      }
    }

    // 2. Previously singular preset tweens: back -> top, front -> bottom, top -> bottom, top 180° spin.
    const bounds = { min: { x: -10, y: 0, z: -10 }, max: { x: 10, y: 10, z: 10 } };
    const transitions: ReadonlyArray<[string, 'front' | 'back' | 'top' | 'bottom', 'top' | 'bottom']> = [
      ['back->top', 'back', 'top'],
      ['front->bottom', 'front', 'bottom'],
      ['top->bottom', 'top', 'bottom'],
    ];
    for (const [name, fromView, toView] of transitions) {
      const c = new Camera();
      c.setAspect(W / H);
      finishPreset(c, fromView, bounds);
      let clock = 50_000;
      c.setAnimationClock(() => clock);
      const hadRaf = Object.prototype.hasOwnProperty.call(globalThis, 'requestAnimationFrame');
      const originalRaf = Reflect.get(globalThis, 'requestAnimationFrame');
      Reflect.set(globalThis, 'requestAnimationFrame', () => 0);
      try {
        c.setPresetView(toView, bounds);
        for (let step = 1; step <= 20; step++) {
          clock += 15;
          c.update(15);
          assert.ok(c.getViewProjMatrix().m.every(Number.isFinite), `${name} step ${step}: finite VP`);
          assert.ok(c.getDistance() > 1, `${name} step ${step}: eye collided with target (d=${c.getDistance()})`);
          const b = cameraBasis(c);
          assert.ok(Math.abs(dot(b.right, b.up)) < 1e-6 && Math.abs(dot(b.up, b.forward)) < 1e-6, `${name} step ${step}: orthonormal`);
        }
      } finally {
        if (hadRaf) Reflect.set(globalThis, 'requestAnimationFrame', originalRaf);
        else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
      }
    }
  });
});

describe('Zoom unstickability, cursor anchor, push-through, and 10,000-sequence adversarial fuzz', () => {
  it('approaches a facade within <= 1.5 px cursor anchor, pushes through on continued scroll-in, and recovers in <= 25 zoom-out notches', () => {
    const sceneBounds = { min: { x: -10, y: 0, z: -10 }, max: { x: 10, y: 10, z: 10 } };
    const sceneRadius = len(sub(sceneBounds.max, sceneBounds.min)) / 2;
    const camera = new Camera();
    camera.setAspect(W / H);
    camera.setSceneBounds(sceneBounds);
    camera.setPosition(0, 4, 25);
    camera.setTarget(0, 4, 0);

    // Facade plane at z = 10, hit slightly off-center so cursor anchor is exercised.
    const wallZ = 10;
    const hit: Vec3 = { x: 1.5, y: 4.5, z: wallZ };
    const cursor0 = camera.projectToScreen(hit, W, H)!;
    assert.ok(cursor0, 'wall hit starts on screen');

    let maxAnchorDriftPx = 0;
    let passedThroughAtNotch = -1;
    let minTargetDepth = Infinity;

    for (let i = 0; i < 120; i++) {
      const beforePos = camera.getPosition();
      const inFront = beforePos.z > wallZ;
      camera.zoom(-100, false, cursor0.x, cursor0.y, W, H, false, inFront ? hit : undefined);
      const afterPos = camera.getPosition();
      minTargetDepth = Math.min(minTargetDepth, camera.getDistance());
      if (inFront && afterPos.z > wallZ + 0.05) {
        const s = camera.projectToScreen(hit, W, H);
        if (s) maxAnchorDriftPx = Math.max(maxAnchorDriftPx, Math.hypot(s.x - cursor0.x, s.y - cursor0.y));
      }
      if (passedThroughAtNotch === -1 && afterPos.z < wallZ) {
        passedThroughAtNotch = i;
      }
    }

    assert.ok(maxAnchorDriftPx <= 1.5, `cursor anchor drifted ${maxAnchorDriftPx} px > 1.5 px while approaching`);
    assert.ok(passedThroughAtNotch > 5, `should approach before push-through (passed at notch ${passedThroughAtNotch})`);
    assert.ok(passedThroughAtNotch >= 0 && passedThroughAtNotch < 120, `continued scroll-in never pushed through facade`);
    assert.ok(minTargetDepth >= 0.05, `target depth collapsed too small (${minTargetDepth} m)`);

    // Now measure zoom-out recovery from deep inside/close-up: must reach >= 0.5 * sceneRadius in <= 25 notches.
    const closePos = camera.getPosition();
    let recoveredNotch = -1;
    for (let i = 1; i <= 25; i++) {
      camera.zoom(100, false, W / 2, H / 2, W, H);
      const d = camera.getDistance();
      const travel = len(sub(camera.getPosition(), closePos));
      if (d >= 0.5 * sceneRadius && travel >= 0.4 * sceneRadius) {
        recoveredNotch = i;
        break;
      }
    }
    assert.ok(recoveredNotch !== -1, `failed to recover to >= 0.5*sceneRadius (${0.5 * sceneRadius} m) in 25 notches (dist=${camera.getDistance()}, travel=${len(sub(camera.getPosition(), closePos))})`);
  });

  it('near-pixel surfaceProbe hit does not collapse target onto near plane or lock zoom', () => {
    const sceneBounds = { min: { x: -15, y: 0, z: -15 }, max: { x: 15, y: 12, z: 15 } };
    const sceneRadius = len(sub(sceneBounds.max, sceneBounds.min)) / 2;
    const camera = new Camera();
    camera.setAspect(W / H);
    camera.setSceneBounds(sceneBounds);
    camera.setPosition(0, 4, 20);
    camera.setTarget(0, 4, 0);

    // Simulate a stray depth-probe hit right on the near plane (1.5 cm in front of the eye).
    const nearHit: Vec3 = { x: 0, y: 4, z: 19.985 };
    for (let i = 0; i < 10; i++) {
      camera.zoom(-100, false, W / 2, H / 2, W, H, false, nearHit);
    }
    const distAfter = camera.getDistance();
    assert.ok(distAfter >= 0.05, `near-plane hit collapsed camera distance to ${distAfter} m`);

    const startOut = camera.getPosition();
    for (let i = 0; i < 25; i++) camera.zoom(100, false, W / 2, H / 2, W, H);
    assert.ok(camera.getDistance() >= 0.5 * sceneRadius, `distance after 25 zoom-out notches: ${camera.getDistance()} < ${0.5 * sceneRadius}`);
    assert.ok(len(sub(camera.getPosition(), startOut)) >= 0.4 * sceneRadius, 'camera eye did not actually pull back');
  });

  it('traverses a double-sided thick IFC wall in one detent and matches across smoother sub-slices', () => {
    const sceneBounds = { min: { x: -15, y: 0, z: -15 }, max: { x: 15, y: 12, z: 15 } };
    // 1. Slice invariance: 10×(-10) vs 2×(-50) vs 1×(-100) deliver identical depth & detent budget.
    const runSliced = (subSlices: number) => {
      const c = new Camera();
      c.setAspect(W / H);
      c.setSceneBounds(sceneBounds);
      c.setPosition(0, 4, 20);
      c.setTarget(0, 4, 0);
      const hit: Vec3 = { x: 0, y: 4, z: 10 };
      const totalNotches = 50;
      for (let i = 0; i < totalNotches * subSlices; i++) {
        c.zoom(-100 / subSlices, false, W / 2, H / 2, W, H, false, hit);
      }
      return c.getPosition().z;
    };
    const z1 = runSliced(1);
    const z2 = runSliced(2);
    const z10 = runSliced(10);
    assert.ok(Math.abs(z1 - z2) < 1e-6, `2-slice diverged from 1-slice: ${z1} vs ${z2}`);
    assert.ok(Math.abs(z1 - z10) < 1e-6, `10-slice diverged from 1-slice: ${z1} vs ${z10}`);

    // 2. Double-sided thick wall (outer z=10, inner z=9.7) + interior back wall at z=2.
    const c = new Camera();
    c.setAspect(W / H);
    c.setSceneBounds(sceneBounds);
    c.setPosition(0, 4, 15);
    c.setTarget(0, 4, 0);
    const outerFace = 10;
    const innerFace = 9.7;
    const interiorWall = 2;
    const pickRaySurface = (zEye: number): Vec3 => {
      if (zEye > outerFace) return { x: 0, y: 4, z: outerFace };
      if (zEye > innerFace) return { x: 0, y: 4, z: innerFace };
      return { x: 0, y: 4, z: interiorWall };
    };
    let crossedOuterAt = -1;
    let crossedInnerAt = -1;
    for (let i = 0; i < 80; i++) {
      const zBefore = c.getPosition().z;
      c.zoom(-100, false, W / 2, H / 2, W, H, false, pickRaySurface(zBefore));
      const zAfter = c.getPosition().z;
      if (crossedOuterAt === -1 && zAfter < outerFace) crossedOuterAt = i;
      if (crossedInnerAt === -1 && zAfter < innerFace) crossedInnerAt = i;
    }
    assert.ok(crossedOuterAt > 10, `must hold at outer facade before traversal (crossed at ${crossedOuterAt})`);
    assert.ok(crossedInnerAt !== -1 && crossedInnerAt - crossedOuterAt <= 2,
      `double-sided exit face must not trigger a second multi-notch detent (outer=${crossedOuterAt}, inner=${crossedInnerAt})`);
    assert.ok(c.getPosition().z > interiorWall, `must stop cleanly in front of interior wall (z=${c.getPosition().z})`);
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

    let maxRecoveryNotches = 0;
    let recoveryFailures = 0;
    let deadlockCount = 0;
    let nonFiniteCount = 0;
    let worstSample = '';

    for (let seq = 0; seq < SEQUENCES; seq++) {
      const sc = scales[seq % scales.length]!;
      const R = sc.radius;
      const ox = sc.offset;
      const oy = sc.offset * 0.1;
      const oz = -sc.offset * 0.5;
      const half = R / Math.sqrt(3);
      const bounds = {
        min: { x: ox - half, y: oy - half, z: oz - half },
        max: { x: ox + half, y: oy + half, z: oz + half },
      };

      const camera = new Camera();
      camera.setAspect(W / H);
      if (sc.setBounds) {
        camera.setSceneBounds(bounds);
        camera.fitToBounds(bounds.min, bounds.max);
      } else {
        camera.setPosition(0, 0.8, 2.0);
        camera.setTarget(0, 0, 0);
      }

      // Decouple gesture mode from scale so every scale experiences every adversarial mode.
      const modeKind = Math.floor(seq / scales.length) % 5;
      const steps = modeKind === 0 ? 200 : 25 + Math.floor(rng() * 40);

      // Pick a virtual surface point inside the scene bounds.
      const wallPoint: Vec3 = {
        x: ox + (rng() - 0.5) * half,
        y: oy + (rng() - 0.5) * half,
        z: oz + (rng() - 0.5) * half,
      };

      let stepCorrupt = false;
      for (let s = 0; s < steps; s++) {
        const roll = rng();
        if (modeKind === 0 || roll < 0.65) {
          // Aggressive zoom-in
          const mx = rng() * W;
          const my = rng() * H;
          const fast = rng() < 0.1;
          const useSurface = rng() < 0.65;
          let surf: Vec3 | undefined;
          if (useSurface) {
            const p = camera.getPosition();
            const b = cameraBasis(camera);
            if (rng() < 0.25) {
              // Near-plane / ultra-close surface probe hit
              const dNear = 0.005 + rng() * 0.03;
              surf = { x: p.x + b.forward.x * dNear, y: p.y + b.forward.y * dNear, z: p.z + b.forward.z * dNear };
            } else {
              surf = wallPoint;
            }
          }
          const delta = rng() < 0.15 ? -20 : -100;
          camera.zoom(delta, false, mx, my, W, H, fast, surf);
        } else if (roll < 0.78) {
          // Orbit (sometimes with off-center pivot, sometimes near zenith)
          if (rng() < 0.5) camera.setOrbitCenter(wallPoint);
          else camera.setOrbitCenter(null);
          camera.orbit((rng() - 0.5) * 160, (rng() - 0.5) * 200);
        } else if (roll < 0.88) {
          camera.pan((rng() - 0.5) * 80, (rng() - 0.5) * 80);
        } else if (roll < 0.94) {
          camera.toggleProjectionMode();
        } else {
          const views = ['top', 'bottom', 'front', 'right'] as const;
          finishPreset(camera, views[Math.floor(rng() * views.length)]!, sc.setBounds ? bounds : undefined);
        }

        // Verify per-step invariants (no transient NaN, flip, or non-orthonormal frame).
        const stepVp = camera.getViewProjMatrix().m;
        const stepB = cameraBasis(camera);
        if (!stepVp.every(Number.isFinite) || Math.abs(dot(stepB.right, stepB.up)) >= 1e-6 || stepB.up.y < -1e-6) {
          stepCorrupt = true;
          nonFiniteCount++;
          if (!worstSample) worstSample = `seq=${seq} step=${s} (${sc.name}): invalid matrix/basis`;
          break;
        }
      }
      if (stepCorrupt) continue;

      // Now verify zoom-out recovery in <= 25 notches from whatever close-up state we landed in.
      const isOrtho = camera.getProjectionMode() === 'orthographic';
      const startDist = camera.getDistance();
      const startOrtho = camera.getOrthoSize();
      const needsRecovery = isOrtho ? startOrtho < 0.5 * R : startDist < 0.5 * R;

      if (needsRecovery) {
        const posBeforeRecovery = camera.getPosition();
        const forwardBeforeRecovery = cameraBasis(camera).forward;
        const requiredAxialTravel = Math.max(0, 0.5 * R - startDist) - 1e-3;
        let notches = 0;
        let recovered = false;
        let stuckSteps = 0;
        for (let n = 1; n <= 25; n++) {
          notches = n;
          const prevDist = camera.getDistance();
          const prevOrtho = camera.getOrthoSize();
          const prevPos = camera.getPosition();
          camera.zoom(100, false, W / 2, H / 2, W, H);
          const nowDist = camera.getDistance();
          const nowOrtho = camera.getOrthoSize();
          const nowPos = camera.getPosition();

          if (isOrtho) {
            if (nowOrtho <= prevOrtho + 1e-9) stuckSteps++;
            if (nowOrtho >= 0.5 * R) { recovered = true; break; }
          } else {
            const stepTravel = len(sub(nowPos, prevPos));
            const maxCoord = Math.max(
              Math.abs(nowPos.x), Math.abs(nowPos.y), Math.abs(nowPos.z),
              Math.abs(camera.getTarget().x), Math.abs(camera.getTarget().y), Math.abs(camera.getTarget().z),
            );
            if (maxCoord < MAX_RTE_SOURCE_ABS_METRES * 0.95 && stepTravel < Math.min(1e-3, R * 1e-4) && nowDist <= prevDist + 1e-9) {
              stuckSteps++;
            }
            const axialTravel = -dot(sub(nowPos, posBeforeRecovery), forwardBeforeRecovery);
            if (nowDist >= 0.5 * R && axialTravel >= requiredAxialTravel) {
              recovered = true;
              break;
            }
          }
        }
        if (stuckSteps > 0) deadlockCount++;
        if (recovered) {
          maxRecoveryNotches = Math.max(maxRecoveryNotches, notches);
        } else {
          recoveryFailures++;
          if (!worstSample) {
            worstSample = `seq=${seq} (${sc.name}, ${isOrtho ? 'ortho' : 'persp'}, startDist=${startDist.toExponential(2)}, endDist=${camera.getDistance().toExponential(2)}, target>=${(0.5 * R).toFixed(2)})`;
          }
        }
      }
    }

    if (process.env.CAMERA_TELEMETRY_REPORT === '1') {
      console.log('[TELEMETRY:fuzz-10k]', JSON.stringify({
        sequences: SEQUENCES,
        maxRecoveryNotches,
        recoveryFailures,
        deadlockCount,
        nonFiniteCount,
        worstSample,
      }));
    }

    assert.equal(nonFiniteCount, 0, `non-finite/non-orthonormal poses: ${nonFiniteCount} (${worstSample})`);
    assert.equal(deadlockCount, 0, `deadlocked/crawl sequences: ${deadlockCount} (${worstSample})`);
    assert.equal(recoveryFailures, 0, `sequences failing <=25-notch recovery: ${recoveryFailures}/${SEQUENCES} (${worstSample})`);
    assert.ok(maxRecoveryNotches <= 25, `maxRecoveryNotches=${maxRecoveryNotches}`);
  });
});
