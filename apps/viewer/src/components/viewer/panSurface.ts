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
      const pose = cameraPoseKey(camera);
      void pickSurface.probed?.(pos.x, pos.y).then((probed) => {
        if (probed && mine === gesture && cameraPoseKey(camera) === pose && isPointInFrontOfCamera(camera, probed)) anchorPoint = probed;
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
