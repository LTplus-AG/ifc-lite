/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure rigid-frame orbit and frame-slerp math (Option B: exact ±90.0°
 * horizon-locked stop).
 *
 * Orbit transforms the full orthonormal camera frame `B = [R, U, -F]` and
 * reconstructs eye/target directly from the FINAL orthonormal frame `B2`:
 *
 *   E2 = P + B2 * B0^T * (E0 - P)
 *   T2 = hasExternalPivot ? E2 + |T0 - E0| * F2 : T0
 *
 * Because `E2` and the view matrix share the same final orthonormal basis `B2`,
 * the pivot's camera-space coordinates remain invariant to machine precision
 * across exact ±90° clamping, horizontal plan-spin at ±90°, and orthonormal
 * cleanup.
 */

import type { Vec3 } from './types.js';
import { viewBasis } from './math.js';
import { isUsableDistance } from './camera-guards.js';

export interface OrbitPose {
  position: Vec3;
  target: Vec3;
  up: Vec3;
}

export interface OrbitStepResult {
  position: Vec3;
  target: Vec3;
  up: Vec3;
  /** True when vertical pitch hit the horizon-locked ±90° stop. */
  pitchClamped: boolean;
}

const HALF_PI = Math.PI * 0.5;
const ZERO_ROLL_EPS = 1e-6;
const POLE_SNAP_EPS = 1e-12;

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

/** Squared-norm length matching `viewBasis`'s overflow boundary (`zLenSq < Infinity`). */
function len(v: Vec3): number {
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

function normalize(v: Vec3, fallback: Vec3): Vec3 {
  const l = len(v);
  return Number.isFinite(l) && l > 1e-12 ? { x: v.x / l, y: v.y / l, z: v.z / l } : fallback;
}

/** Rotate vector `v` around world Y = (0, 1, 0) by `angle` radians. */
function rotateY(v: Vec3, angle: number): Vec3 {
  if (angle === 0) return { ...v };
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return {
    x: v.x * c + v.z * s,
    y: v.y,
    z: -v.x * s + v.z * c,
  };
}

/**
 * Compute one rigid-frame turntable orbit step around `pivot`.
 *
 * - `yawDelta` = `-deltaX * sensitivity` (rotation around world +Y).
 * - `pitchDeltaReq` = `+deltaY * sensitivity` (positive raises look elevation
 *   toward +90° zenith; negative lowers toward -90° nadir).
 *
 * Returns `null` when the pose or pivot distance is unusable (non-finite or
 * eye coincides with pivot).
 */
export function computeOrbitStep(
  pose: OrbitPose,
  pivot: Vec3,
  hasExternalPivot: boolean,
  yawDelta: number,
  pitchDeltaReq: number,
): OrbitStepResult | null {
  const o0 = sub(pose.position, pivot);
  const dp = len(o0);
  if (!isUsableDistance(dp, 1e-6)) return null;

  const l0 = sub(pose.target, pose.position);
  const dl = len(l0);
  if (!isUsableDistance(dl, 0)) return null;

  const b0 = viewBasis(pose.position, pose.target, pose.up);
  // Eye offset in initial camera basis B0 = [R0, U0, -F0].
  // When orbiting around camera.target (pivot === target), o0 = -dl * F0
  // analytically, so c0 = (0, 0, dp) avoids 1e-16 lateral drift at exact poles.
  const c0x = hasExternalPivot ? dot(o0, b0.right) : 0;
  const c0y = hasExternalPivot ? dot(o0, b0.up) : 0;
  const c0z = hasExternalPivot ? -dot(o0, b0.forward) : dp;

  // 1. Horizontal yaw around world Y (smooth plan-spin at exact ±90° too).
  const r1 = rotateY(b0.right, yawDelta);
  const u1 = rotateY(b0.up, yawDelta);
  const f1 = rotateY(b0.forward, yawDelta);

  // 2. Option B pitch around camera screenRight R1 with exact ±90° stop.
  const zeroRoll = Math.abs(r1.y) <= ZERO_ROLL_EPS && u1.y >= -1e-9;
  const rho = Math.hypot(f1.y, u1.y);
  let deltaTheta = 0;
  let theta2 = 0;
  let pitchClamped = false;

  if (pitchDeltaReq !== 0) {
    if (zeroRoll) {
      const theta1 = Math.atan2(-f1.y, Math.max(0, u1.y));
      theta2 = Math.max(-HALF_PI, Math.min(HALF_PI, theta1 + pitchDeltaReq));
      deltaTheta = theta2 - theta1;
      pitchClamped = Math.abs(deltaTheta) < Math.abs(pitchDeltaReq) - 1e-12;
    } else if (rho <= ZERO_ROLL_EPS) {
      // Pure 90° side-roll (R1 ≈ ±Y): avoid atan2(0, 0), apply bounded step.
      deltaTheta = Math.max(-HALF_PI, Math.min(HALF_PI, pitchDeltaReq));
    } else if (u1.y >= -1e-9) {
      // Rolled upright BCF pose: stop cleanly at the upright extremum (Uy = 0).
      const theta1 = Math.atan2(-f1.y, Math.max(0, u1.y));
      theta2 = Math.max(-HALF_PI, Math.min(HALF_PI, theta1 + pitchDeltaReq));
      deltaTheta = theta2 - theta1;
      pitchClamped = Math.abs(deltaTheta) < Math.abs(pitchDeltaReq) - 1e-12;
    } else {
      // Externally authored inverted BCF pose (Uy < 0): never snap 180° and allow
      // smooth continuous pitch in either direction across ±pi into the upright
      // hemisphere, stopping cleanly at the far upright extremum (never re-inverting).
      const rawTheta = Math.atan2(-f1.y, u1.y);
      const thetaInv = rawTheta < 0 ? rawTheta + Math.PI * 2 : rawTheta;
      const clamped = pitchDeltaReq > 0
        ? Math.min(HALF_PI * 5, thetaInv + pitchDeltaReq)
        : Math.max(-HALF_PI, thetaInv + pitchDeltaReq);
      deltaTheta = clamped - thetaInv;
      pitchClamped = Math.abs(deltaTheta) < Math.abs(pitchDeltaReq) - 1e-12;
    }
  } else if (zeroRoll) {
    theta2 = Math.atan2(-f1.y, Math.max(0, u1.y));
  }

  // Rotate (F1, U1) around R1 by -deltaTheta (exact in the R1-orthogonal plane).
  const cosD = Math.cos(deltaTheta);
  const sinD = Math.sin(deltaTheta);
  const fRaw: Vec3 = {
    x: f1.x * cosD - u1.x * sinD,
    y: f1.y * cosD - u1.y * sinD,
    z: f1.z * cosD - u1.z * sinD,
  };
  const uRaw: Vec3 = {
    x: u1.x * cosD + f1.x * sinD,
    y: u1.y * cosD + f1.y * sinD,
    z: u1.z * cosD + f1.z * sinD,
  };

  // 3. Final orthonormal basis B2 = [R2, U2, -F2].
  let r2: Vec3;
  let f2: Vec3;
  let u2: Vec3;

  if (zeroRoll) {
    r2 = normalize({ x: r1.x, y: 0, z: r1.z }, { x: 1, y: 0, z: 0 });
    if (Math.abs(theta2) >= HALF_PI - POLE_SNAP_EPS) {
      const s = theta2 >= 0 ? 1 : -1;
      f2 = { x: 0, y: -s, z: 0 };
      // Exact horizontal screen-up: R2 × F2 = (s * R2.z, 0, -s * R2.x).
      u2 = normalize({ x: s * r2.z, y: 0, z: -s * r2.x }, { x: 0, y: 0, z: -1 });
    } else {
      const fProj = dot(fRaw, r2);
      f2 = normalize(
        { x: fRaw.x - fProj * r2.x, y: fRaw.y, z: fRaw.z - fProj * r2.z },
        b0.forward,
      );
      u2 = normalize(cross(r2, f2), b0.up);
      if (u2.y < 0 && u2.y > -1e-9) {
        u2 = normalize({ x: u2.x, y: 0, z: u2.z }, { x: 0, y: 0, z: -1 });
      }
    }
  } else {
    r2 = normalize(r1, b0.right);
    const fProj = dot(fRaw, r2);
    f2 = normalize(
      { x: fRaw.x - fProj * r2.x, y: fRaw.y - fProj * r2.y, z: fRaw.z - fProj * r2.z },
      b0.forward,
    );
    u2 = normalize(cross(r2, f2), normalize(uRaw, b0.up));
  }

  // 4. Exact rigid reconstruction from the FINAL orthonormal basis B2.
  const position: Vec3 = {
    x: pivot.x + r2.x * c0x + u2.x * c0y - f2.x * c0z,
    y: pivot.y + r2.y * c0x + u2.y * c0y - f2.y * c0z,
    z: pivot.z + r2.z * c0x + u2.z * c0y - f2.z * c0z,
  };
  const target: Vec3 = hasExternalPivot
    ? { x: position.x + f2.x * dl, y: position.y + f2.y * dl, z: position.z + f2.z * dl }
    : { ...pose.target };

  return { position, target, up: u2, pitchClamped };
}

/** Unit quaternion `[x, y, z, w]` from a right-handed basis `B = [R, U, -F]`. */
function quatFromBasis(r: Vec3, u: Vec3, back: Vec3): [number, number, number, number] {
  const m00 = r.x, m01 = u.x, m02 = back.x;
  const m10 = r.y, m11 = u.y, m12 = back.y;
  const m20 = r.z, m21 = u.z, m22 = back.z;
  const trace = m00 + m11 + m22;
  let x: number, y: number, z: number, w: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const n = Math.hypot(x, y, z, w) || 1;
  return [x / n, y / n, z / n, w / n];
}

function slerpQuat(
  a: [number, number, number, number],
  b: [number, number, number, number],
  t: number,
): [number, number, number, number] {
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  let cosHalf = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (cosHalf < 0) {
    cosHalf = -cosHalf;
    bx = -bx; by = -by; bz = -bz; bw = -bw;
  }
  let s0: number, s1: number;
  if (cosHalf > 0.999999) {
    s0 = 1 - t;
    s1 = t;
  } else {
    const halfTheta = Math.acos(Math.min(1, cosHalf));
    const sinHalf = Math.sin(halfTheta);
    s0 = Math.sin((1 - t) * halfTheta) / sinHalf;
    s1 = Math.sin(t * halfTheta) / sinHalf;
  }
  const x = s0 * a[0] + s1 * bx;
  const y = s0 * a[1] + s1 * by;
  const z = s0 * a[2] + s1 * bz;
  const w = s0 * a[3] + s1 * bw;
  const n = Math.hypot(x, y, z, w) || 1;
  return [x / n, y / n, z / n, w / n];
}

/**
 * Singularity-free frame interpolation between two poses with `up` vectors
 * (handles `back -> top`, `top -> bottom`, and 180° plan spins cleanly).
 * Returns `null` if either endpoint pose is degenerate so the caller falls
 * back to linear interpolation.
 */
export function interpolateCameraFrame(
  startPos: Vec3, startTarget: Vec3, startUp: Vec3,
  endPos: Vec3, endTarget: Vec3, endUp: Vec3,
  t: number,
): OrbitPose | null {
  const d0 = len(sub(startPos, startTarget));
  const d1 = len(sub(endPos, endTarget));
  if (!isUsableDistance(d0, 1e-6) || !isUsableDistance(d1, 1e-6)) return null;

  const b0 = viewBasis(startPos, startTarget, startUp);
  const b1 = viewBasis(endPos, endTarget, endUp);
  const q0 = quatFromBasis(b0.right, b0.up, { x: -b0.forward.x, y: -b0.forward.y, z: -b0.forward.z });
  const q1 = quatFromBasis(b1.right, b1.up, { x: -b1.forward.x, y: -b1.forward.y, z: -b1.forward.z });
  const [qx, qy, qz, qw] = slerpQuat(q0, q1, t);

  // Column 1 (up) and column 2 (back = -forward) of rotation matrix from q.
  const up: Vec3 = {
    x: 2 * (qx * qy - qw * qz),
    y: 1 - 2 * (qx * qx + qz * qz),
    z: 2 * (qy * qz + qw * qx),
  };
  const back: Vec3 = {
    x: 2 * (qx * qz + qw * qy),
    y: 2 * (qy * qz - qw * qx),
    z: 1 - 2 * (qx * qx + qy * qy),
  };
  const target: Vec3 = {
    x: startTarget.x + (endTarget.x - startTarget.x) * t,
    y: startTarget.y + (endTarget.y - startTarget.y) * t,
    z: startTarget.z + (endTarget.z - startTarget.z) * t,
  };
  const d = d0 + (d1 - d0) * t;
  const position: Vec3 = {
    x: target.x + back.x * d,
    y: target.y + back.y * d,
    z: target.z + back.z * d,
  };
  return { position, target, up };
}
