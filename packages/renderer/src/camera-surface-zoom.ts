/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Surface-aware perspective zoom-in (#5393) with:
 * - Slice-independent exponential approach (`exp(-APPROACH_RATE * u)`) so
 *   `wheel-zoom-smoother`, trackpads, and discrete notches cover identical
 *   distance for the same delivered budget and keep the picked surface pinned
 *   under the cursor.
 * - Healthy forward target depth floor (`d_floor`) so `|position - target|`
 *   never collapses to `0.02 m` (eliminating post-closeup zoom-out & pan crawl).
 * - Near-plane stray depth-probe protection so clipped near-plane pixels never
 *   collapse the target or stall zoom.
 * - Conserved-budget tactile detent (`PUSH_THROUGH_BUDGET`) followed by
 *   deliberate push-through along the validated hit ray + wall-thickness grace
 *   so users can enter building interiors cleanly even through double-sided
 *   thick IFC walls.
 */

import type { Vec3 } from './types.js';
import type { CameraInternalState } from './camera-state.js';
import { sceneScaleRadius, targetDepthFloor } from './camera-zoom.js';

/** Default standoff (metres) when no scene scale is known. */
export const SURFACE_ZOOM_MIN_STANDOFF = 0.02;

/** Exponential approach rate: `exp(-APPROACH_RATE * 0.1) === 0.9` per 100 px notch. */
const APPROACH_RATE = -Math.log(0.9) / 0.1;

/**
 * Conserved input budget (~3.5 full 100 px notches) absorbed at the tactile
 * standoff before deliberate interior push-through triggers. Immune to float
 * slice rounding (`0.1 + 0.1 + 0.1 = 0.30000000000000004 < 0.35`, and 60
 * notches from 8 m leaves `0.313 < 0.35`, preserving `#5393`/`#5924` while
 * notch 61+ pushes smoothly into the interior).
 */
export const SURFACE_PUSH_THROUGH_BUDGET = 0.35;

/** Minimum `depth0 / dist` (cos 75.5°) for traversing along the hit ray vs `forward`. */
const MIN_RAY_COS = 0.25;

export interface SurfaceZoomPose {
  position: Vec3;
  target: Vec3;
}

export interface SurfaceZoomState {
  pushPressure: number;
  pushThroughGrace: number;
  detentAnchor: Vec3 | null;
  /** Pose committed by the previous surface step; any external pose change resets state. */
  lastEye: Vec3 | null;
  lastTarget: Vec3 | null;
}

export interface SurfaceZoomAdvanceResult {
  position: Vec3;
  target: Vec3;
  nextState: SurfaceZoomState;
  traversed: boolean;
}

export function createSurfaceZoomState(): SurfaceZoomState {
  return { pushPressure: 0, pushThroughGrace: 0, detentAnchor: null, lastEye: null, lastTarget: null };
}

export function resetSurfaceZoomState(tracker: SurfaceZoomState): void {
  tracker.pushPressure = 0;
  tracker.pushThroughGrace = 0;
  tracker.detentAnchor = null;
  tracker.lastEye = null;
  tracker.lastTarget = null;
}

/**
 * Reconcile surface-zoom state after a plain-zoom fallback step (#13193).
 * Preserves and decrements `pushThroughGrace` across a transient depth-probe
 * miss on an inward perspective notch so a thick wall's inner face does not
 * trigger a second detent; clears state on zoom-out, fast zoom, ortho,
 * external pose changes, or once the grace distance is spent.
 */
export function reconcilePlainZoomState(
  tracker: SurfaceZoomState,
  state: CameraInternalState,
  delta: number,
  fastZoom: boolean,
  prevPose: SurfaceZoomPose,
): void {
  if (
    delta < 0
    && !fastZoom
    && state.projectionMode === 'perspective'
    && tracker.pushThroughGrace > 0
    && tracker.lastEye !== null
    && tracker.lastTarget !== null
    && Math.hypot(prevPose.position.x - tracker.lastEye.x, prevPose.position.y - tracker.lastEye.y, prevPose.position.z - tracker.lastEye.z) <= 1e-6
    && Math.hypot(prevPose.target.x - tracker.lastTarget.x, prevPose.target.y - tracker.lastTarget.y, prevPose.target.z - tracker.lastTarget.z) <= 1e-6
  ) {
    const pos = state.camera.position;
    const moved = Math.hypot(pos.x - prevPose.position.x, pos.y - prevPose.position.y, pos.z - prevPose.position.z);
    const remaining = tracker.pushThroughGrace - moved;
    if (remaining > 0) {
      tracker.pushPressure = 0;
      tracker.detentAnchor = null;
      tracker.pushThroughGrace = remaining;
      tracker.lastEye = { ...pos };
      tracker.lastTarget = { ...state.camera.target };
      return;
    }
  }
  resetSurfaceZoomState(tracker);
}

/** Scale-aware surface standoff (metres): `clamp(0.004 * R, 0.02, 0.25)` or `0.02 m`. */
export function surfaceZoomStandoff(state: CameraInternalState): number {
  const radius = sceneScaleRadius(state);
  return radius !== null ? Math.max(SURFACE_ZOOM_MIN_STANDOFF, Math.min(0.25, radius * 0.004)) : SURFACE_ZOOM_MIN_STANDOFF;
}

/** Post-traversal wall-thickness grace (metres) to glide cleanly past a double-sided wall's exit face. */
function wallTraversalGrace(state: CameraInternalState): number {
  const radius = sceneScaleRadius(state) ?? 1.0;
  return Math.max(0.45, Math.min(0.9, radius * 0.03));
}

/**
 * Pure stateless surface-approach step (kept for direct callers/compatibility).
 * Translates along the cursor ray toward `point` down to `standoff` and keeps
 * `|position - target| >= minTargetDepth`.
 */
export function surfaceZoomStep(
  pose: SurfaceZoomPose,
  point: Vec3,
  fraction: number,
  standoff = SURFACE_ZOOM_MIN_STANDOFF,
  minTargetDepth = 0.05,
): SurfaceZoomPose | null {
  const { position: p, target: t } = pose;
  if (![point.x, point.y, point.z].every(Number.isFinite) || !(fraction > 0 && fraction < 1)) return null;
  const fx = t.x - p.x, fy = t.y - p.y, fz = t.z - p.z;
  const fLen = Math.hypot(fx, fy, fz);
  if (!(fLen > 0) || !Number.isFinite(fLen)) return null;
  const forward = { x: fx / fLen, y: fy / fLen, z: fz / fLen };

  const toX = point.x - p.x, toY = point.y - p.y, toZ = point.z - p.z;
  const dist = Math.hypot(toX, toY, toZ);
  const depth0 = toX * forward.x + toY * forward.y + toZ * forward.z;
  if (!(dist > 0) || !(depth0 > 0)) return null;

  const decay = Math.exp(-APPROACH_RATE * fraction);
  const next = Math.max(dist * decay, (standoff * dist) / depth0);
  const k = next < dist ? 1 - next / dist : 0;
  const position = { x: p.x + toX * k, y: p.y + toY * k, z: p.z + toZ * k };
  const targetDepth = Math.max(depth0 * (1 - k), minTargetDepth);
  return {
    position,
    target: { x: position.x + forward.x * targetDepth, y: position.y + forward.y * targetDepth, z: position.z + forward.z * targetDepth },
  };
}

/**
 * Stateful, conserved-budget surface zoom-in step with near-plane protection,
 * tactile standoff detent, oblique ray push-through, and double-sided wall grace.
 *
 * Pure with respect to `state` and `tracker`: returns the candidate pose and
 * `nextState` so `Camera` can gate BOTH atomically behind `#7493` `canAdmitZoomPose`.
 */
export function advanceSurfaceZoom(
  state: CameraInternalState,
  point: Vec3,
  budget: number,
  tracker: SurfaceZoomState,
): SurfaceZoomAdvanceResult | null {
  const { position: p, target: t } = state.camera;
  if (![point.x, point.y, point.z].every(Number.isFinite) || !(budget > 0 && budget < 1)) return null;
  const fx = t.x - p.x, fy = t.y - p.y, fz = t.z - p.z;
  const fLen = Math.hypot(fx, fy, fz);
  if (!(fLen > 0) || !Number.isFinite(fLen)) return null;
  const forward = { x: fx / fLen, y: fy / fLen, z: fz / fLen };

  const toX = point.x - p.x, toY = point.y - p.y, toZ = point.z - p.z;
  const dist = Math.hypot(toX, toY, toZ);
  const depth0 = toX * forward.x + toY * forward.y + toZ * forward.z;
  if (!(dist > 0) || !(depth0 > 0) || !Number.isFinite(dist) || !Number.isFinite(depth0)) return null;

  const standoff = surfaceZoomStandoff(state);
  const floor = targetDepthFloor(state);
  const nearGuard = Math.max(state.camera.near * 1.1, 0.011);

  // Auto-reset if pose changed externally (tween, preset, setPosition, first-person, etc.).
  const poseUnchanged = tracker.lastEye !== null && tracker.lastTarget !== null
    && Math.hypot(p.x - tracker.lastEye.x, p.y - tracker.lastEye.y, p.z - tracker.lastEye.z) <= 1e-6
    && Math.hypot(t.x - tracker.lastTarget.x, t.y - tracker.lastTarget.y, t.z - tracker.lastTarget.z) <= 1e-6;
  const active = poseUnchanged ? tracker : createSurfaceZoomState();

  // Stray near-plane depth-probe pixel while NOT in an active standoff/traversal:
  // fall back to plain zoomPerspective so target never collapses onto the near plane.
  if (depth0 <= nearGuard && active.pushPressure === 0 && active.pushThroughGrace === 0) {
    return null;
  }

  const rayCos = depth0 / dist;
  const useRayDir = rayCos >= MIN_RAY_COS;
  const pushDir = useRayDir
    ? { x: toX / dist, y: toY / dist, z: toZ / dist }
    : forward;
  const pushCos = useRayDir ? rayCos : 1;

  // Post-traversal grace: glide cleanly through a thick double-sided wall's exit face.
  if (active.pushThroughGrace > 0) {
    if (depth0 <= active.pushThroughGrace + standoff) {
      const clearDist = (depth0 + standoff * 1.5) / Math.max(pushCos, MIN_RAY_COS);
      const stepDist = Math.max(clearDist, floor * budget);
      const position = {
        x: p.x + pushDir.x * stepDist,
        y: p.y + pushDir.y * stepDist,
        z: p.z + pushDir.z * stepDist,
      };
      const forwardMoved = stepDist * pushCos;
      const target = { x: position.x + forward.x * floor, y: position.y + forward.y * floor, z: position.z + forward.z * floor };
      return {
        position,
        target,
        nextState: {
          pushPressure: 0,
          pushThroughGrace: Math.max(0, active.pushThroughGrace - forwardMoved),
          detentAnchor: null,
          lastEye: { ...position },
          lastTarget: { ...target },
        },
        traversed: true,
      };
    }
    // Now facing a far interior wall across the room: exit grace and approach normally.
  }

  // Phase 1: Exponential approach with conserved input budget.
  let eye = { ...p };
  let curDepth = depth0;
  let remainingBudget = budget;

  if (curDepth > standoff + 1e-6) {
    const uContact = Math.log(curDepth / standoff) / APPROACH_RATE;
    if (remainingBudget <= uContact) {
      const k = 1 - Math.exp(-APPROACH_RATE * remainingBudget);
      eye = { x: p.x + toX * k, y: p.y + toY * k, z: p.z + toZ * k };
      const depthAfter = curDepth * (1 - k);
      const targetDepth = Math.max(depthAfter, floor);
      const target = { x: eye.x + forward.x * targetDepth, y: eye.y + forward.y * targetDepth, z: eye.z + forward.z * targetDepth };
      return {
        position: eye,
        target,
        nextState: { pushPressure: 0, pushThroughGrace: 0, detentAnchor: null, lastEye: { ...eye }, lastTarget: { ...target } },
        traversed: false,
      };
    }
    // Reached exact standoff mid-step: move eye to standoff and carry leftover budget into detent.
    const k = 1 - standoff / curDepth;
    eye = { x: p.x + toX * k, y: p.y + toY * k, z: p.z + toZ * k };
    curDepth = standoff;
    remainingBudget -= uContact;
  }

  // Phase 2: Tactile standoff detent bound to surface identity, then deliberate push-through.
  let basePressure = active.pushPressure;
  if (active.detentAnchor) {
    const anchorJump = Math.hypot(
      point.x - active.detentAnchor.x,
      point.y - active.detentAnchor.y,
      point.z - active.detentAnchor.z,
    );
    if (anchorJump > Math.max(standoff * 3, 0.15)) basePressure = 0;
  }

  const nextPressure = basePressure + remainingBudget;
  if (nextPressure < SURFACE_PUSH_THROUGH_BUDGET) {
    const targetDepth = Math.max(curDepth, floor);
    const target = { x: eye.x + forward.x * targetDepth, y: eye.y + forward.y * targetDepth, z: eye.z + forward.z * targetDepth };
    return {
      position: eye,
      target,
      nextState: { pushPressure: nextPressure, pushThroughGrace: 0, detentAnchor: { ...point }, lastEye: { ...eye }, lastTarget: { ...target } },
      traversed: false,
    };
  }

  // Phase 3: Break detent — traverse cleanly past the surface along the validated hit ray.
  const toEyeX = point.x - eye.x, toEyeY = point.y - eye.y, toEyeZ = point.z - eye.z;
  const distFromEye = Math.hypot(toEyeX, toEyeY, toEyeZ);
  const cosFromEye = distFromEye > 1e-12 ? curDepth / distFromEye : 1;
  const travDir = cosFromEye >= MIN_RAY_COS && distFromEye > 1e-12
    ? { x: toEyeX / distFromEye, y: toEyeY / distFromEye, z: toEyeZ / distFromEye }
    : forward;
  const travCos = cosFromEye >= MIN_RAY_COS && distFromEye > 1e-12 ? cosFromEye : 1;
  const excessBudget = Math.max(0, nextPressure - SURFACE_PUSH_THROUGH_BUDGET);
  const clearDist = (curDepth + standoff * 1.5) / Math.max(travCos, MIN_RAY_COS);
  const pushDist = clearDist + floor * excessBudget;

  const position = {
    x: eye.x + travDir.x * pushDist,
    y: eye.y + travDir.y * pushDist,
    z: eye.z + travDir.z * pushDist,
  };
  const target = {
    x: position.x + forward.x * floor,
    y: position.y + forward.y * floor,
    z: position.z + forward.z * floor,
  };
  return {
    position,
    target,
    nextState: {
      pushPressure: 0,
      pushThroughGrace: wallTraversalGrace(state),
      detentAnchor: null,
      lastEye: { ...position },
      lastTarget: { ...target },
    },
    traversed: true,
  };
}
