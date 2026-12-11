/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Surface-aware perspective zoom-in (#5393, #13193) with:
 * - Slice-independent exponential approach (`exp(-APPROACH_RATE * u)`) so
 *   `wheel-zoom-smoother`, trackpads, and discrete notches cover identical
 *   distance for the same delivered budget and keep the picked surface pinned
 *   under the cursor.
 * - Healthy forward target depth floor (`d_floor`) so `|position - target|`
 *   never collapses to `0.02 m` (eliminating post-closeup zoom-out & pan crawl).
 * - Near-plane hit protection: in-front hits within standoff enter a fresh
 *   detent with target depth >= `d_floor` rather than falling back to plain dolly.
 * - Conserved-budget tactile detent (`SURFACE_PUSH_THROUGH_BUDGET`) followed
 *   by bounded entry-face clearance and identity-scoped thick-wall exit grace
 *   (exit traversal clamps at `exitClear`, dropping any remainder in that step
 *   so further inward motion requires a fresh pick and cannot skip obstacles).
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

/** Picked world point with optional raycast element identity and surface normal. */
export interface SurfaceZoomPoint extends Vec3 {
  readonly expressId?: number;
  readonly modelIndex?: number;
  readonly normal?: Vec3;
}

export interface SurfaceZoomPose {
  position: Vec3;
  target: Vec3;
  up: Vec3;
}

export interface SurfaceZoomState {
  pushPressure: number;
  pushThroughGrace: number;
  /** Excess detent-break budget deferred until a fresh pick confirms the same wall's exit face. */
  pendingBudget: number;
  /** Element key (`modelIndex:expressId`) of the wall just crossed, when known. */
  traversedEntityKey: string | null;
  /** Validated unit traversal direction locked when breaking detent. */
  travDir: Vec3 | null;
  /** Post-detent wall-exit travel speed (metres per unit budget, before the `exitClear` clamp). */
  travSpeed: number;
  detentAnchor: Vec3 | null;
  /** Element key (`modelIndex:expressId`) owning the active detent, when known. */
  detentEntityKey: string | null;
  /** Pose committed by the previous surface step; any external pose/up change resets state. */
  lastEye: Vec3 | null;
  lastTarget: Vec3 | null;
  lastUp: Vec3 | null;
}

export interface SurfaceZoomAdvanceResult {
  position: Vec3;
  target: Vec3;
  nextState: SurfaceZoomState;
  traversed: boolean;
}

function vecClose(a: Vec3, b: Vec3): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= 1e-6;
}

function isFiniteVec(v: Vec3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function entityKeyOf(point: SurfaceZoomPoint): string | null {
  if (typeof point.expressId !== 'number' || !Number.isFinite(point.expressId)) return null;
  if (point.modelIndex === undefined) return `?:${point.expressId}`;
  return typeof point.modelIndex === 'number' && Number.isFinite(point.modelIndex)
    ? `${point.modelIndex}:${point.expressId}`
    : null;
}

export function createSurfaceZoomState(): SurfaceZoomState {
  return {
    pushPressure: 0,
    pushThroughGrace: 0,
    pendingBudget: 0,
    traversedEntityKey: null,
    travDir: null,
    travSpeed: 0,
    detentAnchor: null,
    detentEntityKey: null,
    lastEye: null,
    lastTarget: null,
    lastUp: null,
  };
}

export function resetSurfaceZoomState(tracker: SurfaceZoomState): void {
  tracker.pushPressure = 0;
  tracker.pushThroughGrace = 0;
  tracker.pendingBudget = 0;
  tracker.traversedEntityKey = null;
  tracker.travDir = null;
  tracker.travSpeed = 0;
  tracker.detentAnchor = null;
  tracker.detentEntityKey = null;
  tracker.lastEye = null;
  tracker.lastTarget = null;
  tracker.lastUp = null;
}

/**
 * Reconcile surface-zoom state after a plain-zoom fallback step (#13193).
 * Preserves and decrements `pushThroughGrace` across a transient depth-probe
 * miss on an inward perspective notch so a thick wall's exit face does not
 * trigger a second detent; clears state on zoom-out, fast zoom, ortho,
 * external pose/up changes, or once the grace distance is spent.
 */
export function reconcilePlainZoomState(
  tracker: SurfaceZoomState,
  state: CameraInternalState,
  delta: number,
  fastZoom: boolean,
  prevPose: SurfaceZoomPose,
): void {
  if (delta === 0) return;
  if (
    delta < 0
    && !fastZoom
    && state.projectionMode === 'perspective'
    && tracker.pushThroughGrace > 0
    && tracker.lastEye !== null
    && tracker.lastTarget !== null
    && tracker.lastUp !== null
    && vecClose(prevPose.position, tracker.lastEye)
    && vecClose(prevPose.target, tracker.lastTarget)
    && vecClose(prevPose.up, tracker.lastUp)
  ) {
    const pos = state.camera.position;
    const moved = Math.hypot(pos.x - prevPose.position.x, pos.y - prevPose.position.y, pos.z - prevPose.position.z);
    const remaining = tracker.pushThroughGrace - moved;
    if (remaining > 0) {
      tracker.pushPressure = 0;
      tracker.detentAnchor = null;
      tracker.detentEntityKey = null;
      tracker.pushThroughGrace = remaining;
      tracker.pendingBudget = 0;
      tracker.lastEye = { ...pos };
      tracker.lastTarget = { ...state.camera.target };
      tracker.lastUp = { ...state.camera.up };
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

/** Post-traversal wall-thickness grace (metres) when a matching entity confirms the exit face. */
function wallTraversalGrace(state: CameraInternalState): number {
  const radius = sceneScaleRadius(state) ?? 1.0;
  return Math.max(0.45, Math.min(0.9, radius * 0.03));
}

/**
 * Stateful surface zoom-in step with near-plane protection, conserved-budget
 * approach and tactile standoff detent, oblique ray push-through, and
 * identity-scoped wall-exit traversal (clamped at `exitClear`, dropping any
 * step remainder so further inward motion requires a fresh pick).
 *
 * Pure with respect to `state` and `tracker`: returns the candidate pose and
 * `nextState` so `Camera` can gate BOTH atomically behind `#7493` `canAdmitZoomPose`.
 */
export function advanceSurfaceZoom(
  state: CameraInternalState,
  point: SurfaceZoomPoint,
  budget: number,
  tracker: SurfaceZoomState,
): SurfaceZoomAdvanceResult | null {
  const { position: p, target: t, up: u } = state.camera;
  if (!isFiniteVec(point) || !(budget > 0 && budget < 1)) return null;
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

  // Auto-reset if pose or roll changed externally (tween, preset, animateToWithUp, setPosition, etc.).
  const poseUnchanged = tracker.lastEye !== null && tracker.lastTarget !== null && tracker.lastUp !== null
    && vecClose(p, tracker.lastEye) && vecClose(t, tracker.lastTarget) && vecClose(u, tracker.lastUp);
  const active = poseUnchanged ? tracker : createSurfaceZoomState();

  // Check whether this hit is the confirmed exit face of the wall just crossed:
  // requires a non-null matching entity key (and non-front-facing normal) so an
  // unrelated unidentified back-facing surface can never inherit wall-exit grace.
  const pointKey = entityKeyOf(point);
  let isSameWallExit = false;
  if (active.pushThroughGrace > 0 && depth0 <= active.pushThroughGrace && active.traversedEntityKey !== null) {
    const normalBackfacing = point.normal && isFiniteVec(point.normal)
      ? (point.normal.x * forward.x + point.normal.y * forward.y + point.normal.z * forward.z) > 1e-3
      : null;
    isSameWallExit = pointKey === active.traversedEntityKey && normalBackfacing !== false;
  }

  // Match detent surface by exact entity identity + local anchor radius for
  // identified hits; for xyz-only unidentified hits, allow lateral drift along
  // the same wall within local anchor radius (e.g. touch-pinch midpoint jitter)
  // while rejecting depth shifts along the view ray (> 2 mm) so distinct closer
  // or farther surfaces never merge detents.
  const anchorMatchRadius = Math.max(standoff * 3, 0.15);
  let sameDetentAnchor = false;
  if (active.detentAnchor !== null) {
    const adx = point.x - active.detentAnchor.x;
    const ady = point.y - active.detentAnchor.y;
    const adz = point.z - active.detentAnchor.z;
    const withinRadius = Math.hypot(adx, ady, adz) <= anchorMatchRadius;
    if (pointKey !== null) {
      sameDetentAnchor = pointKey === active.detentEntityKey && withinRadius;
    } else if (active.detentEntityKey === null) {
      const depthShift = Math.abs(adx * forward.x + ady * forward.y + adz * forward.z);
      sameDetentAnchor = withinRadius && depthShift <= 0.002;
    }
  }

  const entryMargin = Math.min(standoff * 0.5, 0.05);
  let eye = { ...p };
  let curDepth = depth0;
  let remainingBudget = budget;

  // Post-traversal grace: charge wall-exit advance to delivered budget along
  // the locked entry ray (slice-consistent while strictly inside the wall) and
  // clamp at `exitClear`, dropping any surplus budget in that step so further
  // inward travel requires a fresh pick and cannot skip obstacles behind the wall.
  if (isSameWallExit && active.travDir && active.travSpeed > 0) {
    const travCos = Math.max(
      active.travDir.x * forward.x + active.travDir.y * forward.y + active.travDir.z * forward.z,
      MIN_RAY_COS,
    );
    const exitClear = (depth0 + entryMargin) / travCos;
    const totalBudget = remainingBudget + active.pendingBudget;
    const stepDist = Math.min(active.travSpeed * totalBudget, exitClear);
    const position = {
      x: p.x + active.travDir.x * stepDist,
      y: p.y + active.travDir.y * stepDist,
      z: p.z + active.travDir.z * stepDist,
    };
    const clearedExit = stepDist >= exitClear - 1e-9;
    const nextGrace = clearedExit ? 0 : Math.max(0, active.pushThroughGrace - stepDist * travCos);
    const target = { x: position.x + forward.x * floor, y: position.y + forward.y * floor, z: position.z + forward.z * floor };
    return {
      position,
      target,
      nextState: {
        pushPressure: 0,
        pushThroughGrace: nextGrace,
        pendingBudget: 0,
        traversedEntityKey: nextGrace > 0 ? active.traversedEntityKey : null,
        travDir: nextGrace > 0 ? { ...active.travDir } : null,
        travSpeed: nextGrace > 0 ? active.travSpeed : 0,
        detentAnchor: null,
        detentEntityKey: null,
        lastEye: { ...position },
        lastTarget: { ...target },
        lastUp: { ...u },
      },
      traversed: true,
    };
  }

  // Phase 1: Exponential approach with conserved input budget.
  const relX = point.x - eye.x, relY = point.y - eye.y, relZ = point.z - eye.z;
  if (curDepth > standoff + 1e-6) {
    const uContact = Math.log(curDepth / standoff) / APPROACH_RATE;
    if (remainingBudget <= uContact) {
      const k = 1 - Math.exp(-APPROACH_RATE * remainingBudget);
      eye = { x: eye.x + relX * k, y: eye.y + relY * k, z: eye.z + relZ * k };
      const depthAfter = curDepth * (1 - k);
      const targetDepth = Math.max(depthAfter, floor);
      const target = { x: eye.x + forward.x * targetDepth, y: eye.y + forward.y * targetDepth, z: eye.z + forward.z * targetDepth };
      return {
        position: eye,
        target,
        nextState: { ...createSurfaceZoomState(), lastEye: { ...eye }, lastTarget: { ...target }, lastUp: { ...u } },
        traversed: false,
      };
    }
    // Reached exact standoff mid-step: move eye to standoff and carry leftover budget into detent.
    const k = 1 - standoff / curDepth;
    eye = { x: eye.x + relX * k, y: eye.y + relY * k, z: eye.z + relZ * k };
    curDepth = standoff;
    remainingBudget -= uContact;
  }

  // Phase 2: Tactile standoff detent bound to surface identity, then deliberate push-through.
  const basePressure = sameDetentAnchor ? active.pushPressure : 0;
  const nextPressure = basePressure + remainingBudget;
  if (nextPressure < SURFACE_PUSH_THROUGH_BUDGET) {
    const targetDepth = Math.max(curDepth, floor);
    const target = { x: eye.x + forward.x * targetDepth, y: eye.y + forward.y * targetDepth, z: eye.z + forward.z * targetDepth };
    return {
      position: eye,
      target,
      nextState: {
        ...createSurfaceZoomState(),
        pushPressure: nextPressure,
        detentAnchor: sameDetentAnchor && active.detentAnchor
          ? { ...active.detentAnchor }
          : { x: point.x, y: point.y, z: point.z },
        detentEntityKey: pointKey,
        lastEye: { ...eye },
        lastTarget: { ...target },
        lastUp: { ...u },
      },
      traversed: false,
    };
  }

  // Phase 3: Break detent — clear only the entry face by `entryMargin` and defer
  // any residual budget until a fresh pick confirms the same wall's exit face.
  const toEyeX = point.x - eye.x, toEyeY = point.y - eye.y, toEyeZ = point.z - eye.z;
  const distFromEye = Math.hypot(toEyeX, toEyeY, toEyeZ);
  const cosFromEye = distFromEye > 1e-12 ? curDepth / distFromEye : 1;
  const travDir = cosFromEye >= MIN_RAY_COS && distFromEye > 1e-12
    ? { x: toEyeX / distFromEye, y: toEyeY / distFromEye, z: toEyeZ / distFromEye }
    : forward;
  const travCos = cosFromEye >= MIN_RAY_COS && distFromEye > 1e-12 ? cosFromEye : 1;
  const travSpeed = Math.max(floor * 1.5, standoff * 2) / 0.1;
  const excessBudget = Math.max(0, nextPressure - SURFACE_PUSH_THROUGH_BUDGET);
  const entryClear = (curDepth + entryMargin) / Math.max(travCos, MIN_RAY_COS);
  const grace = pointKey !== null ? wallTraversalGrace(state) : 0;

  const position = {
    x: eye.x + travDir.x * entryClear,
    y: eye.y + travDir.y * entryClear,
    z: eye.z + travDir.z * entryClear,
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
      pushThroughGrace: grace,
      pendingBudget: grace > 0 ? excessBudget : 0,
      traversedEntityKey: grace > 0 ? pointKey : null,
      travDir: grace > 0 ? travDir : null,
      travSpeed: grace > 0 ? travSpeed : 0,
      detentAnchor: null,
      detentEntityKey: null,
      lastEye: { ...position },
      lastTarget: { ...target },
      lastUp: { ...u },
    },
    traversed: true,
  };
}
