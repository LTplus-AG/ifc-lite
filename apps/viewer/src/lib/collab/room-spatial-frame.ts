/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The coordinate frame of a room's spatial facts (#6499), and the value checks its decoder shares. Split out of room-spatial-context.ts. */
import type { AABB, CoordinateInfo, RtcFrame, Vec3 } from '@ifc-lite/geometry';

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function parseVec3(value: unknown): Vec3 | null {
  if (!record(value) || !finite(value.x) || !finite(value.y) || !finite(value.z)) return null;
  return { x: value.x, y: value.y, z: value.z };
}
function parseBounds(value: unknown): AABB | null {
  if (!record(value)) return null;
  const min = parseVec3(value.min);
  const max = parseVec3(value.max);
  if (!min || !max) return null;
  return min.x <= max.x && min.y <= max.y && min.z <= max.z ? { min, max } : null;
}
export function parseOptionalFinite(value: unknown): { ok: true; value: number | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  return finite(value) ? { ok: true, value } : { ok: false };
}
export function parseCoordinateInfo(value: unknown): CoordinateInfo | null {
  if (!record(value) || typeof value.hasLargeCoordinates !== 'boolean') return null;
  const originShift = parseVec3(value.originShift);
  const originalBounds = parseBounds(value.originalBounds);
  const shiftedBounds = parseBounds(value.shiftedBounds);
  if (!originShift || !originalBounds || !shiftedBounds) return null;
  const buildingRotation = parseOptionalFinite(value.buildingRotation);
  const lengthUnitScale = parseOptionalFinite(value.lengthUnitScale);
  const boundsRecoveryFallbackCount = parseOptionalFinite(value.boundsRecoveryFallbackCount);
  if (!buildingRotation.ok || !lengthUnitScale.ok || !boundsRecoveryFallbackCount.ok) return null;
  if (lengthUnitScale.value !== undefined && lengthUnitScale.value <= 0) return null;
  let wasmRtcOffset: Vec3 | undefined;
  if (value.wasmRtcOffset !== undefined) {
    wasmRtcOffset = parseVec3(value.wasmRtcOffset) ?? undefined;
    if (!wasmRtcOffset) return null;
  }
  let wasmRtcFrame: RtcFrame | undefined;
  if (value.wasmRtcFrame !== undefined) {
    const frameVec = parseVec3(value.wasmRtcFrame);
    if (!frameVec || !record(value.wasmRtcFrame) || typeof value.wasmRtcFrame.needsShift !== 'boolean') return null;
    wasmRtcFrame = { ...frameVec, needsShift: value.wasmRtcFrame.needsShift };
  }
  let siteOrigin: Vec3 | undefined;
  if (value.siteOrigin !== undefined) {
    const parsed = parseVec3(value.siteOrigin);
    if (!parsed) return null;
    siteOrigin = parsed;
  }
  return {
    originShift,
    originalBounds,
    shiftedBounds,
    hasLargeCoordinates: value.hasLargeCoordinates,
    ...(boundsRecoveryFallbackCount.value !== undefined ? { boundsRecoveryFallbackCount: boundsRecoveryFallbackCount.value } : {}),
    ...(wasmRtcOffset !== undefined ? { wasmRtcOffset } : {}),
    ...(wasmRtcFrame !== undefined ? { wasmRtcFrame } : {}),
    ...(buildingRotation.value !== undefined ? { buildingRotation: buildingRotation.value } : {}),
    ...(siteOrigin !== undefined ? { siteOrigin } : {}),
    ...(lengthUnitScale.value !== undefined ? { lengthUnitScale: lengthUnitScale.value } : {}),
  };
}
