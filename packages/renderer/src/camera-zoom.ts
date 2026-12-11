/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Zoom pose calculations shared by direct gestures and camera inertia. */
import type { Vec3 } from './types.js';
import type { CameraInternalState } from './camera-state.js';
import { MathUtils } from './math.js';
import { isUsableBounds, isUsableUp, usableOrthoSize } from './camera-guards.js';
import { MAX_RTE_SOURCE_ABS_METRES } from './relative-to-eye.js';
import { activeLensShift } from './camera-matrices.js';

/** Fallback scene scale radius (metres) when no scene bounds have been set. */
const FALLBACK_SCALE_RADIUS = 1.0;
/** Exponential close-up recovery growth rate per unit normalized zoom-out delta. */
const CLOSEUP_RECOVERY_RATE = 3.2;
/** Minimum close-up zoom-out floor per 0.1-unit notch as a share of scene radius. */
const CLOSEUP_RECOVERY_FLOOR_SHARE = 0.004;

function normalizedScreenRight(forward: Vec3, up: Vec3): Vec3 {
  const v = MathUtils.cross(forward, up);
  const length = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
  const scale = 1 / length;
  return Number.isFinite(length) && length > 1e-10
    ? { x: v.x * scale, y: v.y * scale, z: v.z * scale } : { x: 0, y: 0, z: 0 };
}

function boundsRadius(bounds: { min: Vec3; max: Vec3 } | null): number | null {
  if (!bounds || !isUsableBounds(bounds.min, bounds.max)) return null;
  const radius = Math.hypot(
    bounds.max.x - bounds.min.x,
    bounds.max.y - bounds.min.y,
    bounds.max.z - bounds.min.z,
  ) * 0.5;
  return Number.isFinite(radius) && radius > 0 ? radius : null;
}

/**
 * Scene bounding-sphere radius from `orbitAnchorBounds`, falling back to
 * `sceneBounds` when the orbit bounds are absent or degenerate (e.g. point-sized).
 * Translation-invariant (`max - min`), so georeferenced scenes yield local scale.
 */
export function sceneScaleRadius(state: CameraInternalState): number | null {
  return boundsRadius(state.orbitAnchorBounds) ?? boundsRadius(state.sceneBounds);
}

/**
 * Healthy minimum `|position - target|` floor (metres). Keeps pan, plain zoom,
 * and close-up orbit responsive and well above `MIN_PERSPECTIVE_DISTANCE`,
 * without affecting perspective framing or the `0.01 m` adaptive near plane.
 */
export function targetDepthFloor(state: CameraInternalState): number {
  const radius = sceneScaleRadius(state);
  return radius !== null ? Math.max(0.01, Math.min(0.5, radius * 0.02)) : 0.05;
}

/** C¹ smoothstep weight: 0 at normal range (`>= 0.75 R`), 1 in close-up (`<= 0.25 R`). */
function closeUpBlend(span: number, scaleRadius: number): number {
  const ratio = span / scaleRadius;
  const t = Math.max(0, Math.min(1, (0.75 - ratio) / 0.5));
  return t * t * (3 - 2 * t);
}

/** Next orthographic half-height for one zoom notch (`normalizedDelta > 0` zooms out). */
export function computeOrthoZoomSize(state: CameraInternalState, normalizedDelta: number): number | null {
  const current = state.orthoSize;
  if (normalizedDelta <= 0) {
    return usableOrthoSize(current * (1 + normalizedDelta));
  }
  const scaleRadius = sceneScaleRadius(state) ?? FALLBACK_SCALE_RADIUS;
  const w = closeUpBlend(current, scaleRadius);
  if (w === 0) {
    return usableOrthoSize(current * (1 + normalizedDelta));
  }
  const growNormal = current * normalizedDelta;
  const growClose = current * (Math.exp(CLOSEUP_RECOVERY_RATE * normalizedDelta) - 1)
    + CLOSEUP_RECOVERY_FLOOR_SHARE * scaleRadius * (normalizedDelta / 0.1);
  return usableOrthoSize(current + (1 - w) * growNormal + w * growClose);
}

export interface PerspectiveZoomStep {
  newDistance: number;
  /** Signed forward translation of target (and orbitCenter). */
  dolly: number;
  /** Signed forward translation of eye (positive zooming in, negative zooming out). */
  eyeForwardDelta: number;
}

/**
 * Scale-aware perspective dolly-zoom step (`normalizedDelta < 0` zooms in,
 * `> 0` zooms out).
 *
 * - Normal viewing (`d >= 0.75 R`): half dolly + half distance change (`~5%`
 *   distance growth per 100 px notch, matching `#9507`).
 * - Zoom-in at `d <= d_floor`: transitions continuously to pure forward dolly
 *   at `d_floor`, never collapsing to `10 µm` or freezing.
 * - Zoom-out from close-up (`d < 0.75 R`): smoothly blends in scale-aware
 *   pull-back so `<= 25` nominal notches always recover to `>= 0.5 R`.
 */
export function computePerspectiveZoomStep(
  state: CameraInternalState,
  distance: number,
  normalizedDelta: number,
  fastZoom?: boolean,
): PerspectiveZoomStep {
  if (fastZoom) {
    const step = -distance * normalizedDelta;
    return { newDistance: distance, dolly: step, eyeForwardDelta: step };
  }

  if (normalizedDelta < 0) {
    const u = -normalizedDelta;
    const floor = targetDepthFloor(state);
    const effectiveDist = Math.max(distance, floor);
    const step = effectiveDist * u;
    const newDistance = Math.max(floor, distance - step * 0.5);
    const dolly = step - (distance - newDistance);
    return { newDistance, dolly, eyeForwardDelta: step };
  }

  const u = normalizedDelta;
  const scaleRadius = sceneScaleRadius(state) ?? FALLBACK_SCALE_RADIUS;
  const w = closeUpBlend(distance, scaleRadius);
  if (w === 0) {
    const halfStep = distance * u * 0.5;
    return { newDistance: distance + halfStep, dolly: -halfStep, eyeForwardDelta: -(distance * u) };
  }
  const distGrowNormal = distance * u * 0.5;
  const distGrowClose = distance * (Math.exp(CLOSEUP_RECOVERY_RATE * u) - 1)
    + CLOSEUP_RECOVERY_FLOOR_SHARE * scaleRadius * (u / 0.1);
  const distGrow = (1 - w) * distGrowNormal + w * distGrowClose;
  const targetBack = (1 - w) * distGrowNormal;
  return {
    newDistance: distance + distGrow,
    dolly: -targetBack,
    eyeForwardDelta: -(targetBack + distGrow),
  };
}

interface ZoomPose { position: Vec3; target: Vec3 }

/** Largest absolute coordinate; invalid coordinates cannot be admitted. */
function poseMagnitude(pose: ZoomPose): number {
  const values = [pose.position.x, pose.position.y, pose.position.z, pose.target.x, pose.target.y, pose.target.z];
  return values.every(Number.isFinite) ? Math.max(...values.map(Math.abs)) : Infinity;
}

/** #7493: prevent zoom leaving the envelope, but preserve recovery after another
 * control has moved outside it. Each recovery step must strictly reduce excess. */
export function canAdmitZoomPose(next: ZoomPose, before: ZoomPose): boolean {
  const magnitude = poseMagnitude(next);
  return magnitude <= MAX_RTE_SOURCE_ABS_METRES
    || (Number.isFinite(magnitude) && Number.isFinite(poseMagnitude(before)) && magnitude < poseMagnitude(before));
}

export function captureZoomState(state: CameraInternalState, pivot: Vec3 | null) {
  return {
    position: { ...state.camera.position },
    target: { ...state.camera.target },
    orthoSize: state.orthoSize,
    pivot: pivot ? { ...pivot } : null,
  };
}

/** Refuse an unsafe notch atomically, including its cursor anchor and pivot.
 * The unchanged frame remains usable and the opposite gesture can recover.
 * Do not clamp axes separately: that would rotate the viewing direction. */
export function acceptZoomStep(state: CameraInternalState, pivot: Vec3 | null, before: ReturnType<typeof captureZoomState>): boolean {
  if (canAdmitZoomPose(state.camera, before)) return true;
  // Orthographic centred zoom changes only scale, so it cannot worsen an
  // existing coordinate violation. Keep cursor translations on the strict gate.
  if (state.projectionMode === 'orthographic' && Number.isFinite(poseMagnitude(state.camera))
    && (['x', 'y', 'z'] as const).every((axis) => state.camera.position[axis] === before.position[axis]
      && state.camera.target[axis] === before.target[axis])) return true;
  Object.assign(state.camera.position, before.position);
  Object.assign(state.camera.target, before.target);
  state.orthoSize = before.orthoSize;
  if (pivot && before.pivot) Object.assign(pivot, before.pivot);
  return false;
}

/** Orthographic: set view volume size, keep camera distance unchanged. */
export function zoomOrthographic(state: CameraInternalState, dir: Vec3, nextOrthoSize: number): void {
  state.orthoSize = nextOrthoSize;
  state.camera.position.x = state.camera.target.x + dir.x;
  state.camera.position.y = state.camera.target.y + dir.y;
  state.camera.position.z = state.camera.target.z + dir.z;
}

/** Apply a precomputed perspective zoom step to target, orbitCenter, and eye. */
export function zoomPerspective(
  state: CameraInternalState,
  orbitCenter: Vec3 | null,
  forward: Vec3,
  step: PerspectiveZoomStep,
): void {
  const dollyOffset = { x: forward.x * step.dolly, y: forward.y * step.dolly, z: forward.z * step.dolly };
  for (const point of orbitCenter ? [state.camera.target, orbitCenter] : [state.camera.target]) {
    point.x += dollyOffset.x;
    point.y += dollyOffset.y;
    point.z += dollyOffset.z;
  }
  const t = state.camera.target;
  Object.assign(state.camera.position, {
    x: t.x - forward.x * step.newDistance,
    y: t.y - forward.y * step.newDistance,
    z: t.z - forward.z * step.newDistance,
  });
}

/**
 * Shift target laterally so the world point under the cursor stays anchored on
 * screen.
 *
 * `lateralHalfHeightDelta` is `eyeForwardDelta * tan(fov/2)` in perspective
 * (so `distance` cancels and cannot blow up as `distance -> 0`) and
 * `orthoSizeBefore - orthoSizeAfter` in orthographic.
 */
export function shiftTargetTowardsMouse(
  state: CameraInternalState,
  forward: Vec3,
  lateralHalfHeightDelta: number,
  mouseX: number,
  mouseY: number,
  canvasWidth: number,
  canvasHeight: number,
): void {
  if (!isUsableUp(state.camera.up) || !Number.isFinite(lateralHalfHeightDelta) || lateralHalfHeightDelta === 0) return;

  // The target plane spans the unshifted frustum, so remove perspective lens shift (#8688).
  const shift = activeLensShift(state);
  const ndcX = (mouseX / canvasWidth) * 2 - 1 - shift.x;
  const ndcY = 1 - (mouseY / canvasHeight) * 2 - shift.y;
  if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY)) return;

  const right = normalizedScreenRight(forward, state.camera.up);
  const actualUp = MathUtils.cross(right, forward);

  const scaleX = ndcX * state.camera.aspect * lateralHalfHeightDelta;
  const scaleY = ndcY * lateralHalfHeightDelta;
  const dx = right.x * scaleX + actualUp.x * scaleY;
  const dy = right.y * scaleX + actualUp.y * scaleY;
  const dz = right.z * scaleX + actualUp.z * scaleY;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) return;

  const t = state.camera.target;
  t.x += dx;
  t.y += dy;
  t.z += dz;
}
