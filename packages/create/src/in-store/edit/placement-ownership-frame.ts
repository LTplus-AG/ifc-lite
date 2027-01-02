/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure local-frame math for hanging a split `IfcLocalPlacement` below an
 * owning ancestor's placement (#15403).
 */

import { firstProjAxis } from '@ifc-lite/data';

export type Vec3 = readonly [number, number, number];

export interface LocalFrame3 {
  readonly o: Vec3;
  readonly x: Vec3;
  readonly y: Vec3;
  readonly z: Vec3;
  readonly isIdentityAxes: boolean;
}

function unit3(x: number, y: number, z: number): Vec3 | null {
  const len = Math.hypot(x, y, z);
  return Number.isFinite(len) && len > 1e-12 ? [x / len, y / len, z / len] : null;
}

function isUnitAxis(v: Vec3, ax: number, ay: number, az: number): boolean {
  return Math.abs(v[0] - ax) <= 1e-12 && Math.abs(v[1] - ay) <= 1e-12 && Math.abs(v[2] - az) <= 1e-12;
}

/** Build an orthonormal 3D frame from an `IfcAxis2Placement(2D|3D)`'s origin and direction ratios. */
export function extractLocalFrame(
  is2D: boolean,
  origin: Vec3,
  axisRatios: readonly number[] | null,
  refRatios: readonly number[] | null,
): LocalFrame3 | null {
  const z = is2D || !axisRatios
    ? ([0, 0, 1] as const)
    : unit3(axisRatios[0] ?? 0, axisRatios[1] ?? 0, axisRatios[2] ?? 0);
  if (!z) return null;
  const rawRef: Vec3 = refRatios
    ? [refRatios[0] ?? 1, refRatios[1] ?? 0, is2D ? 0 : (refRatios[2] ?? 0)]
    : firstProjAxis([z[0], z[1], z[2]]);
  const dot = rawRef[0] * z[0] + rawRef[1] * z[1] + rawRef[2] * z[2];
  const x = unit3(rawRef[0] - dot * z[0], rawRef[1] - dot * z[1], rawRef[2] - dot * z[2]);
  if (!x) return null;
  const y: Vec3 = [
    z[1] * x[2] - z[2] * x[1],
    z[2] * x[0] - z[0] * x[2],
    z[0] * x[1] - z[1] * x[0],
  ];
  const isIdentityAxes = isUnitAxis(x, 1, 0, 0) && isUnitAxis(y, 0, 1, 0) && isUnitAxis(z, 0, 0, 1);
  return { o: origin, x, y, z, isIdentityAxes };
}

/** True when the frame's local Z axis is parallel to the parent Z axis (`+Z` or `-Z`). */
export function hasVerticalZAxis(frame: LocalFrame3): boolean {
  return Math.hypot(frame.z[0], frame.z[1]) <= 1e-9;
}

/** Convert a point from the parent placement's parent frame into `frame`'s local coordinates. */
export function pointInLocalFrame(frame: LocalFrame3, target: Vec3): [number, number, number] {
  if (frame.isIdentityAxes) {
    return [
      frame.o[0] === 0 ? target[0] : target[0] - frame.o[0],
      frame.o[1] === 0 ? target[1] : target[1] - frame.o[1],
      frame.o[2] === 0 ? target[2] : target[2] - frame.o[2],
    ];
  }
  const dx = target[0] - frame.o[0];
  const dy = target[1] - frame.o[1];
  const dz = target[2] - frame.o[2];
  return [
    dx * frame.x[0] + dy * frame.x[1] + dz * frame.x[2],
    dx * frame.y[0] + dy * frame.y[1] + dz * frame.y[2],
    dx * frame.z[0] + dy * frame.z[1] + dz * frame.z[2],
  ];
}

/** Convert a direction vector from the parent placement's parent frame into `frame`'s local basis. */
export function directionInLocalFrame(frame: LocalFrame3, dir: Vec3): [number, number, number] {
  if (frame.isIdentityAxes) return [dir[0], dir[1], dir[2]];
  return [
    dir[0] * frame.x[0] + dir[1] * frame.x[1] + dir[2] * frame.x[2],
    dir[0] * frame.y[0] + dir[1] * frame.y[1] + dir[2] * frame.y[2],
    dir[0] * frame.z[0] + dir[1] * frame.z[1] + dir[2] * frame.z[2],
  ];
}
