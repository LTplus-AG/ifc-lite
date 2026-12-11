/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Adaptive 1:1 surface-locked panning anchors shared by mouse drag, touch
 * drag/two-finger pan, and wheel/trackpad pan.
 *
 * Samples the visible surface under the pointer at pan start through the
 * viewer's gated `ZoomSurfacePicker` (CPU raycast or `#8769` GPU depth probe),
 * passes CSS pixel viewport extents (`#5383`), and skips picks in orthographic
 * projection where pan speed depends solely on `orthoSize / canvasHeight`.
 */

import {
  cameraPoseKey,
  isPointInFrontOfCamera,
  SURFACE_PICK_IDLE_MS,
  type SurfacePoint,
  type ZoomPoseCamera,
  type ZoomSurfacePicker,
} from './zoomSurface.js';

export interface PanViewportOptions {
  canvasWidth: number;
  canvasHeight: number;
  surfacePoint?: SurfacePoint;
}

export interface PanSurfaceCamera extends ZoomPoseCamera {
  getProjectionMode?(): 'perspective' | 'orthographic';
  pan(deltaX: number, deltaY: number, addVelocity?: boolean, options?: PanViewportOptions): void;
}

export interface DragPanAnchor {
  beginClient(clientX: number, clientY: number): void;
  primeClient(clientX: number, clientY: number): void;
  options(): PanViewportOptions | undefined;
  end(): void;
}

export interface WheelPanController {
  pan(panX: number, panY: number, anchor: { clientX: number; clientY: number }): void;
  reset(): void;
}

const WHEEL_PAN_GESTURE_SLOP_PX = 4;
type CanvasBox = Pick<HTMLCanvasElement, 'getBoundingClientRect'>;

function canvasCoords(canvas: CanvasBox, clientX: number, clientY: number) {
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  const validBox = Number.isFinite(rect.width) && rect.width > 0 && Number.isFinite(rect.height) && rect.height > 0;
  const inside = validBox && Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= rect.width && y >= 0 && y <= rect.height;
  return { width: rect.width, height: rect.height, x, y, inside, validBox };
}

interface PanPlaneSnapshot {
  p0: SurfacePoint;
  f0: SurfacePoint;
  dist0: number;
  u0: SurfacePoint | null;
  fov0: number | undefined;
  aspect0: number | undefined;
  ls0: { x: number; y: number } | undefined;
  proj0: string | undefined;
  ortho0: number | undefined;
}

function unitVec(v: SurfacePoint | undefined): SurfacePoint | null {
  if (!v) return null;
  const len = Math.hypot(v.x, v.y, v.z);
  return Number.isFinite(len) && len > 1e-12 ? { x: v.x / len, y: v.y / len, z: v.z / len } : null;
}

/**
 * Snapshot the view plane and projection parameters that stay invariant across
 * pure lateral pan translations, so an in-flight GPU depth probe can still be
 * adopted after pre-probe drag moves in the same gesture while rejecting orbit,
 * zoom/dolly, or projection changes (#13195).
 */
function capturePanPlane(camera: PanSurfaceCamera): PanPlaneSnapshot | null {
  const p0 = camera.getPosition(), t0 = camera.getTarget();
  const vx = t0.x - p0.x, vy = t0.y - p0.y, vz = t0.z - p0.z;
  const dist0 = Math.hypot(vx, vy, vz);
  if (!(Number.isFinite(dist0) && dist0 > 1e-12)) return null;
  const ls = camera.getLensShift?.();
  return {
    p0: { x: p0.x, y: p0.y, z: p0.z },
    f0: { x: vx / dist0, y: vy / dist0, z: vz / dist0 },
    dist0,
    u0: unitVec(camera.getUp?.()),
    fov0: camera.getFOV?.(),
    aspect0: camera.getAspect?.(),
    ls0: ls ? { x: ls.x, y: ls.y } : undefined,
    proj0: camera.getProjectionMode?.(),
    ortho0: camera.getOrthoSize?.(),
  };
}

function isSamePanPlane(start: PanPlaneSnapshot, camera: PanSurfaceCamera): boolean {
  const proj = camera.getProjectionMode?.();
  if (proj === 'orthographic' || proj !== start.proj0) return false;
  if (camera.getFOV?.() !== start.fov0 || camera.getAspect?.() !== start.aspect0 || camera.getOrthoSize?.() !== start.ortho0) return false;
  const ls = camera.getLensShift?.();
  if ((ls === undefined) !== (start.ls0 === undefined)) return false;
  if (ls && start.ls0 && (ls.x !== start.ls0.x || ls.y !== start.ls0.y)) return false;

  const p = camera.getPosition(), t = camera.getTarget();
  const vx = t.x - p.x, vy = t.y - p.y, vz = t.z - p.z;
  const dist = Math.hypot(vx, vy, vz);
  if (!(Number.isFinite(dist) && dist > 1e-12)) return false;
  const dx = p.x - start.p0.x, dy = p.y - start.p0.y, dz = p.z - start.p0.z;
  const coordMag = Math.max(1, Math.hypot(start.p0.x, start.p0.y, start.p0.z), Math.hypot(t.x, t.y, t.z));
  // Bound float64 coordinate rounding by actual ULPs (~13 µm at 900 Mm) so sub-metre
  // dollies at georeferenced origins are rejected while pure lateral pans pass (#13195).
  const tol = Math.max(64 * Number.EPSILON * coordMag, 1e-9 * Math.max(1, start.dist0, Math.hypot(dx, dy, dz)));
  if (Math.abs(dist - start.dist0) > tol) return false;

  const fDot = (vx * start.f0.x + vy * start.f0.y + vz * start.f0.z) / dist;
  if (!(Number.isFinite(fDot) && fDot >= 1 - 1e-9)) return false;

  const u = unitVec(camera.getUp?.());
  if ((u === null) !== (start.u0 === null)) return false;
  if (u && start.u0) {
    const uDot = u.x * start.u0.x + u.y * start.u0.y + u.z * start.u0.z;
    if (!(Number.isFinite(uDot) && uDot >= 1 - 1e-9)) return false;
  }

  // Pure pan translates eye parallel to the view plane (`dot(p - p0, f0) == 0`);
  // reject forward/backward dolly (including fastZoom) that shifts the view plane.
  const axial = Math.abs(dx * start.f0.x + dy * start.f0.y + dz * start.f0.z);
  return Number.isFinite(axial) && axial <= tol;
}

/** Per-drag pan surface anchor for mouse drag pan and 1-/2-finger touch pan. */
export function createDragPanAnchor(
  camera: PanSurfaceCamera,
  canvas: CanvasBox,
  pickSurface: ZoomSurfacePicker,
): DragPanAnchor {
  let gesture = 0;
  let anchorPoint: SurfacePoint | null = null;

  return {
    beginClient(clientX, clientY) {
      const mine = ++gesture;
      anchorPoint = null;
      if (camera.getProjectionMode?.() === 'orthographic') return;
      const pos = canvasCoords(canvas, clientX, clientY);
      if (!pos.inside) return;

      const hit = pickSurface(pos.x, pos.y);
      if (hit && isPointInFrontOfCamera(camera, hit)) {
        anchorPoint = hit;
        return;
      }
      if (!pickSurface.live?.()) return;
      const plane = capturePanPlane(camera);
      if (!plane) return;
      void pickSurface.probed?.(pos.x, pos.y).then((probed) => {
        if (probed && mine === gesture && isSamePanPlane(plane, camera) && isPointInFrontOfCamera(camera, probed)) {
          anchorPoint = probed;
        }
      });
    },

    primeClient(clientX, clientY) {
      if (camera.getProjectionMode?.() === 'orthographic') return;
      const pos = canvasCoords(canvas, clientX, clientY);
      if (pos.inside) pickSurface.prime?.(pos.x, pos.y);
    },

    options() {
      const rect = canvas.getBoundingClientRect();
      if (!(Number.isFinite(rect.width) && rect.width > 0 && Number.isFinite(rect.height) && rect.height > 0)) return undefined;
      if (camera.getProjectionMode?.() === 'orthographic') {
        return { canvasWidth: rect.width, canvasHeight: rect.height };
      }
      const valid = anchorPoint && isPointInFrontOfCamera(camera, anchorPoint) ? anchorPoint : undefined;
      return valid
        ? { canvasWidth: rect.width, canvasHeight: rect.height, surfacePoint: valid }
        : { canvasWidth: rect.width, canvasHeight: rect.height };
    },

    end() {
      gesture++;
      anchorPoint = null;
    },
  };
}

interface WheelPanGesture { x: number; y: number; at: number; point: SurfacePoint | null; pose: string }

/** Per-gesture wheel/trackpad pan controller: locks surface depth across a continuous swipe. */
export function createWheelPanController(
  camera: PanSurfaceCamera,
  canvas: CanvasBox,
  pickSurface: ZoomSurfacePicker,
): WheelPanController {
  let active: WheelPanGesture | null = null;

  return {
    pan(panX, panY, anchor) {
      const pos = canvasCoords(canvas, anchor.clientX, anchor.clientY);
      if (!pos.validBox) { active = null; camera.pan(panX, panY, false); return; }
      if (camera.getProjectionMode?.() === 'orthographic' || !pos.inside) {
        active = null;
        camera.pan(panX, panY, false, { canvasWidth: pos.width, canvasHeight: pos.height });
        return;
      }

      const now = Date.now();
      const poseNow = cameraPoseKey(camera);
      let g = active;
      const reusable = g !== null
        && now - g.at < SURFACE_PICK_IDLE_MS
        && g.pose === poseNow
        && Math.abs(g.x - pos.x) <= WHEEL_PAN_GESTURE_SLOP_PX
        && Math.abs(g.y - pos.y) <= WHEEL_PAN_GESTURE_SLOP_PX
        && (!g.point || isPointInFrontOfCamera(camera, g.point));

      if (reusable && g) {
        g.at = now;
        if (!g.point && pickSurface.live?.()) {
          const hit = pickSurface(pos.x, pos.y);
          if (hit && isPointInFrontOfCamera(camera, hit)) g.point = hit;
        }
      } else {
        const hit = pickSurface(pos.x, pos.y);
        g = { x: pos.x, y: pos.y, at: now, point: hit && isPointInFrontOfCamera(camera, hit) ? hit : null, pose: '' };
        active = g;
      }

      camera.pan(
        panX,
        panY,
        false,
        g.point
          ? { canvasWidth: pos.width, canvasHeight: pos.height, surfacePoint: g.point }
          : { canvasWidth: pos.width, canvasHeight: pos.height },
      );
      g.pose = cameraPoseKey(camera);
    },

    reset() { active = null; },
  };
}
