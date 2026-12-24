/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Camera and orbit controls
 *
 * Uses composition pattern: delegates to CameraControls (orbit/pan/zoom), CameraAnimator
 * (transitions/inertia/presets), and CameraProjection (screen-world conversion/bounds fitting).
 */

import type { Vec3, Mat4 } from './types.js';
import { CameraControls, type InteractionMode } from './camera-controls.js';
import type { CameraInternalState, ProjectionMode } from './camera-state.js';
import { CameraAnimator } from './camera-animation.js';
import { CameraProjection } from './camera-projection.js';
import { FirstPersonNavigator } from './camera-first-person.js';
import { activeLensShift, updateCameraMatrices, updateCameraRelativeFrame } from './camera-matrices.js';
import { CameraMoveCount } from './camera-move-count.js';
import { CameraOrientation } from './camera-orientation.js';
import type { Bounds3, FitPolicy } from './camera-fit-policy.js';
import { areFiniteNumbers, isUsableBounds } from './camera-guards.js';
import type { PanOptions } from './camera-pan.js';
import { RelativeToEyeFrame } from './relative-to-eye.js';
import {
  createSurfaceZoomState,
  reconcilePlainZoomState,
  resetSurfaceZoomState,
  type SurfaceZoomPoint,
} from './camera-surface-zoom.js';
import {
  applyCameraAspect,
  applyCameraDepthOnlyBounds,
  applyCameraFitPolicySnap,
  applyCameraFov,
  applyCameraLensShift,
  applyCameraOrthoSize,
  applyCameraProjectionMode,
  applyCameraSceneBounds,
  applyCameraSurfaceZoom,
  createInitialCameraState,
  resolveAdaptiveFitPolicy,
  resolveFitOrthoSize,
} from './camera-pose-ops.js';

export class Camera {
  private state: CameraInternalState;
  private controls: CameraControls;
  private animator: CameraAnimator;
  private projection: CameraProjection;
  private firstPerson: FirstPersonNavigator;
  private orientation: CameraOrientation;
  private readonly moveCount: CameraMoveCount;
  /** Inside `update()`, which carries out moves instead of making new ones. */
  private updating = false;
  /** The sole renderer camera frame used by all RTE-capable consumers. */
  private readonly relativeToEyeFrame = new RelativeToEyeFrame();
  /** Mirror of the controls' gate, for the surface zoom below (#5393). */
  private interactionMode: InteractionMode = 'all';
  private surfaceZoom = createSurfaceZoomState();

  constructor() {
    this.state = createInitialCameraState();
    this.moveCount = new CameraMoveCount(this.state);

    // All pose writers publish the ordinary and relative frames together.
    const updateMatrices = () => this.updateMatrices();
    this.controls = new CameraControls(this.state, updateMatrices);
    this.projection = new CameraProjection(this.state, updateMatrices, this.relativeToEyeFrame);
    this.animator = new CameraAnimator(this.state, updateMatrices, this.controls, this.projection);
    this.firstPerson = new FirstPersonNavigator(this.state, updateMatrices);
    this.orientation = new CameraOrientation(this.state, this.animator, updateMatrices);
    this.updateMatrices();
  }

  /** Publish both camera frames after every setter, gesture and animation. */
  private updateMatrices(): void {
    updateCameraMatrices(this.state);
    updateCameraRelativeFrame(this.state, this.relativeToEyeFrame);
    this.moveCount.note(!this.updating);
  }

  /** Set camera aspect ratio (keeps the last usable ratio on invalid input). */
  setAspect(aspect: number): void {
    if (applyCameraAspect(this.state, this.surfaceZoom, aspect)) this.updateMatrices();
  }

  setPosition(x: number, y: number, z: number): void { resetSurfaceZoomState(this.surfaceZoom); this.state.camera.position = { x, y, z }; this.updateMatrices(); }
  setTarget(x: number, y: number, z: number): void { resetSurfaceZoomState(this.surfaceZoom); this.state.camera.target = { x, y, z }; this.updateMatrices(); }
  setUp(x: number, y: number, z: number): void { resetSurfaceZoomState(this.surfaceZoom); this.state.camera.up = { x, y, z }; this.updateMatrices(); }

  /** Set camera field of view in radians (ignores non-finite values and clamps safely). */
  setFOV(fov: number): void {
    if (applyCameraFov(this.state, this.surfaceZoom, fov)) this.updateMatrices();
  }

  /** Shift the perspective image by `(x, y)` in normalized device coordinates (#8688). */
  setLensShift(x: number, y: number): void {
    if (applyCameraLensShift(this.state, this.surfaceZoom, x, y)) this.updateMatrices();
  }

  /** The stored lens shift in NDC, as set; a copy. */
  getLensShift(): { x: number; y: number } { return { ...this.state.lensShift }; }

  /** The lens shift the current projection applies: {@link getLensShift} in perspective, zero in orthographic. */
  getActiveLensShift(): { x: number; y: number } { return { ...activeLensShift(this.state) }; }

  /** Set the orbit center without moving the camera (null = orbit around camera.target). */
  setOrbitCenter(center: Vec3 | null): void { this.controls.setOrbitCenter(center); }

  /** Restrict interactive orbit/pan/zoom (embed `controls` param, #2934). */
  setInteractionMode(mode: InteractionMode): void {
    if (this.interactionMode !== mode) resetSurfaceZoomState(this.surfaceZoom);
    this.interactionMode = mode;
    this.controls.setInteractionMode(mode);
  }

  /** Orbit camera around the current pivot (Y-up coordinate system). */
  orbit(deltaX: number, deltaY: number, addVelocity = false): void {
    // Gate both side effects on whether `orbit` applied, or a rejected gesture half-applies (#2934 review).
    if (!this.controls.orbit(deltaX, deltaY)) return;
    resetSurfaceZoomState(this.surfaceZoom);
    this.animator.resetPresetTracking();
    if (addVelocity) this.animator.addOrbitVelocity(deltaX, deltaY);
  }

  /** Pan camera (Y-up coordinate system). Pass viewport CSS dimensions and grabbed surface anchor for 1:1 tracking. */
  pan(deltaX: number, deltaY: number, addVelocity = false, options?: PanOptions): void {
    // Gate inertia on whether `pan` applied (#2934 review).
    if (!this.controls.pan(deltaX, deltaY, options)) return;
    resetSurfaceZoomState(this.surfaceZoom);
    if (addVelocity) this.animator.addPanVelocity(deltaX, deltaY, options);
  }

  /** Zoom camera toward cursor or picked world `surfacePoint` (#5393, #13193). */
  zoom(delta: number, addVelocity = false, mouseX?: number, mouseY?: number, canvasWidth?: number, canvasHeight?: number, fastZoom?: boolean, surfacePoint?: SurfaceZoomPoint): void {
    if (!Number.isFinite(delta) || delta === 0) return;
    if (surfacePoint && delta < 0 && !fastZoom && this.zoomTowardSurface(delta, surfacePoint)) return;
    const prev = { position: { ...this.state.camera.position }, target: { ...this.state.camera.target }, up: { ...this.state.camera.up } };
    if (!this.controls.zoom(delta, mouseX, mouseY, canvasWidth, canvasHeight, fastZoom)) return;
    reconcilePlainZoomState(this.surfaceZoom, this.state, delta, Boolean(fastZoom), prev);
    if (addVelocity) this.animator.addZoomVelocity(Math.sign(delta) * Math.min(Math.abs(delta) * 0.001, 0.1));
  }

  /** One zoom-in notch toward a picked surface point; false = not applied. */
  private zoomTowardSurface(delta: number, point: SurfaceZoomPoint): boolean {
    const result = applyCameraSurfaceZoom(this.state, this.interactionMode, this.surfaceZoom, delta, point);
    if (!result.handled) return false;
    this.surfaceZoom = result.nextSurfaceZoom;
    if (result.changed) this.updateMatrices();
    return true;
  }

  /** Fit view to bounding box in southeast isometric view (Y-up coordinate system). */
  fitToBounds(min: Vec3, max: Vec3): void {
    if (!isUsableBounds(min, max)) return;
    this.projection.fitToBounds(min, max);
    resetSurfaceZoomState(this.surfaceZoom);
  }

  /** Update camera animation and inertia; returns true if camera is still animating. */
  update(deltaTime: number): boolean {
    this.updating = true;
    try {
      return this.animator.update(deltaTime);
    } finally {
      this.updating = false;
    }
  }

  /** Time timed tweens by `now` rather than the wall clock (#12438). */
  setAnimationClock(now: () => number): void { this.animator.setClock(now); }

  /** Whether a timed pose tween has started and has not yet been applied by `update()`. */
  isTweening(): boolean { return this.animator.isTweening(); }

  /**
   * Counts the moves somebody makes with the camera. Two equal readings mean that no new
   * move was made in between; a running animation or inertia may still have moved the view.
   *
   * Raised by a call that changes position, target, up vector, field of view,
   * orthographic size or projection mode, and by every start of an animation.
   * Not raised while `update()` plays out an animation or inertia (the call that
   * started it was counted), by a call that leaves all of these as they are, or by
   * aspect ratio, lens shift, scene bounds, orbit centre, `reset()` and `stopInertia()`.
   */
  getMoveCount(): number { return this.moveCount.value + this.animator.getTweenCount(); }

  /** Frame/center view on a point while keeping current distance and direction. */
  async framePoint(point: Vec3, duration = 300): Promise<void> { return this.animator.framePoint(point, duration); }

  /** Frame selection — zoom to fit bounds while keeping current view direction and margin `padding` (#7617). */
  async frameBounds(min: Vec3, max: Vec3, duration = 300, padding?: number): Promise<void> { return this.animator.frameBounds(min, max, duration, padding); }

  async zoomExtent(min: Vec3, max: Vec3, duration = 300): Promise<void> { return this.animator.zoomExtent(min, max, duration); }

  /** Apply a `FitPolicy` snapshot to the camera without animation. */
  snapToFitPolicy(policy: FitPolicy): void {
    applyCameraFitPolicySnap(this.state, this.surfaceZoom, policy);
    this.updateMatrices();
  }

  /** Animate the camera to a `FitPolicy` pose. */
  async applyFitPolicy(policy: FitPolicy, duration = 500): Promise<void> {
    return this.animator.animateToWithUp(
      { ...policy.position },
      { ...policy.target },
      { ...policy.up },
      duration,
      resolveFitOrthoSize(this.state, policy),
    );
  }

  /** Convenience: pick and apply the adaptive fit policy for the given bounds. */
  fitBoundsAdaptive(bounds: Bounds3, options?: { animate?: boolean; duration?: number; viewportShortPx?: number }): FitPolicy {
    const resolved = resolveAdaptiveFitPolicy(this.state, () => this.getDistance(), bounds, options?.viewportShortPx);
    if (!resolved.usable) return resolved.policy;
    if (options?.animate) void this.applyFitPolicy(resolved.policy, options.duration ?? 500);
    else this.snapToFitPolicy(resolved.policy);
    return resolved.policy;
  }

  /** Animate camera to position and target. */
  async animateTo(endPos: Vec3, endTarget: Vec3, duration = 500): Promise<void> { return this.animator.animateTo(endPos, endTarget, duration); }

  /** Animate camera to position, target, and up vector (for orthogonal preset views). */
  async animateToWithUp(endPos: Vec3, endTarget: Vec3, endUp: Vec3, duration = 500): Promise<void> { return this.animator.animateToWithUp(endPos, endTarget, endUp, duration); }

  /** Set first-person mode. */
  enableFirstPersonMode(enabled: boolean): void { resetSurfaceZoomState(this.surfaceZoom); this.firstPerson.setEnabled(enabled); }

  /** Move in first-person mode (Y-up coordinate system). */
  moveFirstPerson(forward: number, right: number, up: number): void { this.firstPerson.move(forward, right, up); }

  /** Set preset view with explicit bounds (Y-up coordinate system). */
  setPresetView(view: 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right', bounds?: { min: Vec3; max: Vec3 }, buildingRotation?: number): void {
    this.animator.setPresetView(view, bounds, buildingRotation);
  }

  /** Diagonal preset for a ViewCube edge or corner. */
  setPresetDirection(direction: Vec3, bounds?: { min: Vec3; max: Vec3 }, buildingRotation?: number): void {
    this.animator.setPresetDirection(direction, bounds, buildingRotation);
  }

  /** Reset velocity (stop inertia). */
  stopInertia(): void { this.animator.stopInertia(); }

  /** Reset camera state (clear orbit center, stop inertia, cancel animations). */
  reset(): void {
    resetSurfaceZoomState(this.surfaceZoom);
    this.controls.setOrbitCenter(null);
    this.animator.reset();
    // Stop walk velocity and drop prior orbit anchor on model swap (#1394).
    this.firstPerson.stop();
    this.state.orbitAnchorBounds = null;
  }

  getViewProjMatrix(): Mat4 { return { m: new Float32Array(this.state.viewProjMatrix.m) }; }

  /** The reverse-Z projection matrix (perspective or orthographic); a copy. */
  getProjMatrix(): Mat4 { return { m: new Float32Array(this.state.projMatrix.m) }; }

  /** Return the shared RTE frame for the current camera state. */
  getRelativeToEyeFrame(): RelativeToEyeFrame { return this.relativeToEyeFrame; }

  getPosition(): Vec3 { return { ...this.state.camera.position }; }

  getTarget(): Vec3 { return { ...this.state.camera.target }; }

  /** Get camera up vector. */
  getUp(): Vec3 { return { ...this.state.camera.up }; }

  /** Get camera FOV in radians. */
  getFOV(): number { return this.state.camera.fov; }

  /** The aspect ratio (width / height) the projection is currently built from (#5383, #3612). */
  getAspect(): number { return this.state.camera.aspect; }

  /** Raw pose distance; non-finite source poses remain observable. */
  getDistance(): number { return this.orientation.getDistance(); }

  getRotation(): { azimuth: number; elevation: number } { return this.orientation.getRotation(); }

  setRotation(azimuth: number, elevation: number): void {
    const t = this.state.camera.target;
    if (!areFiniteNumbers(azimuth, elevation, t.x, t.y, t.z)) return;
    this.orientation.setRotation(azimuth, elevation);
    resetSurfaceZoomState(this.surfaceZoom);
  }

  /** Unproject screen coordinates to a ray in world space. */
  unprojectToRay(screenX: number, screenY: number, canvasWidth: number, canvasHeight: number): { origin: Vec3; direction: Vec3 } {
    return this.projection.unprojectToRay(screenX, screenY, canvasWidth, canvasHeight);
  }

  /** Project a world position to screen coordinates or null if behind camera. */
  projectToScreen(worldPos: Vec3, canvasWidth: number, canvasHeight: number): { x: number; y: number } | null {
    return this.projection.projectToScreen(worldPos, canvasWidth, canvasHeight);
  }

  /** Set projection mode (perspective or orthographic), deriving initial orthoSize when switching to ortho. */
  setProjectionMode(mode: ProjectionMode): void {
    if (applyCameraProjectionMode(this.state, this.surfaceZoom, mode, () => this.getDistance())) {
      this.updateMatrices();
    }
  }

  /** Toggle between perspective and orthographic projection. */
  toggleProjectionMode(): void {
    this.setProjectionMode(this.state.projectionMode === 'perspective' ? 'orthographic' : 'perspective');
  }

  /** Get current projection mode. */
  getProjectionMode(): ProjectionMode { return this.state.projectionMode; }

  /** Get orthographic view half-height. */
  getOrthoSize(): number { return this.state.orthoSize; }

  /** Set orthographic view half-height (#2441). */
  setOrthoSize(size: number): void {
    if (applyCameraOrthoSize(this.state, this.surfaceZoom, size)) this.updateMatrices();
  }

  /** Set scene bounds for orthographic near/far fit; ignores non-finite/inverted boxes (#12878). */
  setSceneBounds(bounds: Bounds3 | null, options?: { preservePerspectivePick?: boolean }): void {
    if (applyCameraSceneBounds(this.state, bounds, options)) this.updateMatrices();
  }

  /** The cached scene bounds last set via {@link setSceneBounds} (null if never set). */
  getSceneBounds(): { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null {
    return this.state.sceneBounds;
  }

  /** Widen only the orthographic depth range by this extent (never fitting or pivots); null clears it. */
  setDepthOnlyBounds(bounds: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null): void {
    if (applyCameraDepthOnlyBounds(this.state, bounds)) this.updateMatrices();
  }

  /** Set the outlier-robust orbit-pivot anchor bounds (#1394), or null to fall back to {@link getSceneBounds}. */
  setOrbitAnchorBounds(bounds: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null): void {
    this.state.orbitAnchorBounds = bounds;
  }

  /** The robust orbit-pivot anchor bounds last set via {@link setOrbitAnchorBounds} (null if unset). */
  getOrbitAnchorBounds(): { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null {
    return this.state.orbitAnchorBounds;
  }
}
