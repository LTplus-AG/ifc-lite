/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer camera as MuTracer sees it (#12386): perspective or
 * orthographic, shifted by the scene anchor so f32 keeps millimetres on
 * georeferenced models.
 */

import { Sync, type Camera, type Engine } from '@meimu/mutracer';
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

type CameraVector = ReturnType<ReturnType<Renderer['getCamera']>['getPosition']>;
interface ViewerCameraSnapshot {
  key: string;
  p: CameraVector;
  t: CameraVector;
  u: CameraVector;
  fovDeg: number;
  orthographic: boolean;
  orthoSize: number;
  aspect: number;
}

/** Viewer camera as a comparable key plus the values MuTracer needs. */
export function readViewerCamera(renderer: Renderer): ViewerCameraSnapshot {
  const cam = renderer.getCamera();
  const p = cam.getPosition(), t = cam.getTarget(), u = cam.getUp();
  const fovDeg = (cam.getFOV() * 180) / Math.PI;
  const orthographic = cam.getProjectionMode() === 'orthographic';
  const orthoSize = cam.getOrthoSize();
  const aspect = cam.getAspect();
  const key = [p.x, p.y, p.z, t.x, t.y, t.z, u.x, u.y, u.z, fovDeg, orthoSize, aspect]
    .map((n) => n.toFixed(5)).join(',') + (orthographic ? 'o' : 'p');
  return { key, p, t, u, fovDeg, orthographic, orthoSize, aspect };
}

/** Copies the viewer camera into MuTracer on each loop tick. */
export class ViewerCameraSync extends Sync {
  private last = '';
  constructor(
    engine: Engine,
    private readonly renderer: Renderer,
    private anchor: Vec3,
    private readonly camera: Camera,
    private bounds: Bounds = null,
  ) {
    super(engine);
  }

  /** A re-collected scene has its own anchor; re-sync the camera against it. */
  setAnchor(anchor: Vec3, bounds: Bounds = null): void {
    this.anchor = anchor;
    this.bounds = bounds;
    this.last = '';
  }

  update(): void {
    const { key, p, t, u, fovDeg, orthographic, orthoSize, aspect } = readViewerCamera(this.renderer);
    if (key === this.last) return;
    this.last = key;
    const a = this.anchor;
    const camera = this.camera;
    if (orthographic) {
      // The viewer's ortho size is the view's half-height in metres.
      camera.projection = 'orthographic';
      camera.top = orthoSize;
      camera.bottom = -orthoSize;
      camera.right = orthoSize * aspect;
      camera.left = -orthoSize * aspect;
    } else {
      camera.projection = 'perspective';
    }
    this.camera.fov = fovDeg;
    let position: Vec3 = [p.x - a[0], p.y - a[1], p.z - a[2]];
    const target: Vec3 = [t.x - a[0], t.y - a[1], t.z - a[2]];
    if (orthographic) {
      const d = [target[0] - position[0], target[1] - position[1], target[2] - position[2]];
      const len = Math.hypot(d[0], d[1], d[2]);
      if (len > 1e-9) {
        const f: Vec3 = [d[0] / len, d[1] / len, d[2] / len];
        const back = orthoPullback(position, f, this.bounds, this.camera.near);
        position = [position[0] - f[0] * back, position[1] - f[1] * back, position[2] - f[2] * back];
      }
    }
    this.camera.position = position;
    this.camera.lookAt(target, [u.x, u.y, u.z]);
  }
}
