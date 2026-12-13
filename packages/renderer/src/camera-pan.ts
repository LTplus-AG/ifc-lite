/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Adaptive 1:1 surface-locked camera pan math for perspective and orthographic
 * projections.
 *
 * Perspective pan scales by `2 * d_pan * tan(fov / 2) / canvasHeight` per CSS
 * pixel (and `aspect / canvasWidth` horizontally when `canvasWidth` is given),
 * where `d_pan = dot(surfacePoint - eye, forward)` is the view-axis depth of
 * the grabbed surface under the pointer. Orthographic pan scales by
 * `2 * orthoSize / canvasHeight` per CSS pixel, completely independent of
 * camera-to-target `dist`.
 *
 * Pure with respect to `CameraInternalState` so `CameraControls.pan` can
 * validate `#7493` RTE coordinate envelope admission atomically before mutating
 * `position`, `target`, or `orbitCenter`.
 */

import type { Vec3 } from './types.js';
import type { CameraInternalState } from './camera-state.js';
import { CAMERA_CONSTANTS as CC } from './constants.js';
import { viewBasis } from './math.js';
import {
  areFiniteNumbers,
  DEFAULT_ORTHO_SIZE,
  isUsableBounds,
  isUsableDistance,
  isUsableUp,
  usableOrthoSize,
} from './camera-guards.js';
import { targetDepthFloor } from './camera-zoom.js';
import { MAX_RTE_SOURCE_ABS_METRES } from './relative-to-eye.js';

export interface PanOptions {
  /** Viewport height in CSS pixels (`rect.height`, #5383) for exact 1:1 cursor tracking. */
  canvasHeight?: number;
  /** Optional viewport width in CSS pixels (`rect.width`); defaults to `canvasHeight * aspect`. */
  canvasWidth?: number;
  /** World-space point on the grabbed visible surface under the pointer (perspective depth `d_pan`). */
  surfacePoint?: Vec3;
  /** Explicit positive view-axis depth `d_pan` in metres (used when `surfacePoint` is omitted). */
  depth?: number;
}

/**
 * Reference CSS viewport height (≈ 828.427 px) at which `2 * tan(DEFAULT_FOV / 2) / H`
 * equals `CAMERA_CONSTANTS.PAN_SPEED_MULTIPLIER` (`0.001`). Keeps legacy no-viewport
 * `camera.pan(dx, dy)` continuous across perspective and orthographic modes.
 */
const DEFAULT_PAN_VIEWPORT_HEIGHT =
  (2 * Math.tan(CC.DEFAULT_FOV * 0.5)) / CC.PAN_SPEED_MULTIPLIER;

const FALLBACK_UP: Vec3 = { x: 0, y: 1, z: 0 };

function isUsableExtent(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0;
}

/** Defensively clone `PanOptions` before storing on pan inertia state. */
export function clonePanOptions(options?: PanOptions): PanOptions | undefined {
  if (!options) return undefined;
  return {
    canvasHeight: options.canvasHeight,
    canvasWidth: options.canvasWidth,
    depth: options.depth,
    surfacePoint: options.surfacePoint ? { ...options.surfacePoint } : undefined,
  };
}

function usableScaledBounds(bounds: { min: Vec3; max: Vec3 } | null): { bounds: { min: Vec3; max: Vec3 }; radius: number } | null {
  if (!bounds || !isUsableBounds(bounds.min, bounds.max)) return null;
  const radius = Math.hypot(
    bounds.max.x - bounds.min.x,
    bounds.max.y - bounds.min.y,
    bounds.max.z - bounds.min.z,
  ) * 0.5;
  return Number.isFinite(radius) && radius > 0 ? { bounds, radius } : null;
}

/**
 * Empty-sky / fallback view-axis depth when no valid foreground surface hit is
 * available. Uses `dist = |position - target|`, bounded above by the scene
 * bounding sphere's far depth (`d_center + R`) when the scene lies in front of
 * the camera so a stale deep target cannot make close-up sky panning explode.
 */
function fallbackPanDepth(state: CameraInternalState, forward: Vec3, dist: number): number {
  if (dist === 0) return 0;
  const resolved = usableScaledBounds(state.orbitAnchorBounds) ?? usableScaledBounds(state.sceneBounds);
  if (resolved) {
    const { bounds, radius } = resolved;
    const p = state.camera.position;
    const cx = (bounds.min.x + bounds.max.x) * 0.5;
    const cy = (bounds.min.y + bounds.max.y) * 0.5;
    const cz = (bounds.min.z + bounds.max.z) * 0.5;
    const dCenter = (cx - p.x) * forward.x + (cy - p.y) * forward.y + (cz - p.z) * forward.z;
    const dFar = dCenter + radius;
    if (Number.isFinite(dFar) && dFar > 0) {
      const cap = Math.max(dFar, targetDepthFloor(state));
      if (dist > cap) return cap;
    }
  }
  return dist;
}

/**
 * Resolve view-axis depth `d_pan` (metres) for perspective panning:
 * 1. Validated visible `surfacePoint` (`dot(surfacePoint - eye, forward) >= nearClip`),
 * 2. Validated explicit `depth` (`>= nearClip`),
 * 3. Bounded `fallbackPanDepth(state, forward, dist)`.
 */
export function resolvePerspectivePanDepth(
  state: CameraInternalState,
  forward: Vec3,
  dist: number,
  options?: PanOptions,
): number {
  const nearClip = Number.isFinite(state.camera.near) && state.camera.near > 0
    ? state.camera.near * 0.99
    : 1e-4;

  const sp = options?.surfacePoint;
  if (sp && areFiniteNumbers(sp.x, sp.y, sp.z)) {
    const p = state.camera.position;
    const dSurface = (sp.x - p.x) * forward.x + (sp.y - p.y) * forward.y + (sp.z - p.z) * forward.z;
    if (Number.isFinite(dSurface) && dSurface >= nearClip) {
      return dSurface;
    }
  }

  const explicit = options?.depth;
  if (explicit !== undefined && Number.isFinite(explicit) && explicit >= nearClip) {
    return explicit;
  }

  return fallbackPanDepth(state, forward, dist);
}

/**
 * Compute the world-space lateral translation for a pan gesture `(deltaX, deltaY)`
 * in CSS pixels. Returns `null` when deltas, pose, or resulting offset are non-finite.
 *
 * Preserves:
 * - Drag sign convention: positive `deltaX` (right) translates camera left (`-screenRight`),
 *   positive `deltaY` (down) translates camera up (`+screenUp`), so grabbed geometry moves
 *   with the pointer.
 * - `#2441` malformed pose / non-finite `up` fallback (all non-finite `up` vectors degrade
 *   identically to `(0, 1, 0)`).
 * - `#9501` zero-tilt orthographic plans (pure translation orthogonal to `forward`).
 */
export function computePanOffset(
  state: CameraInternalState,
  deltaX: number,
  deltaY: number,
  options?: PanOptions,
): Vec3 | null {
  if (!areFiniteNumbers(deltaX, deltaY)) return null;

  const { position, target, up, fov, aspect } = state.camera;
  if (!areFiniteNumbers(position.x, position.y, position.z, target.x, target.y, target.z)) {
    return null;
  }
  const dist = Math.hypot(position.x - target.x, position.y - target.y, position.z - target.z);
  if (!isUsableDistance(dist, 0)) return null;

  // Match `MathUtils.lookAt`'s exact orthonormal screen basis while collapsing any
  // non-finite `up` to world +Y so malformed plan views degrade deterministically (#2441).
  const basis = viewBasis(position, target, isUsableUp(up) ? up : FALLBACK_UP);

  let halfHeight: number;
  if (state.projectionMode === 'orthographic') {
    halfHeight = usableOrthoSize(state.orthoSize) ?? DEFAULT_ORTHO_SIZE;
  } else {
    const safeFov = Number.isFinite(fov) && fov > 0 && fov < Math.PI ? fov : CC.DEFAULT_FOV;
    const dPan = resolvePerspectivePanDepth(state, basis.forward, dist, options);
    halfHeight = dPan * Math.tan(safeFov * 0.5);
  }

  const effectiveHeight = isUsableExtent(options?.canvasHeight)
    ? options.canvasHeight
    : DEFAULT_PAN_VIEWPORT_HEIGHT;
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const worldPerPxY = (2 * halfHeight) / effectiveHeight;
  const worldPerPxX = isUsableExtent(options?.canvasWidth)
    ? (2 * halfHeight * safeAspect) / options.canvasWidth
    : worldPerPxY;

  const worldDx = deltaX * worldPerPxX;
  const worldDy = deltaY * worldPerPxY;
  const offset: Vec3 = {
    x: -basis.right.x * worldDx + basis.up.x * worldDy,
    y: -basis.right.y * worldDx + basis.up.y * worldDy,
    z: -basis.right.z * worldDx + basis.up.z * worldDy,
  };
  return areFiniteNumbers(offset.x, offset.y, offset.z) ? offset : null;
}

function pointMagnitude(p: Vec3): number {
  return areFiniteNumbers(p.x, p.y, p.z)
    ? Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z))
    : Infinity;
}

function canAdmitTranslatedPoint(before: Vec3, offset: Vec3): boolean {
  const nextMag = pointMagnitude({ x: before.x + offset.x, y: before.y + offset.y, z: before.z + offset.z });
  if (nextMag <= MAX_RTE_SOURCE_ABS_METRES) return true;
  const beforeMag = pointMagnitude(before);
  return Number.isFinite(nextMag) && Number.isFinite(beforeMag) && nextMag < beforeMag;
}

/**
 * Atomic `#7493` RTE envelope gate for `CameraControls.pan`: verifies every
 * point `translateAll` moves (`position`, `target`, and `orbitCenter` when set)
 * stays within `MAX_RTE_SOURCE_ABS_METRES` or strictly recovers inward.
 */
export function canAdmitPanTranslation(
  camera: { position: Vec3; target: Vec3 },
  orbitCenter: Vec3 | null,
  offset: Vec3,
): boolean {
  return canAdmitTranslatedPoint(camera.position, offset)
    && canAdmitTranslatedPoint(camera.target, offset)
    && (!orbitCenter || canAdmitTranslatedPoint(orbitCenter, offset));
}
