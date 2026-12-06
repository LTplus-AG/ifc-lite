/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer camera as MuTracer sees it (#12386): perspective or
 * orthographic, shifted by the scene anchor so f32 keeps millimetres on
 * georeferenced models.
 */

import type { PhotorealCamera } from './photoreal-projection.js';
import { photorealLens, type PhotorealSettings } from './photoreal-settings.js';
import type { Renderer } from '@ifc-lite/renderer';

type Vec3 = [number, number, number];
type Bounds = { min: Vec3; max: Vec3 } | null;

/**
 * How far to pull an orthographic camera back along its view direction so
 * nothing is behind its ray origins. The viewer's ortho projection keeps
 * geometry behind the eye (its near plane may be negative); a traced ortho
 * ray starts at the camera plane and would miss it.
 */
export function orthoPullback(position: Vec3, forward: Vec3, bounds: Bounds, near = 0): number {
  if (!bounds) return 0;
  const c = [0, 1, 2].map((i) => (bounds.min[i] + bounds.max[i]) / 2);
  const e = [0, 1, 2].map((i) => bounds.max[i] - bounds.min[i]);
  const radius = Math.hypot(e[0], e[1], e[2]) / 2;
  const toCenter = (c[0] - position[0]) * forward[0] + (c[1] - position[1]) * forward[1] + (c[2] - position[2]) * forward[2];
  const nearest = toCenter - radius;
  return nearest < near ? near - nearest + radius * 0.05 + 1 : 0;
}

type CameraVector = { x: number; y: number; z: number };
export interface ViewerCameraSnapshot {
  key: string;
  p: CameraVector;
  t: CameraVector;
  u: CameraVector;
  fovDeg: number;
  orthographic: boolean;
  orthoSize: number;
  aspect: number;
  shiftX: number;
  shiftY: number;
}

const vectorSnapshot = ({ x, y, z }: CameraVector): CameraVector => ({ x, y, z });

/** Viewer camera as a comparable key plus the values MuTracer needs. */
export function readViewerCamera(renderer: Renderer): ViewerCameraSnapshot {
  const cam = renderer.getCamera();
  const p = vectorSnapshot(cam.getPosition()), t = vectorSnapshot(cam.getTarget()), u = vectorSnapshot(cam.getUp());
  const fovDeg = (cam.getFOV() * 180) / Math.PI;
  const orthographic = cam.getProjectionMode() === 'orthographic';
  const orthoSize = cam.getOrthoSize();
  const aspect = cam.getAspect();
  const { x: shiftX, y: shiftY } = cam.getActiveLensShift();
  // Only the active projection's fields (lens shift is perspective-only): an
  // inactive one changes nothing traced, and a new key would discard a finished
  // image for no new one.
  const key = [p.x, p.y, p.z, t.x, t.y, t.z, u.x, u.y, u.z, aspect, ...(orthographic ? [orthoSize] : [fovDeg, shiftX, shiftY])]
    .map((n) => n.toFixed(5)).join(',') + (orthographic ? 'o' : 'p');
  return { key, p, t, u, fovDeg, orthographic, orthoSize, aspect, shiftX, shiftY };
}

/** Apply a structured-cloneable camera snapshot against the current scene anchor. */
export function applyViewerCamera(
  { p, t, u, fovDeg, orthographic, orthoSize, aspect, shiftX, shiftY }: ViewerCameraSnapshot,
  anchor: Vec3,
  bounds: Bounds,
  camera: PhotorealCamera,
  settings: PhotorealSettings,
): void {
  camera.projection = orthographic ? 'orthographic' : 'perspective';
  if (orthographic) {
    // The viewer's ortho size is the view's half-height in metres.
    camera.top = orthoSize;
    camera.bottom = -orthoSize;
    camera.right = orthoSize * aspect;
    camera.left = -orthoSize * aspect;
    camera.fStop = 0;
  } else {
    // Perspective-only fields stay put in ortho, so editing them commits nothing.
    camera.fov = fovDeg;
    const lens = photorealLens(settings, Math.hypot(t.x - p.x, t.y - p.y, t.z - p.z));
    camera.fStop = lens.fStop;
    camera.focusDistance = lens.focusDistance;
    camera.shiftX = shiftX;
    camera.shiftY = shiftY;
  }
  const [ax, ay, az] = anchor;
  let position: Vec3 = [p.x - ax, p.y - ay, p.z - az];
  const target: Vec3 = [t.x - ax, t.y - ay, t.z - az];
  if (orthographic) {
    const dx = target[0] - position[0], dy = target[1] - position[1], dz = target[2] - position[2];
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-9) {
      const f: Vec3 = [dx / len, dy / len, dz / len];
      const back = orthoPullback(position, f, bounds, camera.near);
      position = [position[0] - f[0] * back, position[1] - f[1] * back, position[2] - f[2] * back];
    }
  }
  camera.position = position;
  camera.lookAt(target, [u.x, u.y, u.z]);
}
