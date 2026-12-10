/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Camera orbit, pan, and zoom controls.
 *
 * Orbit uses a continuous orthonormal `(right, up, forward)` frame with
 * Option B exact ±90.0° horizon-locked stop (see `camera-orbit-frame.ts`),
 * applying one unified rigid transform around either `camera.target` or an
 * external `orbitCenter` without `toSpherical` pole thresholds, `nearPole`
 * pivot yanks, or resetting `camera.up` to `(0, 1, 0)`.
 */

import type { Vec3 } from './types.js';
import {
  acceptZoomStep,
  canAdmitZoomPose,
  captureZoomState,
  computeOrthoZoomSize,
  computePerspectiveZoomStep,
  shiftTargetTowardsMouse,
  zoomOrthographic,
  zoomPerspective,
} from './camera-zoom.js';
import { computeOrbitStep } from './camera-orbit-frame.js';
import { computePanOffset, type PanOptions } from './camera-pan.js';
import { CAMERA_CONSTANTS as CC } from './constants.js';
import type { CameraInternalState } from './camera-state.js';
import {
  areFiniteNumbers,
  isUsableCursorAnchor,
  isUsableDistance,
} from './camera-guards.js';

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function length(v: Vec3): number {
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

function scale(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

function addInPlace(v: Vec3, offset: Vec3): void {
  v.x += offset.x;
  v.y += offset.y;
  v.z += offset.z;
}

function copyInto(dst: Vec3, src: Vec3): void {
  dst.x = src.x;
  dst.y = src.y;
  dst.z = src.z;
}

/**
 * Restricts which gestures {@link CameraControls.orbit}/{@link
 * CameraControls.pan}/{@link CameraControls.zoom} act on. `'all'` (the
 * default) is unrestricted; `'none'` freezes the view entirely. Mirrors the
 * embed protocol's `controls` URL param / `EmbedConfig.controls` (#2934).
 */
export type InteractionMode = 'orbit' | 'pan' | 'all' | 'none';

/** Handles core camera movement: orbit, pan, and zoom. */
export class CameraControls {
  /** Optional orbit pivot (set on object selection / pointer hit). null = orbit around camera.target. */
  private orbitCenter: Vec3 | null = null;
  /** See {@link InteractionMode}. Gates orbit/pan/zoom; unrestricted by default. */
  private interactionMode: InteractionMode = 'all';
  /** Set when the last orbit step hit the horizon-locked ±90° pitch stop. */
  private lastOrbitPitchClamped = false;

  constructor(
    private readonly state: CameraInternalState,
    private readonly updateMatrices: () => void,
  ) {}

  /** Restrict interactive orbit/pan/zoom (programmatic moves are unaffected). */
  setInteractionMode(mode: InteractionMode): void {
    this.interactionMode = mode;
  }

  /** Set the orbit pivot without moving the camera (null = camera.target). */
  setOrbitCenter(center: Vec3 | null): void {
    this.orbitCenter = center ? { ...center } : null;
  }

  /** True if the most recent `orbit` call clamped pitch at the ±90° stop; resets on read. */
  consumePitchClamped(): boolean {
    const clamped = this.lastOrbitPitchClamped;
    this.lastOrbitPitchClamped = false;
    return clamped;
  }

  // -------------------------------------------------------------------------
  // Orbit
  // -------------------------------------------------------------------------

  /**
   * Rigid-frame turntable orbit around `orbitCenter` (or `camera.target`).
   * Supports smooth vertical travel to exact ±90.0° with horizontal plan-spin
   * and zero frame-1 snap out of top/bottom presets.
   */
  orbit(deltaX: number, deltaY: number): boolean {
    this.lastOrbitPitchClamped = false;
    if (!areFiniteNumbers(deltaX, deltaY)) return false;
    if (this.interactionMode === 'pan' || this.interactionMode === 'none') return false;

    const hasExternalPivot = this.orbitCenter !== null;
    const pivot = this.orbitCenter ?? this.state.camera.target;
    const yawDelta = -deltaX * CC.ORBIT_SENSITIVITY;
    const pitchDelta = deltaY * CC.ORBIT_SENSITIVITY;

    const next = computeOrbitStep(this.state.camera, pivot, hasExternalPivot, yawDelta, pitchDelta);
    if (!next) return false;

    this.lastOrbitPitchClamped = next.pitchClamped;
    copyInto(this.state.camera.position, next.position);
    if (hasExternalPivot) {
      copyInto(this.state.camera.target, next.target);
    }
    copyInto(this.state.camera.up, next.up);

    this.updateMatrices();
    return true;
  }

  // -------------------------------------------------------------------------
  // Pan
  // -------------------------------------------------------------------------

  /**
   * Pan camera (Y-up coordinate system).
   * Moves both position and target by the same offset (preserves orbit relationship).
   * Scales 1:1 with visible surface depth (`d_pan`) in perspective and `orthoSize`
   * in orthographic mode, bounded atomically by the `#7493` RTE envelope.
   */
  pan(deltaX: number, deltaY: number, options?: PanOptions): boolean {
    if (this.interactionMode === 'orbit' || this.interactionMode === 'none') return false;

    const offset = computePanOffset(this.state, deltaX, deltaY, options);
    if (!offset) return false;

    const nextPosition = {
      x: this.state.camera.position.x + offset.x,
      y: this.state.camera.position.y + offset.y,
      z: this.state.camera.position.z + offset.z,
    };
    const nextTarget = {
      x: this.state.camera.target.x + offset.x,
      y: this.state.camera.target.y + offset.y,
      z: this.state.camera.target.z + offset.z,
    };
    if (!canAdmitZoomPose({ position: nextPosition, target: nextTarget }, this.state.camera)) {
      return false;
    }

    this.translateAll(offset);
    this.updateMatrices();
    return true;
  }

  // -------------------------------------------------------------------------
  // Zoom
  // -------------------------------------------------------------------------

  /**
   * Zoom camera towards mouse position.
   * @param delta - Zoom delta (positive = zoom out, negative = zoom in)
   */
  zoom(delta: number, mouseX?: number, mouseY?: number, canvasWidth?: number, canvasHeight?: number, fastZoom?: boolean): boolean {
    if (!Number.isFinite(delta)) return false;
    if (this.interactionMode !== 'all') return false;

    const dir = sub(this.state.camera.position, this.state.camera.target);
    const distance = length(dir);
    if (!isUsableDistance(distance, CC.MIN_PERSPECTIVE_DISTANCE)) return false;

    const normalizedDelta = Math.sign(delta) * Math.min(Math.abs(delta) * CC.ZOOM_SENSITIVITY, CC.MAX_ZOOM_DELTA);
    const forward = scale(dir, -1 / distance);

    const anchor = mouseX !== undefined && mouseY !== undefined
      && canvasWidth !== undefined && canvasHeight !== undefined
      && isUsableCursorAnchor(mouseX, mouseY, canvasWidth, canvasHeight)
      ? { mouseX, mouseY, canvasWidth, canvasHeight }
      : null;

    const before = captureZoomState(this.state, this.orbitCenter);
    if (this.state.projectionMode === 'orthographic') {
      const nextOrthoSize = computeOrthoZoomSize(this.state, normalizedDelta);
      if (nextOrthoSize === null) return false;
      const lateralDelta = this.state.orthoSize - nextOrthoSize;

      if (anchor) {
        shiftTargetTowardsMouse(
          this.state, forward, lateralDelta,
          anchor.mouseX, anchor.mouseY, anchor.canvasWidth, anchor.canvasHeight,
        );
      }
      zoomOrthographic(this.state, dir, nextOrthoSize);
    } else {
      const step = computePerspectiveZoomStep(this.state, distance, normalizedDelta, fastZoom);
      if (anchor) {
        const lateralDelta = step.eyeForwardDelta * Math.tan(this.state.camera.fov / 2);
        shiftTargetTowardsMouse(
          this.state, forward, lateralDelta,
          anchor.mouseX, anchor.mouseY, anchor.canvasWidth, anchor.canvasHeight,
        );
      }
      zoomPerspective(this.state, this.orbitCenter, forward, step);
    }

    if (!acceptZoomStep(this.state, this.orbitCenter, before)) return false;
    this.updateMatrices();
    return true;
  }

  /** Translate target, position, and orbit center by the same offset. */
  private translateAll(offset: Vec3): void {
    addInPlace(this.state.camera.target, offset);
    addInPlace(this.state.camera.position, offset);
    if (this.orbitCenter) {
      addInPlace(this.orbitCenter, offset);
    }
  }
}
