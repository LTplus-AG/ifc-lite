/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure state/validation helpers for {@link Camera}: initial state construction,
 * aspect/FOV/lens-shift setters, surface-aware zoom gating, adaptive fit policy,
 * and projection/bounds setters.
 */

import { MathUtils } from './math.js';
import type { InteractionMode } from './camera-controls.js';
import type { CameraInternalState, ProjectionMode } from './camera-state.js';
import { pickFitPolicy, type Bounds3, type FitPolicy, type PickFitPolicyOptions } from './camera-fit-policy.js';
import {
  DEFAULT_ORTHO_SIZE,
  isUsableBounds,
  isUsableLensShift,
  usableOrthoSize,
} from './camera-guards.js';
import {
  advanceSurfaceZoom,
  resetSurfaceZoomState,
  type SurfaceZoomPoint,
  type SurfaceZoomState,
} from './camera-surface-zoom.js';
import { canAdmitZoomPose } from './camera-zoom.js';
import { CAMERA_CONSTANTS } from './constants.js';

/** Build the default Y-up camera state shared across camera sub-systems. */
export function createInitialCameraState(): CameraInternalState {
  // Geometry is converted from IFC Z-up to WebGL Y-up during import
  return {
    camera: {
      position: { x: 50, y: 50, z: 100 },
      target: { x: 0, y: 0, z: 0 },
      up: { x: 0, y: 1, z: 0 }, // Y-up (standard WebGL)
      fov: Math.PI / 4,
      aspect: 1,
      near: 0.1,
      far: 100000, // Increased default far plane for large models
    },
    viewMatrix: MathUtils.identity(),
    projMatrix: MathUtils.identity(),
    viewProjMatrix: MathUtils.identity(),
    projectionMode: 'perspective',
    orthoSize: DEFAULT_ORTHO_SIZE, // Half-height in world units
    sceneBounds: null,
    orbitAnchorBounds: null,
    depthOnlyBounds: null,
    lensShift: { x: 0, y: 0 },
  };
}

/**
 * Apply a viewport aspect ratio to camera state; returns true when matrices need updating.
 */
export function applyCameraAspect(
  state: CameraInternalState,
  surfaceZoom: SurfaceZoomState,
  aspect: number,
): boolean {
  // The other multiplicand of the orthographic half-width, and a direct
  // input to the perspective matrix. It arrives as a raw `width / height`
  // from the canvas, so a zero-height (collapsed or detached) canvas hands
  // this `Infinity` or `NaN`, and either poisons both projection branches
  // exactly like a malformed pose does (#2441). Keep the last usable ratio
  // instead: it is a viewport property, so the previous frame's is a far
  // better answer than any constant.
  if (!Number.isFinite(aspect) || aspect <= 0) return false;
  // A redundant viewport update must not invalidate a pending pick snapshot (#6882).
  if (aspect === state.camera.aspect) return false;
  state.camera.aspect = aspect;
  resetSurfaceZoomState(surfaceZoom);
  return true;
}

/**
 * Apply a vertical field of view in radians; returns true when matrices need updating.
 */
export function applyCameraFov(
  state: CameraInternalState,
  surfaceZoom: SurfaceZoomState,
  fov: number,
): boolean {
  // The clamp below is NaN-transparent, so on its own it would store a NaN
  // fov — and that leaks well past the projection matrix: `getFOV()` feeds
  // saved viewpoints, and `fitBoundsAdaptive` feeds it to `pickFitPolicy`,
  // which would hand back a NaN pose. `applyViewpoint` checks a restored
  // viewpoint's `orthoSize` but not its `fov`, so a malformed file-supplied
  // value reaches here unvalidated (#2441). Keep the current fov instead.
  if (!Number.isFinite(fov)) return false;
  const next = Math.max(0.01, Math.min(Math.PI - 0.01, fov));
  if (next !== state.camera.fov) {
    state.camera.fov = next;
    resetSurfaceZoomState(surfaceZoom);
  }
  return true;
}

/**
 * Apply normalized off-axis lens shift `(x, y)`; returns true when matrices need updating.
 */
export function applyCameraLensShift(
  state: CameraInternalState,
  surfaceZoom: SurfaceZoomState,
  x: number,
  y: number,
): boolean {
  if (!isUsableLensShift(x) || !isUsableLensShift(y)) return false;
  const shift = state.lensShift;
  if (shift.x === x && shift.y === y) return false;
  state.lensShift = { x, y };
  resetSurfaceZoomState(surfaceZoom);
  return true;
}

/** One zoom-in notch toward a picked surface point (#5393, #13193). */
export function applyCameraSurfaceZoom(
  state: CameraInternalState,
  interactionMode: InteractionMode,
  surfaceZoom: SurfaceZoomState,
  delta: number,
  point: SurfaceZoomPoint,
): { handled: boolean; nextSurfaceZoom: SurfaceZoomState; changed: boolean } {
  if (interactionMode !== 'all' || state.projectionMode !== 'perspective') {
    return { handled: false, nextSurfaceZoom: surfaceZoom, changed: false };
  }
  const budget = Math.min(Math.abs(delta) * CAMERA_CONSTANTS.ZOOM_SENSITIVITY, CAMERA_CONSTANTS.MAX_ZOOM_DELTA);
  const next = advanceSurfaceZoom(state, point, budget, surfaceZoom);
  if (!next) {
    return { handled: false, nextSurfaceZoom: surfaceZoom, changed: false };
  }
  if (!canAdmitZoomPose(next, state.camera)) {
    return { handled: true, nextSurfaceZoom: surfaceZoom, changed: false }; // Handled, but unsafe: keep pose & detent unchanged.
  }
  Object.assign(state.camera.position, next.position);
  Object.assign(state.camera.target, next.target);
  return { handled: true, nextSurfaceZoom: next.nextState, changed: true };
}

/** The policy's orthographic half-height, in orthographic mode and when usable; else undefined. */
export function resolveFitOrthoSize(state: CameraInternalState, policy: FitPolicy): number | undefined {
  if (state.projectionMode !== 'orthographic' || policy.orthoSize === undefined) return undefined;
  return usableOrthoSize(policy.orthoSize) ?? undefined;
}

/** Apply a `FitPolicy` pose snapshot without animation (#8802 R6). */
export function applyCameraFitPolicySnap(
  state: CameraInternalState,
  surfaceZoom: SurfaceZoomState,
  policy: FitPolicy,
): void {
  resetSurfaceZoomState(surfaceZoom);
  state.camera.position = { ...policy.position };
  state.camera.target = { ...policy.target };
  state.camera.up = { ...policy.up };
  // Orthographic scale is the half-height, not the distance (#8802 R6).
  const orthoSize = resolveFitOrthoSize(state, policy);
  if (orthoSize !== undefined) state.orthoSize = orthoSize;
}

/** Resolve an adaptive fit policy or report the existing finite pose on unusable bounds (#2461). */
export function resolveAdaptiveFitPolicy(
  state: CameraInternalState,
  getDistance: () => number,
  bounds: Bounds3,
  viewportShortPx?: number,
): { policy: FitPolicy; usable: boolean } {
  // `pickFitPolicy` is pure and would hand back a non-finite pose for an
  // infinite or inverted box, which `snapToFitPolicy` writes verbatim into
  // position, target AND up — the widest single write in the class. This is
  // the auto-fit that runs as geometry streams, so the box comes straight
  // from the model (#2461). Report the pose the camera already has: applying
  // it is a no-op, which is exactly the intended outcome, and callers only
  // read `policy.kind`.
  if (!isUsableBounds(bounds.min, bounds.max)) {
    return {
      usable: false,
      policy: {
        kind: 'compact',
        aspect: 1,
        target: { ...state.camera.target },
        position: { ...state.camera.position },
        up: { ...state.camera.up },
        distance: getDistance(),
      },
    };
  }

  const fitOpts: PickFitPolicyOptions = {
    fovY: state.camera.fov,
    viewportShortPx,
    // The live viewport shape, so a portrait (phone) viewport frames the
    // whole model across its narrower horizontal field.
    aspect: state.camera.aspect,
  };
  return { usable: true, policy: pickFitPolicy(bounds, fitOpts) };
}

/** Switch perspective/orthographic projection mode, deriving `orthoSize` from current distance when transitioning to ortho. */
export function applyCameraProjectionMode(
  state: CameraInternalState,
  surfaceZoom: SurfaceZoomState,
  mode: ProjectionMode,
  getDistance: () => number,
): boolean {
  if (state.projectionMode === mode) return false;

  if (mode === 'orthographic') {
    // Calculate orthoSize from current perspective view so the model appears
    // the same size. This reads the raw pose, so a non-finite position or
    // target — a malformed viewpoint reaches the public setters unvalidated
    // — makes it NaN, and BCF viewpoints carry the projection mode that gets
    // us here. Go through the same clamp the setter uses, and keep the
    // previous half-height when the pose yields nothing usable (#2441).
    const derived = usableOrthoSize(getDistance() * Math.tan(state.camera.fov / 2));
    if (derived !== null) state.orthoSize = derived;
  }

  state.projectionMode = mode;
  resetSurfaceZoomState(surfaceZoom);
  return true;
}

/** Apply orthographic half-height if finite/usable (#2441); returns true when matrices need updating. */
export function applyCameraOrthoSize(
  state: CameraInternalState,
  surfaceZoom: SurfaceZoomState,
  size: number,
): boolean {
  // `Math.max(0.01, NaN)` is `NaN`: the floor does not reject a non-finite
  // size, it forwards it (#2441). A rejected size leaves the current one in
  // place, which is finite, so `getOrthoSize()` cannot hand a NaN back out
  // into a saved viewpoint either.
  const next = usableOrthoSize(size);
  if (next === null) return false;
  if (next !== state.orthoSize) resetSurfaceZoomState(surfaceZoom);
  state.orthoSize = next;
  return true;
}

/** Store scene bounds for orthographic near/far computation (#12878); returns true when matrices need updating. */
export function applyCameraSceneBounds(
  state: CameraInternalState,
  bounds: Bounds3 | null,
  options?: { preservePerspectivePick?: boolean },
): boolean {
  if (bounds !== null && !isUsableBounds(bounds.min, bounds.max)) return false;
  state.sceneBounds = bounds;
  if (options?.preservePerspectivePick && state.projectionMode !== 'orthographic') return false;
  return true;
}

/** Store depth-only bounds widening orthographic near/far without affecting fit or pivots; returns true when matrices need updating. */
export function applyCameraDepthOnlyBounds(
  state: CameraInternalState,
  bounds: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null,
): boolean {
  if (bounds !== null && !isUsableBounds(bounds.min, bounds.max)) return false;
  state.depthOnlyBounds = bounds;
  return true;
}
