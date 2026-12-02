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

/** Viewer camera as a comparable key plus the values MuTracer needs. */
export function readViewerCamera(renderer: Renderer) {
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
  ) {
    super(engine);
  }

  /** A re-collected scene has its own anchor; re-sync the camera against it. */
  setAnchor(anchor: Vec3): void {
    this.anchor = anchor;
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
    this.camera.position = [p.x - a[0], p.y - a[1], p.z - a[2]];
    this.camera.lookAt([t.x - a[0], t.y - a[1], t.z - a[2]], [u.x, u.y, u.z]);
  }
}
