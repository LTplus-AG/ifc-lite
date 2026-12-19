/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { Ray3 } from '@/lib/geo/cesium-placement';
import { getGlobalRenderer } from '@/lib/renderer-ref';

export type ScreenPoint = { x: number; y: number };
export type WorldPoint = { x: number; y: number; z: number };
type GizmoProjection = { center: ScreenPoint; heightTip: ScreenPoint; planeCorners: [ScreenPoint, ScreenPoint, ScreenPoint, ScreenPoint] };
interface ProjectorCameraLike {
  projectToScreen(p: WorldPoint, w: number, h: number): ScreenPoint | null;
}

/**
 * The plane-corners/height-tip/center screen projection for the drag gizmo,
 * pure and synchronous — called directly from the render body (see the
 * module docblock) rather than from an effect, so a `useProjectorTick` wake
 * repaints in the same frame instead of one frame behind.
 */
export function projectGizmoGeometry(
  camera: ProjectorCameraLike,
  canvas: { clientWidth: number; clientHeight: number },
  anchorWorld: WorldPoint,
  gizmoHalfWorldSize: number,
  deltaAngleDegrees: number,
): GizmoProjection | null {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const center = camera.projectToScreen(anchorWorld, w, h);
  const heightAxisMeters = gizmoHalfWorldSize * 1.25;
  const heightTip = camera.projectToScreen({ ...anchorWorld, y: anchorWorld.y + heightAxisMeters }, w, h);
  const rotationRadians = deltaAngleDegrees * Math.PI / 180;
  const ux = { x: Math.cos(rotationRadians), z: -Math.sin(rotationRadians) };
  const uz = { x: Math.sin(rotationRadians), z: Math.cos(rotationRadians) };
  const corner = (sx: number, sz: number) => camera.projectToScreen(
    { x: anchorWorld.x + ux.x * sx + uz.x * sz, y: anchorWorld.y, z: anchorWorld.z + ux.z * sx + uz.z * sz }, w, h,
  );
  const c0 = corner(-gizmoHalfWorldSize, -gizmoHalfWorldSize);
  const c1 = corner(gizmoHalfWorldSize, -gizmoHalfWorldSize);
  const c2 = corner(gizmoHalfWorldSize, gizmoHalfWorldSize);
  const c3 = corner(-gizmoHalfWorldSize, gizmoHalfWorldSize);
  if (!center || !heightTip || !c0 || !c1 || !c2 || !c3) return null;
  return { center, heightTip, planeCorners: [c0, c1, c2, c3] };
}

export function rotationTipWorld(center: WorldPoint, radius: number, angle: number): WorldPoint {
  const radians = angle * Math.PI / 180;
  return { x: center.x + radius * Math.cos(radians), y: center.y, z: center.z - radius * Math.sin(radians) };
}

export function getGizmoWorldSize(coordinateInfo: CoordinateInfo | undefined): number {
  const bounds = coordinateInfo?.originalBounds;
  if (!bounds) return 25;
  const dx = bounds.max.x - bounds.min.x;
  const dy = bounds.max.y - bounds.min.y;
  const dz = bounds.max.z - bounds.min.z;
  const size = Math.max(dx, dy, dz) * 0.45;
  return Math.min(80, Math.max(15, size));
}

/**
 * Resolve a CSS-pixel pointer event into a world-space ray via the renderer
 * camera. Returns null when the renderer/canvas isn't mounted yet.
 */
export function rayFromPointerEvent(clientX: number, clientY: number): Ray3 | null {
  const renderer = getGlobalRenderer();
  const camera = renderer?.getCamera();
  const canvas = renderer?.getCanvas();
  if (!camera || !canvas) return null;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const bufferX = ((clientX - rect.left) / rect.width) * canvas.width;
  const bufferY = ((clientY - rect.top) / rect.height) * canvas.height;
  const ray = camera.unprojectToRay(bufferX, bufferY, canvas.width, canvas.height);
  if (!ray) return null;
  return ray;
}

