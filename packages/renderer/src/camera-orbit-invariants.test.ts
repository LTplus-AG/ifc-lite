/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Quantitative orbit zenith continuity invariant suite (Option B: exact ±90.0°
 * horizon-locked stop + plan-spin + snap-free reversal + zero pivot drift).
 *
 * Imports only public/main entry points so it runs unmodified under the revert
 * oracle. Set `CAMERA_TELEMETRY_REPORT=1` to emit a JSON summary.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Camera } from './camera.js';
import { CAMERA_CONSTANTS as CC } from './constants.js';
import { viewBasis } from './math.js';
import type { Vec3 } from './types.js';

const W = 1280;
const H = 720;

interface Basis3 { right: Vec3; up: Vec3; forward: Vec3 }

const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (v: Vec3) => Math.hypot(v.x, v.y, v.z);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function cameraBasis(camera: Camera): Basis3 {
  const b = viewBasis(camera.getPosition(), camera.getTarget(), camera.getUp());
  return { right: b.right, up: b.up, forward: b.forward };
}

/** Exact 3D rotation angle (rad) and local axis (x=right, y=up, z=back) between bases. */
function basisDelta(a: Basis3, b: Basis3): { angleRad: number; localAxis: Vec3 } {
  const aCols: [Vec3, Vec3, Vec3] = [a.right, a.up, { x: -a.forward.x, y: -a.forward.y, z: -a.forward.z }];
  const bCols: [Vec3, Vec3, Vec3] = [b.right, b.up, { x: -b.forward.x, y: -b.forward.y, z: -b.forward.z }];
  const r = (i: number, j: number) => dot(aCols[i]!, bCols[j]!);
  const angleRad = Math.acos(clamp((r(0, 0) + r(1, 1) + r(2, 2) - 1) * 0.5, -1, 1));
  const sx = r(2, 1) - r(1, 2), sy = r(0, 2) - r(2, 0), sz = r(1, 0) - r(0, 1);
  const sLen = Math.hypot(sx, sy, sz);
  const localAxis = sLen > 1e-12 ? { x: sx / sLen, y: sy / sLen, z: sz / sLen } : { x: 0, y: 0, z: 0 };
  return { angleRad, localAxis };
}

function wrapAngleDeg(delta: number): number {
  let d = ((delta + 180) % 360 + 360) % 360 - 180;
  if (d < -180) d += 360;
  return d;
}

function assertRawUpOrthonormal(camera: Camera, label: string): void {
  const pos = camera.getPosition(), tgt = camera.getTarget(), rawUp = camera.getUp();
  const f = { x: tgt.x - pos.x, y: tgt.y - pos.y, z: tgt.z - pos.z };
  const fLen = len(f), uLen = len(rawUp);
  assert.ok(Number.isFinite(fLen) && fLen > 1e-6, `${label}: degenerate look length ${fLen}`);
  assert.ok(Number.isFinite(uLen) && Math.abs(uLen - 1) < 1e-6, `${label}: raw up not unit (|up|=${uLen})`);
  const cosAngle = Math.abs((f.x * rawUp.x + f.y * rawUp.y + f.z * rawUp.z) / (fLen * uLen));
  assert.ok(cosAngle < 1e-6, `${label}: raw authored up collinear/non-orthogonal to look (|dot|=${cosAngle})`);
}

function assertOrthonormalFinite(camera: Camera, label: string): void {
  const vp = camera.getViewProjMatrix().m;
  const p = camera.getProjMatrix().m;
  for (let i = 0; i < 16; i++) {
    assert.ok(Number.isFinite(vp[i]), `${label}: viewProj[${i}] non-finite`);
    assert.ok(Number.isFinite(p[i]), `${label}: proj[${i}] non-finite`);
  }
  assertRawUpOrthonormal(camera, label);
  assert.ok(camera.getUp().y >= -1e-6, `${label}: camera flipped upside-down (rawUp.y=${camera.getUp().y})`);
  const b = cameraBasis(camera);
  assert.ok(Math.abs(dot(b.right, b.up)) < 1e-6 && Math.abs(dot(b.up, b.forward)) < 1e-6, `${label}: viewBasis orthonormal`);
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
  if (opts.projectionMode === 'orthographic') camera.setProjectionMode('orthographic');
  if (opts.pivot) camera.setOrbitCenter(opts.pivot);

  const trackedPivot = opts.pivot ?? camera.getTarget();
  const s0 = camera.projectToScreen(trackedPivot, W, H);
  assert.ok(s0, 'tracked pivot must start on screen');

  let maxStepRatio = 0, maxCrossAxisLeakage = 0, maxPivotDriftPx = 0;
  let peakElevationDeg = -90, minElevationDeg = 90, maxViewCubeStepDeg = 0, upsideDownFrames = 0;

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
    if (expected > 1e-9) maxStepRatio = Math.max(maxStepRatio, angleRad / expected);
    if (checkVerticalAxis && angleRad > 1e-4) {
      maxCrossAxisLeakage = Math.max(maxCrossAxisLeakage, Math.hypot(localAxis.y, localAxis.z));
    }

    const s1 = camera.projectToScreen(trackedPivot, W, H);
    maxPivotDriftPx = s1 ? Math.max(maxPivotDriftPx, Math.hypot(s1.x - s0.x, s1.y - s0.y)) : Infinity;

    const expectedDeg = expected * (180 / Math.PI);
    const vcStep = Math.hypot(wrapAngleDeg(rot1.azimuth - rot0.azimuth), rot1.elevation - rot0.elevation);
    if (vcStep > expectedDeg * 1.1 + 0.05) maxViewCubeStepDeg = Math.max(maxViewCubeStepDeg, vcStep);
  };

  for (let i = 0; i < 60; i++) stepAndMeasure(0, 4, true);
  const bZenith = cameraBasis(camera);
  const zenithHorizLookNorm = Math.hypot(bZenith.forward.x, bZenith.forward.z);

  let planSpinElevationDriftDeg = 0, planSpinTotalAngleRad = 0;
  for (let i = 0; i < 40; i++) {
    const bPrev = cameraBasis(camera);
    stepAndMeasure(5, 0, false);
    planSpinTotalAngleRad += basisDelta(bPrev, cameraBasis(camera)).angleRad;
    planSpinElevationDriftDeg = Math.max(planSpinElevationDriftDeg, Math.abs(90 - camera.getRotation().elevation));
  }

  const elevBeforeZenithLeave = camera.getRotation().elevation;
  stepAndMeasure(0, -4, true);
  const zenithImmediateReversalDeg = elevBeforeZenithLeave - camera.getRotation().elevation;
  for (let i = 1; i < 110; i++) stepAndMeasure(0, -4, true);
  const bNadir = cameraBasis(camera);
  const nadirHorizLookNorm = Math.hypot(bNadir.forward.x, bNadir.forward.z);

  let nadirSpinElevationDriftDeg = 0, nadirSpinTotalAngleRad = 0;
  for (let i = 0; i < 20; i++) {
    const bPrev = cameraBasis(camera);
    stepAndMeasure(-5, 0, false);
    nadirSpinTotalAngleRad += basisDelta(bPrev, cameraBasis(camera)).angleRad;
    nadirSpinElevationDriftDeg = Math.max(nadirSpinElevationDriftDeg, Math.abs(-90 - camera.getRotation().elevation));
  }
  const elevBeforeNadirLeave = camera.getRotation().elevation;
  stepAndMeasure(0, 4, true);
  const nadirImmediateReversalDeg = camera.getRotation().elevation - elevBeforeNadirLeave;
  for (let i = 1; i < 30; i++) stepAndMeasure(0, 4, true);

  return {
    maxStepRatio, maxCrossAxisLeakage, maxPivotDriftPx, peakElevationDeg, minElevationDeg,
    zenithHorizLookNorm, nadirHorizLookNorm, planSpinElevationDriftDeg,
    planSpinTotalAngleDeg: (planSpinTotalAngleRad * 180) / Math.PI,
    nadirSpinElevationDriftDeg, nadirSpinTotalAngleDeg: (nadirSpinTotalAngleRad * 180) / Math.PI,
    zenithImmediateReversalDeg, nadirImmediateReversalDeg, maxViewCubeStepDeg, upsideDownFrames,
  };
}

function assertSweepTargets(m: OrbitSweepMetrics, label: string): void {
  const expectedStepDeg = (4 * CC.ORBIT_SENSITIVITY * 180) / Math.PI;
  assert.ok(m.peakElevationDeg >= 89.999999, `${label}: peak=${m.peakElevationDeg}`);
  assert.ok(m.minElevationDeg <= -89.999999, `${label}: min=${m.minElevationDeg}`);
  assert.ok(m.zenithHorizLookNorm < 1e-12, `${label}: zenith horiz=${m.zenithHorizLookNorm}`);
  assert.ok(m.nadirHorizLookNorm < 1e-12, `${label}: nadir horiz=${m.nadirHorizLookNorm}`);
  assert.ok(m.maxStepRatio <= 1.05, `${label}: maxStepRatio=${m.maxStepRatio}`);
  assert.ok(m.maxCrossAxisLeakage < 0.01, `${label}: leakage=${m.maxCrossAxisLeakage}`);
  assert.ok(m.maxPivotDriftPx <= 0.5, `${label}: pivotDrift=${m.maxPivotDriftPx} px`);
  assert.ok(m.planSpinElevationDriftDeg < 1e-3, `${label}: planSpinElevDrift=${m.planSpinElevationDriftDeg}`);
  assert.ok(Math.abs(m.planSpinTotalAngleDeg - (40 * 5 * CC.ORBIT_SENSITIVITY * 180) / Math.PI) < 0.5,
    `${label}: planSpinAngle=${m.planSpinTotalAngleDeg}`);
  assert.ok(m.nadirSpinElevationDriftDeg < 1e-3, `${label}: nadirSpinElevDrift=${m.nadirSpinElevationDriftDeg}`);
  assert.ok(Math.abs(m.nadirSpinTotalAngleDeg - (20 * 5 * CC.ORBIT_SENSITIVITY * 180) / Math.PI) < 0.5,
    `${label}: nadirSpinAngle=${m.nadirSpinTotalAngleDeg}`);
  assert.ok(Math.abs(m.zenithImmediateReversalDeg - expectedStepDeg) < 0.05, `${label}: zenithReversal=${m.zenithImmediateReversalDeg}`);
  assert.ok(Math.abs(m.nadirImmediateReversalDeg - expectedStepDeg) < 0.05, `${label}: nadirReversal=${m.nadirImmediateReversalDeg}`);
  assert.equal(m.maxViewCubeStepDeg, 0, `${label}: ViewCube jump=${m.maxViewCubeStepDeg}`);
  assert.equal(m.upsideDownFrames, 0, `${label}: upsideDownFrames=${m.upsideDownFrames}`);
}

describe('Orbit zenith continuity — Option B exact ±90° horizon-locked stop', () => {
  it('centered orbit: smooth horizon → exact +90° → plan-spin → exact -90° across azimuths', () => {
    const summary: Record<string, OrbitSweepMetrics> = {};
    for (const mode of ['perspective', 'orthographic'] as const) {
      for (const az of [0, 37, 123, 241]) {
        const m = measureOrbitSweep({ initialAzimuthDeg: az, initialElevationDeg: 20, pivot: null, projectionMode: mode });
        summary[`${mode}-az${az}`] = m;
        assertSweepTargets(m, `${mode} az=${az}`);
      }
    }
    if (process.env.CAMERA_TELEMETRY_REPORT === '1') console.log('[TELEMETRY:centered-orbit]', JSON.stringify(summary));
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
        const m = measureOrbitSweep({ initialAzimuthDeg: az, initialElevationDeg: 25, pivot, projectionMode: 'perspective' });
        summary[`${label}-az${az}`] = m;
        assertSweepTargets(m, `${label} az=${az}`);
      }
    }
    if (process.env.CAMERA_TELEMETRY_REPORT === '1') console.log('[TELEMETRY:offcenter-orbit]', JSON.stringify(summary));
  });

  it('zero frame-1 snap out of top/bottom presets for both centered and off-center pivots', () => {
    const bounds = { min: { x: -10, y: 0, z: -10 }, max: { x: 10, y: 10, z: 10 } };
    for (const view of ['top', 'bottom'] as const) {
      for (const clicks of [1, 2, 3, 4]) {
        for (const buildingRotation of [0, 0.43]) {
          for (const pivot of [null, { x: 4, y: 5, z: -3 }] as Array<Vec3 | null>) {
            const cH = new Camera();
            cH.setAspect(W / H);
            for (let k = 0; k < clicks; k++) finishPreset(cH, view, bounds, buildingRotation);
            if (pivot) cH.setOrbitCenter(pivot);
            const pTrack = pivot ?? cH.getTarget();
            const sH0 = cH.projectToScreen(pTrack, W, H)!;
            const bH0 = cameraBasis(cH);
            cH.orbit(1, 0);
            assertOrthonormalFinite(cH, `${view} c${clicks} horiz`);
            const dH = basisDelta(bH0, cameraBasis(cH));
            assert.ok(dH.angleRad <= 1.05 * CC.ORBIT_SENSITIVITY + 1e-6);
            assert.ok(Math.abs(Math.abs(cH.getRotation().elevation) - 90) < 1e-4);
            const sH1 = cH.projectToScreen(pTrack, W, H)!;
            assert.ok(Math.hypot(sH1.x - sH0.x, sH1.y - sH0.y) <= 0.5);

            const cV = new Camera();
            cV.setAspect(W / H);
            for (let k = 0; k < clicks; k++) finishPreset(cV, view, bounds, buildingRotation);
            if (pivot) cV.setOrbitCenter(pivot);
            const sV0 = cV.projectToScreen(pTrack, W, H)!;
            const bV0 = cameraBasis(cV);
            const dy = view === 'top' ? -2 : 2;
            cV.orbit(0, dy);
            assertOrthonormalFinite(cV, `${view} c${clicks} vert`);
            const dV = basisDelta(bV0, cameraBasis(cV));
            const expectedV = Math.abs(dy) * CC.ORBIT_SENSITIVITY;
            assert.ok(dV.angleRad <= 1.05 * expectedV + 1e-6 && dV.angleRad >= 0.95 * expectedV - 1e-6);
            assert.ok(Math.hypot(dV.localAxis.y, dV.localAxis.z) < 0.01);
            const sV1 = cV.projectToScreen(pTrack, W, H)!;
            assert.ok(Math.hypot(sV1.x - sV0.x, sV1.y - sV0.y) <= 0.5);
          }
        }
      }
    }
  });

  it('orbit inertia coasts smoothly to exact ±90° without jumping, flipping, or drifting pivot', () => {
    const pivot = { x: 3, y: 4, z: -2 };
    for (const [label, seedX, seedY, requireSettle] of [
      ['mixed', 5, 22, false],
      ['pitch-only', 0, 22, true],
    ] as const) {
      const camera = new Camera();
      camera.setAspect(W / H);
      camera.setTarget(0, 0, 0);
      camera.setPosition(10, 20, 15);
      camera.setOrbitCenter(pivot);
      const s0 = camera.projectToScreen(pivot, W, H)!;
      for (let i = 0; i < 2; i++) camera.orbit(seedX, seedY, true);
      const elevAfterSeed = camera.getRotation().elevation;
      assert.ok(elevAfterSeed < 80, `${label}: seed already hit pole (${elevAfterSeed}°)`);
      let maxDrift = 0, peakElev = elevAfterSeed, settledFrame = -1;
      for (let f = 0; f < 120; f++) {
        const active = camera.update(16);
        assertOrthonormalFinite(camera, `${label} inertia frame ${f}`);
        peakElev = Math.max(peakElev, camera.getRotation().elevation);
        const s = camera.projectToScreen(pivot, W, H);
        assert.ok(s, `${label} inertia frame ${f}: pivot lost`);
        maxDrift = Math.max(maxDrift, Math.hypot(s.x - s0.x, s.y - s0.y));
        if (!active) { settledFrame = f; break; }
      }
      assert.ok(peakElev > elevAfterSeed + 10, `${label}: inertia did not advance pitch (${elevAfterSeed}° -> ${peakElev}°)`);
      assert.ok(peakElev >= 89.999999, `${label}: inertia did not reach zenith (${peakElev}°)`);
      assert.ok(maxDrift <= 0.5, `${label}: inertia pivot drift ${maxDrift} px > 0.5 px`);
      if (requireSettle) assert.ok(settledFrame >= 0 && settledFrame < 40, `pitch-only inertia did not shed at pole (settledFrame=${settledFrame})`);
    }
  });

  it('rolled/inverted BCF poses orbit without 180° flips, and singular preset tweens stay orthonormal', () => {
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
      const startPos = { ...c.getPosition() };
      for (const [dx, dy] of [[0, 10], [0, -10], [10, 0]] as const) {
        const b0 = cameraBasis(c);
        c.orbit(dx, dy);
        const b1 = cameraBasis(c);
        const expected = Math.hypot(dx, dy) * CC.ORBIT_SENSITIVITY;
        const stepAngle = basisDelta(b0, b1).angleRad;
        assert.ok(c.getViewProjMatrix().m.every(Number.isFinite), `${label}: finite VP`);
        assertRawUpOrthonormal(c, `${label} (${dx},${dy})`);
        assert.ok(stepAngle >= expected * 0.85 - 1e-6 && stepAngle <= expected * 1.15 + 1e-6,
          `${label} (${dx},${dy}): expected ~${expected}, got ${stepAngle}`);
      }
      if (label === 'inverted-180deg') {
        // Verify exact reversal from inverted BCF pose and smooth escape in either pitch direction.
        const rev = new Camera();
        rev.setAspect(W / H);
        rev.setPosition(0, 0, 20);
        rev.setTarget(0, 0, 0);
        rev.setUp(0, -1, 0);
        rev.orbit(0, 10);
        assert.ok(Math.hypot(rev.getPosition().x - startPos.x, rev.getPosition().y - startPos.y, rev.getPosition().z - startPos.z) > 1);
        rev.orbit(0, -10);
        assert.ok(Math.hypot(rev.getPosition().x - startPos.x, rev.getPosition().y - startPos.y, rev.getPosition().z - startPos.z) < 1e-9,
          'reversing vertical drag on inverted BCF pose must return to the starting pose');
        for (const dy of [10, -10] as const) {
          const esc = new Camera();
          esc.setAspect(W / H);
          esc.setPosition(0, 0, 20);
          esc.setTarget(0, 0, 0);
          esc.setUp(0, -1, 0);
          for (let i = 0; i < 40; i++) esc.orbit(0, dy);
          assert.ok(esc.getUp().y >= -1e-6, `inverted escape dy=${dy} must settle upright (up.y=${esc.getUp().y})`);
          assertRawUpOrthonormal(esc, `inverted escape dy=${dy}`);
        }
        // Non-polar front-facing BCF poses preserve position-based azimuth (0°)
        // across 90° roll and full 180° inversion without moving eye/target (#13191).
        const rolledReadout = new Camera();
        rolledReadout.setTarget(0, 0, 0);
        rolledReadout.setPosition(0, 0, 20);
        for (const rollUp of [[0, 1, 0], [1, 0, 0], [0, -1, 0], [-1, 0, 0]] as const) {
          rolledReadout.setUp(rollUp[0], rollUp[1], rollUp[2]);
          const az = rolledReadout.getRotation().azimuth;
          assert.ok(Math.abs(wrapAngleDeg(az - 0)) < 1e-6,
            `front-facing BCF roll up=${JSON.stringify(rollUp)} changed azimuth to ${az}°`);
        }
        // ViewCube azimuth must stay smooth across +84.9° -> +85.1° inverted pitch
        // and under small transverse up perturbations at 85° (no cutoff flip, #13191).
        const inv = new Camera();
        inv.setTarget(0, 0, 0);
        const rA = (84.9 * Math.PI) / 180, rB = (85.1 * Math.PI) / 180, r85 = (85 * Math.PI) / 180;
        inv.setPosition(0, 20 * Math.sin(rA), 20 * Math.cos(rA));
        inv.setUp(0, -Math.cos(rA), Math.sin(rA));
        const azA = inv.getRotation().azimuth;
        inv.setPosition(0, 20 * Math.sin(rB), 20 * Math.cos(rB));
        inv.setUp(0, -Math.cos(rB), Math.sin(rB));
        const azB = inv.getRotation().azimuth;
        assert.ok(Math.abs(wrapAngleDeg(azB - azA)) < 1, `inverted ViewCube heading flipped: ${azA}° -> ${azB}°`);
        inv.setPosition(0, 20 * Math.sin(r85), 20 * Math.cos(r85));
        let prevPerturbedAz: number | null = null;
        for (const ux of [0.002, 0.001, 0, -0.001, -0.002]) {
          inv.setUp(ux, -Math.cos(r85), Math.sin(r85));
          const az = inv.getRotation().azimuth;
          if (prevPerturbedAz !== null) {
            assert.ok(Math.abs(wrapAngleDeg(az - prevPerturbedAz)) < 1,
              `inverted up perturbation flipped azimuth at ux=${ux}: ${prevPerturbedAz}° -> ${az}°`);
          }
          prevPerturbedAz = az;
        }
        // Slightly tilted inverted pose pitching -85.1° then -0.1° (#13191).
        const invTilt = new Camera();
        invTilt.setTarget(0, 0, 0);
        invTilt.setPosition(0, 0, 20);
        invTilt.setUp(0.00012, -1, 0);
        invTilt.orbit(0, ((-85.1 * Math.PI) / 180) / CC.ORBIT_SENSITIVITY);
        const azBeforeStep = invTilt.getRotation().azimuth;
        invTilt.orbit(0, ((-0.1 * Math.PI) / 180) / CC.ORBIT_SENSITIVITY);
        const azAfterStep = invTilt.getRotation().azimuth;
        assert.ok(Math.abs(wrapAngleDeg(azAfterStep - azBeforeStep)) < 1,
          `tilted inverted pitch flipped azimuth: ${azBeforeStep}° -> ${azAfterStep}°`);
      }
    }

    // Overflowing separation `(0, 1e155, 0)` must be rejected consistently by orbit and frame tween.
    const huge = new Camera();
    huge.setTarget(0, 0, 0);
    huge.setPosition(0, 1e155, 0);
    huge.orbit(10, 0);
    assert.deepStrictEqual(huge.getPosition(), { x: 0, y: 1e155, z: 0 }, 'overflowing separation must leave eye unchanged');

    const bounds = { min: { x: -10, y: 0, z: -10 }, max: { x: 10, y: 10, z: 10 } };
    const diagInv = 1 / Math.SQRT2;
    const tweenCases: ReadonlyArray<readonly [string, 'back' | 'front' | 'top', 'top' | 'bottom' | { x: number; y: number; z: number }, Vec3]> = [
      ['back->top', 'back', 'top', { x: 0, y: -1, z: 0 }],
      ['front->bottom', 'front', 'bottom', { x: 0, y: 1, z: 0 }],
      ['top->bottom', 'top', 'bottom', { x: 0, y: 1, z: 0 }],
      ['front->diag(0,1,1)', 'front', { x: 0, y: 1, z: 1 }, { x: 0, y: -diagInv, z: -diagInv }],
    ];
    for (const [name, fromView, dest, expectedLook] of tweenCases) {
      const c = new Camera();
      c.setAspect(W / H);
      finishPreset(c, fromView, bounds);
      let clock = 50_000;
      c.setAnimationClock(() => clock);
      const hadRaf = Object.prototype.hasOwnProperty.call(globalThis, 'requestAnimationFrame');
      const originalRaf = Reflect.get(globalThis, 'requestAnimationFrame');
      Reflect.set(globalThis, 'requestAnimationFrame', () => 0);
      try {
        const startBasis = cameraBasis(c);
        let prevBasis = startBasis, maxFromStart = 0;
        if (typeof dest === 'string') c.setPresetView(dest, bounds);
        else c.setPresetDirection(dest, bounds);
        for (let step = 1; step <= 20; step++) {
          clock += 15;
          c.update(15);
          assert.ok(c.getViewProjMatrix().m.every(Number.isFinite), `${name} step ${step}: finite VP`);
          assert.ok(c.getDistance() > 1, `${name} step ${step}: eye collided with target`);
          // Verify RAW authored camera.up (not viewBasis-repaired) stays orthonormal through completion.
          assertRawUpOrthonormal(c, `${name} step ${step}`);
          const nextBasis = cameraBasis(c);
          assert.ok(basisDelta(prevBasis, nextBasis).angleRad < 0.6, `${name} step ${step}: basis flip`);
          maxFromStart = Math.max(maxFromStart, basisDelta(startBasis, nextBasis).angleRad);
          prevBasis = nextBasis;
        }
        assert.ok(maxFromStart > 0.3, `${name}: tween did not move (${maxFromStart} rad)`);
        assert.ok(dot(prevBasis.forward, expectedLook) > 0.999999, `${name}: did not reach destination look`);
      } finally {
        if (hadRaf) Reflect.set(globalThis, 'requestAnimationFrame', originalRaf);
        else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
      }
    }
    // Identical overflowing endpoints must stay on +Y rather than jumping to +Z mid-tween.
    let hugeClock = 60_000;
    huge.setAnimationClock(() => hugeClock);
    const hadRafHuge = Object.prototype.hasOwnProperty.call(globalThis, 'requestAnimationFrame');
    const origRafHuge = Reflect.get(globalThis, 'requestAnimationFrame');
    Reflect.set(globalThis, 'requestAnimationFrame', () => 0);
    try {
      void huge.animateToWithUp({ x: 0, y: 1e155, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, 300);
      hugeClock += 150;
      huge.update(150);
      assert.deepStrictEqual(huge.getPosition(), { x: 0, y: 1e155, z: 0 }, 'overflowing tween jumped off +Y');
    } finally {
      if (hadRafHuge) Reflect.set(globalThis, 'requestAnimationFrame', origRafHuge);
      else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
    }
  });
});
