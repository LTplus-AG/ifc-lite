/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Bounds helpers for `useGeometryStreaming`'s camera fit (moved out of the hook). */

import type { ProjectionMode, Renderer } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { NORMAL_COORD_THRESHOLD_M } from '@ifc-lite/geometry';

// The per-vertex corruption filter `computeBounds` applies before fitting the
// camera. Shared with `CoordinateHandler`, `localParsingUtils` and
// `viewportUtils` — see `NORMAL_COORD_THRESHOLD_M`.
const MAX_VALID_COORD = NORMAL_COORD_THRESHOLD_M;

export type Bounds = { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } };
export type CameraFitSnapshot = {
  px: number; py: number; pz: number; tx: number; ty: number; tz: number;
  projection: ProjectionMode;
  orthoSize: number | null;
};

export function captureCameraFit(camera: ReturnType<Renderer['getCamera']>): CameraFitSnapshot {
  const pos = camera.getPosition(), target = camera.getTarget();
  const projection = camera.getProjectionMode();
  return { px: pos.x, py: pos.y, pz: pos.z, tx: target.x, ty: target.y, tz: target.z,
    projection, orthoSize: projection === 'orthographic' ? camera.getOrthoSize() : null };
}

/** Keep the pose an unfitted, instanced-only load would have used without the scout. */
export function captureScoutCameraRestore(camera: ReturnType<Renderer['getCamera']>) {
  const position = camera.getPosition(), target = camera.getTarget(), up = camera.getUp();
  const orthoSize = camera.getOrthoSize();
  const sceneBounds = camera.getSceneBounds(), orbitAnchor = camera.getOrbitAnchorBounds();
  return (current: typeof camera) => {
    if (current !== camera) return;
    current.setPosition(position.x, position.y, position.z);
    current.setTarget(target.x, target.y, target.z);
    current.setUp(up.x, up.y, up.z);
    if (current.getProjectionMode() === 'orthographic') current.setOrthoSize(orthoSize);
    current.setSceneBounds(sceneBounds);
    current.setOrbitAnchorBounds(orbitAnchor);
  };
}

export function computeBounds(meshes: MeshData[]): Bounds | null {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let gi = 0; gi < meshes.length; gi++) {
    const positions = meshes[gi].positions;
    // world = origin + position (per-element local frame); without folding the
    // origin every element's local positions cluster near 0, so the camera fits
    // to the origin while geometry draws at its true world coords → blank view.
    const o = meshes[gi].origin;
    const ox = o ? o[0] : 0, oy = o ? o[1] : 0, oz = o ? o[2] : 0;
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i] + ox, y = positions[i + 1] + oy, z = positions[i + 2] + oz;
      if (Math.abs(x) < MAX_VALID_COORD && Math.abs(y) < MAX_VALID_COORD && Math.abs(z) < MAX_VALID_COORD) {
        if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
        if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
      }
    }
  }
  const maxSize = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  if (minX === Infinity || maxSize <= 0 || !Number.isFinite(maxSize)) return null;
  return { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } };
}

export function unionBounds(a: Bounds | null, b: Bounds): Bounds {
  if (!a) return b;
  return { min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y), z: Math.min(a.min.z, b.min.z) },
    max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y), z: Math.max(a.max.z, b.max.z) } };
}

/** `meshes` without the given entities' meshes; `meshes` itself when none are given (#10264). */
export function withoutIds(meshes: MeshData[], ids: ReadonlySet<number> | null | undefined): MeshData[] {
  return ids && ids.size > 0 ? meshes.filter((mesh) => !ids.has(mesh.expressId)) : meshes;
}

export function userMovedCamera(
  renderer: Renderer,
  snapshot: CameraFitSnapshot | null,
  positionTolerance = 0.5,
): boolean {
  if (!snapshot) return false;
  const camera = renderer.getCamera();
  if (camera.getProjectionMode() !== snapshot.projection) return true;
  if (snapshot.orthoSize !== null && camera.getOrthoSize() !== snapshot.orthoSize) return true;
  const pos = camera.getPosition(), tgt = camera.getTarget();
  return (
    Math.abs(pos.x - snapshot.px) > positionTolerance || Math.abs(pos.y - snapshot.py) > positionTolerance || Math.abs(pos.z - snapshot.pz) > positionTolerance ||
    Math.abs(tgt.x - snapshot.tx) > positionTolerance || Math.abs(tgt.y - snapshot.ty) > positionTolerance || Math.abs(tgt.z - snapshot.tz) > positionTolerance
  );
}
