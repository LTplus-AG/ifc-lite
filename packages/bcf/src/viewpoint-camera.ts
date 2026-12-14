/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewer coordinate-system and BCF camera conversion helpers.
 */

import type {
  BCFPerspectiveCamera,
  BCFOrthogonalCamera,
  BCFDirection,
} from './types.js';
import { usableTargetDistance } from './numeric.js';

// ============================================================================
// Camera State Types (matching ifc-lite viewer)
// ============================================================================

export interface ViewerCameraState {
  /** Camera position in world coordinates */
  position: { x: number; y: number; z: number };
  /** Camera look-at target in world coordinates */
  target: { x: number; y: number; z: number };
  /** Camera up vector */
  up: { x: number; y: number; z: number };
  /** Field of view in radians */
  fov: number;
  /** Is orthographic projection */
  isOrthographic?: boolean;
  /** Orthographic scale (view-to-world) */
  orthoScale?: number;
  /**
   * Viewport aspect ratio (width / height). REQUIRED to write BCF 3.0:
   * v3_0/visinfo.xsd makes `<AspectRatio>` a mandatory child of both camera
   * types and `writer-camera.ts` refuses to invent one, so without this field
   * no viewpoint this package produced could be written as 3.0 at all -- and
   * `writeBCF` throws for the whole archive on the first such camera, so one
   * captured viewpoint meant no export (#3612). Optional because 2.1 has no
   * such element; leave it unset rather than assert a view nobody had.
   */
  aspectRatio?: number;
}

export interface ViewerSectionPlane {
  /** Axis: 'down' (Y), 'front' (Z), 'side' (X) */
  axis: 'down' | 'front' | 'side';
  /** Position as a percentage of model bounds: 0-100 spans them, values outside are cuts beyond them */
  position: number;
  /** Is the section plane enabled */
  enabled: boolean;
  /** Is the plane flipped */
  flipped: boolean;
}

export interface ViewerBounds {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
}

// ============================================================================
// Coordinate System Conversion
// ============================================================================

/**
 * ifc-lite viewer uses Y-up coordinate system (typical WebGL):
 *   +X = right
 *   +Y = up
 *   +Z = towards viewer (out of screen)
 *
 * BCF/IFC uses Z-up coordinate system:
 *   +X = right
 *   +Y = forward (into screen)
 *   +Z = up
 *
 * Conversion:
 *   BCF.x = Viewer.x
 *   BCF.y = -Viewer.z  (viewer Z towards viewer = negative BCF Y forward)
 *   BCF.z = Viewer.y   (viewer Y up = BCF Z up)
 */

export type Point3D = { x: number; y: number; z: number };

/**
 * Convert from viewer coordinates (Y-up) to BCF coordinates (Z-up)
 */
export function viewerToBcfCoords(p: Point3D): Point3D {
  return {
    x: p.x,
    y: -p.z,
    z: p.y,
  };
}

/**
 * Convert from BCF coordinates (Z-up) to viewer coordinates (Y-up)
 */
export function bcfToViewerCoords(p: Point3D): Point3D {
  return {
    x: p.x,
    y: p.z,
    z: -p.y,
  };
}

// ============================================================================
// Camera Conversion
// ============================================================================

/**
 * Convert viewer camera state to BCF perspective camera
 *
 * BCF uses direction vector instead of look-at point.
 * Direction = normalize(target - position)
 *
 * Also converts from viewer's Y-up to BCF's Z-up coordinate system.
 */
export function cameraToPerspective(camera: ViewerCameraState): BCFPerspectiveCamera {
  // Convert position and target to BCF coordinates (Z-up)
  const bcfPosition = viewerToBcfCoords(camera.position);
  const bcfTarget = viewerToBcfCoords(camera.target);
  const bcfUp = viewerToBcfCoords(camera.up);

  // Calculate direction vector in BCF coordinates
  const dx = bcfTarget.x - bcfPosition.x;
  const dy = bcfTarget.y - bcfPosition.y;
  const dz = bcfTarget.z - bcfPosition.z;

  const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const direction: BCFDirection =
    length > 0.0001
      ? { x: dx / length, y: dy / length, z: dz / length }
      : { x: 0, y: 1, z: 0 }; // Default forward in BCF (positive Y)

  // Normalize up vector
  const upLength = Math.sqrt(bcfUp.x * bcfUp.x + bcfUp.y * bcfUp.y + bcfUp.z * bcfUp.z);
  const upVector: BCFDirection =
    upLength > 0.0001
      ? { x: bcfUp.x / upLength, y: bcfUp.y / upLength, z: bcfUp.z / upLength }
      : { x: 0, y: 0, z: 1 }; // Default up in BCF (positive Z)

  // Convert FOV from radians to degrees
  const fieldOfView = (camera.fov * 180) / Math.PI;

  return {
    cameraViewPoint: bcfPosition,
    cameraDirection: direction,
    cameraUpVector: upVector,
    fieldOfView: Math.max(1, Math.min(179, fieldOfView)), // Clamp to valid range
    ...(camera.aspectRatio === undefined ? {} : { aspectRatio: camera.aspectRatio }),
  };
}

/**
 * Convert viewer camera state to BCF orthogonal camera
 *
 * Also converts from viewer's Y-up to BCF's Z-up coordinate system.
 */
export function cameraToOrthogonal(
  camera: ViewerCameraState,
  viewToWorldScale: number
): BCFOrthogonalCamera {
  // Convert position and target to BCF coordinates (Z-up)
  const bcfPosition = viewerToBcfCoords(camera.position);
  const bcfTarget = viewerToBcfCoords(camera.target);
  const bcfUp = viewerToBcfCoords(camera.up);

  // Calculate direction vector in BCF coordinates
  const dx = bcfTarget.x - bcfPosition.x;
  const dy = bcfTarget.y - bcfPosition.y;
  const dz = bcfTarget.z - bcfPosition.z;

  const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const direction: BCFDirection =
    length > 0.0001
      ? { x: dx / length, y: dy / length, z: dz / length }
      : { x: 0, y: 1, z: 0 }; // Default forward in BCF

  // Normalize up vector
  const upLength = Math.sqrt(bcfUp.x * bcfUp.x + bcfUp.y * bcfUp.y + bcfUp.z * bcfUp.z);
  const upVector: BCFDirection =
    upLength > 0.0001
      ? { x: bcfUp.x / upLength, y: bcfUp.y / upLength, z: bcfUp.z / upLength }
      : { x: 0, y: 0, z: 1 }; // Default up in BCF

  return {
    cameraViewPoint: bcfPosition,
    cameraDirection: direction,
    cameraUpVector: upVector,
    viewToWorldScale,
    ...(camera.aspectRatio === undefined ? {} : { aspectRatio: camera.aspectRatio }),
  };
}

/**
 * Convert BCF perspective camera to viewer camera state
 *
 * BCF stores direction, but viewers need a look-at point.
 * We compute target = position + direction * distance
 *
 * Also converts from BCF's Z-up to viewer's Y-up coordinate system.
 *
 * @param camera - BCF perspective camera
 * @param targetDistance - Distance from eye to target (default: 10)
 */
export function perspectiveToCamera(
  camera: BCFPerspectiveCamera,
  targetDistance = 10
): ViewerCameraState {
  // The caller's reference distance is the viewer's live `camera.getDistance()`,
  // which is raw by contract — `@ifc-lite/renderer` reports a malformed pose
  // instead of hiding it. So once the camera is broken by any route, this
  // multiplication turned every *restored* viewpoint into `viewPoint +
  // direction * NaN`, and restoring a known-good viewpoint — the obvious way
  // out — silently failed to repair anything (#2466). Falling back to the
  // documented default is one guard at the sink every restore path funnels
  // through, rather than one guard per app-layer consumer; there are six of
  // those, and guarding them individually is the arrangement that produced
  // this gap.
  const distance = usableTargetDistance(targetDistance, 10);

  // Calculate target in BCF coordinates
  const bcfTarget = {
    x: camera.cameraViewPoint.x + camera.cameraDirection.x * distance,
    y: camera.cameraViewPoint.y + camera.cameraDirection.y * distance,
    z: camera.cameraViewPoint.z + camera.cameraDirection.z * distance,
  };

  // Convert to viewer coordinates (Y-up)
  const viewerPosition = bcfToViewerCoords(camera.cameraViewPoint);
  const viewerTarget = bcfToViewerCoords(bcfTarget);
  const viewerUp = bcfToViewerCoords(camera.cameraUpVector);

  // Convert FOV from degrees to radians
  const fov = (camera.fieldOfView * Math.PI) / 180;

  return {
    position: viewerPosition,
    target: viewerTarget,
    up: viewerUp,
    fov,
    isOrthographic: false,
    // Carried back so the conversion pair is lossless in both directions.
    // NOT for the viewer's apply path: `useBCF`'s `applyCameraState` never
    // pushes an aspect ratio into the renderer (the viewport owns that) and
    // `getCameraState` reads a fresh one, so nothing there depends on this.
    // It matters for a caller that reads a viewpoint, edits the camera state,
    // and writes it back -- `perspectiveToCamera` -> `cameraToPerspective`
    // would otherwise silently drop the field and make the result unwritable
    // as BCF 3.0. The tests pin the round trip, not a viewer scenario.
    ...(camera.aspectRatio === undefined ? {} : { aspectRatio: camera.aspectRatio }),
  };
}

/**
 * Convert BCF orthogonal camera to viewer camera state
 *
 * Also converts from BCF's Z-up to viewer's Y-up coordinate system.
 */
export function orthogonalToCamera(
  camera: BCFOrthogonalCamera,
  targetDistance = 10
): ViewerCameraState {
  // Same sink, same reasoning as `perspectiveToCamera` (#2466).
  const distance = usableTargetDistance(targetDistance, 10);

  // Calculate target in BCF coordinates
  const bcfTarget = {
    x: camera.cameraViewPoint.x + camera.cameraDirection.x * distance,
    y: camera.cameraViewPoint.y + camera.cameraDirection.y * distance,
    z: camera.cameraViewPoint.z + camera.cameraDirection.z * distance,
  };

  // Convert to viewer coordinates (Y-up)
  const viewerPosition = bcfToViewerCoords(camera.cameraViewPoint);
  const viewerTarget = bcfToViewerCoords(bcfTarget);
  const viewerUp = bcfToViewerCoords(camera.cameraUpVector);

  return {
    position: viewerPosition,
    target: viewerTarget,
    up: viewerUp,
    fov: Math.PI / 4, // Default FOV for ortho (not used)
    isOrthographic: true,
    orthoScale: camera.viewToWorldScale,
    ...(camera.aspectRatio === undefined ? {} : { aspectRatio: camera.aspectRatio }),
  };
}
